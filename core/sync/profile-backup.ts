import { decodePresetCollection } from '../preset/codec';
import { decodeProjectContextState } from '../project/codec';
import { decodeSavedItem, decodeSavedItemsState } from '../saved-items/codec';
import { SAVED_ITEMS_SCHEMA_VERSION, type SavedItemsState } from '../saved-items/types';
import { decodeSkillSourceCollection, decodeUserSkillCollection } from '../skill/codec';
import { isSyncableSkill, isSyncableSkillSource } from '../skill/sync-policy';
import type { NewMemory } from '../types';
import {
  assertSha256Checksum,
  createSha256Checksum,
  parseSha256Checksum,
  type Sha256Checksum,
} from './checksum';
import { validateImportedMemory, validateSyncMemory } from './schema';
import type { SyncDataSnapshot } from './snapshot';

import {
  createEmptyProfileBackupCounts,
  type ProfileBackupCounts,
  type ProfileBackupFormat,
  type ProfileBackupPreview,
} from './profile-backup-types';

export {
  createEmptyProfileBackupCounts,
  type ProfileBackupCounts,
  type ProfileBackupFormat,
  type ProfileBackupPreview,
};

export const PROFILE_BACKUP_KIND = 'deepseek-pp.profile-backup' as const;
export const PROFILE_BACKUP_SCHEMA_VERSION = 1 as const;
export const SAVED_ITEMS_EXPORT_SCHEMA_VERSION = 'deepseek-pp.saved-items-export.v1' as const;

export interface ProfileBackupEnvelopeV1 {
  kind: typeof PROFILE_BACKUP_KIND;
  schemaVersion: typeof PROFILE_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  appVersion: string;
  checksum: Sha256Checksum;
  domains: SyncDataSnapshot;
}

export type ParsedProfileBackup =
  | {
      format: 'profile-v1';
      exportedAt: string;
      appVersion: string;
      counts: ProfileBackupCounts;
      snapshot: SyncDataSnapshot;
    }
  | {
      format: 'legacy-memories';
      exportedAt: null;
      appVersion: null;
      counts: ProfileBackupCounts;
      memories: NewMemory[];
    }
  | {
      format: 'saved-items-v1';
      exportedAt: string | null;
      appVersion: null;
      counts: ProfileBackupCounts;
      savedItems: SavedItemsState;
    };

export function getProfileBackupCounts(snapshot: SyncDataSnapshot): ProfileBackupCounts {
  return {
    memories: snapshot.memories.length,
    skills: snapshot.skills.length,
    skillSources: snapshot.skillSources.length,
    presets: snapshot.presets.length,
    projects: snapshot.projectContext?.projects.length ?? 0,
    savedItems: snapshot.savedItems?.items.length ?? 0,
  };
}

export async function createProfileBackupEnvelope(
  snapshot: SyncDataSnapshot,
  options: { appVersion: string; exportedAt?: string },
): Promise<ProfileBackupEnvelopeV1> {
  if (!snapshot.projectContext) {
    throw new Error('Project context is required for profile backup export');
  }
  if (!snapshot.savedItems) {
    throw new Error('Saved items are required for profile backup export');
  }
  const appVersion = typeof options.appVersion === 'string' ? options.appVersion.trim() : '';
  if (!appVersion) {
    throw new Error('appVersion is required for profile backup export');
  }
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const domains: SyncDataSnapshot = {
    memories: snapshot.memories,
    skills: snapshot.skills.filter(isSyncableSkill),
    skillSources: snapshot.skillSources.filter(isSyncableSkillSource),
    presets: snapshot.presets,
    projectContext: snapshot.projectContext,
    savedItems: snapshot.savedItems,
  };
  const checksum = await createSha256Checksum(serializeDomains(domains));

  return {
    kind: PROFILE_BACKUP_KIND,
    schemaVersion: PROFILE_BACKUP_SCHEMA_VERSION,
    exportedAt,
    appVersion,
    checksum,
    domains,
  };
}

export async function parseAndValidateProfileBackup(rawText: string): Promise<ParsedProfileBackup> {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('Backup file is empty');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON format');
  }

  // Format 1: Legacy bare Memory[] array (EX-001)
  if (Array.isArray(parsed)) {
    const memories = parsed.map((item, index) =>
      validateImportedMemory(item, `memories[${index}]`),
    );
    return {
      format: 'legacy-memories',
      exportedAt: null,
      appVersion: null,
      counts: {
        ...createEmptyProfileBackupCounts(),
        memories: memories.length,
      },
      memories,
    };
  }

  if (!isPlainObject(parsed)) {
    throw new Error('Unsupported backup format');
  }

  // Format 2: Saved Items v1 export (EX-003)
  if (
    !Object.hasOwn(parsed, 'kind') &&
    parsed.schemaVersion === SAVED_ITEMS_EXPORT_SCHEMA_VERSION
  ) {
    return parseSavedItemsExportV1(parsed);
  }

  // Reject future/unknown saved-items export versions explicitly
  if (
    !Object.hasOwn(parsed, 'kind') &&
    typeof parsed.schemaVersion === 'string' &&
    parsed.schemaVersion.startsWith('deepseek-pp.saved-items-export.')
  ) {
    throw new Error(`Unsupported backup schemaVersion: ${parsed.schemaVersion}`);
  }

  // Format 3: Versioned Profile Backup v1
  if (!Object.hasOwn(parsed, 'kind')) {
    throw new Error('Unsupported backup format');
  }
  if (parsed.kind !== PROFILE_BACKUP_KIND) {
    throw new Error(`Unsupported backup kind: ${String(parsed.kind)}`);
  }
  if (parsed.schemaVersion !== PROFILE_BACKUP_SCHEMA_VERSION) {
    throw new Error(`Unsupported backup schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (typeof parsed.exportedAt !== 'string' || parsed.exportedAt.trim().length === 0) {
    throw new Error('Profile backup exportedAt is required');
  }
  if (typeof parsed.appVersion !== 'string' || parsed.appVersion.trim().length === 0) {
    throw new Error('Profile backup appVersion is required');
  }

  const checksum = parseSha256Checksum(parsed.checksum, 'Profile backup checksum');
  if (!isPlainObject(parsed.domains)) {
    throw new Error('Profile backup domains must be an object');
  }

  // Verify SHA-256 integrity BEFORE decoding or touching local storage
  await assertSha256Checksum('Profile backup', serializeDomains(parsed.domains), checksum);

  const snapshot = decodeProfileDomains(parsed.domains);
  return {
    format: 'profile-v1',
    exportedAt: parsed.exportedAt,
    appVersion: parsed.appVersion,
    counts: getProfileBackupCounts(snapshot),
    snapshot,
  };
}

export function toProfileBackupPreview(parsed: ParsedProfileBackup): ProfileBackupPreview {
  return {
    format: parsed.format,
    exportedAt: parsed.exportedAt,
    appVersion: parsed.appVersion,
    counts: parsed.counts,
  };
}

function parseSavedItemsExportV1(object: Record<string, unknown>): ParsedProfileBackup {
  if (object.exportedAt !== undefined && typeof object.exportedAt !== 'string') {
    throw new Error('Saved items export exportedAt must be a string');
  }
  if (!Array.isArray(object.items)) {
    throw new Error('Saved items export items must be an array');
  }
  const items = object.items.map((item, index) => decodeSavedItem(item, `items[${index}]`));
  return {
    format: 'saved-items-v1',
    exportedAt:
      typeof object.exportedAt === 'string' && object.exportedAt.trim().length > 0
        ? object.exportedAt
        : null,
    appVersion: null,
    counts: {
      ...createEmptyProfileBackupCounts(),
      savedItems: items.length,
    },
    savedItems: {
      schemaVersion: SAVED_ITEMS_SCHEMA_VERSION,
      items,
    },
  };
}

function decodeProfileDomains(domains: Record<string, unknown>): SyncDataSnapshot {
  if (!Array.isArray(domains.memories)) {
    throw new Error('Profile backup domains.memories must be an array');
  }
  const memories = domains.memories.map((item, index) =>
    validateSyncMemory(item, `domains.memories[${index}]`),
  );
  const skills = decodeUserSkillCollection(domains.skills, 'domains.skills').filter(
    isSyncableSkill,
  );
  const skillSources = decodeSkillSourceCollection(
    domains.skillSources,
    'domains.skillSources',
  ).filter(isSyncableSkillSource);
  const presets = decodePresetCollection(domains.presets, 'domains.presets');
  if (domains.projectContext === null || domains.projectContext === undefined) {
    throw new Error('Profile backup domains.projectContext is required');
  }
  const projectContext = decodeProjectContextState(
    domains.projectContext,
    'domains.projectContext',
  );
  if (domains.savedItems === null || domains.savedItems === undefined) {
    throw new Error('Profile backup domains.savedItems is required');
  }
  const savedItems = decodeSavedItemsState(domains.savedItems, 'domains.savedItems');

  return {
    memories,
    skills,
    skillSources,
    presets,
    projectContext,
    savedItems,
  };
}

function serializeDomains(domains: unknown): string {
  const serialized = JSON.stringify(domains);
  if (serialized === undefined) {
    throw new Error('Profile backup domains are not serializable');
  }
  return serialized;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
