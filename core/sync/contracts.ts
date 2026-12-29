export const SYNC_FILE_KEYS = {
  memories: 'memories.json',
  skills: 'skills.json',
  skillSources: 'skill-sources.json',
  presets: 'presets.json',
  projectContext: 'project-context.json',
  savedItems: 'saved-items.json',
} as const;

export const REQUIRED_SYNC_FILE_KEYS = [
  SYNC_FILE_KEYS.memories,
  SYNC_FILE_KEYS.skills,
  SYNC_FILE_KEYS.presets,
] as const;

export const OPTIONAL_SYNC_FILE_KEYS = [
  SYNC_FILE_KEYS.skillSources,
  SYNC_FILE_KEYS.projectContext,
  SYNC_FILE_KEYS.savedItems,
] as const;

export type SyncFileKey = (typeof SYNC_FILE_KEYS)[keyof typeof SYNC_FILE_KEYS];

export const SYNC_GENERATION_FILE_KEYS: readonly SyncFileKey[] = Object.freeze(
  Object.values(SYNC_FILE_KEYS),
);

export const SYNC_GENERATION_SCHEMA_VERSION = 1 as const;
export const SYNC_GENERATION_KIND = 'deepseek-pp.sync-generation' as const;
export const SYNC_GENERATION_POINTER_KIND = 'deepseek-pp.sync-generation-pointer' as const;
export const SYNC_CURRENT_POINTER_KEY = 'sync-current.json' as const;
export const SYNC_GENERATION_PREFIX = 'sync-generation-' as const;
export const SYNC_GENERATION_MANIFEST_SUFFIX = 'manifest.json' as const;

const SYNC_FILE_KEY_SET: ReadonlySet<string> = new Set(Object.values(SYNC_FILE_KEYS));
const SYNC_GENERATION_KEY_PATTERN = /^sync-generation-([a-z0-9][a-z0-9-]{0,127})--([a-z0-9.-]+)$/i;

export interface ParsedSyncGenerationKey {
  generationId: string;
  kind: 'manifest' | 'file';
  fileKey?: SyncFileKey;
}

export function isSyncFileKey(value: unknown): value is SyncFileKey {
  return typeof value === 'string' && SYNC_FILE_KEY_SET.has(value);
}

export function getSyncGenerationFileKey(generationId: string, file: SyncFileKey): string {
  return `${SYNC_GENERATION_PREFIX}${generationId}--${file}`;
}

export function getSyncGenerationManifestKey(generationId: string): string {
  return `${SYNC_GENERATION_PREFIX}${generationId}--${SYNC_GENERATION_MANIFEST_SUFFIX}`;
}

export function parseSyncGenerationKey(key: string): ParsedSyncGenerationKey | null {
  const match = SYNC_GENERATION_KEY_PATTERN.exec(key);
  if (!match) return null;
  const [, generationId, suffix] = match;
  if (suffix === SYNC_GENERATION_MANIFEST_SUFFIX) {
    return { generationId, kind: 'manifest' };
  }
  if (isSyncFileKey(suffix)) {
    return { generationId, kind: 'file', fileKey: suffix };
  }
  return null;
}

export function isOwnedSyncRemoteKey(key: string): boolean {
  if (key === SYNC_CURRENT_POINTER_KEY) return true;
  if (isSyncFileKey(key)) return true;
  return parseSyncGenerationKey(key) !== null;
}
