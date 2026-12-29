import {
  booleanValue,
  finiteNumber,
  plainRecordValue,
  stringValue,
} from '../persistence/codec-primitives';
import type { StorageSlotPort, VersionedValueCodec } from '../persistence/versioned-repository';
import {
  createVersionedSettingsStore,
  type VersionedSettingsStore,
} from '../persistence/versioned-settings-store';
import type { SyncConfig } from '../types';

export const AUTO_SYNC_SETTINGS_STORAGE_KEY = 'aistudio_pp_auto_sync_settings';
export const AUTO_SYNC_SETTINGS_SCHEMA_VERSION = 1 as const;
export const AUTO_SYNC_ALARM_NAME = 'aistudio_pp_auto_sync';
export const DEFAULT_AUTO_SYNC_DEBOUNCE_MS = 15_000;
export const DEFAULT_AUTO_SYNC_INTERVAL_MINUTES = 15;

export interface AutoSyncSettings {
  schemaVersion: typeof AUTO_SYNC_SETTINGS_SCHEMA_VERSION;
  enabled: boolean;
  intervalMinutes: number;
  debounceMs: number;
  lastAutoSyncAt: number | null;
  lastAutoSyncError: string | null;
}

export type AutoSyncSettingsPatch = Partial<
  Pick<
    AutoSyncSettings,
    'enabled' | 'intervalMinutes' | 'debounceMs' | 'lastAutoSyncAt' | 'lastAutoSyncError'
  >
>;

export const DEFAULT_AUTO_SYNC_SETTINGS: AutoSyncSettings = {
  schemaVersion: AUTO_SYNC_SETTINGS_SCHEMA_VERSION,
  enabled: true,
  intervalMinutes: DEFAULT_AUTO_SYNC_INTERVAL_MINUTES,
  debounceMs: DEFAULT_AUTO_SYNC_DEBOUNCE_MS,
  lastAutoSyncAt: null,
  lastAutoSyncError: null,
};

export function createDefaultAutoSyncSettings(): AutoSyncSettings {
  return { ...DEFAULT_AUTO_SYNC_SETTINGS };
}

export function decodeAutoSyncSettings(
  raw: unknown,
  path = AUTO_SYNC_SETTINGS_STORAGE_KEY,
): AutoSyncSettings {
  const obj = plainRecordValue(raw, path);
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== AUTO_SYNC_SETTINGS_SCHEMA_VERSION) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }

  const enabled =
    obj.enabled === undefined
      ? DEFAULT_AUTO_SYNC_SETTINGS.enabled
      : booleanValue(obj.enabled, `${path}.enabled`);

  const intervalRaw =
    obj.intervalMinutes === undefined
      ? DEFAULT_AUTO_SYNC_INTERVAL_MINUTES
      : Math.round(finiteNumber(obj.intervalMinutes, `${path}.intervalMinutes`));

  const debounceRaw =
    obj.debounceMs === undefined
      ? DEFAULT_AUTO_SYNC_DEBOUNCE_MS
      : Math.round(finiteNumber(obj.debounceMs, `${path}.debounceMs`));

  const lastAutoSyncAt =
    obj.lastAutoSyncAt === undefined || obj.lastAutoSyncAt === null
      ? null
      : finiteNumber(obj.lastAutoSyncAt, `${path}.lastAutoSyncAt`);

  let lastAutoSyncError: string | null = null;
  if (obj.lastAutoSyncError !== undefined && obj.lastAutoSyncError !== null) {
    const trimmed = stringValue(obj.lastAutoSyncError, `${path}.lastAutoSyncError`).trim();
    lastAutoSyncError = trimmed.length > 0 ? trimmed.slice(0, 300) : null;
  }
  return {
    ...obj,
    schemaVersion: AUTO_SYNC_SETTINGS_SCHEMA_VERSION,
    enabled,
    intervalMinutes: Math.min(240, Math.max(5, intervalRaw)),
    debounceMs: Math.min(120_000, Math.max(1_000, debounceRaw)),
    lastAutoSyncAt,
    lastAutoSyncError,
  };
}

export const autoSyncSettingsCodec: VersionedValueCodec<AutoSyncSettings> = {
  decode: decodeAutoSyncSettings,
  encode(value) {
    return decodeAutoSyncSettings(value, AUTO_SYNC_SETTINGS_STORAGE_KEY);
  },
};

export function createAutoSyncSettingsStore(
  storage?: StorageSlotPort,
): VersionedSettingsStore<AutoSyncSettings> {
  return createVersionedSettingsStore<AutoSyncSettings>({
    key: AUTO_SYNC_SETTINGS_STORAGE_KEY,
    label: AUTO_SYNC_SETTINGS_STORAGE_KEY,
    createDefault: createDefaultAutoSyncSettings,
    codec: autoSyncSettingsCodec,
    storage,
  });
}

const autoSyncSettingsStore = createAutoSyncSettingsStore();

export function decodeAutoSyncSettingsStorageChange(newValue: unknown): AutoSyncSettings {
  return autoSyncSettingsStore.decodeStorageChange(newValue);
}

export function isSyncConfigAuthorizedForAutoSync(config: SyncConfig | null | undefined): boolean {
  if (!config) return false;
  if (config.provider === 'gdrive' || config.provider === 'onedrive') {
    return Boolean(config.clientId && config.clientSecret && config.refreshToken);
  }
  if (config.provider === 'webdav') {
    return Boolean(config.url);
  }
  return false;
}

export function shouldRunAutoSync(
  config: SyncConfig | null | undefined,
  settings: AutoSyncSettings,
): boolean {
  if (!settings.enabled) return false;
  return isSyncConfigAuthorizedForAutoSync(config);
}

export function getAutoSyncSettings(): Promise<AutoSyncSettings> {
  return autoSyncSettingsStore.read();
}

export function updateAutoSyncSettings(patch: AutoSyncSettingsPatch): Promise<AutoSyncSettings> {
  return autoSyncSettingsStore.update((current) => {
    const next: AutoSyncSettings = {
      ...current,
      schemaVersion: AUTO_SYNC_SETTINGS_SCHEMA_VERSION,
    };
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (patch.intervalMinutes !== undefined) next.intervalMinutes = patch.intervalMinutes;
    if (patch.debounceMs !== undefined) next.debounceMs = patch.debounceMs;
    if (patch.lastAutoSyncAt !== undefined) next.lastAutoSyncAt = patch.lastAutoSyncAt;
    if (patch.lastAutoSyncError !== undefined) next.lastAutoSyncError = patch.lastAutoSyncError;
    return next;
  });
}

export interface AutoSyncSchedulerOptions {
  debounceMs?: number;
  runSync: (reason: string) => Promise<void>;
  onError?: (error: unknown, reason: string) => void;
}

/**
 * Coalesces rapid local state mutations (e.g., multiple memory_save or
 * skill_draft_create calls in a single chat turn) into one debounced cloud
 * sync upload. Failed runs never poison future schedules.
 */
export class AutoSyncScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private pendingReason: string | null = null;
  private disposed = false;
  private readonly debounceMs: number;
  private readonly runSync: (reason: string) => Promise<void>;
  private readonly onError?: (error: unknown, reason: string) => void;

  constructor(options: AutoSyncSchedulerOptions) {
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_AUTO_SYNC_DEBOUNCE_MS);
    this.runSync = options.runSync;
    this.onError = options.onError;
  }

  schedule(reason = 'state_change'): void {
    if (this.disposed) return;
    this.pendingReason = reason;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
  }

  async flush(explicitReason?: string): Promise<void> {
    if (this.disposed) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const reason = explicitReason ?? this.pendingReason ?? 'manual_flush';
    if (this.inFlight) {
      this.pendingReason = reason;
      return;
    }
    this.pendingReason = null;
    this.inFlight = true;
    try {
      await this.runSync(reason);
    } catch (error) {
      this.onError?.(error, reason);
    } finally {
      this.inFlight = false;
      if (!this.disposed && this.pendingReason !== null) {
        const nextReason = this.pendingReason;
        this.pendingReason = null;
        this.schedule(nextReason);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pendingReason = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
