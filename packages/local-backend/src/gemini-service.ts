import { GoogleGenAI } from '@google/genai';
import type { LocalMcpManager } from './mcp-manager';
import {
  executeLocalShellTool,
  getLocalShellTool,
  LOCAL_SHELL_TOOLS,
  type LocalToolDefinition,
  type LocalToolExecutionResult,
} from './shell-service';

export const SUPPORTED_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export type SupportedGeminiModel = (typeof SUPPORTED_GEMINI_MODELS)[number];

export const SUPPORTED_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

export type SupportedThinkingLevel = (typeof SUPPORTED_THINKING_LEVELS)[number];

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface PendingToolApproval {
  callId: string;
  name: string;
  provider: 'local-shell' | 'local-mcp';
  arguments: Record<string, unknown>;
  risk: 'read' | 'write' | 'exec';
}

export interface GeminiStreamRequest {
  messages: ChatTurnMessage[];
  systemInstruction?: string;
  model?: string;
  thinkingLevel?: string;
  enableLocalTools?: boolean;
  approvedCalls?: Array<{
    callId: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  priorToolResults?: Array<{
    callId: string;
    name: string;
    result: string;
  }>;
}

export interface GeminiStreamEmitter {
  emit(event: string, data: Record<string, unknown>): void;
}

const MAX_TOOL_STEPS = 8;

let cachedAiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the local backend. Set GEMINI_API_KEY in your local .env file and restart the server.',
    );
  }
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAiClient;
}

export function normalizeGeminiModel(raw: unknown): SupportedGeminiModel {
  if (typeof raw === 'string' && (SUPPORTED_GEMINI_MODELS as readonly string[]).includes(raw)) {
    return raw as SupportedGeminiModel;
  }
  return 'gemini-helium';
}

export function normalizeThinkingLevel(
  model: SupportedGeminiModel,
  raw: unknown,
): SupportedThinkingLevel | undefined {
  if (typeof raw !== 'string') return undefined;
  const candidate = raw.toLowerCase();
  if (!(SUPPORTED_THINKING_LEVELS as readonly string[]).includes(candidate)) {
    return undefined;
  }
  if (candidate === 'minimal' && model !== 'gemini-helium' && model !== 'gemini-3.5-flash-lite') {
    return 'low';
  }
  if (candidate === 'xhigh' && model !== 'gemini-4-neon' && model !== 'gemini-helium') {
    return 'high';
  }
  return candidate as SupportedThinkingLevel;
}

export function listAllLocalTools(mcpManager: LocalMcpManager): LocalToolDefinition[] {
  return [...LOCAL_SHELL_TOOLS, ...mcpManager.getToolDefinitions()];
}

export async function executeUnifiedLocalTool(
  shellRoot: string,
  mcpManager: LocalMcpManager,
  name: string,
  args: Record<string, unknown>,
  options: { approved: boolean; signal?: AbortSignal },
): Promise<LocalToolExecutionResult> {
  if (getLocalShellTool(name)) {
    return executeLocalShellTool(shellRoot, name, args, options);
  }
  return mcpManager.executeTool(name, args, { approved: options.approved });
}

export async function runGeminiInteractionStream(
  request: GeminiStreamRequest,
  context: {
    shellRoot: string;
    mcpManager: LocalMcpManager;
    emitter: GeminiStreamEmitter;
    signal: AbortSignal;
  },
): Promise<void> {
  const ai = getGeminiClient();
  const model = normalizeGeminiModel(request.model);
  const thinkingLevel = normalizeThinkingLevel(model, request.thinkingLevel);
  const allLocalTools =
    request.enableLocalTools === false ? [] : listAllLocalTools(context.mcpManager);

  const toolDeclarations = allLocalTools.map((tool) => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  const interactionInput: Array<Record<string, unknown>> = [];
  for (const message of request.messages) {
    if (!message.content.trim()) continue;
    if (message.role === 'user') {
      interactionInput.push({
        type: 'user_input',
        content: [{ type: 'text', text: message.content }],
      });
    } else {
      interactionInput.push({
        type: 'model_output',
        content: [{ type: 'text', text: message.content }],
      });
    }
  }

  // If the client approved pending tool calls, run them first and attach results.
  if (Array.isArray(request.approvedCalls) && request.approvedCalls.length > 0) {
    for (const approved of request.approvedCalls) {
      if (context.signal.aborted) return;
      const toolDef = allLocalTools.find((item) => item.name === approved.name);
      context.emitter.emit('tool_call', {
        callId: approved.callId,
        name: approved.name,
        provider: toolDef?.provider ?? 'local-shell',
        arguments: approved.arguments,
        risk: toolDef?.risk ?? 'exec',
        requiresApproval: false,
        status: 'running',
      });
      const result = await executeUnifiedLocalTool(
        context.shellRoot,
        context.mcpManager,
        approved.name,
        approved.arguments,
        { approved: true, signal: context.signal },
      );
      context.emitter.emit('tool_result', {
        callId: approved.callId,
        ...result,
      });
      interactionInput.push({
        type: 'function_call',
        id: approved.callId,
        name: approved.name,
        arguments: approved.arguments,
      });
      interactionInput.push({
        type: 'function_result',
        call_id: approved.callId,
        name: approved.name,
        result: JSON.stringify(result),
      });
    }
  }

  if (Array.isArray(request.priorToolResults) && request.priorToolResults.length > 0) {
    for (const prior of request.priorToolResults) {
      interactionInput.push({
        type: 'function_result',
        call_id: prior.callId,
        name: prior.name,
        result: prior.result,
      });
    }
  }

  if (interactionInput.length === 0) {
    throw new Error('At least one non-empty message is required.');
  }

  let fullText = '';
  let fullReasoning = '';

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    if (context.signal.aborted) return;

    const createPayload: Record<string, unknown> = {
      model,
      input: interactionInput,
      stream: true,
      store: false,
    };
    if (request.systemInstruction?.trim()) {
      createPayload.system_instruction = request.systemInstruction.trim();
    }
    if (toolDeclarations.length > 0) {
      createPayload.tools = toolDeclarations;
    }
    if (thinkingLevel) {
      createPayload.generation_config = { thinking_level: thinkingLevel };
    }

    const createInteraction = ai.interactions.create as unknown as (
      params: Record<string, unknown>,
    ) => Promise<AsyncIterable<Record<string, unknown>>>;
    const stream = await createInteraction(createPayload);

    let completedSteps: Array<Record<string, unknown>> = [];
    let stepText = '';

    for await (const rawEvent of stream) {
      if (context.signal.aborted) return;
      const event = rawEvent as Record<string, unknown>;
      const eventType = typeof event.event_type === 'string' ? event.event_type : '';

      if (eventType === 'step.delta' && event.delta && typeof event.delta === 'object') {
        const delta = event.delta as Record<string, unknown>;
        if (delta.type === 'text' && typeof delta.text === 'string' && delta.text.length > 0) {
          stepText += delta.text;
          fullText += delta.text;
          context.emitter.emit('text', { text: delta.text });
        } else if (
          (delta.type === 'thought' || delta.type === 'thought_summary') &&
          typeof delta.text === 'string' &&
          delta.text.length > 0
        ) {
          fullReasoning += delta.text;
          context.emitter.emit('reasoning', { text: delta.text });
        } else if (
          delta.type === 'thought_summary' &&
          delta.content &&
          typeof delta.content === 'object'
        ) {
          const content = delta.content as Record<string, unknown>;
          if (
            content.type === 'text' &&
            typeof content.text === 'string' &&
            content.text.length > 0
          ) {
            fullReasoning += content.text;
            context.emitter.emit('reasoning', { text: content.text });
          }
        }
      } else if (
        eventType === 'interaction.completed' &&
        event.interaction &&
        typeof event.interaction === 'object'
      ) {
        const interaction = event.interaction as { steps?: Array<Record<string, unknown>> };
        if (Array.isArray(interaction.steps)) {
          completedSteps = interaction.steps;
        }
      }
    }

    const functionCalls = completedSteps.filter(
      (entry) => entry.type === 'function_call' && typeof entry.name === 'string',
    );

    if (functionCalls.length === 0) {
      context.emitter.emit('done', {
        fullText,
        fullReasoning,
        model,
        pendingApprovals: [],
      });
      return;
    }

    // Preserve full completed turn steps before appending function_result continuations.
    interactionInput.push(...completedSteps);

    const pendingApprovals: PendingToolApproval[] = [];
    const autoResults: Array<Record<string, unknown>> = [];

    for (const rawCall of functionCalls) {
      const callId = typeof rawCall.id === 'string' ? rawCall.id : `call_${Date.now()}`;
      const name = String(rawCall.name);
      const args =
        rawCall.arguments &&
        typeof rawCall.arguments === 'object' &&
        !Array.isArray(rawCall.arguments)
          ? (rawCall.arguments as Record<string, unknown>)
          : {};
      const toolDef = allLocalTools.find((item) => item.name === name);

      if (!toolDef) {
        const missingResult: LocalToolExecutionResult = {
          ok: false,
          name,
          provider: 'local-shell',
          summary: 'Unknown tool',
          detail: `Tool "${name}" is not available on this local backend.`,
          durationMs: 0,
        };
        context.emitter.emit('tool_result', { callId, ...missingResult });
        autoResults.push({
          type: 'function_result',
          call_id: callId,
          name,
          result: JSON.stringify(missingResult),
        });
        continue;
      }

      if (toolDef.requiresApproval) {
        const approval: PendingToolApproval = {
          callId,
          name,
          provider: toolDef.provider,
          arguments: args,
          risk: toolDef.risk,
        };
        pendingApprovals.push(approval);
        context.emitter.emit(
          'tool_approval_required',
          approval as unknown as Record<string, unknown>,
        );
        continue;
      }

      context.emitter.emit('tool_call', {
        callId,
        name,
        provider: toolDef.provider,
        arguments: args,
        risk: toolDef.risk,
        requiresApproval: false,
        status: 'running',
      });

      const execution = await executeUnifiedLocalTool(
        context.shellRoot,
        context.mcpManager,
        name,
        args,
        { approved: true, signal: context.signal },
      );

      context.emitter.emit('tool_result', {
        callId,
        ...execution,
      });

      autoResults.push({
        type: 'function_result',
        call_id: callId,
        name,
        result: JSON.stringify(execution),
      });
    }

    if (pendingApprovals.length > 0) {
      context.emitter.emit('done', {
        fullText,
        fullReasoning,
        model,
        pendingApprovals,
      });
      return;
    }

    if (stepText.length > 0) {
      // Visually separate narration between sequential tool steps.
      context.emitter.emit('text', { text: '\n\n' });
      fullText += '\n\n';
    }

    interactionInput.push(...autoResults);
  }

  context.emitter.emit('done', {
    fullText,
    fullReasoning,
    model,
    pendingApprovals: [],
    maxStepsReached: true,
  });
}
