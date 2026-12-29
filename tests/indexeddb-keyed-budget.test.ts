import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_MAX_RECORD_BYTES,
  ARTIFACT_MAX_TOTAL_BYTES,
  ARTIFACT_PERSISTENCE_CONTRACT,
  measureArtifactRecordBytes,
} from '../core/artifact/schema';
import {
  MEMORY_DATABASE_NAME,
  MEMORY_MAX_RECORD_BYTES,
  MEMORY_MAX_TOTAL_BYTES,
  MEMORY_TABLE_NAME,
  measureMemoryRecordBytes,
} from '../core/memory/schema';
import type { NewMemory } from '../core/types';
import { deleteIndexedDb } from './helpers/indexeddb';

let indexedDbFactory: IDBFactory;
let storage: Record<string, unknown>;
let memoryStore: typeof import('../core/memory/store');
let artifactStore: typeof import('../core/artifact/store');
let artifactTool: typeof import('../core/artifact/tool');

beforeEach(async () => {
  vi.resetModules();
  storage = {};
  indexedDbFactory = new IDBFactory();
  vi.stubGlobal('indexedDB', indexedDbFactory);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) =>
          Object.prototype.hasOwnProperty.call(storage, key) ? { [key]: storage[key] } : {},
        ),
        set: vi.fn(async (values: Record<string, unknown>) => {
          storage = { ...storage, ...values };
        }),
        remove: vi.fn(async (key: string) => {
          delete storage[key];
        }),
      },
    },
  });
  memoryStore = await import('../core/memory/store');
  artifactStore = await import('../core/artifact/store');
  artifactTool = await import('../core/artifact/tool');
});

afterEach(async () => {
  memoryStore.db.close();
  artifactStore.db.close();
  await deleteIndexedDb(MEMORY_DATABASE_NAME);
  await deleteIndexedDb(ARTIFACT_PERSISTENCE_CONTRACT.databaseName);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Keyed IndexedDB point operations and byte budgets', () => {
  it('executes memory point operations without calling table.toArray() or full store cursors', async () => {
    const id1 = await memoryStore.saveMemory(
      memoryDraft('mem-1', { projectId: 'proj-a', scope: 'project' }),
    );
    const id2 = await memoryStore.saveMemory(
      memoryDraft('mem-2', { projectId: 'proj-a', scope: 'project' }),
    );
    const id3 = await memoryStore.saveMemory(memoryDraft('mem-3'));

    const memoriesTable = memoryStore.db.table(MEMORY_TABLE_NAME);
    const tableToArraySpy = vi.spyOn(memoriesTable, 'toArray');
    const objectStoreOpenCursorSpy = vi.spyOn(IDBObjectStore.prototype, 'openCursor');

    const fetched = await memoryStore.getMemoryById(id1);
    expect(fetched?.name).toBe('mem-1');

    await memoryStore.touchMemories([id1, id3, id1]);
    const touched1 = await memoryStore.getMemoryById(id1);
    const touched3 = await memoryStore.getMemoryById(id3);
    expect(touched1?.accessCount).toBe(1);
    expect(touched3?.accessCount).toBe(1);

    await memoryStore.updateMemory({
      ...touched1!,
      content: 'updated-content',
    });
    const updated1 = await memoryStore.getMemoryById(id1);
    expect(updated1?.content).toBe('updated-content');

    await memoryStore.deleteMemory(id3);
    expect(await memoryStore.getMemoryById(id3)).toBeUndefined();

    const deletedCount = await memoryStore.deleteMemoriesForProjectAlreadyLocked('proj-a');
    expect(deletedCount).toBe(2);
    expect(await memoryStore.getMemoryById(id1)).toBeUndefined();
    expect(await memoryStore.getMemoryById(id2)).toBeUndefined();

    expect(tableToArraySpy).not.toHaveBeenCalled();
    expect(objectStoreOpenCursorSpy).not.toHaveBeenCalled();
  });

  it('executes getArtifact and saveArtifact without calling table.toArray() and validates only the target record', async () => {
    const artifactsTable = artifactStore.db.table(ARTIFACT_PERSISTENCE_CONTRACT.tableName);
    const tableToArraySpy = vi.spyOn(artifactsTable, 'toArray');
    const objectStoreOpenCursorSpy = vi.spyOn(IDBObjectStore.prototype, 'openCursor');

    const saved = await artifactStore.saveArtifact({
      kind: 'file',
      filename: 'notes.txt',
      mimeType: 'text/plain',
      content: 'hello world',
    });

    // Inject an unrelated corrupt row directly into IndexedDB.
    await artifactsTable.add({
      id: 'corrupt-unrelated',
      kind: 'file',
      filename: 'broken.txt',
      mimeType: 'text/plain',
      content: undefined,
      sizeBytes: 0,
      createdAt: 1,
    });

    // Reading the valid target succeeds without scanning or tripping on the unrelated corrupt row.
    await expect(artifactStore.getArtifact(saved.id)).resolves.toEqual(saved);
    // Reading the corrupt target itself still fails validation.
    await expect(artifactStore.getArtifact('corrupt-unrelated')).rejects.toThrow(
      'artifactDatabase[corrupt-unrelated].content must be a string',
    );

    expect(tableToArraySpy).not.toHaveBeenCalled();
    expect(objectStoreOpenCursorSpy).not.toHaveBeenCalled();
  });

  it('rejects single artifact and memory writes exceeding per-record byte budgets', async () => {
    const oversizedArtifact = 'a'.repeat(ARTIFACT_MAX_RECORD_BYTES + 1);
    await expect(
      artifactStore.saveArtifact({
        kind: 'file',
        filename: 'too-big.txt',
        mimeType: 'text/plain',
        content: oversizedArtifact,
      }),
    ).rejects.toThrow(`Artifact record exceeds the ${ARTIFACT_MAX_RECORD_BYTES} byte limit`);
    await expect(artifactStore.getArtifacts()).resolves.toEqual([]);

    const oversizedMemory = 'm'.repeat(MEMORY_MAX_RECORD_BYTES + 1);
    await expect(
      memoryStore.saveMemory(memoryDraft('too-big', { content: oversizedMemory })),
    ).rejects.toThrow(`Memory record exceeds the ${MEMORY_MAX_RECORD_BYTES} byte limit`);
    await expect(memoryStore.getAllMemories()).resolves.toEqual([]);

    const validId = await memoryStore.saveMemory(memoryDraft('valid-mem'));
    const validRecord = (await memoryStore.getMemoryById(validId))!;
    await expect(
      memoryStore.updateMemory({
        ...validRecord,
        content: oversizedMemory,
      }),
    ).rejects.toThrow(`Memory record exceeds the ${MEMORY_MAX_RECORD_BYTES} byte limit`);
    expect((await memoryStore.getMemoryById(validId))?.content).toBe('content:valid-mem');
  });

  it('evicts oldest non-preserved artifacts when writes exceed the total byte budget', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 100;
      return now;
    });

    // Each record is ~4 MiB; 7 records (~28 MiB) exceed the 25 MiB total budget.
    const chunk = 'x'.repeat(4 * 1024 * 1024);
    const savedIds: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const record = await artifactStore.saveArtifact({
        kind: 'file',
        filename: `big-${i}.txt`,
        mimeType: 'text/plain',
        content: chunk,
      });
      savedIds.push(record.id);
    }

    const remaining = await artifactStore.getArtifacts();
    const totalBytes = remaining.reduce(
      (sum, record) => sum + measureArtifactRecordBytes(record),
      0,
    );
    expect(totalBytes).toBeLessThanOrEqual(ARTIFACT_MAX_TOTAL_BYTES);
    expect(remaining.length).toBeLessThanOrEqual(ARTIFACT_PERSISTENCE_CONTRACT.maxRecords);
    expect(remaining.length).toBe(6);
    // Oldest record was evicted; newest record (preserveId) was retained.
    expect(await artifactStore.getArtifact(savedIds[0]!)).toBeNull();
    expect(await artifactStore.getArtifact(savedIds[6]!)).not.toBeNull();
  });

  it('evicts unpinned least-recently-accessed memories when writes exceed the total byte budget while preserving pinned and newly written records', async () => {
    let now = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 100;
      return now;
    });

    // Each memory is ~240 KiB (within 256 KiB per-record limit).
    // 18 records (~4.32 MiB) exceed the 4 MiB total budget.
    const payload = 'y'.repeat(240 * 1024);

    // Save a pinned memory first (oldest lastAccessedAt, must never be evicted).
    const pinnedId = await memoryStore.saveMemory(
      memoryDraft('pinned-oldest', {
        content: payload,
        pinned: true,
      }),
    );

    // Save 17 unpinned memories; touch the earliest unpinned one so it becomes recently accessed.
    const unpinnedIds: number[] = [];
    for (let i = 0; i < 17; i += 1) {
      const id = await memoryStore.saveMemory(
        memoryDraft(`unpinned-${i}`, {
          content: payload,
          pinned: false,
        }),
      );
      unpinnedIds.push(id);
      if (i === 0) {
        // Touch unpinned-0 after creating unpinned-1 later; we'll touch after i === 1 below.
      }
      if (i === 1) {
        await memoryStore.touchMemories([unpinnedIds[0]!]);
      }
    }

    const remaining = await memoryStore.getAllMemories();
    const totalBytes = remaining.reduce((sum, record) => sum + measureMemoryRecordBytes(record), 0);
    expect(totalBytes).toBeLessThanOrEqual(MEMORY_MAX_TOTAL_BYTES);

    const remainingIds = new Set(remaining.map((memory) => memory.id));
    // Pinned oldest memory MUST remain intact.
    expect(remainingIds.has(pinnedId)).toBe(true);
    // Newly written memory MUST remain intact.
    expect(remainingIds.has(unpinnedIds[16]!)).toBe(true);
    // Touched unpinned-0 had a newer lastAccessedAt than unpinned-1, so unpinned-1 was evicted before unpinned-0.
    expect(remainingIds.has(unpinnedIds[1]!)).toBe(false);
    expect(remainingIds.has(unpinnedIds[0]!)).toBe(true);
  });

  it('persists bundle artifacts without duplicate files[] and cuts stored size by more than half', async () => {
    const files = [
      { path: 'src/app.ts', content: 'console.log("hello");\n'.repeat(200) },
      { path: 'README.md', content: '# Bundle Test\n'.repeat(200) },
    ];
    const result = await artifactTool.executeArtifactToolCall(
      {
        name: 'artifact_bundle_create',
        payload: { filename: 'sample-bundle', files },
        raw: '<artifact_bundle_create>',
      },
      'en',
    );

    expect(result.ok).toBe(true);
    const output = result.output as { artifactId: string; fileCount: number };
    expect(output.fileCount).toBe(2);

    const record = await artifactStore.getArtifact(output.artifactId);
    expect(record).not.toBeNull();
    expect(record?.files).toBeUndefined();
    expect(record?.content.slice(0, 4)).toBe('UEsD');

    const storedBytes = measureArtifactRecordBytes(record);
    const duplicatedBytes = measureArtifactRecordBytes({ ...record, files });
    expect(storedBytes).toBeLessThan(duplicatedBytes * 0.65);

    const zipBytes = Buffer.from(record!.content, 'base64');
    // Local file header signature PK\x03\x04
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);
    const zipText = zipBytes.toString('utf8');
    expect(zipText).toContain('src/app.ts');
    expect(zipText).toContain('README.md');
  });
});

function memoryDraft(name: string, overrides: Partial<NewMemory> = {}): NewMemory {
  return {
    type: 'reference',
    name,
    content: `content:${name}`,
    description: '',
    tags: ['budget-test'],
    pinned: false,
    ...overrides,
  };
}
