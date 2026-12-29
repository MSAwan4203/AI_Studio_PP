import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  USAGE_STORAGE_KEY,
  clearUsageRecords,
  getUsageRecords,
  recordUsageTurn,
} from '../core/usage/store';
import type { UsageTurnInput } from '../core/usage/types';
import {
  TOOL_HISTORY_STORAGE_KEY,
  appendToolCallHistory,
  clearToolCallHistory,
  getToolCallHistory,
} from '../core/tool/history';
import type { ToolCall, ToolResult } from '../core/tool/types';
import {
  EXTERNALIZED_PAYLOAD_MAX_CHARS,
  EXTERNALIZED_PAYLOAD_MAX_ENTRIES,
  EXTERNALIZED_PAYLOAD_MAX_TOTAL_CHARS,
  appendExternalizedToolPayloadChunk,
  clearExternalizedToolPayloadNamespace,
  takeExternalizedToolPayloadText,
} from '../core/tool/externalized-payload';
import {
  claimAutomationRun,
  createAutomation,
  finalizeAutomationRun,
  getAllAutomations,
  getAutomationRuns,
} from '../core/automation/store';
import { AUTOMATION_STORAGE_KEY } from '../core/automation/storage-codec';
import {
  SAVED_ITEMS_STORAGE_KEY,
  getAllSavedItems,
  saveSavedItem,
} from '../core/saved-items/store';
import {
  PROJECT_CONTEXT_STORAGE_KEY,
  createProjectContext,
  getProjectContextState,
} from '../core/project/store';
import { SKILLS_STORAGE_KEY, getUserSkills, saveSkill } from '../core/skill/registry';
import { createMcpServer, getAllMcpServers } from '../core/mcp/store';
import { MCP_STORAGE_KEY } from '../core/mcp/storage-codec';
import { PRESETS_STORAGE_KEY, getAllPresets, savePreset } from '../core/preset/store';
import { SCENARIO_STORAGE_KEY, addCustomScenario, getAllScenarios } from '../core/scenario/store';
import { StorageQuotaExceededError } from '../core/persistence/storage-quota';
import {
  SYNC_CONFIG_STORAGE_KEY,
  createSyncCommandTarget,
  createSyncConfigStore,
  type SyncConfigStoragePort,
  type VersionedSyncConfig,
} from '../core/sync/config';
import {
  createSyncOperationCoordinator,
  type SyncOperationEffects,
} from '../core/sync/operation-coordinator';
import type { SyncConfig, SyncCounts } from '../core/types';

const MUTATION_COUNT = 100;
const MODELED_WRITE_LATENCY_MS = 1;
const NOW = Date.UTC(2026, 6, 14, 12, 0, 0);
const PERSISTENCE_BURST_BASELINE = Object.freeze({
  modeledWriteLatencyMs: MODELED_WRITE_LATENCY_MS,
  usage: { writes: 100, bytes: 1_391_297, observedElapsedMs: 141.75 },
  toolHistory: { writes: 100, bytes: 1_380_970, observedElapsedMs: 170.32 },
  syncConfigStatus: { writes: 200, bytes: 42_083, observedElapsedMs: 270.11 },
});
const PERSISTENCE_BURST_BUDGET = Object.freeze({
  usage: { maxWrites: 1, maxBytes: 27_544, maxElapsedMs: 100 },
  toolHistory: { maxWrites: 1, maxBytes: 27_370, maxElapsedMs: 100 },
  syncConfigStatus: { exactWrites: 200, maxBytes: 42_083, maxElapsedMs: 1_000 },
});
const COUNTS: SyncCounts = {
  memories: 1,
  skills: 2,
  presets: 3,
  projects: 4,
  projectConversations: 5,
  savedItems: 6,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('persistence 100-mutation trace', () => {
  it('records physical writes, UTF-8 payload bytes, elapsed time, and exact final state', async () => {
    installDeterministicEnvironment();
    const reference = await runLocalTrace('sequential');
    const burst = await runLocalTrace('concurrent');

    const syncStorage = new InstrumentedSyncConfigStorage();
    const syncTargetsSeen: string[] = [];
    const sync = createSyncCoordinator(syncStorage, {
      upload: async (config) => {
        if (config.provider !== 'webdav') throw new Error('Expected WebDAV config');
        syncTargetsSeen.push(config.remotePath);
        return COUNTS;
      },
      now: () => NOW + syncTargetsSeen.length - 1,
    });
    let expectedRevision: number | null = null;
    let lastSyncAt: number | null = null;
    const syncStartedAt = performance.now();
    for (let index = 0; index < MUTATION_COUNT; index += 1) {
      const result = await sync.upload(
        createSyncCommandTarget(
          webdav(`target-${String(index).padStart(3, '0')}`, lastSyncAt),
          expectedRevision,
        ),
      );
      expectedRevision = result.revision;
      lastSyncAt = result.lastSyncAt;
    }
    const syncElapsedMs = performance.now() - syncStartedAt;

    vi.stubGlobal('chrome', burst.local.chromeStub);
    const usage = await getUsageRecords();
    const history = await getToolCallHistory();
    const reopenedSync = createSyncCoordinator(syncStorage);
    const syncConfig = await reopenedSync.getConfig();
    const metrics = {
      mutationCount: MUTATION_COUNT,
      usage: {
        writes: burst.local.metric(USAGE_STORAGE_KEY).writes,
        bytes: burst.local.metric(USAGE_STORAGE_KEY).bytes,
        elapsedMs: round(burst.usageElapsedMs),
      },
      toolHistory: {
        writes: burst.local.metric(TOOL_HISTORY_STORAGE_KEY).writes,
        bytes: burst.local.metric(TOOL_HISTORY_STORAGE_KEY).bytes,
        elapsedMs: round(burst.historyElapsedMs),
      },
      syncConfigStatus: {
        writes: syncStorage.writes,
        bytes: syncStorage.bytes,
        elapsedMs: round(syncElapsedMs),
      },
    };

    const reproducedBaseline = {
      modeledWriteLatencyMs: MODELED_WRITE_LATENCY_MS,
      usage: {
        writes: reference.local.metric(USAGE_STORAGE_KEY).writes,
        bytes: reference.local.metric(USAGE_STORAGE_KEY).bytes,
        observedElapsedMs: round(reference.usageElapsedMs),
      },
      toolHistory: {
        writes: reference.local.metric(TOOL_HISTORY_STORAGE_KEY).writes,
        bytes: reference.local.metric(TOOL_HISTORY_STORAGE_KEY).bytes,
        observedElapsedMs: round(reference.historyElapsedMs),
      },
      syncConfigStatus: {
        writes: metrics.syncConfigStatus.writes,
        bytes: metrics.syncConfigStatus.bytes,
        observedElapsedMs: metrics.syncConfigStatus.elapsedMs,
      },
    };
    console.info(`Persistence burst baseline: ${JSON.stringify(reproducedBaseline)}`);
    console.info(`Persistence burst metrics: ${JSON.stringify(metrics)}`);
    expect(reproducedBaseline.usage).toMatchObject({
      writes: PERSISTENCE_BURST_BASELINE.usage.writes,
      bytes: PERSISTENCE_BURST_BASELINE.usage.bytes,
    });
    expect(reproducedBaseline.toolHistory).toMatchObject({
      writes: PERSISTENCE_BURST_BASELINE.toolHistory.writes,
      bytes: PERSISTENCE_BURST_BASELINE.toolHistory.bytes,
    });
    expect(reproducedBaseline.syncConfigStatus).toMatchObject({
      writes: PERSISTENCE_BURST_BASELINE.syncConfigStatus.writes,
      bytes: PERSISTENCE_BURST_BASELINE.syncConfigStatus.bytes,
    });
    assertBudget(metrics.usage, PERSISTENCE_BURST_BUDGET.usage);
    assertBudget(metrics.toolHistory, PERSISTENCE_BURST_BUDGET.toolHistory);
    expect(metrics.syncConfigStatus.writes).toBe(
      PERSISTENCE_BURST_BUDGET.syncConfigStatus.exactWrites,
    );
    expect(metrics.syncConfigStatus.bytes).toBeLessThanOrEqual(
      PERSISTENCE_BURST_BUDGET.syncConfigStatus.maxBytes,
    );
    expect(metrics.syncConfigStatus.elapsedMs).toBeLessThanOrEqual(
      PERSISTENCE_BURST_BUDGET.syncConfigStatus.maxElapsedMs,
    );
    expect(burst.usageResults.map((record) => record.id)).toEqual(
      Array.from(
        { length: MUTATION_COUNT },
        (_, index) => `usage-${String(index).padStart(3, '0')}`,
      ),
    );
    expect(usage.map((record) => record.id)).toEqual(
      Array.from(
        { length: MUTATION_COUNT },
        (_, index) => `usage-${String(index).padStart(3, '0')}`,
      ),
    );
    expect(burst.historyResults.map((record) => record.call.name)).toEqual(
      Array.from({ length: MUTATION_COUNT }, (_, index) => `tool_${index}`),
    );
    expect(history.map((record) => record.call.name)).toEqual(
      Array.from({ length: MUTATION_COUNT }, (_, index) => `tool_${99 - index}`),
    );
    expect(syncTargetsSeen).toEqual(
      Array.from(
        { length: MUTATION_COUNT },
        (_, index) => `target-${String(index).padStart(3, '0')}`,
      ),
    );
    expect(syncConfig).toMatchObject({
      provider: 'webdav',
      remotePath: 'target-099',
      lastSyncAt: NOW + 99,
      revision: 200,
    });
    expect(syncStorage.writes).toBe(200);

    const writesBeforeRestart = {
      usage: burst.local.metric(USAGE_STORAGE_KEY).writes,
      toolHistory: burst.local.metric(TOOL_HISTORY_STORAGE_KEY).writes,
      syncConfigStatus: syncStorage.writes,
    };
    vi.resetModules();
    const restartedUsage = await import('../core/usage/store');
    const restartedHistory = await import('../core/tool/history');
    await expect(restartedUsage.getUsageRecords()).resolves.toEqual(usage);
    await expect(restartedHistory.getToolCallHistory()).resolves.toEqual(history);
    await expect(createSyncCoordinator(syncStorage).getConfig()).resolves.toEqual(syncConfig);
    expect(burst.local.metric(USAGE_STORAGE_KEY).writes).toBe(writesBeforeRestart.usage);
    expect(burst.local.metric(TOOL_HISTORY_STORAGE_KEY).writes).toBe(
      writesBeforeRestart.toolHistory,
    );
    expect(syncStorage.writes).toBe(writesBeforeRestart.syncConfigStatus);
  });

  it('keeps clear as a FIFO barrier between adjacent mutation bursts', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    vi.stubGlobal('chrome', local.chromeStub);

    await Promise.all([
      recordUsageTurn(usageInput(1)),
      clearUsageRecords(),
      recordUsageTurn(usageInput(2)),
    ]);
    await Promise.all([
      appendToolCallHistory(toolCall(1), toolResult(1), 'manual_chat'),
      clearToolCallHistory(),
      appendToolCallHistory(toolCall(2), toolResult(2), 'manual_chat'),
    ]);

    await expect(getUsageRecords()).resolves.toMatchObject([{ id: 'usage-002' }]);
    await expect(getToolCallHistory()).resolves.toMatchObject([{ call: { name: 'tool_2' } }]);
    expect(local.metric(USAGE_STORAGE_KEY).writes).toBe(2);
    expect(local.metric(TOOL_HISTORY_STORAGE_KEY).writes).toBe(2);
  });

  it('rejects an entire failed physical burst without partial state and accepts later mutations', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    vi.stubGlobal('chrome', local.chromeStub);

    const usageFailure = new Error('usage write failed');
    local.failNextWrite(usageFailure);
    await expect(
      Promise.allSettled([recordUsageTurn(usageInput(1)), recordUsageTurn(usageInput(2))]),
    ).resolves.toEqual([
      { status: 'rejected', reason: usageFailure },
      { status: 'rejected', reason: usageFailure },
    ]);
    await expect(getUsageRecords()).resolves.toEqual([]);
    await expect(recordUsageTurn(usageInput(3))).resolves.toMatchObject({ id: 'usage-003' });

    const historyFailure = new Error('tool history write failed');
    local.failNextWrite(historyFailure);
    await expect(
      Promise.allSettled([
        appendToolCallHistory(toolCall(1), toolResult(1), 'manual_chat'),
        appendToolCallHistory(toolCall(2), toolResult(2), 'manual_chat'),
      ]),
    ).resolves.toEqual([
      { status: 'rejected', reason: historyFailure },
      { status: 'rejected', reason: historyFailure },
    ]);
    await expect(getToolCallHistory()).resolves.toEqual([]);
    await expect(
      appendToolCallHistory(toolCall(3), toolResult(3), 'manual_chat'),
    ).resolves.toMatchObject({ call: { name: 'tool_3' } });

    await expect(getUsageRecords()).resolves.toMatchObject([{ id: 'usage-003' }]);
    await expect(getToolCallHistory()).resolves.toMatchObject([{ call: { name: 'tool_3' } }]);
    expect(local.metric(USAGE_STORAGE_KEY).writes).toBe(1);
    expect(local.metric(TOOL_HISTORY_STORAGE_KEY).writes).toBe(1);
  });
});

describe('shared 10 MiB quota headroom, single-pass pruning, and collection store budgets', () => {
  it('enforces 10 MiB QUOTA_BYTES across stores via getBytesInUse while retaining newest tool call and active running automation runs', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    // Pre-occupy ~9.6 MiB with another key so remaining dynamic headroom after
    // the 512 KiB safety margin is ~361 KiB.
    local.seedRaw('deepseek_pp_other_large_key', 'x'.repeat(9_600_000));
    vi.stubGlobal('chrome', local.chromeStub);

    // 1. Tool history burst of large records must dynamically trim to headroom
    // and always preserve the newest record.
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        appendToolCallHistory(
          {
            name: `heavy_tool_${index}`,
            payload: { index, blob: 'a'.repeat(3_500) },
            raw: `<heavy_tool_${index}>${'b'.repeat(3_500)}</heavy_tool_${index}>`,
          },
          {
            ok: true,
            summary: `summary ${index}`,
            detail: 'c'.repeat(3_500),
            output: 'd'.repeat(7_500),
          },
          'manual_chat',
        ),
      ),
    );
    const history = await getToolCallHistory();
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(history.length).toBeLessThan(40);
    expect(history[0].call.name).toBe('heavy_tool_39');
    expect(local.chromeStub.storage.local.getBytesInUse).toHaveBeenCalled();
    expect(local.totalBytesInUse()).toBeLessThanOrEqual(local.chromeStub.storage.local.QUOTA_BYTES);

    // 2. Usage burst must also fit within remaining shared headroom via oldest-record eviction.
    await Promise.all(
      Array.from({ length: 300 }, (_, index) =>
        recordUsageTurn({
          ...usageInput(index),
          chatSessionId: `session-${index}-${'u'.repeat(1_500)}`,
        }),
      ),
    );
    const usage = await getUsageRecords();
    expect(usage.length).toBeGreaterThanOrEqual(1);
    expect(usage.length).toBeLessThan(300);
    expect(usage[usage.length - 1].id).toBe('usage-299');
    expect(local.totalBytesInUse()).toBeLessThanOrEqual(local.chromeStub.storage.local.QUOTA_BYTES);

    // 3. Automation store must evict oldest completed runs while preserving
    // active `running` runs when storage headroom is tight (~100 KiB available).
    local.seedRaw('deepseek_pp_other_large_key', 'x'.repeat(9_450_000));
    const defaultPromptOptions = {
      modelType: null,
      searchEnabled: false,
      thinkingEnabled: false,
      refFileIds: [],
    };
    const auto = await createAutomation({
      name: 'Quota test automation',
      prompt: 'Run check',
      schedule: {
        kind: 'manual',
        expression: null,
        timezone: 'UTC',
        enabled: true,
        minimumIntervalMinutes: 5,
      },
      promptOptions: defaultPromptOptions,
    });

    for (let index = 0; index < 30; index += 1) {
      const runId = `completed-run-${index}`;
      await claimAutomationRun({
        runId,
        automationId: auto.id,
        trigger: 'manual',
        scheduledFor: null,
        startedAt: NOW + index * 10,
        createRequest: (automation) => ({
          runId,
          automationId: automation.id,
          deadlineAt: NOW + index * 10 + 60_000,
          prompt: `Prompt ${index} ${'p'.repeat(4_000)}`,
          trigger: 'manual',
          chatSessionId: null,
          parentMessageId: null,
          promptOptions: defaultPromptOptions,
          requestedAt: NOW + index * 10,
        }),
      });
      await finalizeAutomationRun({
        runId,
        automationId: auto.id,
        status: 'succeeded',
        result: {
          ok: true,
          chatSessionId: `chat-${index}`,
          sessionUrl: null,
          parentMessageId: index + 1,
          assistantMessageId: index + 2,
          assistantText: 'r'.repeat(4_000),
          history: null,
          completedAt: NOW + index * 10 + 5,
        },
        runtimePatch: () => ({ lastRunAt: NOW + index * 10 + 5 }),
      });
    }

    // Claim an active running run that must never be evicted.
    const activeClaim = await claimAutomationRun({
      runId: 'active-running-run',
      automationId: auto.id,
      trigger: 'manual',
      scheduledFor: null,
      startedAt: NOW + 10_000,
      createRequest: (automation) => ({
        runId: 'active-running-run',
        automationId: automation.id,
        deadlineAt: NOW + 70_000,
        prompt: `Active prompt ${'z'.repeat(4_000)}`,
        trigger: 'manual',
        chatSessionId: null,
        parentMessageId: null,
        promptOptions: defaultPromptOptions,
        requestedAt: NOW + 10_000,
      }),
    });
    expect(activeClaim.kind).toBe('claimed');

    const runs = await getAutomationRuns({ automationId: auto.id });
    expect(runs.length).toBeLessThan(31);
    expect(runs.some((run) => run.id === 'active-running-run' && run.status === 'running')).toBe(
      true,
    );
    expect(local.totalBytesInUse()).toBeLessThanOrEqual(local.chromeStub.storage.local.QUOTA_BYTES);
  });

  it('runs pruning and budget checks once per coalesced 100-item burst', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    vi.stubGlobal('chrome', local.chromeStub);

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    await Promise.all(
      Array.from({ length: MUTATION_COUNT }, (_, index) => recordUsageTurn(usageInput(index))),
    );
    // Single-pass pruneUsageRecords sorts once per burst instead of 200 times.
    expect(sortSpy).toHaveBeenCalledTimes(1);
    expect(local.metric(USAGE_STORAGE_KEY).writes).toBe(1);

    local.chromeStub.storage.local.getBytesInUse.mockClear();
    await Promise.all(
      Array.from({ length: MUTATION_COUNT }, (_, index) =>
        appendToolCallHistory(toolCall(index), toolResult(index), 'manual_chat'),
      ),
    );
    // getStorageKeyBudgetBytes queries getBytesInUse(null) and getBytesInUse(key) once per burst (2 calls total).
    expect(local.chromeStub.storage.local.getBytesInUse).toHaveBeenCalledTimes(2);
    expect(local.metric(TOOL_HISTORY_STORAGE_KEY).writes).toBe(1);
  });

  it('coalesces concurrent bursts and enforces byte budgets across all seven collection stores', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    vi.stubGlobal('chrome', local.chromeStub);

    // 1. Automation store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createAutomation({
          name: `Auto ${index}`,
          prompt: `Prompt ${index}`,
          schedule: {
            kind: 'manual',
            expression: null,
            timezone: 'UTC',
            enabled: true,
            minimumIntervalMinutes: 5,
          },
          promptOptions: {
            modelType: null,
            searchEnabled: false,
            thinkingEnabled: false,
            refFileIds: [],
          },
        }),
      ),
    );
    expect(local.metric(AUTOMATION_STORAGE_KEY).writes).toBe(1);
    expect(await getAllAutomations()).toHaveLength(10);

    // 2. Saved items store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        saveSavedItem({
          kind: 'snippet',
          title: `Item ${index}`,
          content: `Content ${index}`,
          tags: ['burst'],
        }),
      ),
    );
    expect(local.metric(SAVED_ITEMS_STORAGE_KEY).writes).toBe(1);
    expect(await getAllSavedItems()).toHaveLength(10);

    // 3. Project store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) => createProjectContext({ name: `Project ${index}` })),
    );
    expect(local.metric(PROJECT_CONTEXT_STORAGE_KEY).writes).toBe(1);
    expect((await getProjectContextState()).projects).toHaveLength(10);

    // 4. Skill registry
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        saveSkill({
          name: `custom-skill-${index}`,
          description: `Skill ${index}`,
          instructions: `Do thing ${index}`,
          source: 'custom',
          memoryEnabled: false,
          enabled: true,
        }),
      ),
    );
    expect(local.metric(SKILLS_STORAGE_KEY).writes).toBe(1);
    expect(await getUserSkills()).toHaveLength(10);

    // 5. MCP store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createMcpServer({
          displayName: `MCP ${index}`,
          transport: { kind: 'streamable_http', url: `https://mcp-${index}.example.test` },
        }),
      ),
    );
    expect(local.metric(MCP_STORAGE_KEY).writes).toBe(1);
    expect(await getAllMcpServers()).toHaveLength(10);

    // 6. Preset store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        savePreset({
          id: `preset-${index}`,
          name: `Preset ${index}`,
          content: `System prompt ${index}`,
          createdAt: NOW + index,
          updatedAt: NOW + index,
        }),
      ),
    );
    expect(local.metric(PRESETS_STORAGE_KEY).writes).toBe(1);
    expect(await getAllPresets()).toHaveLength(10);

    // 7. Scenario store
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        addCustomScenario(`Scenario ${index}`, `Template ${index}: {text}`),
      ),
    );
    expect(local.metric(SCENARIO_STORAGE_KEY).writes).toBe(1);
    expect((await getAllScenarios()).filter((scenario) => !scenario.builtIn)).toHaveLength(10);

    // Verify quota-exceeded rejection before chrome.storage.local.set when headroom is exhausted.
    const tinyLocal = new InstrumentedLocalStorage(2_048);
    vi.stubGlobal('chrome', tinyLocal.chromeStub);

    await expect(
      saveSavedItem({
        kind: 'snippet',
        title: 'Oversized item',
        content: 'x'.repeat(2_000),
        tags: [],
      }),
    ).rejects.toBeInstanceOf(StorageQuotaExceededError);
    expect(tinyLocal.metric(SAVED_ITEMS_STORAGE_KEY).writes).toBe(0);

    await expect(
      createProjectContext({
        name: 'Oversized project',
        instructions: 'y'.repeat(2_000),
      }),
    ).rejects.toBeInstanceOf(StorageQuotaExceededError);
    expect(tinyLocal.metric(PROJECT_CONTEXT_STORAGE_KEY).writes).toBe(0);

    await expect(
      createMcpServer({
        displayName: 'Oversized MCP',
        transport: { kind: 'streamable_http', url: `https://example.test/${'z'.repeat(2_000)}` },
      }),
    ).rejects.toBeInstanceOf(StorageQuotaExceededError);
    expect(tinyLocal.metric(MCP_STORAGE_KEY).writes).toBe(0);
    expect(tinyLocal.totalBytesInUse()).toBeLessThanOrEqual(2_048);
  });

  it('falls back safely when chrome.storage.local.getBytesInUse is unavailable (Firefox)', async () => {
    installDeterministicEnvironment();
    const local = new InstrumentedLocalStorage();
    const firefoxStub = {
      storage: {
        local: {
          QUOTA_BYTES: local.chromeStub.storage.local.QUOTA_BYTES,
          get: local.chromeStub.storage.local.get,
          set: local.chromeStub.storage.local.set,
          remove: local.chromeStub.storage.local.remove,
        },
      },
    };
    vi.stubGlobal('chrome', firefoxStub);

    await expect(
      appendToolCallHistory(toolCall(1), toolResult(1), 'manual_chat'),
    ).resolves.toMatchObject({ call: { name: 'tool_1' } });
    await expect(recordUsageTurn(usageInput(1))).resolves.toMatchObject({ id: 'usage-001' });
    await expect(
      saveSavedItem({
        kind: 'snippet',
        title: 'Firefox item',
        content: 'Works without getBytesInUse',
        tags: [],
      }),
    ).resolves.toMatchObject({ title: 'Firefox item' });
  });
});

describe('externalized tool payload memory caps', () => {
  const namespace = 'test-payload-caps';

  afterEach(() => {
    clearExternalizedToolPayloadNamespace(namespace);
  });

  it('rejects a single first chunk exceeding EXTERNALIZED_PAYLOAD_MAX_CHARS', () => {
    const oversizedFirstChunk = 'a'.repeat(EXTERNALIZED_PAYLOAD_MAX_CHARS + 1);
    expect(() =>
      appendExternalizedToolPayloadChunk(
        'oversized-first',
        'artifact_create',
        oversizedFirstChunk,
        namespace,
      ),
    ).toThrow(`exceeded ${EXTERNALIZED_PAYLOAD_MAX_CHARS} chars`);

    expect(
      takeExternalizedToolPayloadText('oversized-first', 'artifact_create', namespace),
    ).toBeNull();
  });

  it('enforces EXTERNALIZED_PAYLOAD_MAX_ENTRIES by evicting oldest entries', () => {
    for (let index = 0; index < EXTERNALIZED_PAYLOAD_MAX_ENTRIES + 5; index += 1) {
      appendExternalizedToolPayloadChunk(
        `entry-${index}`,
        'artifact_create',
        `{"i":${index}}`,
        namespace,
      );
    }

    // Oldest 5 entries should have been evicted; newest entries remain.
    expect(takeExternalizedToolPayloadText('entry-0', 'artifact_create', namespace)).toBeNull();
    expect(takeExternalizedToolPayloadText('entry-4', 'artifact_create', namespace)).toBeNull();
    expect(
      takeExternalizedToolPayloadText(
        `entry-${EXTERNALIZED_PAYLOAD_MAX_ENTRIES + 4}`,
        'artifact_create',
        namespace,
      ),
    ).toBe(`{"i":${EXTERNALIZED_PAYLOAD_MAX_ENTRIES + 4}}`);
  });

  it('enforces EXTERNALIZED_PAYLOAD_MAX_TOTAL_CHARS across payloadEntries by evicting oldest entries', () => {
    const chunkSize = 4 * 1024 * 1024; // 4 MiB each
    const chunk = 'b'.repeat(chunkSize);
    const entriesNeededToExceed = Math.floor(EXTERNALIZED_PAYLOAD_MAX_TOTAL_CHARS / chunkSize) + 1;

    for (let index = 0; index < entriesNeededToExceed; index += 1) {
      appendExternalizedToolPayloadChunk(`big-${index}`, 'artifact_create', chunk, namespace);
    }

    // Oldest 4 MiB entry must have been evicted to stay within the 16 MiB global cap.
    expect(takeExternalizedToolPayloadText('big-0', 'artifact_create', namespace)).toBeNull();
    expect(
      takeExternalizedToolPayloadText(
        `big-${entriesNeededToExceed - 1}`,
        'artifact_create',
        namespace,
      )?.length,
    ).toBe(chunkSize);
  });
});

class InstrumentedLocalStorage {
  private readonly values = new Map<string, unknown>();
  private readonly storedBytes = new Map<string, number>();
  private readonly metrics = new Map<string, { writes: number; bytes: number }>();
  private nextWriteFailure: unknown;
  private readonly quotaBytes: number;

  constructor(quotaBytes: number = 10_485_760) {
    this.quotaBytes = quotaBytes;
    this.chromeStub.storage.local.QUOTA_BYTES = quotaBytes;
  }

  readonly chromeStub = {
    storage: {
      local: {
        QUOTA_BYTES: 10_485_760,
        getBytesInUse: vi.fn(async (keys?: string | string[] | null) => {
          if (keys === undefined || keys === null) {
            return this.totalBytesInUse();
          }
          if (typeof keys === 'string') {
            return this.storedBytes.get(keys) ?? 0;
          }
          let sum = 0;
          for (const key of keys) {
            sum += this.storedBytes.get(key) ?? 0;
          }
          return sum;
        }),
        get: vi.fn(async (key: string | string[]) => {
          if (Array.isArray(key)) {
            const result: Record<string, unknown> = {};
            for (const item of key) {
              if (this.values.has(item)) result[item] = clone(this.values.get(item));
            }
            return result;
          }
          return { [key]: clone(this.values.get(key)) };
        }),
        set: vi.fn(async (values: Record<string, unknown>) => {
          await delay(MODELED_WRITE_LATENCY_MS);
          if (this.nextWriteFailure !== undefined) {
            const failure = this.nextWriteFailure;
            this.nextWriteFailure = undefined;
            throw failure;
          }
          const nextEntrySizes = new Map<string, number>();
          let projectedTotal = this.totalBytesInUse();
          for (const [key, value] of Object.entries(values)) {
            const entryBytes = utf8Bytes(JSON.stringify({ [key]: value }));
            const previousBytes = this.storedBytes.get(key) ?? 0;
            projectedTotal += entryBytes - previousBytes;
            nextEntrySizes.set(key, entryBytes);
          }
          if (projectedTotal > this.quotaBytes) {
            throw new Error('QUOTA_BYTES quota exceeded');
          }
          for (const [key, value] of Object.entries(values)) {
            const entryBytes = nextEntrySizes.get(key) ?? 0;
            const metric = this.metric(key);
            metric.writes += 1;
            metric.bytes += entryBytes;
            this.storedBytes.set(key, entryBytes);
            this.values.set(key, clone(value));
          }
        }),
        remove: vi.fn(async (key: string) => {
          this.values.delete(key);
          this.storedBytes.delete(key);
        }),
      },
    },
  };

  seedRaw(key: string, value: unknown): void {
    const entryBytes = utf8Bytes(JSON.stringify({ [key]: value }));
    this.values.set(key, clone(value));
    this.storedBytes.set(key, entryBytes);
  }

  totalBytesInUse(): number {
    let total = 0;
    for (const bytes of this.storedBytes.values()) {
      total += bytes;
    }
    return total;
  }

  metric(key: string): { writes: number; bytes: number } {
    const existing = this.metrics.get(key);
    if (existing) return existing;
    const created = { writes: 0, bytes: 0 };
    this.metrics.set(key, created);
    return created;
  }

  failNextWrite(error: unknown): void {
    this.nextWriteFailure = error;
  }
}

class InstrumentedSyncConfigStorage implements SyncConfigStoragePort {
  present = false;
  value: unknown;
  writes = 0;
  bytes = 0;

  async read() {
    return { present: this.present, value: clone(this.value) };
  }

  async write(value: VersionedSyncConfig) {
    await delay(MODELED_WRITE_LATENCY_MS);
    this.writes += 1;
    this.bytes += utf8Bytes(JSON.stringify({ [SYNC_CONFIG_STORAGE_KEY]: value }));
    this.present = true;
    this.value = clone(value);
  }
}

function createSyncCoordinator(
  storage: InstrumentedSyncConfigStorage,
  overrides: Partial<SyncOperationEffects> = {},
) {
  return createSyncOperationCoordinator(createSyncConfigStore(storage), {
    test: overrides.test ?? (async () => {}),
    authorize: overrides.authorize ?? (async () => 'refresh'),
    upload: overrides.upload ?? (async () => COUNTS),
    download:
      overrides.download ??
      (async () => ({
        counts: COUNTS,
        projectContextChanged: false,
        savedItemsChanged: false,
      })),
    now: overrides.now,
  });
}

function usageInput(index: number): UsageTurnInput {
  return {
    id: `usage-${String(index).padStart(3, '0')}`,
    recordedAt: NOW + index,
    source: 'deepseek-web',
    chatSessionId: `chat-${String(index).padStart(3, '0')}`,
    assistantMessageId: index + 1,
    modelType: 'deepseek-chat',
    totalTokens: 100 + index,
    tokenSource: 'server',
    tps: 20 + index,
    speedSource: 'server',
    elapsedMs: 1_000 + index,
    messageCount: 2,
  };
}

function toolCall(index: number): ToolCall {
  return {
    name: `tool_${index}`,
    payload: { index, argument: `value-${String(index).padStart(3, '0')}` },
    raw: `<tool_${index}>{"index":${index}}</tool_${index}>`,
  };
}

function toolResult(index: number): ToolResult {
  return {
    ok: true,
    summary: `result ${index}`,
    detail: `detail ${String(index).padStart(3, '0')}`,
  };
}

function webdav(
  remotePath: string,
  lastSyncAt: number | null,
): Extract<SyncConfig, { provider: 'webdav' }> {
  return {
    provider: 'webdav',
    url: 'https://dav.example.test/root',
    username: 'user',
    password: 'secret',
    remotePath,
    lastSyncAt,
  };
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

async function runLocalTrace(mode: 'concurrent' | 'sequential') {
  const local = new InstrumentedLocalStorage();
  vi.stubGlobal('chrome', local.chromeStub);

  const usageStartedAt = performance.now();
  const usageResults =
    mode === 'concurrent'
      ? await Promise.all(
          Array.from({ length: MUTATION_COUNT }, (_, index) => recordUsageTurn(usageInput(index))),
        )
      : await runSequentially((index) => recordUsageTurn(usageInput(index)));
  const usageElapsedMs = performance.now() - usageStartedAt;

  const historyStartedAt = performance.now();
  const historyResults =
    mode === 'concurrent'
      ? await Promise.all(
          Array.from({ length: MUTATION_COUNT }, (_, index) =>
            appendToolCallHistory(toolCall(index), toolResult(index), 'manual_chat'),
          ),
        )
      : await runSequentially((index) =>
          appendToolCallHistory(toolCall(index), toolResult(index), 'manual_chat'),
        );
  const historyElapsedMs = performance.now() - historyStartedAt;

  return { local, usageResults, historyResults, usageElapsedMs, historyElapsedMs };
}

async function runSequentially<T>(operation: (index: number) => Promise<T>): Promise<T[]> {
  const results: T[] = [];
  for (let index = 0; index < MUTATION_COUNT; index += 1) {
    results.push(await operation(index));
  }
  return results;
}

function installDeterministicEnvironment(): void {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  let nextUuid = 0;
  vi.stubGlobal('crypto', {
    randomUUID: () => {
      nextUuid += 1;
      return `00000000-0000-4000-8000-${String(nextUuid).padStart(12, '0')}`;
    },
  });
}

function assertBudget(
  metric: { writes: number; bytes: number; elapsedMs: number },
  budget: { maxWrites: number; maxBytes: number; maxElapsedMs: number },
): void {
  expect(metric.writes).toBeLessThanOrEqual(budget.maxWrites);
  expect(metric.bytes).toBeLessThanOrEqual(budget.maxBytes);
  expect(metric.elapsedMs).toBeLessThanOrEqual(budget.maxElapsedMs);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}
