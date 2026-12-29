import {
  SYNC_CURRENT_POINTER_KEY,
  SYNC_GENERATION_FILE_KEYS,
  SYNC_GENERATION_KEY_PREFIX,
  SYNC_GENERATION_KIND,
  SYNC_GENERATION_MANIFEST_SUFFIX,
  SYNC_GENERATION_POINTER_KIND,
  SYNC_GENERATION_SCHEMA_VERSION,
  getSyncGenerationFileKey,
  getSyncGenerationManifestKey,
  isSyncFileKey,
  type SyncFileKey,
} from './contracts';
import {
  assertSha256Checksum,
  createSha256Checksum,
  createSha256ChecksumFromBytes,
  parseSha256Checksum,
  type Sha256Checksum,
} from './checksum';
import type { StorageBackend, StorageListEntry } from './storage-backend';

const GENERATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/i;
const GENERATED_ID_TIMESTAMP_PATTERN = /^([a-z0-9]{1,12})-[a-f0-9]{32}$/i;

export const DEFAULT_RETAIN_PUBLISHED_GENERATIONS = 3;
export const DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS = 60 * 60 * 1000;
export const DEFAULT_MAX_GC_DELETE_GENERATIONS = 10;

export interface SyncGenerationSourceFile {
  key: SyncFileKey;
  content: string;
}

export type SyncChecksum = Sha256Checksum;

export interface SyncGenerationFileRecord {
  key: SyncFileKey;
  byteLength: number;
  checksum: SyncChecksum;
}

export interface SyncGenerationManifest {
  kind: typeof SYNC_GENERATION_KIND;
  schemaVersion: typeof SYNC_GENERATION_SCHEMA_VERSION;
  generationId: string;
  createdAt: number;
  files: SyncGenerationFileRecord[];
}

export interface SyncGenerationPointer {
  kind: typeof SYNC_GENERATION_POINTER_KIND;
  schemaVersion: typeof SYNC_GENERATION_SCHEMA_VERSION;
  generationId: string;
  publishedAt: number;
  manifestChecksum: SyncChecksum;
}

export interface SyncGenerationGcOptions {
  now?: () => number;
  retainPublishedGenerations?: number;
  unpublishedGraceMs?: number;
  maxDeleteGenerations?: number;
}

export interface SyncGenerationGcResult {
  deletedKeys: string[];
  failedKeys: string[];
}

export interface SyncGenerationUploadOptions {
  now?: () => number;
  createGenerationId?: (createdAt: number) => string;
  gc?: Omit<SyncGenerationGcOptions, 'now'>;
}

export async function uploadSyncGeneration(
  backend: StorageBackend,
  sourceFiles: readonly SyncGenerationSourceFile[],
  options: SyncGenerationUploadOptions = {},
): Promise<SyncGenerationManifest> {
  validateSourceFiles(sourceFiles);
  const createdAt = options.now?.() ?? Date.now();
  validateTimestamp(createdAt, 'generation createdAt');
  const generationId = options.createGenerationId?.(createdAt) ?? createGenerationId(createdAt);
  validateGenerationId(generationId);

  const files = await Promise.all(sourceFiles.map(createFileRecord));
  const manifest: SyncGenerationManifest = {
    kind: SYNC_GENERATION_KIND,
    schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
    generationId,
    createdAt,
    files,
  };
  const manifestContent = JSON.stringify(manifest);
  const manifestChecksum = await createSha256Checksum(manifestContent);
  const pointer: SyncGenerationPointer = {
    kind: SYNC_GENERATION_POINTER_KIND,
    schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
    generationId,
    publishedAt: createdAt,
    manifestChecksum,
  };
  const pointerContent = JSON.stringify(pointer);

  // Keep staging writes ordered. Some WebDAV and cloud backends apply a very
  // small write-concurrency limit; parallel payload uploads can otherwise
  // reject one member of a complete generation with a transient 503. We still
  // attempt every payload so an error reports the full staging outcome, but a
  // failure prevents both manifest and current-pointer publication and triggers
  // best-effort rollback of staged keys.
  const stagedKeys: string[] = [];
  const stagedFailures: Array<{ key: SyncFileKey; reason: unknown }> = [];
  for (const sourceFile of sourceFiles) {
    const remoteKey = getSyncGenerationFileKey(generationId, sourceFile.key);
    stagedKeys.push(remoteKey);
    try {
      await backend.put(remoteKey, sourceFile.content);
    } catch (reason) {
      stagedFailures.push({ key: sourceFile.key, reason });
    }
  }
  if (stagedFailures.length > 0) {
    await rollbackStagedKeys(backend, stagedKeys);
    const detail = stagedFailures
      .map(({ key, reason }) => `${key}: ${errorMessage(reason)}`)
      .join('; ');
    throw new AggregateError(
      stagedFailures.map(({ reason }) => reason),
      detail,
    );
  }

  const manifestKey = getSyncGenerationManifestKey(generationId);
  stagedKeys.push(manifestKey);
  try {
    await backend.put(manifestKey, manifestContent);
  } catch (manifestError) {
    await rollbackStagedKeys(backend, stagedKeys);
    throw manifestError;
  }

  await publishPointer(backend, pointerContent);
  await bestEffortGarbageCollect(backend, generationId, {
    ...options.gc,
    now: options.now ?? (() => Date.now()),
  });
  return manifest;
}

export async function garbageCollectSyncGenerations(
  backend: StorageBackend,
  activeGenerationId: string,
  options: SyncGenerationGcOptions = {},
): Promise<SyncGenerationGcResult> {
  validateGenerationId(activeGenerationId);
  const now = options.now?.() ?? Date.now();
  validateTimestamp(now, 'gc now');
  const retainPublished = Math.max(
    0,
    Math.floor(options.retainPublishedGenerations ?? DEFAULT_RETAIN_PUBLISHED_GENERATIONS),
  );
  const unpublishedGraceMs = Math.max(
    0,
    Math.floor(options.unpublishedGraceMs ?? DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS),
  );
  const maxDeleteGenerations = Math.max(
    0,
    Math.floor(options.maxDeleteGenerations ?? DEFAULT_MAX_GC_DELETE_GENERATIONS),
  );

  if (maxDeleteGenerations === 0) {
    return { deletedKeys: [], failedKeys: [] };
  }

  const entries = await backend.list(SYNC_GENERATION_KEY_PREFIX);
  const groups = groupGenerationEntries(entries);

  const publishedGroups: GenerationGroup[] = [];
  const unpublishedGroups: GenerationGroup[] = [];

  for (const group of groups.values()) {
    if (group.generationId === activeGenerationId) continue;
    if (group.hasManifest) {
      publishedGroups.push(group);
    } else {
      unpublishedGroups.push(group);
    }
  }

  publishedGroups.sort(compareGenerationGroupsNewestFirst);
  const expiredPublished = publishedGroups.slice(retainPublished);
  const expiredUnpublished = unpublishedGroups.filter(
    (group) => group.timestamp !== null && now - group.timestamp >= unpublishedGraceMs,
  );

  const expired = [...expiredPublished, ...expiredUnpublished]
    .sort(compareGenerationGroupsOldestFirst)
    .slice(0, maxDeleteGenerations);

  const deletedKeys: string[] = [];
  const failedKeys: string[] = [];

  for (const group of expired) {
    const orderedKeys = [...group.payloadKeys, ...(group.manifestKey ? [group.manifestKey] : [])];
    for (const key of orderedKeys) {
      try {
        await backend.delete(key);
        deletedKeys.push(key);
      } catch (error) {
        failedKeys.push(key);
        console.warn(`[sync] Failed to delete expired generation key ${key}:`, error);
      }
    }
  }

  return { deletedKeys, failedKeys };
}

export async function readCurrentSyncGeneration(
  backend: StorageBackend,
): Promise<ReadonlyMap<SyncFileKey, string> | null> {
  const pointerContent = await backend.get(SYNC_CURRENT_POINTER_KEY);
  if (pointerContent === null) return null;

  const pointer = parsePointer(pointerContent);
  const manifestKey = getSyncGenerationManifestKey(pointer.generationId);
  const manifestContent = await backend.get(manifestKey);
  if (manifestContent === null) {
    throw new Error(`Sync generation manifest is missing: ${manifestKey}`);
  }
  await assertSha256Checksum('Sync generation manifest', manifestContent, pointer.manifestChecksum);

  const manifest = parseManifest(manifestContent);
  if (manifest.generationId !== pointer.generationId) {
    throw new Error('Sync generation pointer and manifest IDs do not match');
  }

  // Read the generation in the same bounded order as it was staged. A
  // low-concurrency WebDAV or cloud backend can reject one of six simultaneous
  // payload reads with a transient 503. All files are still validated before
  // this complete snapshot is returned to the local-apply caller.
  const contents = new Map<SyncFileKey, string>();
  for (const file of manifest.files) {
    const remoteKey = getSyncGenerationFileKey(manifest.generationId, file.key);
    const content = await backend.get(remoteKey);
    if (content === null) throw new Error(`Sync generation file is missing: ${file.key}`);
    const byteLength = new TextEncoder().encode(content).byteLength;
    if (byteLength !== file.byteLength) {
      throw new Error(`Sync generation file size does not match: ${file.key}`);
    }
    await assertSha256Checksum(`Sync generation file ${file.key}`, content, file.checksum);
    contents.set(file.key, content);
  }

  return contents;
}

async function createFileRecord(
  sourceFile: SyncGenerationSourceFile,
): Promise<SyncGenerationFileRecord> {
  const bytes = new TextEncoder().encode(sourceFile.content);
  return {
    key: sourceFile.key,
    byteLength: bytes.byteLength,
    checksum: await createSha256ChecksumFromBytes(bytes),
  };
}

async function rollbackStagedKeys(backend: StorageBackend, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    try {
      await backend.delete(key);
    } catch (error) {
      console.warn(`[sync] Failed to roll back staged key ${key}:`, error);
    }
  }
}

async function bestEffortGarbageCollect(
  backend: StorageBackend,
  activeGenerationId: string,
  options: SyncGenerationGcOptions,
): Promise<void> {
  try {
    await garbageCollectSyncGenerations(backend, activeGenerationId, options);
  } catch (error) {
    console.warn('[sync] Post-publish generation cleanup failed:', error);
  }
}

interface GenerationGroup {
  generationId: string;
  hasManifest: boolean;
  manifestKey: string | null;
  payloadKeys: string[];
  timestamp: number | null;
}

function groupGenerationEntries(
  entries: readonly StorageListEntry[],
): Map<string, GenerationGroup> {
  const raw = new Map<
    string,
    {
      manifestKey: string | null;
      payloadKeys: Set<string>;
      latestModifiedAt: number | null;
    }
  >();

  for (const entry of entries) {
    const parsed = parseGenerationKey(entry.key);
    if (!parsed) continue;
    let bucket = raw.get(parsed.generationId);
    if (!bucket) {
      bucket = { manifestKey: null, payloadKeys: new Set(), latestModifiedAt: null };
      raw.set(parsed.generationId, bucket);
    }
    if (parsed.isManifest) {
      bucket.manifestKey = entry.key;
    } else {
      bucket.payloadKeys.add(entry.key);
    }
    if (typeof entry.modifiedAt === 'number' && Number.isFinite(entry.modifiedAt)) {
      bucket.latestModifiedAt =
        bucket.latestModifiedAt === null
          ? entry.modifiedAt
          : Math.max(bucket.latestModifiedAt, entry.modifiedAt);
    }
  }

  const groups = new Map<string, GenerationGroup>();
  for (const [generationId, bucket] of raw.entries()) {
    const timestamp = bucket.latestModifiedAt ?? parseGenerationIdTimestamp(generationId);
    groups.set(generationId, {
      generationId,
      hasManifest: bucket.manifestKey !== null,
      manifestKey: bucket.manifestKey,
      payloadKeys: Array.from(bucket.payloadKeys),
      timestamp,
    });
  }
  return groups;
}

function parseGenerationKey(key: string): { generationId: string; isManifest: boolean } | null {
  if (!key.startsWith(SYNC_GENERATION_KEY_PREFIX)) return null;
  const remainder = key.slice(SYNC_GENERATION_KEY_PREFIX.length);
  const separatorIndex = remainder.lastIndexOf('--');
  if (separatorIndex <= 0) return null;
  const generationId = remainder.slice(0, separatorIndex);
  const suffix = remainder.slice(separatorIndex + 2);
  if (!GENERATION_ID_PATTERN.test(generationId)) return null;
  if (suffix === SYNC_GENERATION_MANIFEST_SUFFIX) {
    return { generationId, isManifest: true };
  }
  if (isSyncFileKey(suffix)) {
    return { generationId, isManifest: false };
  }
  return null;
}

function parseGenerationIdTimestamp(generationId: string): number | null {
  const match = GENERATED_ID_TIMESTAMP_PATTERN.exec(generationId);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 36);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function compareGenerationGroupsNewestFirst(left: GenerationGroup, right: GenerationGroup): number {
  const leftTime = left.timestamp ?? Number.NEGATIVE_INFINITY;
  const rightTime = right.timestamp ?? Number.NEGATIVE_INFINITY;
  if (rightTime !== leftTime) return rightTime - leftTime;
  return right.generationId.localeCompare(left.generationId);
}

function compareGenerationGroupsOldestFirst(left: GenerationGroup, right: GenerationGroup): number {
  return compareGenerationGroupsNewestFirst(right, left);
}

async function publishPointer(backend: StorageBackend, pointerContent: string): Promise<void> {
  try {
    await backend.put(SYNC_CURRENT_POINTER_KEY, pointerContent);
  } catch (publishError) {
    let observedPointer: string | null;
    try {
      observedPointer = await backend.get(SYNC_CURRENT_POINTER_KEY);
    } catch (verificationError) {
      throw new AggregateError(
        [publishError, verificationError],
        'Sync generation pointer commit outcome is unknown',
      );
    }
    if (observedPointer === pointerContent) return;
    throw publishError;
  }
}

function createGenerationId(createdAt: number): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.getRandomValues !== 'function') {
    throw new Error('Web Crypto random values are required for sync generations');
  }
  const entropy = cryptoApi.getRandomValues(new Uint8Array(16));
  const suffix = Array.from(entropy, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${createdAt.toString(36)}-${suffix}`;
}

function validateSourceFiles(sourceFiles: readonly SyncGenerationSourceFile[]): void {
  if (sourceFiles.length !== SYNC_GENERATION_FILE_KEYS.length) {
    throw new Error(`Sync generation must contain ${SYNC_GENERATION_FILE_KEYS.length} files`);
  }
  const keys = new Set<SyncFileKey>();
  sourceFiles.forEach((file, index) => {
    if (!isSyncFileKey(file.key)) throw new Error(`Unsupported sync file key: ${String(file.key)}`);
    if (keys.has(file.key)) throw new Error(`Duplicate sync file key: ${file.key}`);
    if (file.key !== SYNC_GENERATION_FILE_KEYS[index]) {
      throw new Error(`Sync generation file order is invalid at index ${index}`);
    }
    if (typeof file.content !== 'string')
      throw new Error(`Sync file content must be a string: ${file.key}`);
    keys.add(file.key);
  });
  for (const requiredKey of SYNC_GENERATION_FILE_KEYS) {
    if (!keys.has(requiredKey)) throw new Error(`Sync generation file is missing: ${requiredKey}`);
  }
}

function parsePointer(content: string): SyncGenerationPointer {
  const object = parseObject(content, 'Sync generation pointer');
  if (object.kind !== SYNC_GENERATION_POINTER_KIND) {
    throw new Error('Sync generation pointer kind is not supported');
  }
  if (object.schemaVersion !== SYNC_GENERATION_SCHEMA_VERSION) {
    throw new Error('Sync generation pointer schema is not supported');
  }
  const generationId = requiredString(object.generationId, 'Sync generation pointer generationId');
  validateGenerationId(generationId);
  return {
    kind: SYNC_GENERATION_POINTER_KIND,
    schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
    generationId,
    publishedAt: validateTimestamp(object.publishedAt, 'Sync generation pointer publishedAt'),
    manifestChecksum: parseSha256Checksum(
      object.manifestChecksum,
      'Sync generation pointer manifestChecksum',
    ),
  };
}

function parseManifest(content: string): SyncGenerationManifest {
  const object = parseObject(content, 'Sync generation manifest');
  if (object.kind !== SYNC_GENERATION_KIND) {
    throw new Error('Sync generation manifest kind is not supported');
  }
  if (object.schemaVersion !== SYNC_GENERATION_SCHEMA_VERSION) {
    throw new Error('Sync generation manifest schema is not supported');
  }
  const generationId = requiredString(object.generationId, 'Sync generation manifest generationId');
  validateGenerationId(generationId);
  if (!Array.isArray(object.files))
    throw new Error('Sync generation manifest files must be an array');
  const files = object.files.map((value, index) => parseFileRecord(value, index));
  validateSourceFiles(files.map((file) => ({ key: file.key, content: '' })));
  return {
    kind: SYNC_GENERATION_KIND,
    schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
    generationId,
    createdAt: validateTimestamp(object.createdAt, 'Sync generation manifest createdAt'),
    files,
  };
}

function parseFileRecord(value: unknown, index: number): SyncGenerationFileRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Sync generation manifest files[${index}] must be an object`);
  }
  const object = value as Record<string, unknown>;
  if (!isSyncFileKey(object.key)) {
    throw new Error(`Sync generation manifest files[${index}].key is not supported`);
  }
  const byteLength = object.byteLength;
  if (!Number.isSafeInteger(byteLength) || (byteLength as number) < 0) {
    throw new Error(`Sync generation manifest files[${index}].byteLength is invalid`);
  }
  return {
    key: object.key,
    byteLength: byteLength as number,
    checksum: parseSha256Checksum(
      object.checksum,
      `Sync generation manifest files[${index}].checksum`,
    ),
  };
}

function parseObject(content: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is required`);
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateGenerationId(generationId: string): void {
  if (!GENERATION_ID_PATTERN.test(generationId)) throw new Error('Sync generation ID is invalid');
}

function validateTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} is invalid`);
  return value as number;
}
