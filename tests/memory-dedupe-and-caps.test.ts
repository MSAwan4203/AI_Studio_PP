import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memory, NewMemory } from '../core/types';
import { MEMORY_DATABASE_NAME, MEMORY_TABLE_NAME } from '../core/memory/schema';
import {
  MEMORY_DEFAULT_MAX_COUNT,
  MEMORY_MAX_CONTENT_LENGTH,
  MemoryPolicyError,
  dedupeKey,
  normalizeMemoryTitle,
} from '../core/memory/policy';
import { executeMemoryToolCall, type MemoryToolRuntime } from '../core/tool/memory';
import { deleteIndexedDb } from './helpers/indexeddb';

const indexedDbFactory = new IDBFactory();

beforeAll(() => {
  vi.stubGlobal('indexedDB', indexedDbFactory);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});

beforeEach(async () => {
  const { db } = await import('../core/memory/store');
  if (!db.isOpen()) await db.open();
});

afterEach(async () => {
  const { db } = await import('../core/memory/store');
  db.close();
  await deleteIndexedDb(MEMORY_DATABASE_NAME);
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('Centralized memory deduplication and caps in storage layer', () => {
  it('shares normalized dedupeKey and title normalization helpers', () => {
    expect(dedupeKey('  Uses   TypeScript\n  and  Vitest  ')).toBe('uses typescript and vitest');
    expect(normalizeMemoryTitle('###   Tech   Stack  ')).toBe('Tech Stack');
    expect(MEMORY_MAX_CONTENT_LENGTH).toBe(8000);
    expect(MEMORY_DEFAULT_MAX_COUNT).toBe(500);
  });

  it('deduplicates identical and whitespace-variant content in the same scope, preserving id and syncId and merging tags', async () => {
    const { getAllMemories, saveMemoryWithOutcome } = await import('../core/memory/store');

    const first = await saveMemoryWithOutcome({
      type: 'user',
      name: 'Preferred stack',
      content: 'Uses TypeScript and Vitest for extension tests.',
      description: 'Initial description',
      tags: ['stack', 'ts'],
      pinned: true,
      scope: 'global',
    });

    expect(first).toEqual({ ok: true, id: 1, status: 'created' });
    if (!first.ok) throw new Error('expected created outcome');
    const [initialRow] = await getAllMemories();
    expect(initialRow.syncId).toBeTruthy();

    const second = await saveMemoryWithOutcome({
      type: 'user',
      name: 'Stack note',
      content: '  uses   typescript\nand vitest for extension tests.  ',
      description: '',
      tags: ['ts', 'aistudio'],
      pinned: false,
      scope: 'global',
    });

    expect(second).toEqual({
      ok: true,
      id: first.id,
      status: 'deduplicated',
      matchedBy: 'content',
    });

    const rows = await getAllMemories();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(first.id);
    expect(rows[0].syncId).toBe(initialRow.syncId);
    expect(rows[0].tags).toEqual(['stack', 'ts', 'aistudio']);
    expect(rows[0].pinned).toBe(true);
    expect(rows[0].description).toBe('Initial description');
    expect(rows[0].updatedAt).toBeGreaterThanOrEqual(initialRow.updatedAt);
  });

  it('merges by normalized title and type within the same scope but isolates different scopes and types', async () => {
    const { getAllMemories, saveMemoryWithOutcome } = await import('../core/memory/store');

    const globalTopic = await saveMemoryWithOutcome({
      type: 'topic',
      name: '### Release Checklist',
      content: 'Run npm run compile before tagging.',
      description: '',
      tags: ['release'],
      pinned: false,
      scope: 'global',
    });
    expect(globalTopic).toEqual({ ok: true, id: 1, status: 'created' });
    const initialSyncId = (await getAllMemories())[0].syncId;

    // Same scope + same type + normalized title -> merges
    const mergedGlobal = await saveMemoryWithOutcome({
      type: 'topic',
      name: '  release   checklist  ',
      content: 'Run npm run compile and npm test before tagging.',
      description: 'Updated checklist',
      tags: ['ci'],
      pinned: false,
      scope: 'global',
    });
    expect(mergedGlobal).toEqual({
      ok: true,
      id: 1,
      status: 'deduplicated',
      matchedBy: 'title_and_type',
    });

    // Different type in same scope -> distinct row
    const globalRef = await saveMemoryWithOutcome({
      type: 'reference',
      name: 'Release Checklist',
      content: 'https://example.com/release-checklist',
      description: '',
      tags: ['docs'],
      pinned: false,
      scope: 'global',
    });
    expect(globalRef).toEqual({ ok: true, id: 2, status: 'created' });

    // Same title and type in project scope -> distinct row from global
    const projectA = await saveMemoryWithOutcome({
      type: 'topic',
      name: 'Release Checklist',
      content: 'Project A release steps.',
      description: '',
      tags: ['project-a'],
      pinned: false,
      scope: 'project',
      projectId: 'proj-a',
    });
    expect(projectA).toEqual({ ok: true, id: 3, status: 'created' });

    // Same title and type in another project -> distinct row
    const projectB = await saveMemoryWithOutcome({
      type: 'topic',
      name: 'Release Checklist',
      content: 'Project B release steps.',
      description: '',
      tags: ['project-b'],
      pinned: false,
      scope: 'project',
      projectId: 'proj-b',
    });
    expect(projectB).toEqual({ ok: true, id: 4, status: 'created' });

    // Same title and type in proj-a -> merges into proj-a row
    const projectAMerged = await saveMemoryWithOutcome({
      type: 'topic',
      name: '  release checklist',
      content: 'Project A updated release steps.',
      description: '',
      tags: ['qa'],
      pinned: false,
      scope: 'project',
      projectId: 'proj-a',
    });
    expect(projectAMerged).toEqual({
      ok: true,
      id: 3,
      status: 'deduplicated',
      matchedBy: 'title_and_type',
    });

    const rows = await getAllMemories();
    expect(rows).toHaveLength(4);
    expect(rows.find((row) => row.id === 1)).toMatchObject({
      syncId: initialSyncId,
      content: 'Run npm run compile and npm test before tagging.',
      tags: ['release', 'ci'],
    });
    expect(rows.find((row) => row.id === 3)).toMatchObject({
      scope: 'project',
      projectId: 'proj-a',
      content: 'Project A updated release steps.',
      tags: ['project-a', 'qa'],
    });
  });

  it('preserves syncId deduplication across re-imports and within a single atomic batch', async () => {
    const { getAllMemories, importMemoriesAtomically } = await import('../core/memory/store');

    const batchIds = await importMemoriesAtomically([
      {
        syncId: 'sync-id-1',
        type: 'reference',
        name: 'First version',
        content: 'Initial body',
        description: '',
        tags: ['v1'],
        pinned: false,
      },
      {
        syncId: 'sync-id-1',
        type: 'reference',
        name: 'Second version',
        content: 'Updated body in same batch',
        description: 'Batch update',
        tags: ['v2'],
        pinned: true,
      },
    ]);

    expect(batchIds).toEqual([1, 1]);

    const reimportIds = await importMemoriesAtomically([
      {
        syncId: 'sync-id-1',
        type: 'reference',
        name: 'Third version',
        content: 'Re-imported body',
        description: '',
        tags: ['v3'],
        pinned: false,
      },
    ]);

    expect(reimportIds).toEqual([1]);
    const rows = await getAllMemories();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 1,
      syncId: 'sync-id-1',
      name: 'Third version',
      content: 'Re-imported body',
      tags: ['v1', 'v2', 'v3'],
      pinned: false,
    });
  });

  it('rejects content longer than 8000 characters after trimming without writing to IndexedDB', async () => {
    const { db, saveMemory, saveMemoryWithOutcome, updateMemory } = await import(
      '../core/memory/store'
    );
    const table = db.table(MEMORY_TABLE_NAME);

    const oversized = 'x'.repeat(MEMORY_MAX_CONTENT_LENGTH + 1);
    const outcome = await saveMemoryWithOutcome({
      type: 'reference',
      name: 'Oversized memory',
      content: oversized,
      description: '',
      tags: [],
      pinned: false,
    });

    expect(outcome).toMatchObject({
      ok: false,
      status: 'content_too_long',
      maxLength: 8000,
      actualLength: 8001,
    });
    await expect(
      saveMemory({
        type: 'reference',
        name: 'Oversized memory',
        content: oversized,
        description: '',
        tags: [],
        pinned: false,
      }),
    ).rejects.toBeInstanceOf(MemoryPolicyError);
    expect(await table.toArray()).toEqual([]);

    // Exactly 8000 characters after trimming succeeds
    const exactLimit = `   ${'y'.repeat(MEMORY_MAX_CONTENT_LENGTH)}   `;
    const created = await saveMemoryWithOutcome({
      type: 'reference',
      name: 'Exact limit memory',
      content: exactLimit,
      description: '',
      tags: [],
      pinned: false,
    });
    expect(created).toEqual({ ok: true, id: 1, status: 'created' });

    const [saved] = (await table.toArray()) as Memory[];
    expect(saved.content.length).toBe(MEMORY_MAX_CONTENT_LENGTH);

    // updateMemory also rejects >8000 chars
    await expect(
      updateMemory({
        ...saved,
        content: oversized,
      }),
    ).rejects.toBeInstanceOf(MemoryPolicyError);
  });

  it('enforces the library count cap for new inserts while allowing updates, deduplicated merges, and sync apply', async () => {
    const {
      getAllMemories,
      replaceAllMemoriesForSyncApply,
      saveMemory,
      saveMemoryWithOutcome,
      updateMemory,
    } = await import('../core/memory/store');

    const first = await saveMemoryWithOutcome(makeDraft('First', 'First content'), { maxCount: 2 });
    const second = await saveMemoryWithOutcome(makeDraft('Second', 'Second content'), {
      maxCount: 2,
    });
    expect(first).toEqual({ ok: true, id: 1, status: 'created' });
    expect(second).toEqual({ ok: true, id: 2, status: 'created' });

    // Distinct insert at cap fails with clear pruning guidance
    const rejected = await saveMemoryWithOutcome(makeDraft('Third', 'Third content'), {
      maxCount: 2,
    });
    expect(rejected).toMatchObject({
      ok: false,
      status: 'cap_exceeded',
      maxCount: 2,
      currentCount: 2,
    });
    if (!rejected.ok) {
      expect(rejected.error).toMatch(/limit reached/i);
      expect(rejected.error).toMatch(/delete|prune/i);
    }
    await expect(
      saveMemory(makeDraft('Third', 'Third content'), { maxCount: 2 }),
    ).rejects.toBeInstanceOf(MemoryPolicyError);

    // Deduplicated merge at cap still succeeds
    const mergedAtCap = await saveMemoryWithOutcome(
      makeDraft('First duplicate', '  first   content  ', ['extra']),
      { maxCount: 2 },
    );
    expect(mergedAtCap).toEqual({
      ok: true,
      id: 1,
      status: 'deduplicated',
      matchedBy: 'content',
    });

    // Explicit update at cap still succeeds
    const rowsBeforeUpdate = await getAllMemories();
    await expect(
      updateMemory({
        ...rowsBeforeUpdate[1],
        content: 'Second content updated',
      }),
    ).resolves.toBeUndefined();

    // Sync apply remains exempt from interactive count caps
    const now = Date.now();
    await expect(
      replaceAllMemoriesForSyncApply([
        ...rowsBeforeUpdate,
        {
          id: 3,
          syncId: 'sync-restored-3',
          scope: 'global',
          type: 'reference',
          name: 'Restored 3',
          content: 'Restored from cloud sync',
          description: '',
          tags: ['sync'],
          pinned: false,
          createdAt: now,
          updatedAt: now,
          accessCount: 0,
          lastAccessedAt: now,
        },
      ]),
    ).resolves.toBeUndefined();
    expect(await getAllMemories()).toHaveLength(3);
  });

  it('prevents duplicate rows on concurrent memory_save calls through withSyncLocalStateLock', async () => {
    const { deleteMemory, getAllMemories, getMemoryById, saveMemoryWithOutcome, updateMemory } =
      await import('../core/memory/store');

    const runtime: MemoryToolRuntime = {
      saveMemory: (input) => saveMemoryWithOutcome(input),
      getMemoryById: async (id) => (await getMemoryById(id)) ?? null,
      updateMemory,
      deleteMemory,
    };

    const [firstResult, secondResult] = await Promise.all([
      executeMemoryToolCall(
        runtime,
        {
          name: 'memory_save',
          payload: {
            type: 'user',
            name: 'Workspace stack',
            content: 'Uses WXT with React 19 and Vitest.',
            tags: ['wxt'],
          },
          raw: '<memory_save />',
        },
        'en',
      ),
      executeMemoryToolCall(
        runtime,
        {
          name: 'memory_save',
          payload: {
            type: 'user',
            name: 'Workspace stack',
            content: '  uses wxt with react 19 and vitest.  ',
            tags: ['react'],
          },
          raw: '<memory_save />',
        },
        'en',
      ),
    ]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect((firstResult.output as { id: number }).id).toBe(1);
    expect((secondResult.output as { id: number }).id).toBe(1);
    expect(
      [
        (firstResult.output as { status: string }).status,
        (secondResult.output as { status: string }).status,
      ].sort(),
    ).toEqual(['created', 'deduplicated']);

    const rows = await getAllMemories();
    expect(rows).toHaveLength(1);
    expect(rows[0].tags).toEqual(['wxt', 'react']);
  });
});

function makeDraft(name: string, content: string, tags: string[] = ['test']): NewMemory {
  return {
    type: 'reference',
    name,
    content,
    description: '',
    tags,
    pinned: false,
    scope: 'global',
  };
}
