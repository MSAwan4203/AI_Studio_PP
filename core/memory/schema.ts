export const MEMORY_DATABASE_NAME = 'DeepSeekPP';
export const MEMORY_DATABASE_VERSION = 3 as const;
export const MEMORY_TABLE_NAME = 'memories';
export const MEMORY_MAX_RECORD_BYTES = 256 * 1024;
export const MEMORY_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

export function measureMemoryRecordBytes(record: unknown): number {
  return new TextEncoder().encode(JSON.stringify(record)).byteLength;
}

export const MEMORY_TABLE_SCHEMAS = {
  1: '++id, type, name, pinned, createdAt, updatedAt, lastAccessedAt',
  2: '++id, type, name, pinned, createdAt, updatedAt, lastAccessedAt, syncId',
  3: '++id, type, name, pinned, createdAt, updatedAt, lastAccessedAt, syncId, scope, projectId',
} as const;

export type PersistedMemoryRecord = Record<string, unknown>;

export function migrateMemoryV1RecordToV2(
  memory: PersistedMemoryRecord,
  syncId: string,
): PersistedMemoryRecord {
  return { ...memory, syncId };
}

export function migrateMemoryV2RecordToV3(memory: PersistedMemoryRecord): PersistedMemoryRecord {
  const { projectId: _projectId, ...rest } = memory;
  return { ...rest, scope: 'global' };
}
