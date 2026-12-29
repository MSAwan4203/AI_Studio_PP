import {
  createSyncCommandErrorResponse,
  extractSyncRemoteConflict,
  type SyncDownloadResult,
  type SyncOperationCoordinator,
} from '../../core/sync/operation-coordinator';
import type { SyncRemoteConflictDetails } from '../../core/sync/generation';
import type { RuntimeMessageContext } from '../../core/messaging/runtime-boundary';
import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import { defineBackgroundPayloadRuntimeCommandHandler } from './runtime-handler';

export interface SyncRuntimeHandlerDependencies {
  coordinator: SyncOperationCoordinator;
  notifyDownloadedState(
    result: SyncDownloadResult,
    context: RuntimeMessageContext,
  ): Promise<void>;
  onSyncConflict?(conflict: SyncRemoteConflictDetails, message: string): Promise<void>;
  onSyncResolved?(lastSyncAt: number): Promise<void>;
}

export function createSyncRuntimeHandlers(
  dependencies: SyncRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('GET_SYNC_CONFIG', () => (
      dependencies.coordinator.getConfig()
    )),
    defineBackgroundPayloadRuntimeCommandHandler('SAVE_SYNC_CONFIG', (target) => (
      runSyncCommand(() => dependencies.coordinator.save(target))
    )),
    defineBackgroundPayloadRuntimeCommandHandler('WEBDAV_TEST', (target) => (
      runSyncCommand(() => dependencies.coordinator.test(target))
    )),
    defineBackgroundPayloadRuntimeCommandHandler('SYNC_AUTHORIZE', (target) => (
      runSyncCommand(() => dependencies.coordinator.authorize(target))
    )),
    defineBackgroundPayloadRuntimeCommandHandler('WEBDAV_UPLOAD_LOCAL', (target) => (
      runSyncCommand(async () => {
        const result = await dependencies.coordinator.upload(target);
        await dependencies.onSyncResolved?.(result.lastSyncAt);
        return result;
      }, dependencies.onSyncConflict)
    )),
    defineBackgroundPayloadRuntimeCommandHandler(
      'WEBDAV_DOWNLOAD_REMOTE',
      (target, context) => runSyncCommand(async () => {
        const result = await dependencies.coordinator.download(
          target,
          (downloaded) => dependencies.notifyDownloadedState(downloaded, context),
        );
        await dependencies.onSyncResolved?.(result.lastSyncAt);
        return result;
      }),
    ),
  ]);
}

async function runSyncCommand<T>(
  operation: () => Promise<T>,
  onSyncConflict?: (conflict: SyncRemoteConflictDetails, message: string) => Promise<void>,
) {
  try {
    return await operation();
  } catch (error) {
    const conflict = extractSyncRemoteConflict(error);
    if (conflict && onSyncConflict) {
      const message = error instanceof Error ? error.message : String(error);
      await onSyncConflict(conflict, message).catch(() => {});
    }
    const response = createSyncCommandErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
