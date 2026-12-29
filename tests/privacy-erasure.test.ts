import { describe, expect, it, vi } from 'vitest';
import { AutoSyncScheduler, AUTO_SYNC_ALARM_NAME } from '../core/sync/auto-sync';
import {
  CREDENTIALS_AND_SYNC_LOCAL_STORAGE_KEYS,
  CREDENTIALS_AND_SYNC_SESSION_STORAGE_KEYS,
  executeLocalErasure,
  FACTORY_RESET_INDEXEDDB_NAMES,
  LEGACY_INLINE_AGENT_TRACES_KEY,
  LEGACY_TOOL_EXECUTION_BLOCKS_KEY,
  LIBRARY_LOCAL_STORAGE_KEYS,
  MANUAL_CLEANUP_MCP_FILE_HINT,
  MANUAL_CLEANUP_NATIVE_LOG_HINT,
} from '../core/privacy/erasure-service';
import { decodeLocalErasureRequest } from '../core/privacy/types';
import { createPrivacyRuntimeHandlers } from '../entrypoints/background/privacy-runtime-handlers';

describe('decodeLocalErasureRequest', () => {
  it('rejects requests without explicit confirmation', () => {
    expect(() =>
      decodeLocalErasureRequest({
        mode: 'factory_reset',
        confirmed: false,
      }),
    ).toThrow(/confirmed: true/i);
  });

  it('rejects categories mode with empty or unknown categories', () => {
    expect(() =>
      decodeLocalErasureRequest({
        mode: 'categories',
        categories: [],
        confirmed: true,
      }),
    ).toThrow(/at least one category/i);

    expect(() =>
      decodeLocalErasureRequest({
        mode: 'categories',
        categories: ['not_a_real_category'],
        confirmed: true,
      }),
    ).toThrow(/Unsupported erasure category/i);
  });

  it('deduplicates valid categories and accepts factory_reset', () => {
    expect(
      decodeLocalErasureRequest({
        mode: 'categories',
        categories: ['memories', 'artifacts', 'memories'],
        confirmed: true,
      }),
    ).toEqual({
      mode: 'categories',
      categories: ['memories', 'artifacts'],
      confirmed: true,
    });

    expect(
      decodeLocalErasureRequest({
        mode: 'factory_reset',
        includeLocalBackend: true,
        confirmed: true,
      }),
    ).toEqual({
      mode: 'factory_reset',
      includeLocalBackend: true,
      confirmed: true,
    });
  });
});

describe('executeLocalErasure', () => {
  it('pauses AutoSyncScheduler, cancels pending timers, and clears auto-sync alarm BEFORE deleting any store', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const uploadSpy = vi.fn(async () => {
      events.push('upload');
    });
    const scheduler = new AutoSyncScheduler({ runSync: uploadSpy, debounceMs: 500 });
    scheduler.schedule('pre_erasure_change');

    const report = await executeLocalErasure(
      {
        mode: 'categories',
        categories: ['memories', 'artifacts', 'tool_history'],
        confirmed: true,
      },
      {
        autoSyncScheduler: {
          pause: () => {
            events.push('pause');
            scheduler.pause();
          },
          resume: () => {
            events.push('resume');
            scheduler.resume();
          },
          cancelPending: () => {
            events.push('cancelPending');
            scheduler.cancelPending();
          },
        },
        clearAutoSyncAlarm: async () => {
          events.push(`clearAlarm:${AUTO_SYNC_ALARM_NAME}`);
          return true;
        },
        clearMemories: async () => {
          events.push('clearMemories');
          // Even if a downstream mutation tries to schedule sync during erasure, it must be suppressed.
          scheduler.schedule('during_erasure');
        },
        clearArtifacts: async () => {
          events.push('clearArtifacts');
        },
        clearToolCallHistory: async () => {
          events.push('clearToolCallHistory');
        },
        clearUsageStats: async () => {
          events.push('clearUsageStats');
        },
        clearDiagnosticLogs: () => {
          events.push('clearDiagnosticLogs');
        },
        removeLocalStorageKeys: async (keys) => {
          events.push(`removeLocal:${keys.join(',')}`);
        },
      },
    );

    // Advance timers far past debounce window — zero uploads must happen.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(uploadSpy).not.toHaveBeenCalled();

    // Pause and alarm clear must precede all deletions.
    expect(events[0]).toBe('pause');
    expect(events[1]).toBe(`clearAlarm:${AUTO_SYNC_ALARM_NAME}`);
    expect(events).toContain('clearMemories');
    expect(events).toContain('clearArtifacts');
    expect(events).toContain('clearToolCallHistory');
    expect(events).toContain(
      `removeLocal:${LEGACY_TOOL_EXECUTION_BLOCKS_KEY},${LEGACY_INLINE_AGENT_TRACES_KEY}`,
    );
    // Selective erasure without credentials_sync resumes scheduler at the end.
    expect(events[events.length - 1]).toBe('resume');

    expect(report.ok).toBe(true);
    expect(report.syncPaused).toBe(true);
    expect(report.autoSyncAlarmCleared).toBe(true);
    expect(report.clearedCategories).toEqual(['memories', 'artifacts', 'tool_history']);
    expect(report.deletedDatabases).toEqual([]);
    expect(report.clearedStorageAreas).toEqual([]);
    expect(report.manualCleanupPaths).toContain(MANUAL_CLEANUP_NATIVE_LOG_HINT);

    vi.useRealTimers();
  });

  it('erases only selected categories and leaves credentials/unselected stores untouched', async () => {
    const clearMemories = vi.fn(async () => {});
    const clearArtifacts = vi.fn(async () => {});
    const clearToolCallHistory = vi.fn(async () => {});
    const clearUsageStats = vi.fn(async () => {});
    const clearCachedClientHeaders = vi.fn(async () => {});
    const removeLocalStorageKeys = vi.fn(async () => {});
    const removeSessionStorageKeys = vi.fn(async () => {});
    const clearLocalStorage = vi.fn(async () => {});
    const clearSessionStorage = vi.fn(async () => {});
    const deleteIndexedDatabase = vi.fn(async () => {});

    const report = await executeLocalErasure(
      {
        mode: 'categories',
        categories: ['library'],
        confirmed: true,
      },
      {
        clearAutoSyncAlarm: async () => true,
        clearMemories,
        clearArtifacts,
        clearToolCallHistory,
        clearUsageStats,
        clearCachedClientHeaders,
        removeLocalStorageKeys,
        removeSessionStorageKeys,
        clearLocalStorage,
        clearSessionStorage,
        deleteIndexedDatabase,
      },
    );

    expect(report.clearedCategories).toEqual(['library']);
    expect(removeLocalStorageKeys).toHaveBeenCalledWith(LIBRARY_LOCAL_STORAGE_KEYS);
    expect(clearMemories).not.toHaveBeenCalled();
    expect(clearArtifacts).not.toHaveBeenCalled();
    expect(clearToolCallHistory).not.toHaveBeenCalled();
    expect(clearCachedClientHeaders).not.toHaveBeenCalled();
    expect(removeSessionStorageKeys).not.toHaveBeenCalled();
    expect(clearLocalStorage).not.toHaveBeenCalled();
    expect(clearSessionStorage).not.toHaveBeenCalled();
    expect(deleteIndexedDatabase).not.toHaveBeenCalled();
  });

  it('keeps auto-sync paused when credentials_sync category is erased', async () => {
    const pause = vi.fn();
    const resume = vi.fn();
    const removeLocalStorageKeys = vi.fn(async () => {});
    const removeSessionStorageKeys = vi.fn(async () => {});
    const clearCachedClientHeaders = vi.fn(async () => {});

    const report = await executeLocalErasure(
      {
        mode: 'categories',
        categories: ['credentials_sync'],
        confirmed: true,
      },
      {
        autoSyncScheduler: { pause, resume, cancelPending: vi.fn() },
        clearAutoSyncAlarm: async () => true,
        removeLocalStorageKeys,
        removeSessionStorageKeys,
        clearCachedClientHeaders,
      },
    );

    expect(pause).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    expect(clearCachedClientHeaders).toHaveBeenCalledTimes(1);
    expect(removeLocalStorageKeys).toHaveBeenCalledWith(CREDENTIALS_AND_SYNC_LOCAL_STORAGE_KEYS);
    expect(removeSessionStorageKeys).toHaveBeenCalledWith(
      CREDENTIALS_AND_SYNC_SESSION_STORAGE_KEYS,
    );
    expect(report.clearedCategories).toEqual(['credentials_sync']);
  });

  it('closes IndexedDB handles, deletes all 3 databases, and clears local + session storage on factory_reset', async () => {
    const callOrder: string[] = [];
    const pause = vi.fn(() => callOrder.push('pause'));
    const resume = vi.fn(() => callOrder.push('resume'));

    const report = await executeLocalErasure(
      {
        mode: 'factory_reset',
        includeLocalBackend: false,
        confirmed: true,
      },
      {
        autoSyncScheduler: { pause, resume, cancelPending: vi.fn() },
        clearAutoSyncAlarm: async () => {
          callOrder.push('clearAlarm');
          return true;
        },
        closeIndexedDbHandles: () => {
          callOrder.push('closeHandles');
        },
        deleteIndexedDatabase: async (name) => {
          callOrder.push(`deleteDb:${name}`);
        },
        clearLocalStorage: async () => {
          callOrder.push('clearLocalStorage');
        },
        clearSessionStorage: async () => {
          callOrder.push('clearSessionStorage');
        },
        clearCachedClientHeaders: async () => {
          callOrder.push('clearCachedClientHeaders');
        },
        clearDiagnosticLogs: () => {
          callOrder.push('clearDiagnosticLogs');
        },
      },
    );

    expect(callOrder).toEqual([
      'pause',
      'clearAlarm',
      'closeHandles',
      'deleteDb:DeepSeekPP',
      'deleteDb:DeepSeekPPArtifacts',
      'deleteDb:DeepSeekPPSyncRecovery',
      'clearLocalStorage',
      'clearSessionStorage',
      'clearCachedClientHeaders',
      'clearDiagnosticLogs',
    ]);
    expect(resume).not.toHaveBeenCalled();
    expect(report.mode).toBe('factory_reset');
    expect(report.deletedDatabases).toEqual([...FACTORY_RESET_INDEXEDDB_NAMES]);
    expect(report.clearedStorageAreas).toEqual(['local', 'session']);
    expect(report.localBackend.status).toBe('skipped');
    expect(report.errors).toEqual([]);
  });

  it('completes browser erasure gracefully when local companion backend is unreachable', async () => {
    const clearLocalStorage = vi.fn(async () => {});
    const clearSessionStorage = vi.fn(async () => {});
    const deleteIndexedDatabase = vi.fn(async () => {});

    const report = await executeLocalErasure(
      {
        mode: 'factory_reset',
        includeLocalBackend: true,
        confirmed: true,
      },
      {
        clearAutoSyncAlarm: async () => true,
        closeIndexedDbHandles: () => {},
        deleteIndexedDatabase,
        clearLocalStorage,
        clearSessionStorage,
        clearCachedClientHeaders: async () => {},
        clearDiagnosticLogs: () => {},
        getLocalBackendConfig: async () => ({
          enabled: true,
          baseUrl: 'http://127.0.0.1:4319',
          pairingToken: 'super-secret-token-should-never-appear',
          model: 'gemini-helium',
          thinkingLevel: 'medium',
          enableLocalTools: true,
        }),
        wipeLocalBackend: async () => ({
          attempted: true,
          status: 'unreachable',
          error: 'Failed to fetch',
        }),
      },
    );

    // Browser erasure still succeeded completely.
    expect(deleteIndexedDatabase).toHaveBeenCalledTimes(3);
    expect(clearLocalStorage).toHaveBeenCalledTimes(1);
    expect(clearSessionStorage).toHaveBeenCalledTimes(1);
    expect(report.ok).toBe(true);
    expect(report.localBackend.status).toBe('unreachable');
    expect(report.manualCleanupPaths).toContain(MANUAL_CLEANUP_MCP_FILE_HINT);
    expect(report.manualCleanupPaths).toContain(MANUAL_CLEANUP_NATIVE_LOG_HINT);
    // Pairing token must never leak into the report.
    expect(JSON.stringify(report)).not.toContain('super-secret-token-should-never-appear');
  });

  it('wires ERASE_ALL_LOCAL_DATA through createPrivacyRuntimeHandlers', async () => {
    const eraseAllLocalData = vi.fn(async () => ({
      ok: true as const,
      mode: 'categories' as const,
      clearedCategories: ['memories' as const],
      deletedDatabases: [],
      clearedStorageAreas: [],
      localBackend: { attempted: false, status: 'skipped' as const },
      manualCleanupPaths: [MANUAL_CLEANUP_NATIVE_LOG_HINT],
      syncPaused: true,
      autoSyncAlarmCleared: true,
      errors: [],
      completedAt: 123456,
    }));

    const [handler] = createPrivacyRuntimeHandlers({ eraseAllLocalData });
    expect(handler.type).toBe('ERASE_ALL_LOCAL_DATA');

    const response = await handler.handle(
      {
        type: 'ERASE_ALL_LOCAL_DATA',
        payload: { mode: 'categories', categories: ['memories'], confirmed: true },
      },
      {
        runtimeId: 'test-ext-id',
        surface: 'extension_context',
        senderUrl: 'chrome-extension://test-ext-id/sidepanel.html',
        senderOrigin: 'chrome-extension://test-ext-id',
        documentSessionId: 'doc-session-1',
        tabId: 42,
      },
    );

    expect(eraseAllLocalData).toHaveBeenCalledWith(
      { mode: 'categories', categories: ['memories'], confirmed: true },
      42,
    );
    expect(response).toMatchObject({
      ok: true,
      mode: 'categories',
      clearedCategories: ['memories'],
    });
  });
});
