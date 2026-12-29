import { describe, expect, it, vi } from 'vitest';
import {
  AutoSyncScheduler,
  DEFAULT_AUTO_SYNC_SETTINGS,
  normalizeAutoSyncSettings,
  shouldRunAutoSync,
} from '../core/sync/auto-sync';
import type { SyncConfig } from '../core/types';

describe('Google Drive & Cloud Auto-Sync', () => {
  it('normalizes auto-sync settings with safe bounds', () => {
    expect(normalizeAutoSyncSettings(null)).toEqual(DEFAULT_AUTO_SYNC_SETTINGS);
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
      intervalMinutes: 5,
      debounceMs: 120_000,
      lastAutoSyncAt: 1700000000000,
      lastAutoSyncError: 'network timeout',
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

  it('cancels a pending debounced upload without permanently disposing the scheduler', async () => {
    vi.useFakeTimers();
    try {
      const reasons: string[] = [];
      const scheduler = new AutoSyncScheduler({
        debounceMs: 1000,
        runSync: async (reason) => {
          reasons.push(reason);
        },
      });

      scheduler.schedule('before_disconnect');
      scheduler.cancel();

      await vi.advanceTimersByTimeAsync(2000);
      expect(reasons).toEqual([]);

      // Reconnecting later still allows scheduling new auto-syncs.
      scheduler.schedule('after_reconnect');
      await vi.advanceTimersByTimeAsync(1100);
      expect(reasons).toEqual(['after_reconnect']);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
