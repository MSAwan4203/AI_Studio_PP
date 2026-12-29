import {
  SYNC_CURRENT_POINTER_KEY,
  SYNC_GENERATION_FILE_KEYS,
  SYNC_GENERATION_KIND,
  SYNC_GENERATION_POINTER_KIND,
  SYNC_GENERATION_SCHEMA_VERSION,
  getSyncGenerationFileKey,
  getSyncGenerationManifestKey,
  isOwnedSyncRemoteKey,
  isSyncFileKey,
  parseSyncGenerationKey,
  type SyncFileKey,
} from './contracts';
import {
  assertSha256Checksum,
  createSha256Checksum,
  createSha256ChecksumFromBytes,
  parseSha256Checksum,
  type Sha256Checksum,
} from './checksum';
import type { StorageBackend } from './storage-backend';

const GENERATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/i;

export const DEFAULT_RETAINED_PRIOR_GENERATIONS = 2;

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

export interface SyncGenerationPruneFailure {
  key: string;
  reason: unknown;
}

export interface SyncGenerationPruneResult {
  prunedGenerationIds: string[];
  deletedKeys: string[];
  failedKeys: SyncGenerationPruneFailure[];
}

export interface SyncGenerationPruneWarning {
  message: string;
  failedKeys: string[];
  cause: unknown;
}

export interface DeleteRemoteBackupResult {
  deletedCount: number;
  deletedKeys: string[];
}

export interface SyncGenerationUploadOptions {
  now?: () => number;
  createGenerationId?: (createdAt: number) => string;
  /** Number of newest prior generations to retain alongside the active generation. Defaults to 2. */
  retainPriorGenerations?: number;
  /** Non-fatal warning callback invoked if post-upload pruning fails partially or completely. */
  onPruneWarning?: (warning: SyncGenerationPruneWarning) => void;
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
  // failure prevents both manifest and current-pointer publication.
  const stagedFailures: Array<{ key: SyncFileKey; reason: unknown }> = [];
  for (const sourceFile of sourceFiles) {
    try {
      await backend.put(getSyncGenerationFileKey(generationId, sourceFile.key), sourceFile.content);
    } catch (reason) {
      stagedFailures.push({ key: sourceFile.key, reason });
    }
  }
  if (stagedFailures.length > 0) {
    const detail = stagedFailures
      .map(({ key, reason }) => `${key}: ${errorMessage(reason)}`)
      .join('; ');
    throw new AggregateError(
      stagedFailures.map(({ reason }) => reason),
      detail,
    );
  }

  await backend.put(getSyncGenerationManifestKey(generationId), manifestContent);
  await publishPointer(backend, pointerContent);

  const retainPriorGenerations = normalizeRetainPriorGenerations(options.retainPriorGenerations);
  try {
    const pruneResult = await pruneOldSyncGenerations(backend, generationId, {
      retainPriorGenerations,
    });
    if (pruneResult.failedKeys.length > 0) {
      const failedKeys = pruneResult.failedKeys.map((entry) => entry.key);
      const detail = pruneResult.failedKeys
        .map(({ key, reason }) => `${key}: ${errorMessage(reason)}`)
        .join('; ');
      const message = `Failed to prune some old sync generation files: ${detail}`;
      const cause = new AggregateError(
        pruneResult.failedKeys.map((entry) => entry.reason),
        message,
      );
      reportPruneWarning(options.onPruneWarning, { message, failedKeys, cause });
    }
  } catch (cause) {
    const message = `Failed to prune old sync generations: ${errorMessage(cause)}`;
    reportPruneWarning(options.onPruneWarning, { message, failedKeys: [], cause });
  }

  return manifest;
}

export async function pruneOldSyncGenerations(
  backend: StorageBackend,
  activeGenerationId: string,
  options: { retainPriorGenerations?: number } = {},
): Promise<SyncGenerationPruneResult> {
  validateGenerationId(activeGenerationId);
  const retainPriorGenerations = normalizeRetainPriorGenerations(options.retainPriorGenerations);
  const remoteKeys = await backend.list();

  const keysByGeneration = new Map<string, string[]>();
  for (const key of remoteKeys) {
    const parsed = parseSyncGenerationKey(key);
    if (!parsed || parsed.generationId === activeGenerationId) continue;
    const bucket = keysByGeneration.get(parsed.generationId);
    if (bucket) {
      if (!bucket.includes(key)) bucket.push(key);
    } else {
      keysByGeneration.set(parsed.generationId, [key]);
    }
  }

  const priorGenerationIds = Array.from(keysByGeneration.keys());
  if (priorGenerationIds.length <= retainPriorGenerations) {
    return { prunedGenerationIds: [], deletedKeys: [], failedKeys: [] };
  }

  const ranked = await rankPriorGenerationsNewestFirst(
    backend,
    priorGenerationIds,
    keysByGeneration,
  );
  const toPrune = ranked.slice(retainPriorGenerations);

  const prunedGenerationIds: string[] = [];
  const deletedKeys: string[] = [];
  const failedKeys: SyncGenerationPruneFailure[] = [];

  for (const generationId of toPrune) {
    const keys = orderGenerationKeysForDeletion(
      generationId,
      keysByGeneration.get(generationId) ?? [],
    );
    let generationHadFailure = false;
    for (const key of keys) {
      try {
        await backend.delete(key);
        deletedKeys.push(key);
      } catch (reason) {
        generationHadFailure = true;
        failedKeys.push({ key, reason });
      }
    }
    if (!generationHadFailure) {
      prunedGenerationIds.push(generationId);
    }
  }

  return { prunedGenerationIds, deletedKeys, failedKeys };
}

export async function deleteAllRemoteSyncBackups(
  backend: StorageBackend,
): Promise<DeleteRemoteBackupResult> {
  const remoteKeys = await backend.list();
  const ownedKeys = Array.from(new Set(remoteKeys.filter(isOwnedSyncRemoteKey)));
  if (ownedKeys.length === 0) {
    return { deletedCount: 0, deletedKeys: [] };
  }

  const hasPointer = ownedKeys.includes(SYNC_CURRENT_POINTER_KEY);
  const remainingKeys = ownedKeys.filter((key) => key !== SYNC_CURRENT_POINTER_KEY);
  const deletedKeys: string[] = [];

  // Delete sync-current.json first so readers never observe a half-deleted generation.
  if (hasPointer) {
    await backend.delete(SYNC_CURRENT_POINTER_KEY);
    deletedKeys.push(SYNC_CURRENT_POINTER_KEY);
  }

  const failures: Array<{ key: string; reason: unknown }> = [];
  for (const key of remainingKeys) {
    try {
      await backend.delete(key);
      deletedKeys.push(key);
    } catch (reason) {
      failures.push({ key, reason });
    }
  }

  if (failures.length > 0) {
    const detail = failures.map(({ key, reason }) => `${key}: ${errorMessage(reason)}`).join('; ');
    throw new AggregateError(
      failures.map(({ reason }) => reason),
      `Failed to delete ${failures.length} remote backup file(s): ${detail}`,
    );
  }

  return { deletedCount: deletedKeys.length, deletedKeys };
}

async function rankPriorGenerationsNewestFirst(
  backend: StorageBackend,
  generationIds: readonly string[],
  keysByGeneration: ReadonlyMap<string, readonly string[]>,
): Promise<string[]> {
  const scored: Array<{ generationId: string; timestamp: number }> = [];
  for (const generationId of generationIds) {
    const keys = keysByGeneration.get(generationId) ?? [];
    const manifestKey = getSyncGenerationManifestKey(generationId);
    let timestamp = 0;
    if (keys.includes(manifestKey)) {
      timestamp = await readGenerationTimestamp(backend, generationId, manifestKey);
    }
    scored.push({ generationId, timestamp });
  }
  scored.sort((left, right) => {
    if (right.timestamp !== left.timestamp) return right.timestamp - left.timestamp;
    return left.generationId < right.generationId
      ? 1
      : left.generationId > right.generationId
        ? -1
        : 0;
  });
  return scored.map((entry) => entry.generationId);
}

async function readGenerationTimestamp(
  backend: StorageBackend,
  generationId: string,
  manifestKey: string,
): Promise<number> {
  try {
    const content = await backend.get(manifestKey);
    if (content !== null) {
      const parsed = JSON.parse(content) as { createdAt?: unknown };
      if (Number.isSafeInteger(parsed?.createdAt) && (parsed.createdAt as number) >= 0) {
        return parsed.createdAt as number;
      }
    }
  } catch {
    // Fall back to ID prefix timestamp if manifest is unreadable.
  }
  return parseTimestampPrefixFromGenerationId(generationId);
}

function parseTimestampPrefixFromGenerationId(generationId: string): number {
  const dashIndex = generationId.indexOf('-');
  if (dashIndex <= 0) return 0;
  const prefix = generationId.slice(0, dashIndex);
  if (!/^[0-9a-z]+$/i.test(prefix)) return 0;
  const parsed = Number.parseInt(prefix, 36);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function orderGenerationKeysForDeletion(generationId: string, keys: readonly string[]): string[] {
  const manifestKey = getSyncGenerationManifestKey(generationId);
  const rest = keys.filter((key) => key !== manifestKey);
  return keys.includes(manifestKey) ? [manifestKey, ...rest] : rest;
}

function normalizeRetainPriorGenerations(value: number | undefined): number {
  if (value === undefined) return DEFAULT_RETAINED_PRIOR_GENERATIONS;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('retainPriorGenerations must be a non-negative safe integer');
  }
  return value;
}

function reportPruneWarning(
  callback: ((warning: SyncGenerationPruneWarning) => void) | undefined,
  warning: SyncGenerationPruneWarning,
): void {
  if (callback) {
    callback(warning);
    return;
  }
  console.warn(`[AI Studio++] ${warning.message}`, warning.cause);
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
