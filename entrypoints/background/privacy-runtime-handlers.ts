import {
  defineRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import {
  decodeLocalErasureRequest,
  type LocalErasureReport,
  type LocalErasureRequest,
} from '../../core/privacy/types';

export interface PrivacyRuntimeHandlerDependencies {
  eraseAllLocalData(
    request: LocalErasureRequest,
    excludeTabId?: number,
  ): Promise<LocalErasureReport>;
}

export function createPrivacyRuntimeHandlers(
  dependencies: PrivacyRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    defineRuntimeCommandHandler({
      type: 'ERASE_ALL_LOCAL_DATA',
      decode: (message) => decodeLocalErasureRequest(message.payload),
      async handle(request, context) {
        try {
          return await dependencies.eraseAllLocalData(request, context.tabId);
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
    }),
  ]);
}
