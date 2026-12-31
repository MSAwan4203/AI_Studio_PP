import type {
  DeepSeekAutomationClient,
  DeepSeekRequestContext,
  ModelTurn,
} from '../deepseek/automation-client-port';
import {
  DeepSeekAuthError,
  DeepSeekPayloadError,
  DeepSeekPowError,
  DeepSeekSessionError,
} from '../deepseek/errors';
import { extractToolCalls } from '../interceptor/tool-parser';
import { DEFAULT_LOCALE, translate, type SupportedLocale } from '../i18n/background';
import { MCP_CAPABILITY_TOOL_PROVIDER_ID } from '../mcp/capability-contract';
import { buildPromptAugmentation } from '../prompt';
import { DEFAULT_TOOL_DESCRIPTORS } from '../tool';
import { clampText, createToolExecutionRecord, runToolContinuationLoop } from '../tool-loop/engine';
import type { ToolCall, ToolExecutionRecord, ToolResult } from '../types';
import { NetworkPolicyError } from '../network/request-policy';
import { streamLocalBackendChat, type LocalBackendChatStreamResult } from '../local-backend/client';
import type { LocalBackendClientConfig } from '../local-backend/config';
import { createAutomationRunnerFailure } from './messages';
import { AutomationExecutionStoppedError, type AutomationExecutionContext } from './execution';
import type {
  AutomationRunnerRequest,
  AutomationRunnerResult,
  AutomationRunnerSuccess,
  AutomationFailurePhase,
} from './types';

const LOCAL_BACKEND_TOOL_APPROVAL_REQUIRED = 'local_backend_tool_approval_required';

const AUTOMATION_MCP_CONTINUATION_LIMIT = 3;
const AUTOMATION_MISSING_TOKEN_MESSAGE =
  'DeepSeek login token is missing. Refresh chat.deepseek.com or sign in again, then retry the automation.';

class AutomationToolOutcomeAmbiguousError extends Error {
  constructor(toolName: string) {
    super(`Automation tool ${toolName} finished without a confirmed external outcome.`);
    this.name = 'AutomationToolOutcomeAmbiguousError';
  }
}

export interface AutomationRunnerOptions {
  deepSeekClient: DeepSeekAutomationClient;
  executeToolCall?: (
    call: ToolCall,
    execution: { signal?: AbortSignal; idempotencyKey: string },
  ) => Promise<ToolResult>;
  clientHeaders?: Record<string, string>;
  execution?: AutomationExecutionContext;
}

export async function runDeepSeekAutomation(
  request: AutomationRunnerRequest,
  options: AutomationRunnerOptions,
): Promise<AutomationRunnerResult> {
  let chatSessionId = request.chatSessionId;
  let parentMessageId: number | null = null;
  const locale = request.locale ?? DEFAULT_LOCALE;
  let externalOutcome: 'not_started' | 'ambiguous' = 'not_started';
  const { deepSeekClient } = options;
  const requestContext: DeepSeekRequestContext = options.execution
    ? { signal: options.execution.signal }
    : { deadlineAt: request.deadlineAt };

  try {
    options.execution?.assertActive();
    parentMessageId = deepSeekClient.normalizeMessageId(
      request.parentMessageId,
      'parent_message_id',
    );
    const clientHeaders =
      options.clientHeaders ??
      deepSeekClient.createClientHeaders({
        missingTokenMessage: AUTOMATION_MISSING_TOKEN_MESSAGE,
      });
    if (chatSessionId === null) {
      externalOutcome = 'ambiguous';
      chatSessionId = await deepSeekClient.createChatSession(clientHeaders, requestContext);
      options.execution?.assertActive();
    }
    const { augmented: prompt } = buildPromptAugmentation(request.prompt, {
      memories: request.promptContext?.memories ?? [],
      presetContent: request.promptContext?.presetContent ?? null,
      projectContext: request.promptContext?.projectContext ?? null,
      thinkingEnabled: request.promptOptions.thinkingEnabled,
      toolDescriptors: request.promptContext?.toolDescriptors ?? DEFAULT_TOOL_DESCRIPTORS,
      locale,
    });
    let stream = await submitAutomationPrompt(
      request,
      chatSessionId,
      parentMessageId,
      prompt,
      clientHeaders,
      options.execution,
      deepSeekClient,
      requestContext,
      () => {
        externalOutcome = 'ambiguous';
      },
    );
    options.execution?.assertActive();
    const assistantMessageId = stream.responseMessageId;
    if (assistantMessageId === null) {
      return createAutomationRunnerFailure(
        { ...request, chatSessionId, parentMessageId },
        'deepseek_completion_missing_message_id',
        'DeepSeek completion finished without a response message id.',
        'completion',
        false,
        Date.now(),
        { externalOutcome: 'ambiguous', retrySafe: false },
      );
    }

    const toolLoop = await runAutomationToolLoop(
      request,
      options,
      chatSessionId,
      assistantMessageId,
      stream.assistantText,
      clientHeaders,
      locale,
      deepSeekClient,
      requestContext,
    );
    stream = toolLoop.stream;
    options.execution?.assertActive();

    const completedAt = Date.now();
    const finalAssistantMessageId = stream.responseMessageId ?? assistantMessageId;
    const history = await readAutomationHistorySnapshot(
      chatSessionId,
      finalAssistantMessageId,
      clientHeaders,
      options.execution,
      deepSeekClient,
      requestContext,
    );
    options.execution?.assertActive();
    const nextParentMessageId = history?.parentMessageId ?? finalAssistantMessageId;
    const result: AutomationRunnerSuccess = {
      ok: true,
      chatSessionId,
      sessionUrl: deepSeekClient.buildSessionUrl(chatSessionId),
      parentMessageId: nextParentMessageId,
      assistantMessageId: history?.assistantMessageId ?? finalAssistantMessageId,
      assistantText: stream.assistantText,
      toolExecutions: toolLoop.executions,
      history,
      completedAt,
    };
    return result;
  } catch (err) {
    if (options.execution?.signal.aborted) options.execution.assertActive();
    if (err instanceof AutomationExecutionStoppedError) throw err;
    const isAuthError = err instanceof DeepSeekAuthError;
    const isPowError = err instanceof DeepSeekPowError;
    const isSessionError = err instanceof DeepSeekSessionError;
    const isPayloadError = err instanceof DeepSeekPayloadError;
    const isNetworkError = err instanceof NetworkPolicyError;
    const isAmbiguousToolError = err instanceof AutomationToolOutcomeAmbiguousError;
    const isRetryablePayloadError = isPayloadError && err.retryable;
    const retrySafe =
      externalOutcome === 'not_started' &&
      (isPowError || (isNetworkError && err.phase === 'pow' && err.retryable));
    const networkFailurePhase = isNetworkError ? normalizeAutomationNetworkPhase(err.phase) : null;
    return createAutomationRunnerFailure(
      { ...request, chatSessionId, parentMessageId },
      isAuthError
        ? 'deepseek_auth_token_missing'
        : isPowError
          ? 'deepseek_pow_failed'
          : isSessionError
            ? 'deepseek_session_create_failed'
            : isPayloadError
              ? 'deepseek_payload_invalid'
              : isNetworkError
                ? `deepseek_${err.code}`
                : isAmbiguousToolError
                  ? 'automation_tool_outcome_ambiguous'
                  : 'deepseek_runner_failed',
      err instanceof Error ? err.message : String(err),
      isAuthError
        ? 'auth'
        : isPowError
          ? 'pow'
          : isSessionError
            ? 'session'
            : isPayloadError
              ? 'completion'
              : (networkFailurePhase ?? 'runner'),
      retrySafe && !isAuthError && (!isPayloadError || isRetryablePayloadError),
      Date.now(),
      { externalOutcome, retrySafe },
    );
  }
}

async function readAutomationHistorySnapshot(
  chatSessionId: string,
  assistantMessageId: number,
  clientHeaders: Record<string, string>,
  execution: AutomationExecutionContext | undefined,
  deepSeekClient: DeepSeekAutomationClient,
  requestContext: DeepSeekRequestContext,
) {
  try {
    return await deepSeekClient.readHistorySnapshot(
      chatSessionId,
      assistantMessageId,
      clientHeaders,
      requestContext,
    );
  } catch {
    execution?.assertActive();
    return null;
  }
}

async function submitAutomationPrompt(
  request: AutomationRunnerRequest,
  chatSessionId: string,
  parentMessageId: number | null,
  prompt: string,
  clientHeaders: Record<string, string>,
  execution: AutomationExecutionContext | undefined,
  deepSeekClient: DeepSeekAutomationClient,
  requestContext: DeepSeekRequestContext,
  onDispatch?: () => void,
): Promise<ModelTurn> {
  execution?.assertActive();
  const powHeaders = await deepSeekClient.createPowHeaders(clientHeaders, requestContext);
  execution?.assertActive();
  return deepSeekClient.submitPrompt(
    {
      chatSessionId,
      parentMessageId,
      modelType: request.promptOptions.modelType,
      prompt,
      refFileIds: request.promptOptions.refFileIds,
      thinkingEnabled: request.promptOptions.thinkingEnabled,
      searchEnabled: request.promptOptions.searchEnabled,
      clientHeaders,
      powHeaders,
    },
    onDispatch ? { ...requestContext, onDispatch } : requestContext,
  );
}

async function runAutomationToolLoop(
  request: AutomationRunnerRequest,
  options: AutomationRunnerOptions,
  chatSessionId: string,
  assistantMessageId: number,
  assistantText: string,
  clientHeaders: Record<string, string>,
  locale: SupportedLocale,
  deepSeekClient: DeepSeekAutomationClient,
  requestContext: DeepSeekRequestContext,
): Promise<{ stream: ModelTurn; executions: ToolExecutionRecord[] }> {
  const initialTurn: ModelTurn = {
    assistantText,
    responseMessageId: assistantMessageId,
    requestMessageId: null,
    finished: true,
  };

  if (!options?.executeToolCall) return { stream: initialTurn, executions: [] };

  const loop = await runToolContinuationLoop({
    initialTurn,
    maxDepth: AUTOMATION_MCP_CONTINUATION_LIMIT,
    getAssistantText: (turn) => turn.assistantText,
    getParentMessageId: (turn) => turn.responseMessageId,
    extractToolCalls: (text) =>
      extractToolCalls(text, {
        descriptors: request.promptContext?.toolDescriptors ?? DEFAULT_TOOL_DESCRIPTORS,
      }).filter(
        (call) =>
          call.provider?.kind === 'mcp' ||
          call.provider?.id === MCP_CAPABILITY_TOOL_PROVIDER_ID ||
          call.provider?.id === 'web',
      ),
    async executeToolCall(call, parentMessageId, position) {
      const idempotencyKey =
        options.execution?.createIdempotencyKey(
          `tool:${parentMessageId}:${position.depth}:${position.callIndex}`,
        ) ??
        `automation:${request.runId}:tool:${parentMessageId}:${position.depth}:${position.callIndex}`;
      options.execution?.assertActive();
      const executionCall: ToolCall = {
        ...call,
        id: call.id ?? idempotencyKey,
        source: {
          trigger: 'automation',
          automationId: request.automationId,
          automationRunId: request.runId,
          chatSessionId,
          messageId: parentMessageId,
        },
      };
      const result = await options.executeToolCall!(executionCall, {
        signal: options.execution?.signal,
        idempotencyKey,
      });
      options.execution?.assertActive();
      if (!result.ok && result.error?.details?.externalOutcome === 'ambiguous') {
        throw new AutomationToolOutcomeAmbiguousError(executionCall.name);
      }
      return createToolExecutionRecord(executionCall, result, {
        detailMaxLength: 4000,
        outputMaxLength: 8000,
      });
    },
    buildContinuationPrompt: (executions) =>
      buildAutomationToolContinuationPrompt(executions, locale),
    submitContinuation: (prompt, parentMessageId) =>
      submitAutomationPrompt(
        request,
        chatSessionId,
        parentMessageId,
        prompt,
        clientHeaders,
        options.execution,
        deepSeekClient,
        requestContext,
      ),
    signal: options.execution?.signal,
    assertActive: () => options.execution?.assertActive(),
  });

  return { stream: loop.turn, executions: loop.executions };
}

function normalizeAutomationNetworkPhase(phase: string | null): AutomationFailurePhase {
  if (phase === 'session' || phase === 'pow' || phase === 'completion' || phase === 'history') {
    return phase;
  }
  return 'runner';
}

export function buildAutomationToolContinuationPrompt(
  executions: ToolExecutionRecord[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const results = executions.map((execution) => ({
    tool: execution.name,
    provider: execution.provider?.displayName,
    ok: execution.result.ok,
    summary: execution.result.summary,
    detail: clampText(execution.result.detail, 4000),
    output: clampText(
      execution.result.output === undefined ? undefined : JSON.stringify(execution.result.output),
      8000,
    ),
    truncated: execution.result.truncated === true,
  }));

  return [
    translate(locale, 'prompt.automation.continuationIntro'),
    translate(locale, 'prompt.automation.continuationEnough'),
    '',
    '<tool_results>',
    JSON.stringify(results, null, 2),
    '</tool_results>',
  ].join('\n');
}

const AUTOMATION_LOCAL_BACKEND_TOOL_LIMIT = 3;

export interface LocalBackendAutomationOptions {
  config: LocalBackendClientConfig;
  systemInstruction: string;
  executeToolCall?: (
    call: ToolCall,
    execution: { signal?: AbortSignal; idempotencyKey: string },
  ) => Promise<ToolResult>;
  execution?: AutomationExecutionContext;
}

export async function runLocalBackendAutomation(
  request: AutomationRunnerRequest,
  options: LocalBackendAutomationOptions,
): Promise<AutomationRunnerResult> {
  const { execution } = options;
  const signal = execution?.signal;
  const abortSignal = signal ?? new AbortController().signal;

  try {
    execution?.assertActive();

    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: request.prompt },
    ];

    let assistantText = '';
    const toolExecutions: ToolExecutionRecord[] = [];

    for (let depth = 0; depth < AUTOMATION_LOCAL_BACKEND_TOOL_LIMIT; depth++) {
      execution?.assertActive();

      const result: LocalBackendChatStreamResult = await streamLocalBackendChat(
        options.config,
        {
          requestId: request.runId,
          messages,
          systemInstruction: options.systemInstruction || undefined,
          model: options.config.model,
          thinkingLevel: options.config.thinkingLevel,
          enableLocalTools: options.config.enableLocalTools,
        },
        {
          onTextChunk: (delta) => {
            assistantText += delta;
          },
        },
        abortSignal,
      );

      execution?.assertActive();
      assistantText = result.fullText;

      const pendingApprovals = result.pendingApprovals;
      if (pendingApprovals.length === 0) break;

      const autoExecutable = pendingApprovals.filter(
        (approval) => approval.risk !== 'write' && approval.risk !== 'exec',
      );
      const needsApproval = pendingApprovals.filter(
        (approval) => approval.risk === 'write' || approval.risk === 'exec',
      );

      for (const approval of needsApproval) {
        toolExecutions.push({
          name: approval.name,
          provider: {
            kind: 'local',
            id: approval.provider,
            displayName: approval.provider,
            transport: 'stdio_bridge',
          },
          result: {
            ok: false,
            name: approval.name,
            summary: `Tool ${approval.name} requires user approval and cannot run in unattended automation.`,
            detail: '',
            error: {
              code: LOCAL_BACKEND_TOOL_APPROVAL_REQUIRED,
              message: `Tool ${approval.name} requires user approval and cannot run in unattended automation.`,
              retryable: false,
            },
            truncated: false,
          },
        });
      }

      if (autoExecutable.length === 0) break;

      const continuationParts: string[] = [];
      for (const approval of autoExecutable) {
        if (!options.executeToolCall) break;
        execution?.assertActive();
        const idempotencyKey =
          execution?.createIdempotencyKey(`tool:${approval.callId}`) ??
          `automation:${request.runId}:tool:${approval.callId}`;
        const executionCall: ToolCall = {
          id: approval.callId,
          name: approval.name,
          payload: approval.arguments,
          raw: JSON.stringify(approval.arguments),
          source: {
            trigger: 'automation',
            automationId: request.automationId,
            automationRunId: request.runId,
          },
        };
        const toolResult = await options.executeToolCall(executionCall, {
          signal: abortSignal,
          idempotencyKey,
        });
        execution?.assertActive();
        toolExecutions.push(
          createToolExecutionRecord(executionCall, toolResult, {
            detailMaxLength: 4000,
            outputMaxLength: 8000,
          }),
        );
        continuationParts.push(
          `<tool_result name="${approval.name}">${toolResult.summary}</tool_result>`,
        );
      }

      if (continuationParts.length === 0) break;

      messages.push({
        role: 'user',
        content: continuationParts.join('\n'),
      });
    }

    const completedAt = Date.now();
    const result: AutomationRunnerSuccess = {
      ok: true,
      chatSessionId: '',
      sessionUrl: null,
      parentMessageId: 0,
      assistantMessageId: null,
      assistantText,
      toolExecutions: toolExecutions.length > 0 ? toolExecutions : undefined,
      history: null,
      completedAt,
    };
    return result;
  } catch (err) {
    if (execution?.signal.aborted) execution.assertActive();
    if (err instanceof AutomationExecutionStoppedError) throw err;
    return createAutomationRunnerFailure(
      { ...request },
      'local_backend_run_failed',
      err instanceof Error ? err.message : 'Local backend automation failed.',
      'runner',
      false,
      Date.now(),
      undefined,
    );
  }
}
