import { readFileSync } from 'node:fs';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PERSISTENCE_CONTRACT } from '../core/artifact/schema';
import { MEMORY_DATABASE_NAME, MEMORY_TABLE_NAME } from '../core/memory/schema';
import {
  DAY_MS,
  DEFAULT_RETENTION_POLICY,
  RETENTION_POLICY_STORAGE_KEY,
  RETENTION_SWEEP_ALARM_NAME,
  getRetentionPolicy,
  retentionPresetToMs,
  subscribeRetentionPolicy,
  updateRetentionPolicy,
} from '../core/privacy/retention-policy';
import { runRetentionSweep } from '../core/privacy/retention-sweep';
import {
  TOOL_HISTORY_STORAGE_KEY,
  appendToolCallHistory,
  clearToolCallHistory,
  getToolCallHistory,
  pruneToolCallHistory,
} from '../core/tool/history';
import {
  USAGE_STORAGE_KEY,
  clearUsageRecords,
  getUsageRecords,
  pruneUsageTurns,
  recordUsageTurn,
} from '../core/usage/store';
import {
  claimAutomationRun,
  clearAutomationRuns,
  createAutomation,
  finalizeAutomationRun,
  getAutomationRunById,
  getAutomationRuns,
  pruneAutomationRuns,
} from '../core/automation/store';
import { deleteIndexedDb } from './helpers/indexeddb';

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

function createMockChrome() {
  const store = new Map<string, unknown>();
  const listeners = new Set<StorageChangeListener>();

  const chromeStub = {
    storage: {
      local: {
        QUOTA_BYTES: 10_485_760,
        get: vi.fn(async (key: string) =>
          store.has(key) ? { [key]: structuredClone(store.get(key)) } : {},
        ),
        set: vi.fn(async (values: Record<string, unknown>) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [key, value] of Object.entries(values)) {
            changes[key] = {
              oldValue: store.has(key) ? structuredClone(store.get(key)) : undefined,
              newValue: structuredClone(value),
            };
            store.set(key, structuredClone(value));
          }
          for (const listener of listeners) listener(changes, 'local');
        }),
        remove: vi.fn(async (key: string) => {
          const oldValue = store.has(key) ? structuredClone(store.get(key)) : undefined;
          store.delete(key);
          for (const listener of listeners) {
            listener({ [key]: { oldValue, newValue: undefined } }, 'local');
          }
        }),
      },
      onChanged: {
        addListener: vi.fn((listener: StorageChangeListener) => {
          listeners.add(listener);
        }),
        removeListener: vi.fn((listener: StorageChangeListener) => {
          listeners.delete(listener);
        }),
      },
    },
  };

  return { store, chromeStub };
}

describe('centralized retention policy service', () => {
  beforeEach(() => {
    const { chromeStub } = createMockChrome();
    vi.stubGlobal('chrome', chromeStub);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads defaults, validates preset updates, and notifies listeners', async () => {
    const initial = await getRetentionPolicy();
    expect(initial).toEqual(DEFAULT_RETENTION_POLICY);

    const observed: Array<Record<string, string>> = [];
    const unsubscribe = subscribeRetentionPolicy((policy) => {
      observed.push({ ...policy.categories });
    });

    const updated = await updateRetentionPolicy({
      toolHistory: '7d',
      artifacts: '30d',
      staleMemories: 'never',
    });

    expect(updated.categories.toolHistory).toBe('7d');
    expect(updated.categories.artifacts).toBe('30d');
    expect(updated.categories.staleMemories).toBe('never');
    expect(updated.categories.usageMetrics).toBe('90d');
    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed.at(-1)?.toolHistory).toBe('7d');

    unsubscribe();

    expect(() => updateRetentionPolicy({ toolHistory: '14d' as never })).toThrow(
      'Invalid retention preset',
    );
    expect(() => updateRetentionPolicy({ unknownStore: '7d' } as never)).toThrow(
      'Unknown retention category',
    );
  });
});

describe('per-store TTL enforcement, prune-on-read, never mode, and clear', () => {
  let mockChrome: ReturnType<typeof createMockChrome>;

  beforeEach(() => {
    mockChrome = createMockChrome();
    vi.stubGlobal('chrome', mockChrome.chromeStub);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('enforces TTL on read, write, and explicit prune for tool history while preserving never mode', async () => {
    const oldCreatedAt = NOW - 10 * DAY_MS;
    mockChrome.store.set(TOOL_HISTORY_STORAGE_KEY, [
      {
        id: 'old-tool',
        call: { name: 'old_tool', payload: {}, raw: '<old_tool>{}</old_tool>' },
        result: { ok: true, summary: 'old' },
        source: 'manual_chat',
        createdAt: oldCreatedAt,
      },
    ]);

    // Default is 'never': old record remains visible.
    expect((await getToolCallHistory()).map((r) => r.id)).toEqual(['old-tool']);
    expect(await pruneToolCallHistory(NOW)).toBe(0);

    // Tighten to 7d: prune-on-read hides it immediately, explicit prune removes it.
    await updateRetentionPolicy({ toolHistory: '7d' });
    expect(await getToolCallHistory()).toEqual([]);
    expect(await pruneToolCallHistory(NOW)).toBe(1);
    expect(mockChrome.store.has(TOOL_HISTORY_STORAGE_KEY)).toBe(false);

    // Fresh write persists and clearToolCallHistory removes it.
    await appendToolCallHistory(
      { name: 'fresh_tool', payload: {}, raw: '<fresh_tool>{}</fresh_tool>' },
      { ok: true, summary: 'fresh' },
      'manual_chat',
    );
    expect(await getToolCallHistory()).toHaveLength(1);
    await clearToolCallHistory();
    expect(await getToolCallHistory()).toEqual([]);
  });

  it('enforces TTL on read, write, and explicit prune for usage metrics and honors never mode', async () => {
    await updateRetentionPolicy({ usageMetrics: '7d' });
    await recordUsageTurn({
      id: 'recent-turn',
      recordedAt: NOW - 2 * DAY_MS,
      source: 'deepseek-web',
      totalTokens: 120,
      tokenSource: 'server',
      tps: 25,
      speedSource: 'server',
      elapsedMs: 1_000,
      messageCount: 2,
    });

    // Inject an expired record directly into storage.
    const records =
      (mockChrome.store.get(USAGE_STORAGE_KEY) as Array<Record<string, unknown>>) ?? [];
    records.push({
      ...records[0],
      id: 'expired-turn',
      recordedAt: NOW - 20 * DAY_MS,
    });
    mockChrome.store.set(USAGE_STORAGE_KEY, records);

    // Prune-on-read hides the expired turn.
    expect((await getUsageRecords()).map((r) => r.id)).toEqual(['recent-turn']);

    // Explicit prune deletes it from storage.
    expect(await pruneUsageTurns(NOW)).toBe(1);
    expect((await getUsageRecords()).map((r) => r.id)).toEqual(['recent-turn']);

    // Never mode skips TTL expiration.
    await updateRetentionPolicy({ usageMetrics: 'never' });
    await recordUsageTurn({
      id: 'very-old-turn',
      recordedAt: NOW - 400 * DAY_MS,
      source: 'deepseek-web',
      totalTokens: 50,
      tokenSource: 'server',
      tps: 10,
      speedSource: 'server',
      elapsedMs: 500,
      messageCount: 1,
    });
    expect((await getUsageRecords()).map((r) => r.id)).toContain('very-old-turn');
    expect(await pruneUsageTurns(NOW)).toBe(0);

    await clearUsageRecords();
    expect(await getUsageRecords()).toEqual([]);
  });

  it('enforces TTL on completed automation runs while protecting active leases', async () => {
    const automation = await createAutomation({
      name: 'Daily digest',
      prompt: 'Summarize updates',
      schedule: {
        kind: 'manual',
        expression: '',
        timezone: 'UTC',
        enabled: false,
        minimumIntervalMinutes: 0,
      },
      promptOptions: {
        modelType: null,
        searchEnabled: false,
        thinkingEnabled: false,
        refFileIds: [],
      },
    });

    const oldTime = NOW - 15 * DAY_MS;
    await claimAutomationRun({
      runId: 'run-old',
      automationId: automation.id,
      trigger: 'manual',
      scheduledFor: null,
      startedAt: oldTime,
      createRequest: () => ({
        automationId: automation.id,
        runId: 'run-old',
        trigger: 'manual',
        prompt: automation.prompt,
        promptOptions: automation.promptOptions,
        chatSessionId: null,
        parentMessageId: null,
        requestedAt: oldTime,
        deadlineAt: oldTime + 60_000,
      }),
    });
    await finalizeAutomationRun({
      runId: 'run-old',
      automationId: automation.id,
      status: 'succeeded',
      result: {
        ok: true,
        chatSessionId: 'session-1',
        parentMessageId: 1,
        assistantMessageId: 2,
        sessionUrl: null,
        completedAt: oldTime + 1_000,
        assistantText: 'Done',
        history: null,
      },
      runtimePatch: () => ({ lastRunAt: oldTime + 1_000, lastError: null }),
    });

    // Claim an active running lease with an old startedAt to verify active leases are never expired or cleared.
    await claimAutomationRun({
      runId: 'run-active',
      automationId: automation.id,
      trigger: 'manual',
      scheduledFor: null,
      startedAt: oldTime,
      createRequest: () => ({
        automationId: automation.id,
        runId: 'run-active',
        trigger: 'manual',
        prompt: automation.prompt,
        promptOptions: automation.promptOptions,
        chatSessionId: null,
        parentMessageId: null,
        requestedAt: oldTime,
        deadlineAt: NOW + 60_000,
      }),
    });

    await updateRetentionPolicy({ automationRuns: '7d' });

    // Prune-on-read hides old completed run, keeps active run.
    expect((await getAutomationRuns({ automationId: automation.id })).map((r) => r.id)).toEqual([
      'run-active',
    ]);
    expect(await getAutomationRunById('run-old')).toBeNull();
    expect((await getAutomationRunById('run-active'))?.id).toBe('run-active');

    // Explicit prune deletes only the expired terminal run.
    expect(await pruneAutomationRuns(NOW)).toBe(1);

    // Clear removes terminal runs while preserving active lease.
    expect(await clearAutomationRuns()).toBe(0);
    expect((await getAutomationRuns({ automationId: automation.id })).map((r) => r.id)).toEqual([
      'run-active',
    ]);
  });

  it('enforces TTL on artifacts and exposes pruneArtifacts and clearArtifacts', async () => {
    vi.resetModules();
    const idbFactory = new IDBFactory();
    vi.stubGlobal('indexedDB', idbFactory);
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);

    const artifactStore = await import('../core/artifact/store');
    try {
      vi.spyOn(Date, 'now').mockReturnValue(NOW - 40 * DAY_MS);
      const oldArtifact = await artifactStore.saveArtifact({
        kind: 'file',
        filename: 'old.txt',
        mimeType: 'text/plain',
        content: 'old content',
      });

      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      const freshArtifact = await artifactStore.saveArtifact({
        kind: 'file',
        filename: 'fresh.txt',
        mimeType: 'text/plain',
        content: 'fresh content',
      });

      // Default 'never' keeps both.
      expect((await artifactStore.getArtifacts()).map((a) => a.id)).toEqual([
        freshArtifact.id,
        oldArtifact.id,
      ]);

      // Tighten to 30d: prune-on-read hides oldArtifact, pruneArtifacts deletes it.
      await updateRetentionPolicy({ artifacts: '30d' });
      expect((await artifactStore.getArtifacts()).map((a) => a.id)).toEqual([freshArtifact.id]);
      expect(await artifactStore.getArtifact(oldArtifact.id)).toBeNull();
      expect(await artifactStore.pruneArtifacts(NOW)).toBe(1);

      await artifactStore.clearArtifacts();
      expect(await artifactStore.getArtifacts()).toEqual([]);
    } finally {
      artifactStore.db.close();
      await deleteIndexedDb(ARTIFACT_PERSISTENCE_CONTRACT.databaseName);
    }
  });

  it('archives stale memories using configured TTL while preserving pinned and frequently accessed memories', async () => {
    vi.resetModules();
    const idbFactory = new IDBFactory();
    vi.stubGlobal('indexedDB', idbFactory);
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);

    const memoryStore = await import('../core/memory/store');
    try {
      const staleId = await memoryStore.saveMemory({
        type: 'user',
        name: 'stale',
        description: 'stale memory description',
        content: 'stale memory',
        tags: [],
        pinned: false,
      });
      const pinnedId = await memoryStore.saveMemory({
        type: 'user',
        name: 'pinned',
        description: 'pinned memory description',
        content: 'pinned memory',
        tags: [],
        pinned: true,
      });
      const frequentId = await memoryStore.saveMemory({
        type: 'user',
        name: 'frequent',
        description: 'frequent memory description',
        content: 'frequently accessed memory',
        tags: [],
        pinned: false,
      });

      // Age all three memories to 15 days ago and bump accessCount on frequentId to 3.
      const fifteenDaysAgo = NOW - 15 * DAY_MS;
      const table = memoryStore.db.table(MEMORY_TABLE_NAME);
      await table.update(staleId, { lastAccessedAt: fifteenDaysAgo, accessCount: 1 });
      await table.update(pinnedId, { lastAccessedAt: fifteenDaysAgo, accessCount: 0 });
      await table.update(frequentId, { lastAccessedAt: fifteenDaysAgo, accessCount: 3 });

      // Default 90d keeps all 3.
      expect(await memoryStore.archiveStaleMemories(NOW)).toBe(0);
      expect(await memoryStore.getAllMemories()).toHaveLength(3);

      // Tighten to 7d: prune-on-read hides staleId, preserves pinned & frequent.
      await updateRetentionPolicy({ staleMemories: '7d' });
      expect((await memoryStore.getAllMemories()).map((m) => m.name).sort()).toEqual([
        'frequent',
        'pinned',
      ]);
      expect(await memoryStore.getMemoryById(staleId)).toBeUndefined();

      // Archive deletes only staleId.
      expect(await memoryStore.archiveStaleMemories(NOW)).toBe(1);

      // Never mode skips archival even with an explicit age.
      await updateRetentionPolicy({ staleMemories: 'never' });
      expect(await memoryStore.archiveStaleMemories(NOW + 500 * DAY_MS)).toBe(0);

      expect(await memoryStore.clearMemories()).toBe(2);
      expect(await memoryStore.getAllMemories()).toEqual([]);
    } finally {
      memoryStore.db.close();
      await deleteIndexedDb(MEMORY_DATABASE_NAME);
    }
  });
});

describe('retention sweep orchestrator and background alarm wiring', () => {
  it('sweeps only finite-TTL categories and isolates store errors', async () => {
    const calls: Array<{ category: string; now: number; ttlMs: number | null }> = [];
    const result = await runRetentionSweep({
      now: NOW,
      policy: {
        version: 1,
        categories: {
          toolHistory: '7d',
          artifacts: 'never',
          automationRuns: '30d',
          usageMetrics: '90d',
          staleMemories: '90d',
        },
      },
      dependencies: {
        pruneToolHistory: async (now, ttlMs) => {
          calls.push({ category: 'toolHistory', now, ttlMs });
          return 2;
        },
        pruneArtifacts: async (now, ttlMs) => {
          calls.push({ category: 'artifacts', now, ttlMs });
          return 99;
        },
        pruneAutomationRuns: async (now, ttlMs) => {
          calls.push({ category: 'automationRuns', now, ttlMs });
          throw new Error('automation storage error');
        },
        pruneUsageMetrics: async (now, ttlMs) => {
          calls.push({ category: 'usageMetrics', now, ttlMs });
          return 4;
        },
        pruneStaleMemories: async (now, ttlMs) => {
          calls.push({ category: 'staleMemories', now, ttlMs });
          return 1;
        },
      },
    });

    expect(calls).toEqual([
      { category: 'toolHistory', now: NOW, ttlMs: retentionPresetToMs('7d') },
      { category: 'automationRuns', now: NOW, ttlMs: retentionPresetToMs('30d') },
      { category: 'usageMetrics', now: NOW, ttlMs: retentionPresetToMs('90d') },
      { category: 'staleMemories', now: NOW, ttlMs: retentionPresetToMs('90d') },
    ]);
    expect(result.pruned).toEqual({
      toolHistory: 2,
      artifacts: 0,
      automationRuns: 0,
      usageMetrics: 4,
      staleMemories: 1,
    });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].category).toBe('automationRuns');
  });

  it('registers daily retention alarm and gates sweeps behind syncLocalRecoveryBarrier in background.ts', () => {
    const backgroundSource = readFileSync('entrypoints/background.ts', 'utf8');
    expect(backgroundSource).toContain('ensureRetentionSweepAlarm()');
    expect(backgroundSource).toContain(`alarm.name === RETENTION_SWEEP_ALARM_NAME`);
    expect(backgroundSource).toContain('RETENTION_POLICY_STORAGE_KEY in changes');
    expect(backgroundSource).toContain('runRetentionSweep()');
    expect(RETENTION_SWEEP_ALARM_NAME).toBe('aistudio_pp_retention_sweep');
    expect(RETENTION_POLICY_STORAGE_KEY).toBe('aistudio_pp_retention_policy');
  });
});
