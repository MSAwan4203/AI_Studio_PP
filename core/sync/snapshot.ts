import type { Memory, Skill, SkillImportSource, SystemPromptPreset } from '../types';
import type { ProjectContextState } from '../project/types';
import type { SavedItemsState } from '../saved-items/types';
import {
  SYNC_DATASET_KEYS,
  SYNC_FILE_KEYS,
  type SyncDatasetKey,
  type SyncSelectedDatasets,
} from './contracts';
import type { SyncGenerationSourceFile } from './generation';

export interface SyncDataSnapshot {
  memories: Omit<Memory, 'id'>[];
  skills: Skill[];
  skillSources: SkillImportSource[];
  presets: SystemPromptPreset[];
  projectContext: ProjectContextState | null;
  savedItems: SavedItemsState | null;
  includedDatasets?: readonly SyncDatasetKey[];
}

export function serializeSyncDataSnapshot(
  snapshot: SyncDataSnapshot,
  selectedDatasets?: Readonly<SyncSelectedDatasets> | readonly SyncDatasetKey[],
): SyncGenerationSourceFile[] {
  const keys = resolveSerializedDatasetKeys(snapshot, selectedDatasets);
  if (keys.length === 0) {
    throw new Error('At least one dataset must be selected for sync generation upload');
  }

  const files: SyncGenerationSourceFile[] = [];
  for (const key of keys) {
    switch (key) {
      case 'memories':
        files.push({ key: SYNC_FILE_KEYS.memories, content: JSON.stringify(snapshot.memories) });
        break;
      case 'skills':
        files.push({ key: SYNC_FILE_KEYS.skills, content: JSON.stringify(snapshot.skills) });
        break;
      case 'skillSources':
        files.push({
          key: SYNC_FILE_KEYS.skillSources,
          content: JSON.stringify(snapshot.skillSources),
        });
        break;
      case 'presets':
        files.push({ key: SYNC_FILE_KEYS.presets, content: JSON.stringify(snapshot.presets) });
        break;
      case 'projectContext':
        if (!snapshot.projectContext) {
          throw new Error('Project context is required for sync generation upload');
        }
        files.push({
          key: SYNC_FILE_KEYS.projectContext,
          content: JSON.stringify(snapshot.projectContext),
        });
        break;
      case 'savedItems':
        if (!snapshot.savedItems) {
          throw new Error('Saved items are required for sync generation upload');
        }
        files.push({
          key: SYNC_FILE_KEYS.savedItems,
          content: JSON.stringify(snapshot.savedItems),
        });
        break;
    }
  }
  return files;
}

function resolveSerializedDatasetKeys(
  snapshot: SyncDataSnapshot,
  selectedDatasets?: Readonly<SyncSelectedDatasets> | readonly SyncDatasetKey[],
): SyncDatasetKey[] {
  if (Array.isArray(selectedDatasets)) {
    const selectedSet = new Set<SyncDatasetKey>(selectedDatasets);
    return SYNC_DATASET_KEYS.filter((key) => selectedSet.has(key));
  }
  if (selectedDatasets) {
    const selectedMap = selectedDatasets as Readonly<SyncSelectedDatasets>;
    return SYNC_DATASET_KEYS.filter((key) => selectedMap[key] === true);
  }
  if (snapshot.includedDatasets) {
    const includedSet = new Set<SyncDatasetKey>(snapshot.includedDatasets);
    return SYNC_DATASET_KEYS.filter((key) => includedSet.has(key));
  }
  return [...SYNC_DATASET_KEYS];
}
