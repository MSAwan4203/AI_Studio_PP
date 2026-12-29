import {
  SYNC_CURRENT_POINTER_KEY,
  SYNC_GENERATION_FILE_KEYS,
  SYNC_GENERATION_KIND,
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
import {
  StoragePreconditionFailedError,
  type StorageBackend,
  type StorageReadWithMetaResult,
} from './storage-backend';

const GENERATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/i;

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
  parentGenerationId?: string | null;
}

export interface SyncRemoteConflictDetails {
  expectedBaseGenerationId: string | null;
  observedRemoteGenerationId: string;
  observedRemotePublishedAt: number;
  observedRemotePointerEtag: string | null;
}

export class SyncRemoteConflictError extends Error {
  readonly code = 'sync_remote_conflict' as const;

  constructor(
    readonly conflict: SyncRemoteConflictDetails,
    message = 'Remote cloud sync data changed on another device. Download remote changes or confirm a forced upload.',
  ) {
    super(message);
    this.name = 'SyncRemoteConflictError';
  }
}

export interface SyncGenerationUploadOptions {
  now?: () => number;
  createGenerationId?: (createdAt: number) => string;
  /**
   * When provided, enables optimistic base-generation conflict checking before
   * staging files and conditional ETag/pre-publish verification when updating
   * `sync-current.json`. Pass `null` when no remote generation is known yet.
   */
  expectedBaseGenerationId?: string | null;
  expectedBasePointerEtag?: string | null;
}

export interface SyncGenerationUploadResult {
  manifest: SyncGenerationManifest;
  pointer: SyncGenerationPointer;
  pointerEtag: string | null;
}

export interface SyncGenerationReadResult {
  files: ReadonlyMap<SyncFileKey, string>;
  pointer: SyncGenerationPointer;
  pointerEtag: string | null;
}

export async function uploadSyncGeneration(
  backend: StorageBackend,
  sourceFiles: readonly SyncGenerationSourceFile[],
  options: SyncGenerationUploadOptions = {},
): Promise<SyncGenerationManifest> {
  const result = await uploadSyncGenerationWithMeta(backend, sourceFiles, options);
  return result.manifest;
}

export async function uploadSyncGenerationWithMeta(
  backend: StorageBackend,
  sourceFiles: readonly SyncGenerationSourceFile[],
  options: SyncGenerationUploadOptions = {},
): Promise<SyncGenerationUploadResult> {
  validateSourceFiles(sourceFiles);
  const createdAt = options.now?.() ?? Date.now();
  validateTimestamp(createdAt, 'generation createdAt');
  const generationId = options.createGenerationId?.(createdAt) ?? createGenerationId(createdAt);
  validateGenerationId(generationId);

  const optimisticCheckEnabled = options.expectedBaseGenerationId !== undefined;
  const expectedBaseGenerationId = options.expectedBaseGenerationId ?? null;
  const expectedBasePointerEtag = options.expectedBasePointerEtag ?? null;
  let observedBasePointer: SyncGenerationPointer | null = null;
  let observedBaseRaw: string | null = null;
  let observedBaseEtag: string | null = null;

  if (optimisticCheckEnabled) {
    const remote = await readRemotePointerWithMeta(backend);
    if (remote !== null) {
      const parsed = parsePointer(remote.content);
      observedBasePointer = parsed;
      observedBaseRaw = remote.content;
      observedBaseEtag = remote.etag;

      const generationMismatch =
        expectedBaseGenerationId === null || parsed.generationId !== expectedBaseGenerationId;
      const etagMismatch =
        !generationMismatch &&
        typeof expectedBasePointerEtag === 'string' &&
        expectedBasePointerEtag.length > 0 &&
        typeof remote.etag === 'string' &&
        remote.etag.length > 0 &&
        remote.etag !== expectedBasePointerEtag;

      if (generationMismatch || etagMismatch) {
        throw new SyncRemoteConflictError({
          expectedBaseGenerationId,
          observedRemoteGenerationId: parsed.generationId,
          observedRemotePublishedAt: parsed.publishedAt,
          observedRemotePointerEtag: remote.etag,
        });
      }
    }
  }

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
  const pointer: SyncGenerationPointer = observedBasePointer
    ? {
        kind: SYNC_GENERATION_POINTER_KIND,
        schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
        generationId,
        publishedAt: createdAt,
        manifestChecksum,
        parentGenerationId: observedBasePointer.generationId,
      }
    : {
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
  const pointerEtag = await publishPointer(
    backend,
    pointerContent,
    optimisticCheckEnabled
      ? {
          expectedBaseGenerationId,
          expectedBasePointerEtag,
          observedBasePointer,
          observedBaseRaw,
          observedBaseEtag,
          fallbackPublishedAt: createdAt,
        }
      : null,
  );
  return { manifest, pointer, pointerEtag };
}

export async function readCurrentSyncGeneration(
  backend: StorageBackend,
): Promise<ReadonlyMap<SyncFileKey, string> | null> {
  const result = await readCurrentSyncGenerationWithMeta(backend);
  return result ? result.files : null;
}

export async function readCurrentSyncGenerationWithMeta(
  backend: StorageBackend,
): Promise<SyncGenerationReadResult | null> {
  const remotePointer = await readRemotePointerWithMeta(backend);
  if (remotePointer === null) return null;

  const pointer = parsePointer(remotePointer.content);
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

  return {
    files: contents,
    pointer,
    pointerEtag: remotePointer.etag,
  };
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

interface OptimisticPublishContext {
  expectedBaseGenerationId: string | null;
  expectedBasePointerEtag: string | null;
  observedBasePointer: SyncGenerationPointer | null;
  observedBaseRaw: string | null;
  observedBaseEtag: string | null;
  fallbackPublishedAt: number;
}

async function readRemotePointerWithMeta(
  backend: StorageBackend,
): Promise<StorageReadWithMetaResult | null> {
  if (typeof backend.getWithMeta === 'function') {
    return backend.getWithMeta(SYNC_CURRENT_POINTER_KEY);
  }
  const content = await backend.get(SYNC_CURRENT_POINTER_KEY);
  if (content === null) return null;
  return { content, etag: null };
}

async function buildConflictErrorFromCurrentRemote(
  backend: StorageBackend,
  context: OptimisticPublishContext,
): Promise<SyncRemoteConflictError> {
  try {
    const current = await readRemotePointerWithMeta(backend);
    if (current !== null) {
      const parsed = parsePointer(current.content);
      return new SyncRemoteConflictError({
        expectedBaseGenerationId: context.expectedBaseGenerationId,
        observedRemoteGenerationId: parsed.generationId,
        observedRemotePublishedAt: parsed.publishedAt,
        observedRemotePointerEtag: current.etag,
      });
    }
  } catch {
    // Fall through to fail-closed conflict details below; never fall back to overwrite.
  }
  return new SyncRemoteConflictError({
    expectedBaseGenerationId: context.expectedBaseGenerationId,
    observedRemoteGenerationId: context.observedBasePointer?.generationId ?? 'unknown',
    observedRemotePublishedAt:
      context.observedBasePointer?.publishedAt ?? context.fallbackPublishedAt,
    observedRemotePointerEtag: context.observedBaseEtag,
  });
}

async function publishPointer(
  backend: StorageBackend,
  pointerContent: string,
  optimistic: OptimisticPublishContext | null,
): Promise<string | null> {
  const writePointer = async (): Promise<string | null> => {
    if (!optimistic) {
      await backend.put(SYNC_CURRENT_POINTER_KEY, pointerContent);
      return null;
    }

    const expectedEtag: string | null | undefined =
      optimistic.observedBasePointer === null
        ? null
        : (optimistic.observedBaseEtag ?? optimistic.expectedBasePointerEtag ?? undefined);

    if (typeof backend.putConditional === 'function' && expectedEtag !== undefined) {
      const result = await backend.putConditional(SYNC_CURRENT_POINTER_KEY, pointerContent, {
        expectedEtag,
      });
      return result.etag;
    }

    // Backend lacks conditional ETag enforcement (or remote server did not emit an ETag):
    // perform a pre-publish verification read and fail closed if the pointer changed.
    const latest = await readRemotePointerWithMeta(backend);
    if (optimistic.observedBasePointer === null) {
      if (latest !== null) {
        const parsed = parsePointer(latest.content);
        throw new SyncRemoteConflictError({
          expectedBaseGenerationId: optimistic.expectedBaseGenerationId,
          observedRemoteGenerationId: parsed.generationId,
          observedRemotePublishedAt: parsed.publishedAt,
          observedRemotePointerEtag: latest.etag,
        });
      }
    } else if (latest === null || latest.content !== optimistic.observedBaseRaw) {
      if (latest !== null) {
        const parsed = parsePointer(latest.content);
        throw new SyncRemoteConflictError({
          expectedBaseGenerationId: optimistic.expectedBaseGenerationId,
          observedRemoteGenerationId: parsed.generationId,
          observedRemotePublishedAt: parsed.publishedAt,
          observedRemotePointerEtag: latest.etag,
        });
      }
      throw new SyncRemoteConflictError({
        expectedBaseGenerationId: optimistic.expectedBaseGenerationId,
        observedRemoteGenerationId: optimistic.observedBasePointer.generationId,
        observedRemotePublishedAt: optimistic.observedBasePointer.publishedAt,
        observedRemotePointerEtag: null,
      });
    }

    if (typeof backend.putConditional === 'function') {
      const result = await backend.putConditional(SYNC_CURRENT_POINTER_KEY, pointerContent);
      return result.etag;
    }
    await backend.put(SYNC_CURRENT_POINTER_KEY, pointerContent);
    return null;
  };

  try {
    return await writePointer();
  } catch (publishError) {
    if (publishError instanceof SyncRemoteConflictError) {
      throw publishError;
    }
    if (publishError instanceof StoragePreconditionFailedError && optimistic) {
      throw await buildConflictErrorFromCurrentRemote(backend, optimistic);
    }
    let observedPointer: StorageReadWithMetaResult | null;
    try {
      observedPointer = await readRemotePointerWithMeta(backend);
    } catch (verificationError) {
      throw new AggregateError(
        [publishError, verificationError],
        'Sync generation pointer commit outcome is unknown',
      );
    }
    if (observedPointer?.content === pointerContent) return observedPointer.etag;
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
  const pointer: SyncGenerationPointer = {
    kind: SYNC_GENERATION_POINTER_KIND,
    schemaVersion: SYNC_GENERATION_SCHEMA_VERSION,
    generationId,
    publishedAt: validateTimestamp(object.publishedAt, 'Sync generation pointer publishedAt'),
    manifestChecksum: parseSha256Checksum(
      object.manifestChecksum,
      'Sync generation pointer manifestChecksum',
    ),
  };
  if (Object.hasOwn(object, 'parentGenerationId') && object.parentGenerationId !== undefined) {
    if (object.parentGenerationId === null) {
      pointer.parentGenerationId = null;
    } else if (typeof object.parentGenerationId === 'string') {
      validateGenerationId(object.parentGenerationId);
      pointer.parentGenerationId = object.parentGenerationId;
    } else {
      throw new Error('Sync generation pointer parentGenerationId is invalid');
    }
  }
  return pointer;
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
