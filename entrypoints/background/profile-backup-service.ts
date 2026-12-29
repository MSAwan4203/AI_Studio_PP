import type { NewMemory } from '../../core/types';
import type { SavedItemsState } from '../../core/saved-items/types';
import {
  createProfileBackupEnvelope,
  getProfileBackupCounts,
  parseAndValidateProfileBackup,
  toProfileBackupPreview,
  type ProfileBackupCounts,
  type ProfileBackupFormat,
  type ProfileBackupPreview,
} from '../../core/sync/profile-backup';
import type { SyncDataSnapshot } from '../../core/sync/snapshot';

export interface ProfileBackupServiceDependencies {
  getExtensionVersion(): string;
  now?(): Date;
  getLocalSnapshot(): Promise<SyncDataSnapshot>;
  mergeWithLocalSkillImports(snapshot: SyncDataSnapshot): Promise<SyncDataSnapshot>;
  stageAndApplySnapshotLocally(
    stage: () => Promise<SyncDataSnapshot>,
  ): Promise<SyncDataSnapshot>;
  importMemoriesAtomically(memories: readonly NewMemory[]): Promise<number[]>;
  replaceSavedItemsWithRecovery(savedItems: SavedItemsState): Promise<void>;
}

export interface ProfileBackupExportResult {
  filename: string;
  content: string;
  counts: ProfileBackupCounts;
}

export interface ProfileBackupImportResult {
  format: ProfileBackupFormat;
  counts: ProfileBackupCounts;
  currentCounts: ProfileBackupCounts;
  broadcastState: boolean;
  broadcastProjectContext: boolean;
  broadcastSavedItems: boolean;
}

export interface ProfileBackupService {
  getCounts(): Promise<ProfileBackupCounts>;
  exportProfile(): Promise<ProfileBackupExportResult>;
  previewBackup(rawText: string): Promise<ProfileBackupPreview>;
  importBackup(rawText: string): Promise<ProfileBackupImportResult>;
}

export function createProfileBackupService(
  dependencies: ProfileBackupServiceDependencies,
): ProfileBackupService {
  const now = dependencies.now ?? (() => new Date());

  const getCounts = async (): Promise<ProfileBackupCounts> => {
    const snapshot = await dependencies.getLocalSnapshot();
    return getProfileBackupCounts(snapshot);
  };

  const exportProfile = async (): Promise<ProfileBackupExportResult> => {
    const snapshot = await dependencies.getLocalSnapshot();
    const exportedAt = now().toISOString();
    const envelope = await createProfileBackupEnvelope(snapshot, {
      appVersion: dependencies.getExtensionVersion(),
      exportedAt,
    });
    const dateSlug = exportedAt.slice(0, 10);
    return {
      filename: `aistudio-pp-profile-${dateSlug}.json`,
      content: JSON.stringify(envelope, null, 2),
      counts: getProfileBackupCounts(envelope.domains),
    };
  };

  const previewBackup = async (rawText: string): Promise<ProfileBackupPreview> => {
    const parsed = await parseAndValidateProfileBackup(rawText);
    return toProfileBackupPreview(parsed);
  };

  const importBackup = async (rawText: string): Promise<ProfileBackupImportResult> => {
    const parsed = await parseAndValidateProfileBackup(rawText);

    if (parsed.format === 'profile-v1') {
      await dependencies.stageAndApplySnapshotLocally(
        () => dependencies.mergeWithLocalSkillImports(parsed.snapshot),
      );
      const currentCounts = await getCounts();
      return {
        format: 'profile-v1',
        counts: parsed.counts,
        currentCounts,
        broadcastState: true,
        broadcastProjectContext: true,
        broadcastSavedItems: true,
      };
    }

    if (parsed.format === 'legacy-memories') {
      const ids = await dependencies.importMemoriesAtomically(parsed.memories);
      const currentCounts = await getCounts();
      return {
        format: 'legacy-memories',
        counts: { ...parsed.counts, memories: ids.length },
        currentCounts,
        broadcastState: true,
        broadcastProjectContext: false,
        broadcastSavedItems: false,
      };
    }

    await dependencies.replaceSavedItemsWithRecovery(parsed.savedItems);
    const currentCounts = await getCounts();
    return {
      format: 'saved-items-v1',
      counts: parsed.counts,
      currentCounts,
      broadcastState: false,
      broadcastProjectContext: false,
      broadcastSavedItems: true,
    };
  };

  return Object.freeze({
    getCounts,
    exportProfile,
    previewBackup,
    importBackup,
  });
}
