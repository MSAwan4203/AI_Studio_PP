import {
  translate as translateBackground,
  type LocaleMessageKey,
  type MessageParams,
} from '../../core/i18n/background';
import { localizeLocalBackendError } from '../../core/local-backend/error-i18n';
import type { OfficialApiChatConfig } from '../../core/chat/official-api-config-contract';
import type { ChatLoopProvider, InterruptedChatLoop } from '../../core/chat/active-loop';
import type { ModelTurn, SubmitPromptInput } from '../../core/deepseek/automation-client-port';
import type { DeepSeekUploadedFile } from '../../core/deepseek/contracts';
import type {
  OfficialDeepSeekCallbacks,
  OfficialDeepSeekMessage,
  OfficialDeepSeekTurn,
  SubmitOfficialDeepSeekInput,
} from '../../core/deepseek/official-api';
import type {
  LocalBackendPendingApproval,
  LocalBackendToolResultEvent,
  streamLocalBackendChat,
} from '../../core/local-backend/client';
import type { LocalBackendClientConfig } from '../../core/local-backend/config';
import type { ChatApproveToolsPayload } from '../../core/messaging/local-backend-runtime-contracts';
import { extractToolCalls } from '../../core/interceptor/tool-parser';
import {
  materializeDeepSeekImageUpload,
  type EncodedDeepSeekImageUploadRequest,
} from '../../core/messaging/deepseek-runtime-request-codec';
import type { RuntimeToolCallOptions } from '../../core/tool/runtime';
import type { ToolCall, ToolDescriptor, ToolResult } from '../../core/tool/types';
import type { ToolExecutionRecord } from '../../core/types';

const MAX_CHAT_TOOL_STEPS = 20;

export type ChatToolStreamEvent =
  | {
      kind: 'tool_call';
      callId: string;
      name: string;
      provider: string;
      arguments: Record<string, unknown>;
      risk: string;
    }
  | ({ kind: 'tool_approval_required' } & LocalBackendPendingApproval)
  | ({ kind: 'tool_result' } & LocalBackendToolResultEvent);

export interface ChatStreamChunk {
  text: string;
  done: boolean;
  error?: string;
  reasoningText?: string;
  phase?: 'reasoning' | 'answer';
  toolEvent?: ChatToolStreamEvent;
}

export interface ChatPromptBuildRequest {
  prompt: string;
  isFirstMessage: boolean;
  messageCount: number;
}

export interface ChatPromptBuildResult {
  augmented: string;
  enabledDescriptors: ToolDescriptor[];
}

export interface ChatLocalBackendDependencies {
  getConfig(): Promise<LocalBackendClientConfig>;
  buildSystemInstruction(request: ChatPromptBuildRequest): Promise<string>;
  streamChat: typeof streamLocalBackendChat;
}

export interface ChatRuntimeServiceDependencies {
  getChatEnabled(): Promise<boolean>;
  getDeepSeekApiKey(): Promise<string | null>;
  getOfficialApiChatConfig(): Promise<OfficialApiChatConfig>;
  loadClientHeaders(preferredTabId?: number): Promise<Record<string, string> | null>;
  getModelType(): Promise<string | null>;
  buildPrompt(request: ChatPromptBuildRequest): Promise<ChatPromptBuildResult>;
  executeToolCall(call: ToolCall, options: RuntimeToolCallOptions): Promise<ToolResult>;
  createChatSession(headers: Record<string, string>, signal: AbortSignal): Promise<string>;
  createPowHeaders(
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Record<string, string>>;
  createUploadPowHeaders(
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Record<string, string>>;
  submitWebPrompt(
    input: SubmitPromptInput,
    callbacks: {
      onTextChunk?(text: string, fullText: string): void;
      onReasoningChunk?(reasoning: string, fullReasoning: string): void;
    },
    signal: AbortSignal,
  ): Promise<ModelTurn>;
  submitOfficialPrompt(
    input: SubmitOfficialDeepSeekInput,
    callbacks: OfficialDeepSeekCallbacks,
    signal: AbortSignal,
  ): Promise<OfficialDeepSeekTurn>;
  uploadFile(
    input: {
      file: Blob;
      filename: string;
      modelType: string | null;
      clientHeaders: Record<string, string>;
      powHeaders: Record<string, string>;
    },
    signal: AbortSignal,
  ): Promise<DeepSeekUploadedFile>;
  localBackend?: ChatLocalBackendDependencies;
  markChatLoopStarted(provider: ChatLoopProvider): Promise<void>;
  markChatLoopFinished(): Promise<void>;
  reconcileInterruptedChatLoop(): Promise<InterruptedChatLoop | null>;
  broadcastChunk(chunk: ChatStreamChunk, excludeTabId?: number): void;
  continueWithToolResults(toolResults: string): string;
  maxToolStepsMessage(): string;
  missingAuthMessage(): string;
  interruptedMessage(): string;
  translate?: (key: LocaleMessageKey, params?: MessageParams) => string;
  reportError(code: string, error: unknown): void;
}

export interface ChatSubmitRequest {
  text: string;
  config?: OfficialApiChatConfig;
  refFileIds: string[];
}

export interface ChatRuntimeService {
  submitPrompt(
    request: ChatSubmitRequest,
    excludeTabId?: number,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  approvePendingTools(
    payload: ChatApproveToolsPayload,
    excludeTabId?: number,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  abortActiveTurn(): Promise<void>;
  uploadImage(
    request: EncodedDeepSeekImageUploadRequest,
    excludeTabId?: number,
  ): Promise<{ ok: true; file: DeepSeekUploadedFile } | { ok: false; error: string }>;
  resetSession(): Promise<void>;
  reconcileInterruptedOnWake(): Promise<void>;
}

interface ActiveChatTurn {
  generation: number;
  capabilityScopeId: string;
  controller: AbortController;
  settled: Promise<void>;
  terminal?: { chunk: ChatStreamChunk; excludeTabId?: number };
}

interface PendingChatAdmission {
  generation: number;
}

interface ActiveChatUpload {
  controller: AbortController;
  settled: Promise<void>;
}

interface PausedLocalBackendApprovalState {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  systemInstruction: string;
  pendingApprovals: LocalBackendPendingApproval[];
}

export function createChatRuntimeService(
  dependencies: ChatRuntimeServiceDependencies,
): ChatRuntimeService {
  const t = (key: LocaleMessageKey, params?: MessageParams): string =>
    dependencies.translate
      ? dependencies.translate(key, params)
      : translateBackground('en', key, params);
  const assertSignalActive = (signal: AbortSignal): void => {
    if (!signal.aborted) return;
    if (signal.reason instanceof Error) throw signal.reason;
    throw new DOMException(t('background.chat.operationCancelled'), 'AbortError');
  };
  let chatSessionId: string | null = null;
  let chatParentMessageId: number | null = null;
  let officialApiChatMessages: OfficialDeepSeekMessage[] = [];
  let localBackendMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let pausedApprovalState: PausedLocalBackendApprovalState | null = null;
  let activeTurn: ActiveChatTurn | null = null;
  let pendingAdmission: PendingChatAdmission | null = null;
  let generation = 0;
  let resetOperation: Promise<void> | null = null;
  let wakeReconcileOperation: Promise<void> | null = null;
  let wakeReconciled = false;
  const activeUploads = new Set<ActiveChatUpload>();

  const assertTurnActive = (turn: ActiveChatTurn): void => {
    if (activeTurn === turn && turn.generation === generation && !turn.controller.signal.aborted)
      return;
    if (turn.controller.signal.reason instanceof Error) throw turn.controller.signal.reason;
    throw new DOMException('Chat turn was cancelled.', 'AbortError');
  };

  const emitChunk = (turn: ActiveChatTurn, chunk: ChatStreamChunk, excludeTabId?: number): void => {
    if (activeTurn !== turn || turn.generation !== generation || turn.controller.signal.aborted)
      return;
    if (chunk.done) {
      turn.terminal ??= { chunk, excludeTabId };
      return;
    }
    dependencies.broadcastChunk(chunk, excludeTabId);
  };

  const buildPrompt = (prompt: string): Promise<ChatPromptBuildResult> =>
    dependencies.buildPrompt({
      prompt,
      isFirstMessage: chatSessionId === null && officialApiChatMessages.length === 0,
      messageCount: officialApiChatMessages.length + 1,
    });

  const executeChatTool = async (
    turn: ActiveChatTurn,
    call: ToolCall,
  ): Promise<ToolExecutionRecord> => {
    assertTurnActive(turn);
    const result = await dependencies.executeToolCall(call, {
      signal: turn.controller.signal,
      assertActive: () => assertTurnActive(turn),
      trustedCapabilityScopeId: turn.capabilityScopeId,
    });
    assertTurnActive(turn);
    if (!result.ok && result.error?.details?.externalOutcome === 'ambiguous') {
      throw new Error(result.error.message || result.detail || result.summary);
    }
    return {
      name: result.name ?? call.name,
      provider: result.provider ?? call.provider,
      descriptorId: result.descriptorId ?? call.descriptorId,
      result: {
        ok: result.ok,
        name: result.name,
        provider: result.provider,
        descriptorId: result.descriptorId,
        summary: result.summary,
        detail: result.detail,
        output: result.output,
        truncated: result.truncated,
        error: result.error,
      },
    };
  };

  const runWebToolLoop = async (
    turn: ActiveChatTurn,
    input: Omit<SubmitPromptInput, 'powHeaders'>,
    toolDescriptors: ToolDescriptor[],
    excludeTabId?: number,
  ): Promise<void> => {
    let currentInput = input;

    for (let step = 0; step < MAX_CHAT_TOOL_STEPS; step++) {
      assertTurnActive(turn);
      let accumulated = '';
      const powHeaders = await dependencies.createPowHeaders(
        currentInput.clientHeaders,
        turn.controller.signal,
      );
      assertTurnActive(turn);
      const result = await dependencies.submitWebPrompt(
        {
          ...currentInput,
          powHeaders,
        },
        {
          onTextChunk(newText, fullText) {
            accumulated = fullText;
            emitChunk(turn, { text: newText, done: false, phase: 'answer' }, excludeTabId);
          },
          // The web stream routes THINK-fragment deltas through the reasoning
          // channel (they are excluded from the text channel since the
          // stream-codec split); forward them like the official-API loop so the
          // sidepanel keeps showing the thinking process.
          onReasoningChunk(newText) {
            emitChunk(
              turn,
              {
                text: '',
                reasoningText: newText,
                done: false,
                phase: 'reasoning',
              },
              excludeTabId,
            );
          },
        },
        turn.controller.signal,
      );
      assertTurnActive(turn);

      chatParentMessageId = result.responseMessageId;
      const fullText = accumulated || result.assistantText;
      if (!fullText) {
        emitChunk(turn, { text: '', done: true }, excludeTabId);
        return;
      }

      const toolCalls = extractToolCalls(fullText, { descriptors: toolDescriptors });
      if (toolCalls.length === 0) {
        emitChunk(turn, { text: fullText, done: true }, excludeTabId);
        return;
      }

      const executions: ToolExecutionRecord[] = [];
      for (const call of toolCalls) executions.push(await executeChatTool(turn, call));
      const continuationPrompt = dependencies.continueWithToolResults(
        serializeToolExecutions(executions),
      );
      currentInput = {
        ...currentInput,
        prompt: continuationPrompt,
        parentMessageId: chatParentMessageId,
      };
    }

    emitChunk(turn, { text: dependencies.maxToolStepsMessage(), done: true }, excludeTabId);
  };

  const runWebPrompt = async (
    turn: ActiveChatTurn,
    request: ChatSubmitRequest,
    excludeTabId?: number,
  ): Promise<void> => {
    const headers = await dependencies.loadClientHeaders(excludeTabId);
    assertTurnActive(turn);
    if (!headers) {
      emitChunk(
        turn,
        { text: '', done: true, error: dependencies.missingAuthMessage() },
        excludeTabId,
      );
      return;
    }

    if (!chatSessionId) {
      const nextSessionId = await dependencies.createChatSession(headers, turn.controller.signal);
      assertTurnActive(turn);
      chatSessionId = nextSessionId;
      chatParentMessageId = null;
    }

    const promptContext = await buildPrompt(request.text);
    assertTurnActive(turn);
    const storedModelType = await dependencies.getModelType();
    assertTurnActive(turn);
    const modelType = request.refFileIds.length > 0 ? 'vision' : storedModelType;

    await runWebToolLoop(
      turn,
      {
        chatSessionId,
        parentMessageId: chatParentMessageId,
        modelType,
        prompt: promptContext.augmented,
        refFileIds: request.refFileIds,
        thinkingEnabled: false,
        searchEnabled: false,
        clientHeaders: headers,
      },
      promptContext.enabledDescriptors,
      excludeTabId,
    );
  };

  const runOfficialToolLoop = async (
    turn: ActiveChatTurn,
    input: SubmitOfficialDeepSeekInput,
    toolDescriptors: ToolDescriptor[],
    excludeTabId?: number,
  ): Promise<OfficialDeepSeekMessage[]> => {
    let currentMessages = [...input.messages];

    for (let step = 0; step < MAX_CHAT_TOOL_STEPS; step++) {
      assertTurnActive(turn);
      let accumulated = '';
      let reasoningAccumulated = '';
      const result = await dependencies.submitOfficialPrompt(
        {
          ...input,
          messages: currentMessages,
        },
        {
          onTextChunk(newText, fullText) {
            accumulated = fullText;
            emitChunk(turn, { text: newText, done: false, phase: 'answer' }, excludeTabId);
          },
          onReasoningChunk(newText, fullText) {
            reasoningAccumulated = fullText;
            emitChunk(
              turn,
              {
                text: '',
                reasoningText: newText,
                done: false,
                phase: 'reasoning',
              },
              excludeTabId,
            );
          },
        },
        turn.controller.signal,
      );
      assertTurnActive(turn);

      const fullText = accumulated || result.assistantText;
      if (!fullText) {
        emitChunk(turn, { text: '', done: true }, excludeTabId);
        return currentMessages;
      }

      currentMessages = [
        ...currentMessages,
        {
          role: 'assistant',
          content: fullText,
          reasoningContent: reasoningAccumulated || result.reasoningText || undefined,
        },
      ];
      const toolCalls = extractToolCalls(fullText, { descriptors: toolDescriptors });
      if (toolCalls.length === 0) {
        emitChunk(turn, { text: '', done: true }, excludeTabId);
        return currentMessages;
      }

      const executions: ToolExecutionRecord[] = [];
      for (const call of toolCalls) executions.push(await executeChatTool(turn, call));
      currentMessages = [
        ...currentMessages,
        {
          role: 'user',
          content: dependencies.continueWithToolResults(serializeToolExecutions(executions)),
        },
      ];
    }

    emitChunk(turn, { text: dependencies.maxToolStepsMessage(), done: true }, excludeTabId);
    return currentMessages;
  };

  const runOfficialPrompt = async (
    turn: ActiveChatTurn,
    request: ChatSubmitRequest,
    apiKey: string,
    excludeTabId?: number,
  ): Promise<void> => {
    const promptContext = await buildPrompt(request.text);
    assertTurnActive(turn);
    const config = request.config ?? (await dependencies.getOfficialApiChatConfig());
    assertTurnActive(turn);
    const messages = await runOfficialToolLoop(
      turn,
      {
        apiKey,
        config,
        messages: [...officialApiChatMessages, { role: 'user', content: promptContext.augmented }],
      },
      promptContext.enabledDescriptors,
      excludeTabId,
    );
    assertTurnActive(turn);
    officialApiChatMessages = messages;
  };

  const runLocalBackendStream = async (
    turn: ActiveChatTurn,
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    systemInstruction: string,
    approvedCalls:
      | Array<{ callId: string; name: string; arguments: Record<string, unknown> }>
      | undefined,
    excludeTabId?: number,
  ): Promise<void> => {
    const backend = dependencies.localBackend;
    if (!backend) {
      throw new Error(t('background.localBackend.notConfigured'));
    }
    const config = await backend.getConfig();
    assertTurnActive(turn);
    const requestId = crypto.randomUUID();
    const result = await backend.streamChat(
      config,
      {
        requestId,
        messages,
        systemInstruction: systemInstruction || undefined,
        model: config.model,
        thinkingLevel: config.thinkingLevel,
        enableLocalTools: config.enableLocalTools,
        approvedCalls,
      },
      {
        onTextChunk(delta) {
          emitChunk(turn, { text: delta, done: false, phase: 'answer' }, excludeTabId);
        },
        onReasoningChunk(delta) {
          emitChunk(
            turn,
            { text: '', reasoningText: delta, done: false, phase: 'reasoning' },
            excludeTabId,
          );
        },
        onToolCall(call) {
          emitChunk(
            turn,
            {
              text: '',
              done: false,
              toolEvent: { kind: 'tool_call', ...call },
            },
            excludeTabId,
          );
        },
        onToolApprovalRequired(approval) {
          emitChunk(
            turn,
            {
              text: '',
              done: false,
              toolEvent: { kind: 'tool_approval_required', ...approval },
            },
            excludeTabId,
          );
        },
        onToolResult(toolResult) {
          emitChunk(
            turn,
            {
              text: '',
              done: false,
              toolEvent: { kind: 'tool_result', ...toolResult },
            },
            excludeTabId,
          );
        },
      },
      turn.controller.signal,
    );
    assertTurnActive(turn);

    if (result.pendingApprovals.length > 0) {
      pausedApprovalState = {
        messages,
        systemInstruction,
        pendingApprovals: result.pendingApprovals,
      };
      emitChunk(turn, { text: '', done: true }, excludeTabId);
      return;
    }

    pausedApprovalState = null;
    localBackendMessages = [
      ...messages,
      ...(result.fullText ? [{ role: 'assistant' as const, content: result.fullText }] : []),
    ];
    emitChunk(turn, { text: '', done: true }, excludeTabId);
  };

  const runLocalBackendPrompt = async (
    turn: ActiveChatTurn,
    request: ChatSubmitRequest,
    excludeTabId?: number,
  ): Promise<void> => {
    const backend = dependencies.localBackend!;
    const systemInstruction = await backend.buildSystemInstruction({
      prompt: request.text,
      isFirstMessage: localBackendMessages.length === 0,
      messageCount: localBackendMessages.length + 1,
    });
    assertTurnActive(turn);
    pausedApprovalState = null;
    const nextMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [
      ...localBackendMessages,
      { role: 'user', content: request.text },
    ];
    await runLocalBackendStream(turn, nextMessages, systemInstruction, undefined, excludeTabId);
  };

  const runChatTurn = async (
    turn: ActiveChatTurn,
    request: ChatSubmitRequest,
    excludeTabId?: number,
  ): Promise<void> => {
    let markerStarted = false;
    try {
      if (dependencies.localBackend) {
        await dependencies.markChatLoopStarted('local-backend');
        markerStarted = true;
        assertTurnActive(turn);
        await runLocalBackendPrompt(turn, request, excludeTabId);
      } else {
        const apiKey = await dependencies.getDeepSeekApiKey();
        assertTurnActive(turn);
        const provider: ChatLoopProvider = apiKey ? 'official-api' : 'web';
        await dependencies.markChatLoopStarted(provider);
        markerStarted = true;
        assertTurnActive(turn);

        if (apiKey) {
          await runOfficialPrompt(turn, request, apiKey, excludeTabId);
        } else {
          await runWebPrompt(turn, request, excludeTabId);
        }
      }
    } catch (error) {
      if (!isExpectedCancellation(turn, activeTurn, generation)) {
        const message = localizeLocalBackendError(error, t);
        emitChunk(turn, { text: '', done: true, error: message }, excludeTabId);
        if (message.includes('auth') || message.includes('token') || message.includes('401')) {
          chatSessionId = null;
        }
      }
    } finally {
      if (markerStarted) {
        try {
          await dependencies.markChatLoopFinished();
        } catch (error) {
          dependencies.reportError('chat_loop_finish_failed', error);
        }
      }
      const terminal = turn.terminal;
      const shouldPublishTerminal = Boolean(
        terminal &&
          activeTurn === turn &&
          turn.generation === generation &&
          !turn.controller.signal.aborted,
      );
      if (activeTurn === turn) activeTurn = null;
      if (shouldPublishTerminal && terminal) {
        dependencies.broadcastChunk(terminal.chunk, terminal.excludeTabId);
      }
    }
  };

  const runApprovalResumeTurn = async (
    turn: ActiveChatTurn,
    paused: PausedLocalBackendApprovalState,
    approvedCalls: Array<{ callId: string; name: string; arguments: Record<string, unknown> }>,
    excludeTabId?: number,
  ): Promise<void> => {
    let markerStarted = false;
    try {
      await dependencies.markChatLoopStarted('local-backend');
      markerStarted = true;
      assertTurnActive(turn);
      await runLocalBackendStream(
        turn,
        paused.messages,
        paused.systemInstruction,
        approvedCalls,
        excludeTabId,
      );
    } catch (error) {
      if (!isExpectedCancellation(turn, activeTurn, generation)) {
        const message = localizeLocalBackendError(error, t);
        emitChunk(turn, { text: '', done: true, error: message }, excludeTabId);
      }
    } finally {
      if (markerStarted) {
        try {
          await dependencies.markChatLoopFinished();
        } catch (error) {
          dependencies.reportError('chat_loop_finish_failed', error);
        }
      }
      const terminal = turn.terminal;
      const shouldPublishTerminal = Boolean(
        terminal &&
          activeTurn === turn &&
          turn.generation === generation &&
          !turn.controller.signal.aborted,
      );
      if (activeTurn === turn) activeTurn = null;
      if (shouldPublishTerminal && terminal) {
        dependencies.broadcastChunk(terminal.chunk, terminal.excludeTabId);
      }
    }
  };

  const submitPrompt: ChatRuntimeService['submitPrompt'] = async (request, excludeTabId) => {
    await ensureWakeReconciled();
    if (activeTurn || pendingAdmission || resetOperation) {
      return { ok: false, error: 'chat_already_running' };
    }

    const admission: PendingChatAdmission = { generation };
    pendingAdmission = admission;
    let enabled: boolean;
    try {
      enabled = await dependencies.getChatEnabled();
    } catch (error) {
      if (pendingAdmission !== admission || admission.generation !== generation) {
        return { ok: false, error: 'chat_already_running' };
      }
      pendingAdmission = null;
      throw error;
    }
    if (pendingAdmission !== admission || admission.generation !== generation || resetOperation) {
      return { ok: false, error: 'chat_already_running' };
    }
    if (!enabled) {
      pendingAdmission = null;
      return { ok: false, error: 'chat_disabled' };
    }
    if (!request.text.trim()) {
      pendingAdmission = null;
      return { ok: false, error: 'empty_prompt' };
    }

    const turn: ActiveChatTurn = {
      generation,
      capabilityScopeId: crypto.randomUUID(),
      controller: new AbortController(),
      settled: Promise.resolve(),
    };
    activeTurn = turn;
    pendingAdmission = null;
    turn.settled = runChatTurn(turn, request, excludeTabId);
    return { ok: true };
  };

  const approvePendingTools: ChatRuntimeService['approvePendingTools'] = async (
    payload,
    excludeTabId,
  ) => {
    await ensureWakeReconciled();
    if (activeTurn || pendingAdmission || resetOperation) {
      return { ok: false, error: 'chat_already_running' };
    }
    const paused = pausedApprovalState;
    if (!paused) {
      return { ok: false, error: t('background.localBackend.noPendingToolApprovals') };
    }
    pausedApprovalState = null;

    if (payload.approvedCalls.length === 0) {
      dependencies.broadcastChunk(
        {
          text: t('background.localBackend.toolExecutionCancelled'),
          done: false,
          phase: 'answer',
        },
        excludeTabId,
      );
      dependencies.broadcastChunk({ text: '', done: true }, excludeTabId);
      return { ok: true };
    }

    const turn: ActiveChatTurn = {
      generation,
      capabilityScopeId: crypto.randomUUID(),
      controller: new AbortController(),
      settled: Promise.resolve(),
    };
    activeTurn = turn;
    turn.settled = runApprovalResumeTurn(turn, paused, payload.approvedCalls, excludeTabId);
    return { ok: true };
  };

  const abortActiveTurn: ChatRuntimeService['abortActiveTurn'] = async () => {
    const turn = activeTurn;
    if (!turn) return;
    turn.controller.abort(new DOMException(t('background.chat.turnAborted'), 'AbortError'));
    await turn.settled.catch(() => {});
    dependencies.broadcastChunk({ text: '', done: true });
  };

  const runImageUpload = async (
    request: EncodedDeepSeekImageUploadRequest,
    controller: AbortController,
    excludeTabId?: number,
  ): Promise<{ ok: true; file: DeepSeekUploadedFile } | { ok: false; error: string }> => {
    const enabled = await dependencies.getChatEnabled();
    assertSignalActive(controller.signal);
    if (!enabled) return { ok: false, error: 'chat_disabled' };
    const materialized = materializeDeepSeekImageUpload(request);
    assertSignalActive(controller.signal);
    const headers = await dependencies.loadClientHeaders(excludeTabId);
    assertSignalActive(controller.signal);
    if (!headers) return { ok: false, error: dependencies.missingAuthMessage() };
    const powHeaders = await dependencies.createUploadPowHeaders(headers, controller.signal);
    assertSignalActive(controller.signal);
    const file = await dependencies.uploadFile(
      {
        file: materialized.file,
        filename: materialized.name,
        modelType: 'vision',
        clientHeaders: headers,
        powHeaders,
      },
      controller.signal,
    );
    assertSignalActive(controller.signal);
    return { ok: true, file };
  };

  const uploadImage: ChatRuntimeService['uploadImage'] = async (request, excludeTabId) => {
    await ensureWakeReconciled();
    if (resetOperation) return { ok: false, error: 'chat_already_running' };

    const entry: ActiveChatUpload = {
      controller: new AbortController(),
      settled: Promise.resolve(),
    };
    activeUploads.add(entry);
    const operation = runImageUpload(request, entry.controller, excludeTabId);
    entry.settled = operation.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await operation;
    } finally {
      activeUploads.delete(entry);
    }
  };

  const performSessionReset = async (): Promise<void> => {
    generation += 1;
    pendingAdmission = null;
    pausedApprovalState = null;
    const turn = activeTurn;
    const uploads = [...activeUploads];
    turn?.controller.abort(new DOMException(t('background.chat.sessionReset'), 'AbortError'));
    for (const upload of uploads) {
      upload.controller.abort(new DOMException(t('background.chat.sessionReset'), 'AbortError'));
    }
    await Promise.all([
      turn?.settled ?? Promise.resolve(),
      ...uploads.map((upload) => upload.settled),
    ]);
    chatSessionId = null;
    chatParentMessageId = null;
    officialApiChatMessages = [];
    localBackendMessages = [];
  };

  const beginSessionReset = (): Promise<void> => {
    if (resetOperation) return resetOperation;
    resetOperation = performSessionReset().finally(() => {
      resetOperation = null;
    });
    return resetOperation;
  };

  const resetSession = async (): Promise<void> => {
    const generationBeforeRecovery = generation;
    await ensureWakeReconciled();
    if (generation !== generationBeforeRecovery) return;
    await beginSessionReset();
  };

  const reconcileInterruptedOnWake = (): Promise<void> => {
    if (wakeReconciled) return Promise.resolve();
    if (wakeReconcileOperation) return wakeReconcileOperation;

    const operation = (async () => {
      const interrupted = await dependencies.reconcileInterruptedChatLoop();
      if (interrupted) {
        await beginSessionReset();
        dependencies.broadcastChunk({
          text: '',
          done: true,
          error: dependencies.interruptedMessage(),
        });
      }
      wakeReconciled = true;
    })();
    wakeReconcileOperation = operation.finally(() => {
      wakeReconcileOperation = null;
    });
    return wakeReconcileOperation;
  };

  async function ensureWakeReconciled(): Promise<void> {
    if (wakeReconciled) return;
    await reconcileInterruptedOnWake();
  }

  return Object.freeze({
    submitPrompt,
    approvePendingTools,
    abortActiveTurn,
    uploadImage,
    resetSession,
    reconcileInterruptedOnWake,
  });
}

function serializeToolExecutions(executions: readonly ToolExecutionRecord[]): string {
  return executions
    .map(
      (execution) =>
        `<${execution.name}_result>\n${JSON.stringify(execution.result)}\n</${execution.name}_result>`,
    )
    .join('\n');
}

function isExpectedCancellation(
  turn: ActiveChatTurn,
  activeTurn: ActiveChatTurn | null,
  generation: number,
): boolean {
  return turn.controller.signal.aborted || activeTurn !== turn || turn.generation !== generation;
}
