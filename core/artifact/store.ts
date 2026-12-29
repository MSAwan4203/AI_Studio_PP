import type { ArtifactFile, ArtifactRecord, ArtifactView } from './types';
import {
  ARTIFACT_MAX_RECORD_BYTES,
  ARTIFACT_MAX_TOTAL_BYTES,
  ARTIFACT_PERSISTENCE_CONTRACT,
  decodeArtifactRecord,
  decodeArtifactRecords,
  measureArtifactRecordBytes,
} from './schema';
import {
  IndexedDb,
  type IndexedDbTransaction,
} from '../persistence/indexeddb';

// The IndexedDB version is the logical schema version x10 (the convention
// dexie established internally); released artifact databases live at 10 and
// `assertCurrentArtifactDatabaseVersion` checks `backendDB().version === 10`.
const db = new IndexedDb(ARTIFACT_PERSISTENCE_CONTRACT.databaseName, [
  {
    version: ARTIFACT_PERSISTENCE_CONTRACT.databaseVersion * 10,
    stores: {
      [ARTIFACT_PERSISTENCE_CONTRACT.tableName]: ARTIFACT_PERSISTENCE_CONTRACT.tableSchema,
    },
  },
]);

const artifacts = db.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName);

type LegacyArtifactSlot =
  | { present: false }
  | { present: true; value: unknown };

let legacyMigrationPromise: Promise<void> | null = null;

export async function saveArtifact(input: {
  kind: ArtifactRecord['kind'];
  filename: string;
  mimeType: string;
  content: string;
  files?: ArtifactFile[];
  view?: ArtifactView;
}): Promise<ArtifactRecord> {
  const record = decodeArtifactRecord(buildArtifactRecord(input), 'artifactInput');
  assertArtifactRecordWithinByteBudget(record);
  await ensureLegacyArtifactsMigrated();

  await db.transaction('rw', artifacts, async (tx) => {
    const table = tx.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName);
    await table.put(record);
    await pruneArtifactDb(tx, record.id);
    if (!await table.get(record.id)) {
      throw new Error(`Artifact save did not retain record: ${record.id}`);
    }
  });
  return record;
}

export async function getArtifact(id: string): Promise<ArtifactRecord | null> {
  await ensureLegacyArtifactsMigrated();
  const record = await artifacts.get(id);
  if (record === undefined) return null;
  return decodeArtifactRecord(record, `artifactDatabase[${id}]`);
}

export async function getArtifacts(): Promise<ArtifactRecord[]> {
  await ensureLegacyArtifactsMigrated();
  const records = await readValidatedArtifactRecords();
  return [...records]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, ARTIFACT_PERSISTENCE_CONTRACT.maxRecords);
}

function buildArtifactRecord(input: {
  kind: ArtifactRecord['kind'];
  filename: string;
  mimeType: string;
  content: string;
  files?: ArtifactFile[];
  view?: ArtifactView;
}): ArtifactRecord {
  return {
    id: crypto.randomUUID(),
    kind: input.kind,
    filename: input.filename,
    mimeType: input.mimeType,
    content: input.content,
    sizeBytes: new TextEncoder().encode(input.content).length,
    createdAt: Date.now(),
    ...(input.files !== undefined ? { files: input.files } : {}),
    ...(input.view !== undefined ? { view: input.view } : {}),
  };
}

function assertArtifactRecordWithinByteBudget(record: ArtifactRecord): void {
  const bytes = measureArtifactRecordBytes(record);
  if (bytes > ARTIFACT_MAX_RECORD_BYTES) {
    throw new Error(
      `Artifact record exceeds the ${ARTIFACT_MAX_RECORD_BYTES} byte limit (${bytes} bytes)`,
    );
  }
}

async function ensureLegacyArtifactsMigrated(): Promise<void> {
  assertIndexedDbAvailable();
  await assertCurrentArtifactDatabaseVersion();
  if (!legacyMigrationPromise) {
    legacyMigrationPromise = migrateLegacyArtifacts().catch((error) => {
      legacyMigrationPromise = null;
      throw error;
    });
  }
  await legacyMigrationPromise;
}

async function migrateLegacyArtifacts(): Promise<void> {
  const slot = await readLegacyArtifactSlot();
  if (!slot.present) {
    return;
  }

  const legacy = decodeArtifactRecords(slot.value, 'legacyArtifacts');
  await db.transaction('rw', artifacts, async (tx) => {
    const table = tx.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName);
    const current = await readValidatedArtifactRecords(tx);
    const currentById = new Map(current.map((record) => [record.id, record]));

    for (const record of legacy) {
      const existing = currentById.get(record.id);
      if (existing) {
        if (!sameStructuredValue(existing, record)) {
          throw new Error(`Legacy artifact conflicts with IndexedDB id: ${record.id}`);
        }
        continue;
      }
      await table.add(record);
    }

    await readValidatedArtifactRecords(tx);
  });
  await removeLegacyArtifactSlotWithVerification();
}

async function readValidatedArtifactRecords(tx?: IndexedDbTransaction): Promise<ArtifactRecord[]> {
  const table = tx ? tx.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName) : artifacts;
  return decodeArtifactRecords(
    await table.toArray() as unknown[],
    'artifactDatabase',
  );
}

async function pruneArtifactDb(tx: IndexedDbTransaction, preserveId: string): Promise<void> {
  const table = tx.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName);
  const orderedIds = await table
    .orderBy('createdAt')
    .reverse()
    .primaryKeys() as string[];
  const preserveRecord = await table.get(preserveId);
  const retainedIds = new Set<string>([preserveId]);
  let retainedBytes = preserveRecord === undefined
    ? 0
    : measureArtifactRecordBytes(preserveRecord);

  for (const id of orderedIds) {
    if (id === preserveId) continue;
    if (retainedIds.size >= ARTIFACT_PERSISTENCE_CONTRACT.maxRecords) break;
    const candidate = await table.get(id);
    if (candidate === undefined) continue;
    const candidateBytes = measureArtifactRecordBytes(candidate);
    if (retainedBytes + candidateBytes > ARTIFACT_MAX_TOTAL_BYTES) break;
    retainedIds.add(id);
    retainedBytes += candidateBytes;
  }
  const staleIds = orderedIds.filter((id) => !retainedIds.has(id));
  if (staleIds.length > 0) await table.bulkDelete(staleIds);
}

async function readLegacyArtifactSlot(): Promise<LegacyArtifactSlot> {
  const storage = getChromeLocalStorage();
  const key = ARTIFACT_PERSISTENCE_CONTRACT.legacyStorageKey;
  const data = await storage.get(key) as Record<string, unknown>;
  return Object.hasOwn(data, key)
    ? { present: true, value: data[key] }
    : { present: false };
}

async function removeLegacyArtifactSlotWithVerification(): Promise<void> {
  const storage = getChromeLocalStorage();
  const key = ARTIFACT_PERSISTENCE_CONTRACT.legacyStorageKey;
  try {
    await storage.remove(key);
  } catch (removeError) {
    let observed: LegacyArtifactSlot;
    try {
      observed = await readLegacyArtifactSlot();
    } catch (verificationError) {
      throw new AggregateError(
        [removeError, verificationError],
        'Artifact legacy migration cleanup outcome is unknown',
      );
    }
    if (!observed.present) return;
    throw new Error('Artifact legacy migration cleanup failed', { cause: removeError });
  }
}

function getChromeLocalStorage(): chrome.storage.LocalStorageArea {
  try {
    const storage = chrome.storage?.local;
    if (
      !storage
      || typeof storage.get !== 'function'
      || typeof storage.remove !== 'function'
    ) {
      throw new Error('chrome.storage.local is unavailable');
    }
    return storage;
  } catch (error) {
    throw new Error('Artifact legacy storage is unavailable', { cause: error });
  }
}

function assertIndexedDbAvailable(): void {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    throw new Error('Artifact IndexedDB is unavailable');
  }
}

async function assertCurrentArtifactDatabaseVersion(): Promise<void> {
  await db.open();
  const actualVersion = db.backendDB().version;
  const expectedVersion = ARTIFACT_PERSISTENCE_CONTRACT.databaseVersion * 10;
  if (actualVersion !== expectedVersion) {
    throw new Error(
      `Artifact database version ${actualVersion / 10} is not supported by version ${ARTIFACT_PERSISTENCE_CONTRACT.databaseVersion}`,
    );
  }
}

function sameStructuredValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((item, index) => sameStructuredValue(item, right[index]));
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  // Chrome storage omits object properties whose value is undefined, while
  // IndexedDB preserves them. Released optional fields therefore compare in
  // their shared structured-data form without weakening real value conflicts.
  const leftKeys = Object.keys(leftRecord)
    .filter((key) => leftRecord[key] !== undefined)
    .sort();
  const rightKeys = Object.keys(rightRecord)
    .filter((key) => rightRecord[key] !== undefined)
    .sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => (
      key === rightKeys[index]
      && sameStructuredValue(leftRecord[key], rightRecord[key])
    ));
}

export { db };
