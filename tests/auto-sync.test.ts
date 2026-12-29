import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_SYNC_SETTINGS_STORAGE_KEY,
  AutoSyncScheduler,
  DEFAULT_AUTO_SYNC_SETTINGS,
  decodeAutoSyncSettings,
  getAutoSyncSettings,
  shouldRunAutoSync,
  updateAutoSyncSettings,
} from '../core/sync/auto-sync';
import type { SyncConfig } from '../core/types';
import DataSubPage from '../entrypoints/sidepanel/components/settings/DataSubPage';
import type { SettingsState } from '../entrypoints/sidepanel/controllers/useSettingsController';

function createChromeStorageMock(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial };
  let changeListener:
    | ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
    | null = null;
  let readDelayMs = 0;

  const getSpy = vi.fn(async (key: string) => {
    if (readDelayMs > 0) {
      const delay = readDelayMs;
      readDelayMs = 0;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return Object.hasOwn(store, key) ? { [key]: structuredClone(store[key]) } : {};
  });
  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) {
      store[key] = structuredClone(value);
    }
  });
  const removeSpy = vi.fn(async (key: string) => {
    delete store[key];
  });

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: getSpy,
        set: setSpy,
        remove: removeSpy,
      },
      onChanged: {
        addListener: vi.fn((listener) => {
          changeListener = listener;
        }),
        removeListener: vi.fn((listener) => {
          if (changeListener === listener) changeListener = null;
        }),
      },
    },
  });

  return {
    store,
    getSpy,
    setSpy,
    removeSpy,
    setNextReadDelayMs: (ms: number) => {
      readDelayMs = ms;
    },
    emitChange: (changes: Record<string, chrome.storage.StorageChange>, areaName = 'local') => {
      changeListener?.(changes, areaName);
    },
  };
}

describe('Google Drive & Cloud Auto-Sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('decodes legacy v0 settings with safe bounds and preserves additive fields', () => {
    expect(
      decodeAutoSyncSettings({
        enabled: false,
        intervalMinutes: 1,
        debounceMs: 500_000,
        lastAutoSyncAt: 1700000000000,
        lastAutoSyncError: '  network timeout  ',
        additiveNote: 'keep-me',
      }),
    ).toEqual({
      schemaVersion: 1,
      enabled: false,
      intervalMinutes: 5,
      debounceMs: 120_000,
      lastAutoSyncAt: 1700000000000,
      lastAutoSyncError: 'network timeout',
      additiveNote: 'keep-me',
    });

    expect(() => decodeAutoSyncSettings(null)).toThrow();
    expect(() => decodeAutoSyncSettings('invalid')).toThrow();
    expect(() => decodeAutoSyncSettings({ schemaVersion: 2, enabled: true })).toThrow(
      'schemaVersion is not supported',
    );
    expect(() => decodeAutoSyncSettings({ enabled: 'yes' })).toThrow('enabled must be a boolean');
    expect(() => decodeAutoSyncSettings({ intervalMinutes: '15' })).toThrow(
      'intervalMinutes must be a finite number',
    );
  });

  it('returns defaults without writing when storage key is missing', async () => {
    const mock = createChromeStorageMock();
    await expect(getAutoSyncSettings()).resolves.toEqual(DEFAULT_AUTO_SYNC_SETTINGS);
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(AUTO_SYNC_SETTINGS_STORAGE_KEY in mock.store).toBe(false);
  });

  it('projects v0 storage records in memory without eager write and preserves additive fields across updates', async () => {
    const mock = createChromeStorageMock({
      [AUTO_SYNC_SETTINGS_STORAGE_KEY]: {
        enabled: false,
        intervalMinutes: 30,
        debounceMs: 5_000,
        lastAutoSyncAt: null,
        lastAutoSyncError: null,
        futureHint: 'preserve-me',
      },
    });

    const read = await getAutoSyncSettings();
    expect(read).toEqual({
      schemaVersion: 1,
      enabled: false,
      intervalMinutes: 30,
      debounceMs: 5_000,
      lastAutoSyncAt: null,
      lastAutoSyncError: null,
      futureHint: 'preserve-me',
    });
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(
      (mock.store[AUTO_SYNC_SETTINGS_STORAGE_KEY] as Record<string, unknown>).schemaVersion,
    ).toBeUndefined();

    const updated = await updateAutoSyncSettings({ enabled: true });
    expect(updated).toEqual({
      schemaVersion: 1,
      enabled: true,
      intervalMinutes: 30,
      debounceMs: 5_000,
      lastAutoSyncAt: null,
      lastAutoSyncError: null,
      futureHint: 'preserve-me',
    });
    expect(mock.setSpy).toHaveBeenCalledTimes(1);
    expect(mock.store[AUTO_SYNC_SETTINGS_STORAGE_KEY]).toEqual(updated);
  });

  it('rejects future-version and corrupt records while leaving raw storage untouched', async () => {
    const futureRecord = { schemaVersion: 2, enabled: true, extra: 99 };
    const mock = createChromeStorageMock({
      [AUTO_SYNC_SETTINGS_STORAGE_KEY]: futureRecord,
    });

    await expect(getAutoSyncSettings()).rejects.toThrow('schemaVersion is not supported');
    await expect(updateAutoSyncSettings({ enabled: false })).rejects.toThrow(
      'schemaVersion is not supported',
    );
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(mock.store[AUTO_SYNC_SETTINGS_STORAGE_KEY]).toEqual(futureRecord);

    const corruptRecord = { schemaVersion: 1, enabled: 'not-a-boolean' };
    const corruptMock = createChromeStorageMock({
      [AUTO_SYNC_SETTINGS_STORAGE_KEY]: corruptRecord,
    });
    await expect(getAutoSyncSettings()).rejects.toThrow('enabled must be a boolean');
    await expect(updateAutoSyncSettings({ intervalMinutes: 20 })).rejects.toThrow(
      'enabled must be a boolean',
    );
    expect(corruptMock.setSpy).not.toHaveBeenCalled();
    expect(corruptMock.store[AUTO_SYNC_SETTINGS_STORAGE_KEY]).toEqual(corruptRecord);
  });

  it('serializes concurrent updateAutoSyncSettings patches without lost updates or queue poisoning', async () => {
    const mock = createChromeStorageMock({
      [AUTO_SYNC_SETTINGS_STORAGE_KEY]: {
        schemaVersion: 1,
        enabled: true,
        intervalMinutes: 15,
        debounceMs: 15_000,
        lastAutoSyncAt: null,
        lastAutoSyncError: null,
      },
    });
    mock.setNextReadDelayMs(15);

    const p1 = updateAutoSyncSettings({ enabled: false });
    const p2 = updateAutoSyncSettings({ intervalMinutes: 45 });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.enabled).toBe(false);
    expect(r2.enabled).toBe(false);
    expect(r2.intervalMinutes).toBe(45);

    mock.setSpy.mockRejectedValueOnce(new Error('storage quota error'));
    await expect(updateAutoSyncSettings({ debounceMs: 5_000 })).rejects.toThrow(
      'storage quota error',
    );
    await expect(updateAutoSyncSettings({ lastAutoSyncAt: 1700000001000 })).resolves.toMatchObject({
      enabled: false,
      intervalMinutes: 45,
      lastAutoSyncAt: 1700000001000,
    });
  });

  it('requires enabled auto-sync and authorized provider credentials', () => {
    const unauthorizedGdrive: SyncConfig = {
      provider: 'gdrive',
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: '',
      lastSyncAt: null,
    };
    const authorizedGdrive: SyncConfig = {
      ...unauthorizedGdrive,
      refreshToken: 'refresh-tok-123',
    };

    expect(shouldRunAutoSync(unauthorizedGdrive, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(false);
    expect(shouldRunAutoSync(authorizedGdrive, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(true);
    expect(
      shouldRunAutoSync(authorizedGdrive, { ...DEFAULT_AUTO_SYNC_SETTINGS, enabled: false }),
    ).toBe(false);
    expect(shouldRunAutoSync(null, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(false);
  });

  it('coalesces rapid local mutations into one debounced upload and recovers cleanly after errors', async () => {
    vi.useFakeTimers();
    try {
      const reasons: string[] = [];
      let shouldFail = true;
      const onError = vi.fn();

      const scheduler = new AutoSyncScheduler({
        debounceMs: 1000,
        runSync: async (reason) => {
          reasons.push(reason);
          if (shouldFail) {
            shouldFail = false;
            throw new Error('transient network failure');
          }
        },
        onError,
      });

      // Rapid burst of 3 saves should coalesce into 1 upload
      scheduler.schedule('memory_1');
      scheduler.schedule('memory_2');
      scheduler.schedule('skill_1');

      await vi.advanceTimersByTimeAsync(1100);
      expect(reasons).toEqual(['skill_1']);
      expect(onError).toHaveBeenCalledTimes(1);

      // Failed run must not poison future auto-syncs
      scheduler.schedule('memory_3');
      await vi.advanceTimersByTimeAsync(1100);
      expect(reasons).toEqual(['skill_1', 'memory_3']);
      expect(onError).toHaveBeenCalledTimes(1);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DataSubPage auto-sync storage error boundary', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container?.remove();
    vi.unstubAllGlobals();
  });

  it('shows an error banner and preserves confirmed auto-sync UI state when storage.onChanged delivers an unsupported schema', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const mock = createChromeStorageMock({
      [AUTO_SYNC_SETTINGS_STORAGE_KEY]: {
        schemaVersion: 1,
        enabled: false,
        intervalMinutes: 30,
        debounceMs: 15_000,
        lastAutoSyncAt: null,
        lastAutoSyncError: null,
      },
    });

    container = document.createElement('div');
    document.body.append(container);

    const mockSettingsState = {
      syncConfig: {
        provider: 'gdrive',
        clientId: 'cid',
        clientSecret: 'csec',
        refreshToken: 'tok',
        lastSyncAt: null,
      },
      syncRedirectUri: 'https://example.invalid/callback',
      syncBusy: false,
      syncStatus: 'idle',
      syncMessage: '',
      memoryCount: 0,
      captureSyncTarget: vi.fn(),
      switchSyncProvider: vi.fn(),
      updateSyncField: vi.fn(),
      handleAuthorizeSync: vi.fn(),
      handleTestSync: vi.fn(),
      handleUploadSync: vi.fn(),
      handleDownloadSync: vi.fn(),
      handleExport: vi.fn(),
      handleExportLogs: vi.fn(async () => {}),
      handleImport: vi.fn(),
      handleClearAllMemories: vi.fn(async () => {}),
    } as unknown as SettingsState;

    await act(async () => {
      root = createRoot(container);
      root.render(React.createElement(DataSubPage, { state: mockSettingsState }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(false);

    // Emit an unsupported future schema via chrome.storage.onChanged
    await act(async () => {
      mock.emitChange({
        [AUTO_SYNC_SETTINGS_STORAGE_KEY]: {
          newValue: { schemaVersion: 2, enabled: true },
        },
      });
    });

    // Confirmed UI state must remain unchanged (false) and error banner must be displayed
    expect(checkbox.checked).toBe(false);
    expect(container.textContent).toContain('schemaVersion is not supported');
  });
});
