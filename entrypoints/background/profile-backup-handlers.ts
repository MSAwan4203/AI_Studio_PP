import type { ProfileBackupRawTextPayload } from '../../core/messaging/profile-backup-runtime-contracts';
import type { RuntimeMessageContext } from '../../core/messaging/runtime-boundary';
import {
  definePayloadlessRuntimeCommandHandler,
  defineRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import type { ProfileBackupImportResult, ProfileBackupService } from './profile-backup-service';

export interface ProfileBackupRuntimeHandlerDependencies {
  service: ProfileBackupService;
  notifyCommittedRestore(
    result: ProfileBackupImportResult,
    context: RuntimeMessageContext,
  ): Promise<void>;
}

function decodeRawTextPayload(value: unknown, commandType: string): ProfileBackupRawTextPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${commandType}.payload must be an object`);
  }
  const rawText = (value as Record<string, unknown>).rawText;
  if (typeof rawText !== 'string') {
    throw new Error(`${commandType}.payload.rawText must be a string`);
  }
  return { rawText };
}

export function createProfileBackupRuntimeHandlers(
  dependencies: ProfileBackupRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('GET_PROFILE_BACKUP_COUNTS', () =>
      dependencies.service.getCounts(),
    ),

    definePayloadlessRuntimeCommandHandler('EXPORT_PROFILE_BACKUP', async () => {
      try {
        const exported = await dependencies.service.exportProfile();
        return { ok: true as const, ...exported };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : 'Profile export failed',
        };
      }
    }),

    defineRuntimeCommandHandler({
      type: 'PREVIEW_PROFILE_BACKUP',
      decode: (message) =>
        decodeRawTextPayload(
          Object.hasOwn(message, 'payload') ? message.payload : undefined,
          'PREVIEW_PROFILE_BACKUP',
        ),
      async handle(payload) {
        try {
          const preview = await dependencies.service.previewBackup(payload.rawText);
          return { ok: true as const, preview };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : 'Backup validation failed',
          };
        }
      },
    }),

    defineRuntimeCommandHandler({
      type: 'IMPORT_PROFILE_BACKUP',
      decode: (message) =>
        decodeRawTextPayload(
          Object.hasOwn(message, 'payload') ? message.payload : undefined,
          'IMPORT_PROFILE_BACKUP',
        ),
      async handle(payload, context) {
        let result: ProfileBackupImportResult;
        try {
          result = await dependencies.service.importBackup(payload.rawText);
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : 'Profile restore failed',
          };
        }
        await dependencies.notifyCommittedRestore(result, context);
        return {
          ok: true as const,
          format: result.format,
          counts: result.counts,
          currentCounts: result.currentCounts,
        };
      },
    }),
  ]);
}
