import { diagnosticLogBuffer } from '../../core/diagnostics/log-buffer';
import { formatDiagnosticError } from '../../core/diagnostics/redact';
import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import type { OfficialApiChatConfig } from '../../core/chat/official-api-config-contract';
import type { ChatRuntimeService } from './chat-runtime-service';
import { defineDeepSeekPayloadRuntimeCommandHandler } from './runtime-handler';

export interface ChatRuntimeHandlerDependencies {
  service: ChatRuntimeService;
  getOfficialApiChatConfig(): Promise<OfficialApiChatConfig>;
  saveOfficialApiChatConfig(config: OfficialApiChatConfig): Promise<OfficialApiChatConfig>;
}

export function createChatRuntimeHandlers(
  dependencies: ChatRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    defineDeepSeekPayloadRuntimeCommandHandler('CHAT_SUBMIT_PROMPT', async (payload, context) => {
      try {
        const result = await dependencies.service.submitPrompt(payload, context.tabId);
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
          diagnosticLogBuffer.record({
            level: 'warn',
            context: 'background',
            source: 'chat',
            message: 'CHAT_SUBMIT_PROMPT returned failure',
            details:
              'error' in result && typeof result.error === 'string' ? result.error : undefined,
          });
        }
        return result;
      } catch (error) {
        diagnosticLogBuffer.record({
          level: 'error',
          context: 'background',
          source: 'chat',
          message: 'CHAT_SUBMIT_PROMPT threw',
          details: formatDiagnosticError(error),
        });
        throw error;
      }
    }),
    defineDeepSeekPayloadRuntimeCommandHandler(
      'UPLOAD_DEEPSEEK_IMAGE',
      async (payload, context) => {
        try {
          const result = await dependencies.service.uploadImage(payload, context.tabId);
          if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
            diagnosticLogBuffer.record({
              level: 'warn',
              context: 'background',
              source: 'chat',
              message: 'UPLOAD_DEEPSEEK_IMAGE returned failure',
              details:
                'error' in result && typeof result.error === 'string' ? result.error : undefined,
            });
          }
          return result;
        } catch (error) {
          diagnosticLogBuffer.record({
            level: 'error',
            context: 'background',
            source: 'chat',
            message: 'UPLOAD_DEEPSEEK_IMAGE threw',
            details: formatDiagnosticError(error),
          });
          throw error;
        }
      },
    ),
    definePayloadlessRuntimeCommandHandler('CHAT_NEW_SESSION', async () => {
      await dependencies.service.resetSession();
      diagnosticLogBuffer.record({
        level: 'info',
        context: 'background',
        source: 'chat',
        message: 'CHAT_NEW_SESSION reset',
      });
      return { ok: true as const };
    }),
    definePayloadlessRuntimeCommandHandler('GET_OFFICIAL_API_CHAT_CONFIG', () =>
      dependencies.getOfficialApiChatConfig(),
    ),
    defineDeepSeekPayloadRuntimeCommandHandler('SAVE_OFFICIAL_API_CHAT_CONFIG', (config) =>
      dependencies.saveOfficialApiChatConfig(config),
    ),
  ]);
}
