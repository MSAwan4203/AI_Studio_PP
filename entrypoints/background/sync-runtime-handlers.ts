import { diagnosticLogBuffer } from '../../core/diagnostics/log-buffer';
import { formatDiagnosticError } from '../../core/diagnostics/redact';
import {
  createSyncCommandErrorResponse,
  type SyncDownloadResult,
  type SyncOperationCoordinator,
} from '../../core/sync/operation-coordinator';
import type { RuntimeMessageContext } from '../../core/messaging/runtime-boundary';
import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import { defineBackgroundPayloadRuntimeCommandHandler } from './runtime-handler';

export interface SyncRuntimeHandlerDependencies {
  coordinator: SyncOperationCoordinator;
  notifyDownloadedState(result: SyncDownloadResult, context: RuntimeMessageContext): Promise<void>;
}

export function createSyncRuntimeHandlers(
  dependencies: SyncRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('GET_SYNC_CONFIG', () =>
      dependencies.coordinator.getConfig(),
    ),
    defineBackgroundPayloadRuntimeCommandHandler('SAVE_SYNC_CONFIG', (target) =>
      runSyncCommand('SAVE_SYNC_CONFIG', () => dependencies.coordinator.save(target)),
    ),
    defineBackgroundPayloadRuntimeCommandHandler('WEBDAV_TEST', (target) =>
      runSyncCommand('WEBDAV_TEST', () => dependencies.coordinator.test(target)),
    ),
    defineBackgroundPayloadRuntimeCommandHandler('SYNC_AUTHORIZE', (target) =>
      runSyncCommand('SYNC_AUTHORIZE', () => dependencies.coordinator.authorize(target)),
    ),
    defineBackgroundPayloadRuntimeCommandHandler('WEBDAV_UPLOAD_LOCAL', (target) =>
      runSyncCommand('WEBDAV_UPLOAD_LOCAL', () => dependencies.coordinator.upload(target)),
    ),
    defineBackgroundPayloadRuntimeCommandHandler('WEBDAV_DOWNLOAD_REMOTE', (target, context) =>
      runSyncCommand('WEBDAV_DOWNLOAD_REMOTE', () =>
        dependencies.coordinator.download(target, (result) =>
          dependencies.notifyDownloadedState(result, context),
        ),
      ),
    ),
  ]);
}

async function runSyncCommand<T>(command: string, operation: () => Promise<T>) {
  try {
    const result = await operation();
    if (
      result &&
      typeof result === 'object' &&
      'ok' in result &&
      (result as { ok?: unknown }).ok === false
    ) {
      diagnosticLogBuffer.record({
        level: 'warn',
        context: 'background',
        source: 'sync',
        message: `${command} returned failure`,
        details:
          'error' in result && typeof (result as { error?: unknown }).error === 'string'
            ? (result as { error: string }).error
            : undefined,
      });
    }
    return result;
  } catch (error) {
    const response = createSyncCommandErrorResponse(error);
    diagnosticLogBuffer.record({
      level: 'error',
      context: 'background',
      source: 'sync',
      message: `${command} failed`,
      details: response ? `${response.code}: ${response.error}` : formatDiagnosticError(error),
    });
    if (response) return response;
    throw error;
  }
}
