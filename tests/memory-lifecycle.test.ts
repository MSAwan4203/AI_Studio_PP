import { readFileSync } from 'node:fs';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memory, NewMemory } from '../core/types';
import { createMemoryAccessTracker } from '../core/memory/access-tracker';
import { decodeStoredMemory, decodeSyncMemory } from '../core/memory/codec';
import { MEMORY_DATABASE_NAME } from '../core/memory/schema';
import { selectMemories } from '../core/memory/selector';
import { buildPromptAugmentation } from '../core/prompt/augmentation';
import {
  DEFAULT_PROMPT_INJECTION_SETTINGS,
  normalizePromptInjectionSettings,
} from '../core/prompt/settings';
import { decodePersistenceRuntimePayload } from '../core/messaging/persistence-runtime-request-codec';
import { deleteIndexedDb } from './helpers/indexeddb';

const indexedDbFactory = new IDBFactory();

beforeAll(() => {
  vi.stubGlobal('indexedDB', indexedDbFactory);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('memory access tracker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('debounces and deduplicates rapid memory injections into a single storage write', async () => {
    const touchMemories = vi.fn(async (_ids: number[]) => undefined);
    const onError = vi.fn();
    const tracker = createMemoryAccessTracker({
      touchMemories,
      onError,
      debounceMs: 500,
    });

    tracker.record([1, 2, 1]);
    vi.advanceTimersByTime(300);
    tracker.record([2, 3, -1, 0, Number.NaN]);

    expect(touchMemories).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);

    expect(touchMemories).toHaveBeenCalledTimes(1);
    expect(touchMemories).toHaveBeenCalledWith([1, 2, 3]);
    expect(onError).not.toHaveBeenCalled();
    tracker.dispose();
  });

  it('reports touchMemories errors through onError without throwing or stalling subsequent flushes', async () => {
    const failure = new Error('indexeddb busy');
    const touchMemories = vi
      .fn<(_ids: number[]) => Promise<void>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(undefined);
    const onError = vi.fn();
    const tracker = createMemoryAccessTracker({
      touchMemories,
      onError,
      debounceMs: 100,
    });

    tracker.record([7]);
    await vi.advanceTimersByTimeAsync(100);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure);

    tracker.record([8]);
    await vi.advanceTimersByTimeAsync(100);

    expect(touchMemories).toHaveBeenCalledTimes(2);
    expect(touchMemories).toHaveBeenLastCalledWith([8]);
    tracker.dispose();
  });
});

describe('soft archival and restore in memory store', () => {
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

  it('soft-archives stale unpinned low-access memories with archivedAt instead of deleting them', async () => {
    const dayMs = 86_400_000;
    const baseNow = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(baseNow - 100 * dayMs);

    const { archiveStaleMemories, getAllMemories, saveMemory, touchMemories, updateMemory } =
      await import('../core/memory/store');

    const staleId = await saveMemory(createDraft('stale-unpinned', false));
    const pinnedId = await saveMemory(createDraft('stale-pinned', true));
    const activeId = await saveMemory(createDraft('frequently-used', false));

    // Give activeId 3 accesses so it survives archival even if old.
    await touchMemories([activeId]);
    await touchMemories([activeId]);
    await touchMemories([activeId]);

    // Advance 100 days.
    vi.spyOn(Date, 'now').mockReturnValue(baseNow);
    const archivedCount = await archiveStaleMemories();
    expect(archivedCount).toBe(1);

    const all = await getAllMemories();
    expect(all).toHaveLength(3);

    const stale = all.find((m) => m.id === staleId)!;
    const pinned = all.find((m) => m.id === pinnedId)!;
    const active = all.find((m) => m.id === activeId)!;

    expect(stale.archivedAt).toBe(baseNow);
    expect(pinned.archivedAt).toBeUndefined();
    expect(active.archivedAt).toBeUndefined();
    expect(active.accessCount).toBe(3);

    // Subsequent startup runs do not re-archive already archived records.
    expect(await archiveStaleMemories()).toBe(0);

    // Restoring removes archivedAt cleanly in IndexedDB.
    const { archivedAt: _archivedAt, ...restoredPayload } = stale;
    await updateMemory({
      ...restoredPayload,
      lastAccessedAt: baseNow,
    });
    const afterRestore = (await getAllMemories()).find((m) => m.id === staleId)!;
    expect(afterRestore.archivedAt).toBeUndefined();
    expect(afterRestore.lastAccessedAt).toBe(baseNow);
  });

  it('respects custom retentionDays and skips archival when disabled (null)', async () => {
    const dayMs = 86_400_000;
    const baseNow = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(baseNow - 40 * dayMs);

    const { archiveStaleMemories, getAllMemories, saveMemory } = await import(
      '../core/memory/store'
    );
    const id = await saveMemory(createDraft('forty-days-old', false));

    vi.spyOn(Date, 'now').mockReturnValue(baseNow);

    // Disabled retention archives nothing.
    expect(await archiveStaleMemories({ retentionDays: null })).toBe(0);
    expect((await getAllMemories()).find((m) => m.id === id)?.archivedAt).toBeUndefined();

    // Default 90-day retention keeps a 40-day-old record active.
    expect(await archiveStaleMemories({ retentionDays: 90 })).toBe(0);
    expect((await getAllMemories()).find((m) => m.id === id)?.archivedAt).toBeUndefined();

    // 30-day retention archives the 40-day-old record.
    expect(await archiveStaleMemories({ retentionDays: 30 })).toBe(1);
    expect((await getAllMemories()).find((m) => m.id === id)?.archivedAt).toBe(baseNow);
  });
});

describe('memory codec backward compatibility and selector exclusion', () => {
  it('decodes legacy sync payloads without archivedAt and preserves valid archivedAt', () => {
    const legacyPayload = {
      syncId: 'sync-legacy',
      type: 'user',
      name: 'Legacy',
      content: 'Prefers TypeScript',
      description: '',
      tags: ['ts'],
      pinned: false,
      createdAt: 1000,
      updatedAt: 1000,
      accessCount: 0,
      lastAccessedAt: 1000,
    };

    const decodedLegacy = decodeSyncMemory(legacyPayload);
    expect('archivedAt' in decodedLegacy).toBe(false);

    const decodedArchived = decodeStoredMemory({
      ...legacyPayload,
      scope: 'global',
      archivedAt: 2000,
    });
    expect(decodedArchived.archivedAt).toBe(2000);

    expect(() =>
      decodeStoredMemory({
        ...legacyPayload,
        scope: 'global',
        archivedAt: 'not-a-number',
      }),
    ).toThrow('memory.archivedAt');
  });

  it('excludes archived memories from selectMemories and buildPromptAugmentation', () => {
    const now = Date.now();
    const activeMemory: Memory = {
      id: 1,
      syncId: 'sync-1',
      scope: 'global',
      type: 'user',
      name: 'Active preference',
      content: 'Use strict TypeScript',
      description: '',
      tags: ['typescript'],
      pinned: false,
      createdAt: now,
      updatedAt: now,
      accessCount: 5,
      lastAccessedAt: now,
    };
    const archivedMemory: Memory = {
      ...activeMemory,
      id: 2,
      syncId: 'sync-2',
      name: 'Archived preference',
      content: 'Legacy archived detail',
      pinned: true,
      archivedAt: now - 1000,
    };

    const selected = selectMemories('typescript help', [activeMemory, archivedMemory]);
    expect(selected.map((m) => m.id)).toEqual([1]);

    const { augmented, usedMemoryIds } = buildPromptAugmentation('typescript help', {
      memories: [activeMemory, archivedMemory],
    });
    expect(usedMemoryIds).toEqual([1]);
    expect(augmented).toContain('Use strict TypeScript');
    expect(augmented).not.toContain('Legacy archived detail');
  });
});

describe('staleMemoryRetentionDays settings and background wiring', () => {
  it('normalizes and validates staleMemoryRetentionDays with 90-day default and null disable option', () => {
    expect(DEFAULT_PROMPT_INJECTION_SETTINGS.staleMemoryRetentionDays).toBe(90);
    expect(normalizePromptInjectionSettings(undefined).staleMemoryRetentionDays).toBe(90);
    expect(
      normalizePromptInjectionSettings({ staleMemoryRetentionDays: 30 }).staleMemoryRetentionDays,
    ).toBe(30);
    expect(
      normalizePromptInjectionSettings({ staleMemoryRetentionDays: null }).staleMemoryRetentionDays,
    ).toBeNull();
    expect(
      normalizePromptInjectionSettings({ staleMemoryRetentionDays: 0 }).staleMemoryRetentionDays,
    ).toBeNull();
    expect(
      normalizePromptInjectionSettings({ staleMemoryRetentionDays: -5 }).staleMemoryRetentionDays,
    ).toBe(90);

    expect(
      decodePersistenceRuntimePayload('SAVE_PROMPT_INJECTION_SETTINGS', {
        staleMemoryRetentionDays: 30,
      }),
    ).toEqual({ staleMemoryRetentionDays: 30 });
    expect(
      decodePersistenceRuntimePayload('SAVE_PROMPT_INJECTION_SETTINGS', {
        staleMemoryRetentionDays: null,
      }),
    ).toEqual({ staleMemoryRetentionDays: null });
    expect(() =>
      decodePersistenceRuntimePayload('SAVE_PROMPT_INJECTION_SETTINGS', {
        staleMemoryRetentionDays: -1,
      }),
    ).toThrow('staleMemoryRetentionDays');
  });

  it('wires all four background injection paths and startup archival state notifications', () => {
    const background = readFileSync('entrypoints/background.ts', 'utf8');
    expect(background).toContain(
      "reportBackgroundStartupError('memory_access_track_failed', error)",
    );
    expect(background).toContain('if (archivedCount > 0)');
    expect(background).toContain('await notifyCommittedStateUpdate()');
    expect(background).toContain('onMemoriesUsed: (ids) => memoryAccessTracker.record(ids)');
    const recordMatches = background.match(/memoryAccessTracker\.record\(/g) ?? [];
    expect(recordMatches.length).toBeGreaterThanOrEqual(4);
  });
});

function createDraft(name: string, pinned: boolean): NewMemory {
  return {
    type: 'topic',
    name,
    content: `content for ${name}`,
    description: '',
    tags: [],
    pinned,
  };
}
