import type { Memory, NewMemory } from '../types';
import { withSyncLocalStateLock } from '../persistence/local-state-lock';
import { IndexedDb, type IndexedDbTransaction } from '../persistence/indexeddb';
import {
  MEMORY_DATABASE_NAME,
  MEMORY_DATABASE_VERSION,
  MEMORY_MAX_RECORD_BYTES,
  MEMORY_MAX_TOTAL_BYTES,
  MEMORY_TABLE_NAME,
  MEMORY_TABLE_SCHEMAS,
  measureMemoryRecordBytes,
  migrateMemoryV1RecordToV2,
  migrateMemoryV2RecordToV3,
} from './schema';
import { decodeImportedMemory, decodePersistedMemoryRecord } from './codec';

// The IndexedDB version is the logical schema version x10 (the convention
// dexie established internally): released databases live at 10/20/30 and
// `assertCurrentMemoryDatabaseVersion` checks `backendDB().version === 30`.
const db = new IndexedDb(MEMORY_DATABASE_NAME, [
  {
    version: 10,
    stores: { [MEMORY_TABLE_NAME]: MEMORY_TABLE_SCHEMAS[1] },
  },
  {
    version: 20,
    stores: { [MEMORY_TABLE_NAME]: MEMORY_TABLE_SCHEMAS[2] },
    migrate: (tx) => {
      return tx.table(MEMORY_TABLE_NAME).modifyAll((memory) => {
        Object.assign(memory, migrateMemoryV1RecordToV2(memory, crypto.randomUUID()));
      });
    },
  },
  {
    version: 30,
    stores: { [MEMORY_TABLE_NAME]: MEMORY_TABLE_SCHEMAS[3] },
    migrate: (tx) => {
      return tx.table(MEMORY_TABLE_NAME).modifyAll((memory) => {
        Object.assign(memory, migrateMemoryV2RecordToV3(memory));
        delete memory.projectId;
      });
    },
  },
]);

const memories = db.table(MEMORY_TABLE_NAME);

export async function getAllMemories(): Promise<Memory[]> {
  return getAllMemoriesAlreadyLocked();
}

export async function getAllMemoriesAlreadyLocked(): Promise<Memory[]> {
  return readValidatedMemoryRecords();
}

export async function getMemoryById(id: number): Promise<Memory | undefined> {
  await assertCurrentMemoryDatabaseVersion();
  const record = await memories.get(id);
  if (record === undefined) return undefined;
  return decodePersistedMemoryRecord(record, `memories[${id}]`);
}

export async function saveMemory(mem: NewMemory): Promise<number> {
  const [id] = await importMemoriesAtomically([mem]);
  if (id === undefined) throw new Error('Memory save did not create a record');
  return id;
}

export async function importMemoriesAtomically(
  memoriesToImport: readonly NewMemory[],
): Promise<number[]> {
  const validated = memoriesToImport.map((memory, index) =>
    decodeImportedMemory(memory, `memories[${index}]`),
  );
  const validationNow = Date.now();
  for (const memory of validated) {
    assertMemoryRecordWithinByteBudget({
      ...memory,
      syncId: memory.syncId ?? '00000000-0000-4000-8000-000000000000',
      createdAt: validationNow,
      updatedAt: validationNow,
      accessCount: 0,
      lastAccessedAt: validationNow,
    });
  }
  await assertCurrentMemoryDatabaseVersion();

  return withSyncLocalStateLock(() =>
    db.transaction('rw', memories, async (tx) => {
      const table = tx.table(MEMORY_TABLE_NAME);
      const current = await readValidatedMemoryRecords(tx);
      const now = Date.now();
      const ids: number[] = [];
      // Rows this import already created, keyed by syncId, so a syncId repeated
      // *within one batch* merges into the same row instead of creating a second
      // duplicate (duplicate syncIds break sync apply occurrence matching, M10).
      const batchRows = new Map<string, Memory>();
      for (const memory of validated) {
        // Dedup by caller-supplied syncId: importing a record whose syncId
        // already exists locally (e.g. re-importing an export) must update the
        // existing row instead of creating a duplicate.
        const syncId = memory.syncId ?? crypto.randomUUID();
        const existing = memory.syncId
          ? current.find((record) => record.syncId === memory.syncId)
          : undefined;
        if (existing?.id !== undefined) {
          const merged: Memory = {
            ...existing,
            ...memory,
            id: existing.id,
            syncId,
            updatedAt: now,
          };
          assertMemoryRecordWithinByteBudget(merged);
          await table.put(merged);
          ids.push(existing.id);
          continue;
        }
        if (memory.syncId) {
          const batchRow = batchRows.get(memory.syncId);
          if (batchRow?.id !== undefined) {
            const merged: Memory = {
              ...batchRow,
              ...memory,
              id: batchRow.id,
              syncId,
              updatedAt: now,
            };
            assertMemoryRecordWithinByteBudget(merged);
            await table.put(merged);
            batchRows.set(memory.syncId, merged);
            ids.push(batchRow.id);
            continue;
          }
        }
        const record: Memory = {
          ...memory,
          syncId,
          createdAt: now,
          updatedAt: now,
          accessCount: 0,
          lastAccessedAt: now,
        } as Memory;
        assertMemoryRecordWithinByteBudget(record);
        const id = await table.add(record);
        const numericId = id as number;
        if (memory.syncId) batchRows.set(memory.syncId, { ...record, id: numericId });
        ids.push(numericId);
      }
      if (ids.length > 0) {
        await pruneMemoryDb(tx, new Set(ids));
      }
      return ids;
    }),
  );
}

export async function updateMemory(mem: Memory): Promise<void> {
  const validated = decodePersistedMemoryRecord(mem);
  const id = validated.id;
  if (id === undefined) throw new Error('Memory id is required');
  const updated: Memory = { ...validated, updatedAt: Date.now() };
  assertMemoryRecordWithinByteBudget(updated);
  await assertCurrentMemoryDatabaseVersion();
  await withSyncLocalStateLock(() =>
    db.transaction('rw', memories, async (tx) => {
      const table = tx.table(MEMORY_TABLE_NAME);
      const existing = await table.get(id);
      if (existing === undefined) return;
      decodePersistedMemoryRecord(existing, `memories[${id}]`);
      const existingBytes = measureMemoryRecordBytes(existing);
      const merged: Memory = {
        ...(existing as Record<string, unknown>),
        ...updated,
      } as Memory;
      const mergedBytes = assertMemoryRecordWithinByteBudget(merged);
      await table.put(merged);
      if (mergedBytes > existingBytes) {
        await pruneMemoryDb(tx, new Set([id]));
      }
    }),
  );
}

export async function deleteMemory(id: number): Promise<void> {
  await assertCurrentMemoryDatabaseVersion();
  await withSyncLocalStateLock(() =>
    db.transaction('rw', memories, async (tx) => {
      const table = tx.table(MEMORY_TABLE_NAME);
      const existing = await table.get(id);
      if (existing === undefined) return;
      decodePersistedMemoryRecord(existing, `memories[${id}]`);
      await table.delete(id);
    }),
  );
}

export async function deleteMemoriesForProject(projectId: string): Promise<number> {
  const trimmedProjectId = projectId.trim();
  if (!trimmedProjectId) throw new Error('Project id is required.');
  return withSyncLocalStateLock(() => deleteMemoriesForProjectAlreadyLocked(trimmedProjectId));
}

export async function deleteMemoriesForProjectAlreadyLocked(projectId: string): Promise<number> {
  const trimmedProjectId = projectId.trim();
  if (!trimmedProjectId) throw new Error('Project id is required.');
  await assertCurrentMemoryDatabaseVersion();
  return db.transaction('rw', memories, async (tx) =>
    tx.table(MEMORY_TABLE_NAME).where('projectId').equals(trimmedProjectId).delete(),
  );
}

export async function assertMemoryRecordsValidAlreadyLocked(): Promise<void> {
  await readValidatedMemoryRecords();
}

export async function touchMemories(ids: number[]): Promise<void> {
  await assertCurrentMemoryDatabaseVersion();
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return;
  await withSyncLocalStateLock(async () => {
    await db.transaction('rw', memories, async (tx) => {
      const table = tx.table(MEMORY_TABLE_NAME);
      const now = Date.now();
      const touched: Memory[] = [];
      for (const id of uniqueIds) {
        const existing = await table.get(id);
        if (existing === undefined) continue;
        const validated = decodePersistedMemoryRecord(existing, `memories[${id}]`);
        touched.push({
          ...validated,
          accessCount: validated.accessCount + 1,
          lastAccessedAt: now,
        });
      }
      if (touched.length > 0) await table.bulkPut(touched);
    });
  });
}

export async function replaceAllMemories(memoriesToReplace: readonly Memory[]): Promise<void> {
  await withSyncLocalStateLock(() => replaceAllMemoriesForSyncApply(memoriesToReplace));
}

export async function replaceAllMemoriesForSyncApply(
  memoriesToReplace: readonly Memory[],
): Promise<void> {
  const validated = memoriesToReplace.map((memory, index) =>
    decodePersistedMemoryRecord(memory, `memories[${index}]`),
  );
  await assertCurrentMemoryDatabaseVersion();
  await db.transaction('rw', memories, async (tx) => {
    const table = tx.table(MEMORY_TABLE_NAME);
    await readValidatedMemoryRecords(tx);
    await table.clear();
    await table.bulkAdd(validated);
  });
}

export async function captureRawMemoryRecordsForSyncRecovery(): Promise<Record<string, unknown>[]> {
  await assertCurrentMemoryDatabaseVersion();
  return memories.toArray() as unknown as Record<string, unknown>[];
}

export async function restoreRawMemoryRecordsForSyncRecovery(
  records: readonly Record<string, unknown>[],
): Promise<void> {
  // Recovery must restore the opaque preimage byte-for-byte, including state
  // that a newer runtime cannot decode. Ordinary reads and writes validate it.
  await assertCurrentMemoryDatabaseVersion();
  await db.transaction('rw', memories, async (tx) => {
    const table = tx.table(MEMORY_TABLE_NAME);
    await table.clear();
    await table.bulkAdd(records.map((record) => ({ ...record })) as unknown as Memory[]);
  });
}

const STALE_THRESHOLD_DAYS = 90;
const MIN_ACCESS_FOR_RETENTION = 3;

export async function archiveStaleMemories(): Promise<number> {
  await assertCurrentMemoryDatabaseVersion();
  return withSyncLocalStateLock(async () => {
    return db.transaction('rw', memories, async (tx) => {
      const threshold = Date.now() - STALE_THRESHOLD_DAYS * 86_400_000;
      const current = await readValidatedMemoryRecords(tx);
      const ids = current
        .filter(
          (memory) =>
            memory.lastAccessedAt < threshold &&
            !memory.pinned &&
            memory.accessCount < MIN_ACCESS_FOR_RETENTION,
        )
        .map((memory) => memory.id)
        .filter((id): id is number => id !== undefined);

      if (ids.length > 0) await tx.table(MEMORY_TABLE_NAME).bulkDelete(ids);
      return ids.length;
    });
  });
}

export { db };

function assertMemoryRecordWithinByteBudget(record: unknown): number {
  const bytes = measureMemoryRecordBytes(record);
  if (bytes > MEMORY_MAX_RECORD_BYTES) {
    throw new Error(
      `Memory record exceeds the ${MEMORY_MAX_RECORD_BYTES} byte limit (${bytes} bytes)`,
    );
  }
  return bytes;
}

async function pruneMemoryDb(
  tx: IndexedDbTransaction,
  preserveIds: ReadonlySet<number>,
): Promise<void> {
  const table = tx.table(MEMORY_TABLE_NAME);
  const orderedIds = (await table.orderBy('lastAccessedAt').primaryKeys()) as number[];

  let totalBytes = 0;
  const evictable: Array<{ id: number; bytes: number }> = [];

  for (const id of orderedIds) {
    const record = await table.get(id);
    if (record === undefined) continue;
    const bytes = measureMemoryRecordBytes(record);
    totalBytes += bytes;
    const pinned = Boolean((record as Record<string, unknown>).pinned);
    if (!pinned && !preserveIds.has(id)) {
      evictable.push({ id, bytes });
    }
  }

  if (totalBytes <= MEMORY_MAX_TOTAL_BYTES) return;

  const staleIds: number[] = [];
  for (const candidate of evictable) {
    if (totalBytes <= MEMORY_MAX_TOTAL_BYTES) break;
    staleIds.push(candidate.id);
    totalBytes -= candidate.bytes;
  }

  if (staleIds.length > 0) await table.bulkDelete(staleIds);
}

async function readValidatedMemoryRecords(tx?: IndexedDbTransaction): Promise<Memory[]> {
  await assertCurrentMemoryDatabaseVersion();
  const table = tx ? tx.table(MEMORY_TABLE_NAME) : memories;
  const records = (await table.toArray()) as unknown[];
  return records.map((record, index) => decodePersistedMemoryRecord(record, `memories[${index}]`));
}

async function assertCurrentMemoryDatabaseVersion(): Promise<void> {
  await db.open();
  const actualVersion = db.backendDB().version;
  const expectedVersion = MEMORY_DATABASE_VERSION * 10;
  if (actualVersion !== expectedVersion) {
    throw new Error(
      `Memory database version ${actualVersion / 10} is not supported by version ${MEMORY_DATABASE_VERSION}`,
    );
  }
}
