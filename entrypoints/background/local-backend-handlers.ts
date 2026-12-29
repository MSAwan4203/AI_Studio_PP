import {
  translate as translateBackground,
  type LocaleMessageKey,
  type MessageParams,
} from '../../core/i18n/background';
import {
  addLocalBackendMcpServer,
  executeLocalBackendTool,
  fetchLocalBackendStatus,
  refreshLocalBackendMcpServer,
  removeLocalBackendMcpServer,
  type LocalBackendToolResultEvent,
} from '../../core/local-backend/client';
import {
  localizeLocalBackendError,
  localizeLocalBackendStatus,
} from '../../core/local-backend/error-i18n';
import {
  getLocalBackendConfig,
  saveLocalBackendConfig,
  type LocalBackendClientConfig,
} from '../../core/local-backend/config';
import type {
  ChatApproveToolsPayload,
  LocalBackendExecuteToolPayload,
} from '../../core/messaging/local-backend-runtime-contracts';
import {
  definePayloadlessRuntimeCommandHandler,
  defineRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import type { ToolCall, ToolResult } from '../../core/tool/types';

export interface LocalBackendRuntimeHandlerDependencies {
  composeAiStudioContext(): Promise<string>;
  executeExtensionToolCall(call: ToolCall): Promise<ToolResult>;
  refreshToolDescriptors(): Promise<unknown>;
  broadcastStateUpdate?(excludeTabId?: number): Promise<void>;
  broadcastToolDescriptorsUpdate(excludeTabId?: number): Promise<void>;
  broadcastLocalBackendStatusUpdate(excludeTabId?: number): Promise<void>;
  broadcastChatAuthStatus(preferredTabId?: number): Promise<void>;
  approvePendingChatTools(
    payload: ChatApproveToolsPayload,
    excludeTabId?: number,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  abortActiveChatTurn(): Promise<void>;
  translate?: (key: LocaleMessageKey, params?: MessageParams) => string;
}

function asPlainRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function createLocalBackendRuntimeHandlers(
  dependencies: LocalBackendRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  const t = (key: LocaleMessageKey, params?: MessageParams): string =>
    dependencies.translate
      ? dependencies.translate(key, params)
      : translateBackground('en', key, params);
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('GET_LOCAL_BACKEND_CONFIG', () =>
      getLocalBackendConfig(),
    ),

    defineRuntimeCommandHandler({
      type: 'SAVE_LOCAL_BACKEND_CONFIG',
      decode: (message) => asPlainRecord(message.payload) as Partial<LocalBackendClientConfig>,
      async handle(patch, context) {
        const saved = await saveLocalBackendConfig(patch);
        await dependencies.refreshToolDescriptors().catch(() => {});
        await Promise.all([
          dependencies.broadcastToolDescriptorsUpdate(context.tabId).catch(() => {}),
          dependencies.broadcastLocalBackendStatusUpdate(context.tabId).catch(() => {}),
          dependencies.broadcastChatAuthStatus(context.tabId).catch(() => {}),
        ]);
        return saved;
      },
    }),

    definePayloadlessRuntimeCommandHandler('GET_LOCAL_BACKEND_STATUS', async () => {
      const config = await getLocalBackendConfig();
      return localizeLocalBackendStatus(await fetchLocalBackendStatus(config), t);
    }),

    defineRuntimeCommandHandler({
      type: 'LOCAL_BACKEND_EXECUTE_TOOL',
      decode: (message): LocalBackendExecuteToolPayload => {
        const payload = asPlainRecord(message.payload);
        const name = typeof payload.name === 'string' ? payload.name.trim() : '';
        const args = asPlainRecord(payload.arguments);
        return {
          name,
          arguments: args,
          approved: payload.approved === true,
        };
      },
      async handle(payload) {
        if (!payload.name) {
          return { ok: false as const, error: t('background.localBackend.toolNameRequired') };
        }
        try {
          const isLocalBackendTool =
            payload.name.startsWith('local_') || payload.name.startsWith('mcp_');
          if (isLocalBackendTool) {
            const config = await getLocalBackendConfig();
            const result = await executeLocalBackendTool(config, {
              name: payload.name,
              arguments: payload.arguments,
              approved: payload.approved === true,
            });
            return { ok: true as const, result };
          }

          const startedAt = Date.now();
          const extResult = await dependencies.executeExtensionToolCall({
            name: payload.name,
            payload: payload.arguments,
            raw: '',
            source: { trigger: 'manual_chat' },
          });
          if (
            extResult.ok &&
            (payload.name.startsWith('memory_') || payload.name === 'skill_draft_create')
          ) {
            await dependencies.broadcastStateUpdate?.().catch(() => {});
          }
          const mapped: LocalBackendToolResultEvent = {
            callId: crypto.randomUUID(),
            ok: extResult.ok,
            name: extResult.name ?? payload.name,
            provider: 'local-shell',
            summary: extResult.summary,
            detail: extResult.detail ?? '',
            output: extResult.output,
            truncated: extResult.truncated,
            durationMs: extResult.durationMs ?? Date.now() - startedAt,
          };
          return { ok: true as const, result: mapped };
        } catch (error) {
          return {
            ok: false as const,
            error: localizeLocalBackendError(error, t),
          };
        }
      },
    }),

    defineRuntimeCommandHandler({
      type: 'LOCAL_BACKEND_MCP_ADD',
      decode: (message) => asPlainRecord(message.payload),
      async handle(payload, context) {
        try {
          const config = await getLocalBackendConfig();
          const server = await addLocalBackendMcpServer(config, payload);
          await dependencies.refreshToolDescriptors().catch(() => {});
          await Promise.all([
            dependencies.broadcastToolDescriptorsUpdate(context.tabId).catch(() => {}),
            dependencies.broadcastLocalBackendStatusUpdate(context.tabId).catch(() => {}),
          ]);
          return { ok: true as const, server };
        } catch (error) {
          return {
            ok: false as const,
            error: localizeLocalBackendError(error, t),
          };
        }
      },
    }),

    defineRuntimeCommandHandler({
      type: 'LOCAL_BACKEND_MCP_REMOVE',
      decode: (message) => {
        const payload = asPlainRecord(message.payload);
        return { id: typeof payload.id === 'string' ? payload.id.trim() : '' };
      },
      async handle(payload, context) {
        if (!payload.id)
          return { ok: false as const, error: t('background.localBackend.serverIdRequired') };
        try {
          const config = await getLocalBackendConfig();
          await removeLocalBackendMcpServer(config, payload.id);
          await dependencies.refreshToolDescriptors().catch(() => {});
          await Promise.all([
            dependencies.broadcastToolDescriptorsUpdate(context.tabId).catch(() => {}),
            dependencies.broadcastLocalBackendStatusUpdate(context.tabId).catch(() => {}),
          ]);
          return { ok: true as const };
        } catch (error) {
          return {
            ok: false as const,
            error: localizeLocalBackendError(error, t),
          };
        }
      },
    }),

    defineRuntimeCommandHandler({
      type: 'LOCAL_BACKEND_MCP_REFRESH',
      decode: (message) => {
        const payload = asPlainRecord(message.payload);
        return { id: typeof payload.id === 'string' ? payload.id.trim() : '' };
      },
      async handle(payload, context) {
        if (!payload.id)
          return { ok: false as const, error: t('background.localBackend.serverIdRequired') };
        try {
          const config = await getLocalBackendConfig();
          const server = await refreshLocalBackendMcpServer(config, payload.id);
          await dependencies.refreshToolDescriptors().catch(() => {});
          await Promise.all([
            dependencies.broadcastToolDescriptorsUpdate(context.tabId).catch(() => {}),
            dependencies.broadcastLocalBackendStatusUpdate(context.tabId).catch(() => {}),
          ]);
          return { ok: true as const, server };
        } catch (error) {
          return {
            ok: false as const,
            error: localizeLocalBackendError(error, t),
          };
        }
      },
    }),

    definePayloadlessRuntimeCommandHandler('COMPOSE_AISTUDIO_CONTEXT', async () => {
      try {
        const context = await dependencies.composeAiStudioContext();
        return { ok: true as const, context };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),

    defineRuntimeCommandHandler({
      type: 'CHAT_APPROVE_TOOLS',
      decode: (message): ChatApproveToolsPayload => {
        const payload = asPlainRecord(message.payload);
        const approvedCalls = Array.isArray(payload.approvedCalls)
          ? payload.approvedCalls
              .filter((item): item is Record<string, unknown> =>
                Boolean(item && typeof item === 'object'),
              )
              .map((item) => ({
                callId: String(item.callId ?? ''),
                name: String(item.name ?? ''),
                arguments: asPlainRecord(item.arguments),
              }))
              .filter((item) => item.callId.length > 0 && item.name.length > 0)
          : [];
        const deniedCallIds = Array.isArray(payload.deniedCallIds)
          ? payload.deniedCallIds.filter((id): id is string => typeof id === 'string')
          : undefined;
        return { approvedCalls, deniedCallIds };
      },
      handle(payload, context) {
        return dependencies.approvePendingChatTools(payload, context.tabId);
      },
    }),

    definePayloadlessRuntimeCommandHandler('CHAT_ABORT_TURN', async () => {
      await dependencies.abortActiveChatTurn();
      return { ok: true as const };
    }),
  ]);
}
