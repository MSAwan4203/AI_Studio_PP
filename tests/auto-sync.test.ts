import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_SELECTED_DATASETS,
  AUTO_SYNC_SETTINGS_STORAGE_KEY,
  AutoSyncScheduler,
  DEFAULT_AUTO_SYNC_SETTINGS,
  DEFAULT_SELECTED_DATASETS,
  normalizeAutoSyncSettings,
  shouldRunAutoSync,
  updateAutoSyncSettings,
} from '../core/sync/auto-sync';
import type { SyncConfig } from '../core/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Google Drive & Cloud Auto-Sync', () => {
  it('defaults to disabled with zero datasets selected on fresh installs', () => {
    expect(DEFAULT_AUTO_SYNC_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_AUTO_SYNC_SETTINGS.selectedDatasets).toEqual(DEFAULT_SELECTED_DATASETS);
    expect(normalizeAutoSyncSettings(null)).toEqual(DEFAULT_AUTO_SYNC_SETTINGS);
  });

  it('normalizes auto-sync settings with safe bounds and legacy upgrade migration', () => {
    expect(
      normalizeAutoSyncSettings({
        enabled: false,
        intervalMinutes: 1,
        debounceMs: 500_000,
        lastAutoSyncAt: 1700000000000,
        lastAutoSyncError: '  network timeout  ',
      }),
    ).toEqual({
      enabled: false,
      selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
      intervalMinutes: 5,
      debounceMs: 120_000,
      lastAutoSyncAt: 1700000000000,
      lastAutoSyncError: 'network timeout',
    });

    // Legacy user with enabled: true and missing selectedDatasets keeps all six datasets
    expect(
      normalizeAutoSyncSettings({
        enabled: true,
        intervalMinutes: 15,
      }),
    ).toEqual({
      enabled: true,
      selectedDatasets: { ...ALL_SELECTED_DATASETS },
      intervalMinutes: 15,
      debounceMs: DEFAULT_AUTO_SYNC_SETTINGS.debounceMs,
      lastAutoSyncAt: null,
      lastAutoSyncError: null,
    });

    // Enforces skills -> skillSources dependency and zero-dataset guard
    expect(
      normalizeAutoSyncSettings({
        enabled: true,
        selectedDatasets: {
          memories: false,
          skills: false,
          skillSources: true,
          presets: false,
          projectContext: false,
          savedItems: false,
        },
      }),
    ).toMatchObject({
      enabled: false,
      selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
    });
  });

  it('requires explicit opt-in, at least one selected dataset, and authorized provider credentials', () => {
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
    const configuredWebdav: SyncConfig = {
      provider: 'webdav',
      url: 'https://dav.example.com/dav/',
      username: 'u',
      password: 'p',
      remotePath: 'backup',
      lastSyncAt: null,
    };
    const optedInSettings = {
      ...DEFAULT_AUTO_SYNC_SETTINGS,
      enabled: true,
      selectedDatasets: {
        ...DEFAULT_SELECTED_DATASETS,
        memories: true,
      },
    };

    // Fresh profile stays off even after WEBDAV_TEST or SYNC_AUTHORIZE persists credentials
    expect(shouldRunAutoSync(unauthorizedGdrive, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(false);
    expect(shouldRunAutoSync(authorizedGdrive, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(false);
    expect(shouldRunAutoSync(configuredWebdav, DEFAULT_AUTO_SYNC_SETTINGS)).toBe(false);
    expect(shouldRunAutoSync(null, optedInSettings)).toBe(false);
    expect(
      shouldRunAutoSync(authorizedGdrive, {
        ...DEFAULT_AUTO_SYNC_SETTINGS,
        enabled: true,
        selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
      }),
    ).toBe(false);
    expect(shouldRunAutoSync(authorizedGdrive, optedInSettings)).toBe(true);
    expect(shouldRunAutoSync(configuredWebdav, optedInSettings)).toBe(true);
  });

  it('blocks enabling auto-sync with zero datasets and auto-disables when last dataset is unchecked', async () => {
    const storage: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: storage[key] })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storage, patch);
          }),
        },
      },
    });

    await expect(updateAutoSyncSettings({ enabled: true })).rejects.toThrow(
      'At least one dataset must be selected',
    );
    expect(storage[AUTO_SYNC_SETTINGS_STORAGE_KEY]).toBeUndefined();

    const enabled = await updateAutoSyncSettings({
      enabled: true,
      selectedDatasets: {
        ...DEFAULT_SELECTED_DATASETS,
        skills: true,
        skillSources: true,
      },
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.selectedDatasets.skills).toBe(true);
    expect(enabled.selectedDatasets.skillSources).toBe(true);

    // Disabling skills also disables skillSources and turns off auto-sync since 0 remain
    const afterUncheckingSkills = await updateAutoSyncSettings({
      selectedDatasets: {
        ...enabled.selectedDatasets,
        skills: false,
      },
    });
    expect(afterUncheckingSkills.selectedDatasets.skills).toBe(false);
    expect(afterUncheckingSkills.selectedDatasets.skillSources).toBe(false);
    expect(afterUncheckingSkills.enabled).toBe(false);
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

      // cancelPending prevents scheduled upload from firing
      scheduler.schedule('cancelled_edit');
      scheduler.cancelPending();
      await vi.advanceTimersByTimeAsync(1100);
      expect(reasons).toEqual(['skill_1', 'memory_3']);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
