import { createSerialOperationQueue } from '../persistence/serial-operation-queue';
import type { SyncConfig } from '../types';
import { SYNC_DATASET_KEYS, type SyncDatasetKey, type SyncSelectedDatasets } from './contracts';

export const AUTO_SYNC_SETTINGS_STORAGE_KEY = 'aistudio_pp_auto_sync_settings';
export const AUTO_SYNC_ALARM_NAME = 'aistudio_pp_auto_sync';
export const DEFAULT_AUTO_SYNC_DEBOUNCE_MS = 15_000;
export const DEFAULT_AUTO_SYNC_INTERVAL_MINUTES = 15;

export const DEFAULT_SELECTED_DATASETS: Readonly<SyncSelectedDatasets> = Object.freeze({
  memories: false,
  skills: false,
  skillSources: false,
  presets: false,
  projectContext: false,
  savedItems: false,
});

export const ALL_SELECTED_DATASETS: Readonly<SyncSelectedDatasets> = Object.freeze({
  memories: true,
  skills: true,
  skillSources: true,
  presets: true,
  projectContext: true,
  savedItems: true,
});

export interface AutoSyncSettings {
  enabled: boolean;
  selectedDatasets: SyncSelectedDatasets;
  intervalMinutes: number;
  debounceMs: number;
  lastAutoSyncAt: number | null;
  lastAutoSyncError: string | null;
}

export const DEFAULT_AUTO_SYNC_SETTINGS: AutoSyncSettings = {
  enabled: false,
  selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
  intervalMinutes: DEFAULT_AUTO_SYNC_INTERVAL_MINUTES,
  debounceMs: DEFAULT_AUTO_SYNC_DEBOUNCE_MS,
  lastAutoSyncAt: null,
  lastAutoSyncError: null,
};

export function createSelectedDatasets(
  overrides?: Partial<SyncSelectedDatasets>,
  defaultValue = false,
): SyncSelectedDatasets {
  const base: SyncSelectedDatasets = {
    memories: defaultValue,
    skills: defaultValue,
    skillSources: defaultValue,
    presets: defaultValue,
    projectContext: defaultValue,
    savedItems: defaultValue,
  };
  if (overrides) {
    for (const key of SYNC_DATASET_KEYS) {
      if (typeof overrides[key] === 'boolean') {
        base[key] = overrides[key];
      }
    }
  }
  if (!base.skills) {
    base.skillSources = false;
  }
  return base;
}

export function normalizeSelectedDatasets(raw: unknown, fallbackAll = false): SyncSelectedDatasets {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createSelectedDatasets(undefined, fallbackAll);
  }
  const obj = raw as Record<string, unknown>;
  const normalized: SyncSelectedDatasets = {
    memories: obj.memories === true,
    skills: obj.skills === true,
    skillSources: obj.skillSources === true,
    presets: obj.presets === true,
    projectContext: obj.projectContext === true,
    savedItems: obj.savedItems === true,
  };
  if (!normalized.skills) {
    normalized.skillSources = false;
  }
  return normalized;
}

export function getSelectedDatasetKeys(selected: Readonly<SyncSelectedDatasets>): SyncDatasetKey[] {
  return SYNC_DATASET_KEYS.filter((key) => selected[key] === true);
}

export function hasAnySelectedDataset(selected: Readonly<SyncSelectedDatasets>): boolean {
  return SYNC_DATASET_KEYS.some((key) => selected[key] === true);
}

const autoSyncStoreQueue = createSerialOperationQueue();

export function normalizeAutoSyncSettings(raw: unknown): AutoSyncSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_AUTO_SYNC_SETTINGS,
      selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
    };
  }
  const obj = raw as Record<string, unknown>;
  const intervalRaw =
    typeof obj.intervalMinutes === 'number' && Number.isFinite(obj.intervalMinutes)
      ? Math.round(obj.intervalMinutes)
      : DEFAULT_AUTO_SYNC_INTERVAL_MINUTES;
  const debounceRaw =
    typeof obj.debounceMs === 'number' && Number.isFinite(obj.debounceMs)
      ? Math.round(obj.debounceMs)
      : DEFAULT_AUTO_SYNC_DEBOUNCE_MS;

  const rawEnabled =
    typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AUTO_SYNC_SETTINGS.enabled;
  const hasPersistedSelectedDatasets = Boolean(
    obj.selectedDatasets &&
      typeof obj.selectedDatasets === 'object' &&
      !Array.isArray(obj.selectedDatasets),
  );
  // Preserve all six datasets for existing users upgrading from a pre-selection
  // profile where auto-sync was already persisted as enabled.
  const selectedDatasets = hasPersistedSelectedDatasets
    ? normalizeSelectedDatasets(obj.selectedDatasets, false)
    : createSelectedDatasets(undefined, rawEnabled === true);
  const enabled = rawEnabled && hasAnySelectedDataset(selectedDatasets);

  return {
    enabled,
    selectedDatasets,
    intervalMinutes: Math.min(240, Math.max(5, intervalRaw)),
    debounceMs: Math.min(120_000, Math.max(1_000, debounceRaw)),
    lastAutoSyncAt:
      typeof obj.lastAutoSyncAt === 'number' && Number.isFinite(obj.lastAutoSyncAt)
        ? obj.lastAutoSyncAt
        : null,
    lastAutoSyncError:
      typeof obj.lastAutoSyncError === 'string' && obj.lastAutoSyncError.trim().length > 0
        ? obj.lastAutoSyncError.trim().slice(0, 300)
        : null,
  };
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
  if (!hasAnySelectedDataset(settings.selectedDatasets)) return false;
  return isSyncConfigAuthorizedForAutoSync(config);
}

async function readSettingsUnlocked(): Promise<AutoSyncSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return {
      ...DEFAULT_AUTO_SYNC_SETTINGS,
      selectedDatasets: { ...DEFAULT_SELECTED_DATASETS },
    };
  }
  const result = await chrome.storage.local.get(AUTO_SYNC_SETTINGS_STORAGE_KEY);
  return normalizeAutoSyncSettings(result[AUTO_SYNC_SETTINGS_STORAGE_KEY]);
}

export function getAutoSyncSettings(): Promise<AutoSyncSettings> {
  return autoSyncStoreQueue.run(() => readSettingsUnlocked());
}

export function updateAutoSyncSettings(
  patch: Partial<
    Pick<
      AutoSyncSettings,
      | 'enabled'
      | 'selectedDatasets'
      | 'intervalMinutes'
      | 'debounceMs'
      | 'lastAutoSyncAt'
      | 'lastAutoSyncError'
    >
  >,
): Promise<AutoSyncSettings> {
  return autoSyncStoreQueue.run(async () => {
    const current = await readSettingsUnlocked();
    const nextSelected =
      patch.selectedDatasets !== undefined
        ? normalizeSelectedDatasets(patch.selectedDatasets, false)
        : current.selectedDatasets;
    const requestedEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    if (patch.enabled === true && !hasAnySelectedDataset(nextSelected)) {
      throw new Error('At least one dataset must be selected before enabling auto-sync.');
    }
    const next = normalizeAutoSyncSettings({
      ...current,
      ...patch,
      enabled: requestedEnabled && hasAnySelectedDataset(nextSelected),
      selectedDatasets: nextSelected,
    });
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [AUTO_SYNC_SETTINGS_STORAGE_KEY]: next });
    }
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

  cancelPending(): void {
    this.pendingReason = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
  }
}
