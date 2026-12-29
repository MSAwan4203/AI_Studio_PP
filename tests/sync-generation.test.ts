import { describe, expect, it, vi } from 'vitest';
import {
  SYNC_CURRENT_POINTER_KEY,
  SYNC_GENERATION_FILE_KEYS,
  getSyncGenerationFileKey,
  getSyncGenerationManifestKey,
} from '../core/sync/contracts';
import {
  DEFAULT_RETAIN_PUBLISHED_GENERATIONS,
  DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS,
  garbageCollectSyncGenerations,
  readCurrentSyncGeneration,
  uploadSyncGeneration,
  type SyncGenerationSourceFile,
} from '../core/sync/generation';
import { serializeSyncDataSnapshot, type SyncDataSnapshot } from '../core/sync/snapshot';
import type { StorageBackend, StorageListEntry } from '../core/sync/storage-backend';
import { SYNC_GENERATION_V1_FIXTURE } from './fixtures/persistence-contract/sync';

const GENERATION_ID = 'generation-test-1';
const CREATED_AT = 1_700_000_000_000;
const REMOTE_WRITE_COUNT = SYNC_GENERATION_FILE_KEYS.length + 2;

describe('sync generation publication', () => {
  it('creates a safe unique generation ID through the production entropy path', async () => {
    const backend = new MemoryStorageBackend();
    const manifest = await uploadSyncGeneration(backend, sourceFiles('default-id'));

    expect(manifest.generationId).toMatch(/^[a-z0-9]+-[a-f0-9]{32}$/);
    expect(backend.store.has(getSyncGenerationManifestKey(manifest.generationId))).toBe(true);
  });

  it('serializes exactly one payload for every logical sync file', () => {
    const snapshot: SyncDataSnapshot = {
      memories: [],
      skills: [],
      skillSources: [],
      presets: [],
      projectContext: { schemaVersion: 2, projects: [], conversations: [], pendingProjectId: null },
      savedItems: { schemaVersion: 1, items: [] },
    };

    expect(serializeSyncDataSnapshot(snapshot)).toEqual([
      { key: 'memories.json', content: '[]' },
      { key: 'skills.json', content: '[]' },
      { key: 'skill-sources.json', content: '[]' },
      { key: 'presets.json', content: '[]' },
      {
        key: 'project-context.json',
        content: '{"schemaVersion":2,"projects":[],"conversations":[],"pendingProjectId":null}',
      },
      { key: 'saved-items.json', content: '{"schemaVersion":1,"items":[]}' },
    ]);
    expect(() => serializeSyncDataSnapshot({ ...snapshot, projectContext: null })).toThrow(
      'Project context is required',
    );
    expect(() => serializeSyncDataSnapshot({ ...snapshot, savedItems: null })).toThrow(
      'Saved items are required',
    );
  });

  it('publishes complete data before the manifest and current pointer', async () => {
    const backend = new MemoryStorageBackend();
    const files = sourceFiles('新一代 🚀');
    const manifest = await upload(backend, files, GENERATION_ID);
    const dataKeys = SYNC_GENERATION_FILE_KEYS.map((key) =>
      getSyncGenerationFileKey(GENERATION_ID, key),
    );
    const manifestKey = getSyncGenerationManifestKey(GENERATION_ID);

    expect(backend.putCalls).toEqual([...dataKeys, manifestKey, SYNC_CURRENT_POINTER_KEY]);
    for (const key of dataKeys) {
      expect(backend.events.indexOf(`complete:${key}`)).toBeLessThan(
        backend.events.indexOf(`start:${manifestKey}`),
      );
    }
    expect(backend.events.indexOf(`complete:${manifestKey}`)).toBeLessThan(
      backend.events.indexOf(`start:${SYNC_CURRENT_POINTER_KEY}`),
    );
    expect(manifest.files.map((file) => file.key)).toEqual(SYNC_GENERATION_FILE_KEYS);
    expect(manifest.files.every((file) => file.checksum.algorithm === 'sha256')).toBe(true);
    expect(manifest.files.every((file) => /^[a-f0-9]{64}$/.test(file.checksum.value))).toBe(true);
    expect(manifest.files[0].byteLength).toBe(
      new TextEncoder().encode(files[0].content).byteLength,
    );
    expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
      sourceFileRecord(files),
    );
    expect(SYNC_GENERATION_FILE_KEYS.some((key) => backend.store.has(key))).toBe(false);
  });

  it.each(Array.from({ length: REMOTE_WRITE_COUNT }, (_, index) => index))(
    'keeps the previous generation authoritative when remote write %i fails',
    async (failureIndex) => {
      const backend = new MemoryStorageBackend();
      const previousFiles = sourceFiles('previous');
      await upload(backend, previousFiles, 'generation-previous');
      const previousPointer = backend.store.get(SYNC_CURRENT_POINTER_KEY);
      backend.resetTrace();
      backend.failBeforePutAt = failureIndex;

      await expect(
        upload(backend, sourceFiles('candidate'), 'generation-candidate'),
      ).rejects.toThrow();
      expect(backend.store.get(SYNC_CURRENT_POINTER_KEY)).toBe(previousPointer);
      expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
        sourceFileRecord(previousFiles),
      );
      expect(SYNC_GENERATION_FILE_KEYS.some((key) => backend.store.has(key))).toBe(false);
    },
  );

  it.each(Array.from({ length: REMOTE_WRITE_COUNT - 1 }, (_, index) => index))(
    'keeps the previous generation authoritative when remote write %i commits but loses its response',
    async (failureIndex) => {
      const backend = new MemoryStorageBackend();
      const previousFiles = sourceFiles('previous');
      await upload(backend, previousFiles, 'generation-previous');
      const previousPointer = backend.store.get(SYNC_CURRENT_POINTER_KEY);
      backend.resetTrace();
      backend.commitThenFailAt = failureIndex;

      await expect(
        upload(backend, sourceFiles('candidate'), 'generation-candidate'),
      ).rejects.toThrow();
      expect(backend.store.get(SYNC_CURRENT_POINTER_KEY)).toBe(previousPointer);
      expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
        sourceFileRecord(previousFiles),
      );
    },
  );

  it('settles every staged write before reporting a staged failure', async () => {
    const backend = new MemoryStorageBackend();
    backend.failBeforePutAt = 0;

    await expect(upload(backend, sourceFiles('candidate'), GENERATION_ID)).rejects.toThrow();
    expect(backend.putCalls).toHaveLength(SYNC_GENERATION_FILE_KEYS.length);
    expect(backend.events.filter((event) => event.startsWith('complete:'))).toHaveLength(
      SYNC_GENERATION_FILE_KEYS.length - 1,
    );
  });

  it('serializes staging writes before publishing the generation', async () => {
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    const backend: StorageBackend = {
      async test() {},
      async ensureStore() {},
      async get() {
        return null;
      },
      async put() {
        activeWrites += 1;
        maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        activeWrites -= 1;
      },
      async list() {
        return [];
      },
      async delete() {},
    };

    await expect(
      uploadSyncGeneration(backend, sourceFiles('serialized'), {
        now: () => CREATED_AT,
        createGenerationId: () => GENERATION_ID,
      }),
    ).resolves.toBeDefined();
    expect(maximumActiveWrites).toBe(1);
  });

  it('turns a synchronous backend throw into one settled staged failure', async () => {
    const putCalls: string[] = [];
    const backend: StorageBackend = {
      async test() {},
      async ensureStore() {},
      async get() {
        return null;
      },
      put(key) {
        putCalls.push(key);
        if (putCalls.length === 1) throw new Error('Injected synchronous failure');
        return Promise.resolve();
      },
      async list() {
        return [];
      },
      async delete() {},
    };

    await expect(
      uploadSyncGeneration(backend, sourceFiles('candidate'), {
        now: () => CREATED_AT,
        createGenerationId: () => GENERATION_ID,
      }),
    ).rejects.toThrow('memories.json: Injected synchronous failure');
    expect(putCalls).toHaveLength(SYNC_GENERATION_FILE_KEYS.length);
  });

  it('accepts a pointer write whose response was lost after commit', async () => {
    const backend = new MemoryStorageBackend();
    backend.commitThenFailAt = SYNC_GENERATION_FILE_KEYS.length + 1;

    await expect(upload(backend, sourceFiles('committed'), GENERATION_ID)).resolves.toBeDefined();
    expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
      sourceFileRecord(sourceFiles('committed')),
    );
  });

  it('reports an indeterminate pointer commit when publish and read-back fail', async () => {
    const backend = new MemoryStorageBackend();
    backend.failBeforePutAt = SYNC_GENERATION_FILE_KEYS.length + 1;
    backend.failGets.add(SYNC_CURRENT_POINTER_KEY);

    await expect(upload(backend, sourceFiles('unknown'), GENERATION_ID)).rejects.toThrow(
      'Sync generation pointer commit outcome is unknown',
    );
  });

  it('allows concurrent publishers to expose only one complete generation', async () => {
    const backend = new MemoryStorageBackend();
    const first = sourceFiles('first');
    const second = sourceFiles('second');
    await Promise.all([
      upload(backend, first, 'generation-first'),
      upload(backend, second, 'generation-second'),
    ]);

    const downloaded = Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? []);
    expect([sourceFileRecord(first), sourceFileRecord(second)]).toContainEqual(downloaded);
  });

  it('rolls back partially uploaded payload keys when a later payload write throws', async () => {
    const backend = new MemoryStorageBackend();
    await upload(backend, sourceFiles('previous'), 'generation-previous');
    backend.resetTrace();
    backend.failBeforePutAt = 3;

    await expect(
      upload(backend, sourceFiles('candidate'), 'generation-candidate'),
    ).rejects.toThrow();

    const candidateKeys = SYNC_GENERATION_FILE_KEYS.map((key) =>
      getSyncGenerationFileKey('generation-candidate', key),
    );
    for (const key of candidateKeys) {
      expect(backend.store.has(key)).toBe(false);
    }
    expect(backend.deleteCalls).toEqual(candidateKeys);
    // Previous generation remains completely intact.
    expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
      sourceFileRecord(sourceFiles('previous')),
    );
  });

  it('rolls back all staged payload keys when manifest write fails and preserves the original error even if delete fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const backend = new MemoryStorageBackend();
      backend.failBeforePutAt = SYNC_GENERATION_FILE_KEYS.length;
      backend.failDeletes.add(
        getSyncGenerationFileKey('generation-manifest-fail', SYNC_GENERATION_FILE_KEYS[1]),
      );

      await expect(
        upload(backend, sourceFiles('candidate'), 'generation-manifest-fail'),
      ).rejects.toThrow('Injected put failure');

      expect(
        backend.store.has(
          getSyncGenerationFileKey('generation-manifest-fail', SYNC_GENERATION_FILE_KEYS[0]),
        ),
      ).toBe(false);
      expect(
        backend.store.has(
          getSyncGenerationFileKey('generation-manifest-fail', SYNC_GENERATION_FILE_KEYS[2]),
        ),
      ).toBe(false);
      expect(backend.store.has(getSyncGenerationManifestKey('generation-manifest-fail'))).toBe(
        false,
      );
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('sync generation post-publish garbage collection', () => {
  it('retains the active generation and configured recent published generations while pruning older ones', async () => {
    let clock = CREATED_AT;
    const backend = new MemoryStorageBackend(() => clock);

    // Upload 6 generations sequentially (default retention = 3 recent + 1 active = 4 kept).
    const ids = ['gen-1', 'gen-2', 'gen-3', 'gen-4', 'gen-5', 'gen-6'];
    for (const id of ids) {
      clock += 10_000;
      await uploadSyncGeneration(backend, sourceFiles(id), {
        now: () => clock,
        createGenerationId: () => id,
      });
    }

    expect(DEFAULT_RETAIN_PUBLISHED_GENERATIONS).toBe(3);
    // gen-1 and gen-2 should be deleted; gen-3, gen-4, gen-5 (3 recent) and gen-6 (active) remain.
    for (const prunedId of ['gen-1', 'gen-2']) {
      expect(backend.store.has(getSyncGenerationManifestKey(prunedId))).toBe(false);
      for (const fileKey of SYNC_GENERATION_FILE_KEYS) {
        expect(backend.store.has(getSyncGenerationFileKey(prunedId, fileKey))).toBe(false);
      }
    }
    for (const keptId of ['gen-3', 'gen-4', 'gen-5', 'gen-6']) {
      expect(backend.store.has(getSyncGenerationManifestKey(keptId))).toBe(true);
      for (const fileKey of SYNC_GENERATION_FILE_KEYS) {
        expect(backend.store.has(getSyncGenerationFileKey(keptId, fileKey))).toBe(true);
      }
    }
    expect(backend.store.has(SYNC_CURRENT_POINTER_KEY)).toBe(true);
  });

  it('skips young unpublished generations, deletes aged unpublished orphans, and preserves non-generation files', async () => {
    let clock = CREATED_AT;
    const backend = new MemoryStorageBackend(() => clock);

    // Seed legacy unprefixed files and unrelated user files.
    backend.setObject('memories.json', '[]', clock - 10 * DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS);
    backend.setObject(
      'custom-notes.txt',
      'keep me',
      clock - 10 * DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS,
    );
    backend.setObject(
      'sync-generation-weird--other.txt',
      'keep me',
      clock - 10 * DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS,
    );

    // Seed an aged unpublished orphan (> 1 hour old, no manifest).
    const agedOrphanKey = getSyncGenerationFileKey('orphan-old', 'memories.json');
    backend.setObject(agedOrphanKey, '[]', clock - DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS - 1_000);

    // Seed a young unpublished orphan (< 1 hour old, e.g. another device uploading).
    const youngOrphanKey = getSyncGenerationFileKey('orphan-young', 'memories.json');
    backend.setObject(youngOrphanKey, '[]', clock - 60_000);

    // Seed an unpublished orphan with no modifiedAt and non-timestamp ID (unknown age -> skip).
    const unknownAgeOrphanKey = getSyncGenerationFileKey('orphan-unknown', 'memories.json');
    backend.setObject(unknownAgeOrphanKey, '[]', undefined);

    await uploadSyncGeneration(backend, sourceFiles('active'), {
      now: () => clock,
      createGenerationId: () => 'gen-active',
    });

    expect(backend.store.has(agedOrphanKey)).toBe(false);
    expect(backend.store.has(youngOrphanKey)).toBe(true);
    expect(backend.store.has(unknownAgeOrphanKey)).toBe(true);
    expect(backend.store.has('memories.json')).toBe(true);
    expect(backend.store.has('custom-notes.txt')).toBe(true);
    expect(backend.store.has('sync-generation-weird--other.txt')).toBe(true);
    expect(backend.store.has(SYNC_CURRENT_POINTER_KEY)).toBe(true);
  });

  it('bounds deletions per pass and executes deletes sequentially', async () => {
    const clock = CREATED_AT + 10 * DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS;
    const backend = new MemoryStorageBackend(() => clock);

    for (let i = 1; i <= 5; i += 1) {
      backend.setObject(
        getSyncGenerationFileKey(`old-orphan-${i}`, 'memories.json'),
        '[]',
        CREATED_AT + i * 1_000,
      );
    }

    let activeDeletes = 0;
    let maxActiveDeletes = 0;
    const originalDelete = backend.delete.bind(backend);
    backend.delete = async (key) => {
      activeDeletes += 1;
      maxActiveDeletes = Math.max(maxActiveDeletes, activeDeletes);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      try {
        await originalDelete(key);
      } finally {
        activeDeletes -= 1;
      }
    };

    const result = await garbageCollectSyncGenerations(backend, 'gen-active', {
      now: () => clock,
      maxDeleteGenerations: 2,
    });

    expect(maxActiveDeletes).toBe(1);
    expect(result.deletedKeys).toEqual([
      getSyncGenerationFileKey('old-orphan-1', 'memories.json'),
      getSyncGenerationFileKey('old-orphan-2', 'memories.json'),
    ]);
    expect(backend.store.has(getSyncGenerationFileKey('old-orphan-3', 'memories.json'))).toBe(true);
  });

  it('does not reject uploadSyncGeneration when list or delete throws during post-publish cleanup', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const listFailBackend = new MemoryStorageBackend(() => CREATED_AT);
      listFailBackend.failList = true;

      const manifest1 = await uploadSyncGeneration(listFailBackend, sourceFiles('v1'), {
        now: () => CREATED_AT,
        createGenerationId: () => 'gen-list-fail',
      });
      expect(manifest1.generationId).toBe('gen-list-fail');
      expect(Object.fromEntries((await readCurrentSyncGeneration(listFailBackend)) ?? [])).toEqual(
        sourceFileRecord(sourceFiles('v1')),
      );

      const deleteFailBackend = new MemoryStorageBackend(() => CREATED_AT);
      const oldKey = getSyncGenerationFileKey('orphan-old', 'memories.json');
      deleteFailBackend.setObject(
        oldKey,
        '[]',
        CREATED_AT - 2 * DEFAULT_UNPUBLISHED_GENERATION_GRACE_MS,
      );
      deleteFailBackend.failDeletes.add(oldKey);

      const manifest2 = await uploadSyncGeneration(deleteFailBackend, sourceFiles('v2'), {
        now: () => CREATED_AT,
        createGenerationId: () => 'gen-delete-fail',
      });
      expect(manifest2.generationId).toBe('gen-delete-fail');
      expect(
        Object.fromEntries((await readCurrentSyncGeneration(deleteFailBackend)) ?? []),
      ).toEqual(sourceFileRecord(sourceFiles('v2')));
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('sync generation reader', () => {
  it('serializes generation payload reads', async () => {
    const backend = await publishedBackend();
    const originalGet = backend.get.bind(backend);
    let activeReads = 0;
    let maximumActiveReads = 0;
    backend.get = async (key) => {
      activeReads += 1;
      maximumActiveReads = Math.max(maximumActiveReads, activeReads);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      try {
        return await originalGet(key);
      } finally {
        activeReads -= 1;
      }
    };

    await expect(readCurrentSyncGeneration(backend)).resolves.toBeDefined();
    expect(maximumActiveReads).toBe(1);
  });

  it('reads the independent raw schema-v1 generation fixture', async () => {
    const backend = new MemoryStorageBackend();
    for (const file of SYNC_GENERATION_V1_FIXTURE.files) {
      backend.store.set(file.remoteKey, file.content);
    }
    backend.store.set(SYNC_GENERATION_V1_FIXTURE.manifestKey, SYNC_GENERATION_V1_FIXTURE.manifest);
    backend.store.set(
      SYNC_GENERATION_V1_FIXTURE.currentPointerKey,
      SYNC_GENERATION_V1_FIXTURE.pointer,
    );

    expect(SYNC_GENERATION_V1_FIXTURE.currentPointerKey).toBe(SYNC_CURRENT_POINTER_KEY);
    expect(Object.fromEntries((await readCurrentSyncGeneration(backend)) ?? [])).toEqual(
      Object.fromEntries(
        SYNC_GENERATION_V1_FIXTURE.files.map((file) => [file.logicalKey, file.content]),
      ),
    );
  });

  it('signals legacy reading only when the current pointer is absent', async () => {
    const backend = new MemoryStorageBackend();
    for (const key of SYNC_GENERATION_FILE_KEYS) backend.store.set(key, `legacy:${key}`);

    await expect(readCurrentSyncGeneration(backend)).resolves.toBeNull();
    expect(backend.getCalls).toEqual([SYNC_CURRENT_POINTER_KEY]);
  });

  it('does not fall back to legacy files for corrupt or future pointers', async () => {
    const corrupt = new MemoryStorageBackend();
    corrupt.store.set(SYNC_CURRENT_POINTER_KEY, '{bad json}');
    for (const key of SYNC_GENERATION_FILE_KEYS) corrupt.store.set(key, `legacy:${key}`);
    await expect(readCurrentSyncGeneration(corrupt)).rejects.toThrow('pointer is not valid JSON');
    expect(corrupt.getCalls).toEqual([SYNC_CURRENT_POINTER_KEY]);

    const future = await publishedBackend();
    const pointer = JSON.parse(requiredStored(future, SYNC_CURRENT_POINTER_KEY)) as Record<
      string,
      unknown
    >;
    pointer.schemaVersion = 2;
    future.store.set(SYNC_CURRENT_POINTER_KEY, JSON.stringify(pointer));
    future.resetTrace();
    await expect(readCurrentSyncGeneration(future)).rejects.toThrow(
      'pointer schema is not supported',
    );
    expect(future.getCalls).toEqual([SYNC_CURRENT_POINTER_KEY]);
  });

  it('rejects a manifest whose bytes do not match the pointer checksum', async () => {
    const backend = await publishedBackend();
    const manifestKey = getSyncGenerationManifestKey(GENERATION_ID);
    backend.store.set(manifestKey, `${requiredStored(backend, manifestKey)}\n`);

    await expect(readCurrentSyncGeneration(backend)).rejects.toThrow(
      'Sync generation manifest checksum does not match',
    );
  });

  it.each([
    [
      'a missing file',
      (manifest: ManifestFixture) => {
        manifest.files.pop();
      },
      'must contain 6 files',
    ],
    [
      'a duplicate file',
      (manifest: ManifestFixture) => {
        manifest.files[1].key = manifest.files[0].key;
      },
      'Duplicate sync file key',
    ],
    [
      'an unknown file',
      (manifest: ManifestFixture) => {
        manifest.files[0].key = '../escape.json';
      },
      'key is not supported',
    ],
    [
      'a mismatched ID',
      (manifest: ManifestFixture) => {
        manifest.generationId = 'generation-other';
      },
      'pointer and manifest IDs do not match',
    ],
  ] as const)('rejects manifests with %s', async (_name, mutate, error) => {
    const backend = await publishedBackend();
    await mutatePublishedManifest(backend, mutate);
    await expect(readCurrentSyncGeneration(backend)).rejects.toThrow(error);
  });

  it('rejects missing, size-mismatched, and checksum-mismatched files', async () => {
    const missing = await publishedBackend();
    missing.store.delete(getSyncGenerationFileKey(GENERATION_ID, SYNC_GENERATION_FILE_KEYS[0]));
    await expect(readCurrentSyncGeneration(missing)).rejects.toThrow('file is missing');

    const wrongSize = await publishedBackend();
    const sizeKey = getSyncGenerationFileKey(GENERATION_ID, SYNC_GENERATION_FILE_KEYS[1]);
    wrongSize.store.set(sizeKey, requiredStored(wrongSize, sizeKey) + 'x');
    await expect(readCurrentSyncGeneration(wrongSize)).rejects.toThrow('file size does not match');

    const wrongHash = await publishedBackend();
    const hashKey = getSyncGenerationFileKey(GENERATION_ID, SYNC_GENERATION_FILE_KEYS[2]);
    const original = requiredStored(wrongHash, hashKey);
    wrongHash.store.set(hashKey, original.slice(0, -1) + 'x');
    await expect(readCurrentSyncGeneration(wrongHash)).rejects.toThrow('checksum does not match');
  });
});

class MemoryStorageBackend implements StorageBackend {
  readonly store = new Map<string, string>();
  readonly modifiedTimes = new Map<string, number | undefined>();
  readonly events: string[] = [];
  readonly putCalls: string[] = [];
  readonly getCalls: string[] = [];
  readonly deleteCalls: string[] = [];
  readonly failGets = new Set<string>();
  readonly failDeletes = new Set<string>();
  failList = false;
  failBeforePutAt: number | null = null;
  commitThenFailAt: number | null = null;

  constructor(private readonly now: () => number = () => CREATED_AT) {}

  async test(): Promise<void> {}
  async ensureStore(): Promise<void> {}

  setObject(key: string, content: string, modifiedAt: number | undefined): void {
    this.store.set(key, content);
    this.modifiedTimes.set(key, modifiedAt);
  }

  async get(key: string): Promise<string | null> {
    this.getCalls.push(key);
    if (this.failGets.has(key)) throw new Error(`Injected get failure: ${key}`);
    return this.store.get(key) ?? null;
  }

  async put(key: string, content: string): Promise<void> {
    const index = this.putCalls.length;
    this.putCalls.push(key);
    this.events.push(`start:${key}`);
    if (index === this.failBeforePutAt) throw new Error(`Injected put failure: ${key}`);
    this.store.set(key, content);
    this.modifiedTimes.set(key, this.now());
    this.events.push(`complete:${key}`);
    if (index === this.commitThenFailAt) throw new Error(`Injected lost response: ${key}`);
  }

  async list(prefix?: string): Promise<StorageListEntry[]> {
    if (this.failList) throw new Error('Injected list failure');
    const entries: StorageListEntry[] = [];
    for (const key of this.store.keys()) {
      if (prefix && !key.startsWith(prefix)) continue;
      const modifiedAt = this.modifiedTimes.get(key);
      entries.push(modifiedAt !== undefined ? { key, modifiedAt } : { key });
    }
    return entries;
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls.push(key);
    if (this.failDeletes.has(key)) throw new Error(`Injected delete failure: ${key}`);
    this.store.delete(key);
    this.modifiedTimes.delete(key);
  }

  resetTrace(): void {
    this.events.length = 0;
    this.putCalls.length = 0;
    this.getCalls.length = 0;
    this.deleteCalls.length = 0;
    this.failBeforePutAt = null;
    this.commitThenFailAt = null;
    this.failList = false;
    this.failGets.clear();
    this.failDeletes.clear();
  }
}

type ManifestFixture = { generationId: string; files: Array<{ key: string }> };

function sourceFiles(label: string): SyncGenerationSourceFile[] {
  return SYNC_GENERATION_FILE_KEYS.map((key, index) => ({
    key,
    content: JSON.stringify({ label, index, key }),
  }));
}

function sourceFileRecord(files: readonly SyncGenerationSourceFile[]): Record<string, string> {
  return Object.fromEntries(files.map((file) => [file.key, file.content]));
}

function upload(
  backend: MemoryStorageBackend,
  files: readonly SyncGenerationSourceFile[],
  generationId: string,
): ReturnType<typeof uploadSyncGeneration> {
  return uploadSyncGeneration(backend, files, {
    now: () => CREATED_AT,
    createGenerationId: () => generationId,
  });
}

async function publishedBackend(): Promise<MemoryStorageBackend> {
  const backend = new MemoryStorageBackend();
  await upload(backend, sourceFiles('published'), GENERATION_ID);
  backend.resetTrace();
  return backend;
}

async function mutatePublishedManifest(
  backend: MemoryStorageBackend,
  mutate: (manifest: ManifestFixture) => void,
): Promise<void> {
  const manifestKey = getSyncGenerationManifestKey(GENERATION_ID);
  const manifest = JSON.parse(requiredStored(backend, manifestKey)) as ManifestFixture;
  mutate(manifest);
  const manifestContent = JSON.stringify(manifest);
  backend.store.set(manifestKey, manifestContent);
  const pointer = JSON.parse(requiredStored(backend, SYNC_CURRENT_POINTER_KEY)) as {
    manifestChecksum: { value: string };
  };
  pointer.manifestChecksum.value = await sha256(manifestContent);
  backend.store.set(SYNC_CURRENT_POINTER_KEY, JSON.stringify(pointer));
}

async function sha256(content: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function requiredStored(backend: MemoryStorageBackend, key: string): string {
  const value = backend.store.get(key);
  if (value === undefined) throw new Error(`Missing test object: ${key}`);
  return value;
}
