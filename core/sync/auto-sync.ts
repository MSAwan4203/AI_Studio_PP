import { createSerialOperationQueue } from '../persistence/serial-operation-queue';
import type { SyncConfig } from '../types';

export const AUTO_SYNC_SETTINGS_STORAGE_KEY = 'aistudio_pp_auto_sync_settings';
export const AUTO_SYNC_ALARM_NAME = 'aistudio_pp_auto_sync';
export const DEFAULT_AUTO_SYNC_DEBOUNCE_MS = 15_000;
export const DEFAULT_AUTO_SYNC_INTERVAL_MINUTES = 15;

export interface AutoSyncConflictState {
  expectedBaseGenerationId: string | null;
  observedRemoteGenerationId: string;
  observedRemotePublishedAt: number;
  observedRemotePointerEtag: string | null;
  detectedAt: number;
}

export interface AutoSyncSettings {
  enabled: boolean;
  intervalMinutes: number;
  debounceMs: number;
  lastAutoSyncAt: number | null;
  lastAutoSyncError: string | null;
  conflict?: AutoSyncConflictState | null;
}

export const DEFAULT_AUTO_SYNC_SETTINGS: AutoSyncSettings = {
  enabled: true,
  intervalMinutes: DEFAULT_AUTO_SYNC_INTERVAL_MINUTES,
  debounceMs: DEFAULT_AUTO_SYNC_DEBOUNCE_MS,
  lastAutoSyncAt: null,
  lastAutoSyncError: null,
};

const autoSyncStoreQueue = createSerialOperationQueue();

export function normalizeAutoSyncSettings(raw: unknown): AutoSyncSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_AUTO_SYNC_SETTINGS };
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

  const normalized: AutoSyncSettings = {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AUTO_SYNC_SETTINGS.enabled,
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
  const conflict = normalizeAutoSyncConflict(obj.conflict);
  if (conflict) {
    normalized.conflict = conflict;
  }
  return normalized;
}

function normalizeAutoSyncConflict(raw: unknown): AutoSyncConflictState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.observedRemoteGenerationId !== 'string' ||
    obj.observedRemoteGenerationId.trim().length === 0
  ) {
    return null;
  }
  if (
    typeof obj.observedRemotePublishedAt !== 'number' ||
    !Number.isFinite(obj.observedRemotePublishedAt) ||
    obj.observedRemotePublishedAt < 0
  ) {
    return null;
  }
  if (
    typeof obj.detectedAt !== 'number' ||
    !Number.isFinite(obj.detectedAt) ||
    obj.detectedAt < 0
  ) {
    return null;
  }
  const expectedBaseGenerationId =
    typeof obj.expectedBaseGenerationId === 'string' &&
    obj.expectedBaseGenerationId.trim().length > 0
      ? obj.expectedBaseGenerationId
      : null;
  const observedRemotePointerEtag =
    typeof obj.observedRemotePointerEtag === 'string' &&
    obj.observedRemotePointerEtag.trim().length > 0
      ? obj.observedRemotePointerEtag
      : null;

  return {
    expectedBaseGenerationId,
    observedRemoteGenerationId: obj.observedRemoteGenerationId,
    observedRemotePublishedAt: obj.observedRemotePublishedAt,
    observedRemotePointerEtag,
    detectedAt: obj.detectedAt,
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
  if (!settings.enabled || settings.conflict) return false;
  return isSyncConfigAuthorizedForAutoSync(config);
}

async function readSettingsUnlocked(): Promise<AutoSyncSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ...DEFAULT_AUTO_SYNC_SETTINGS };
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
      | 'intervalMinutes'
      | 'debounceMs'
      | 'lastAutoSyncAt'
      | 'lastAutoSyncError'
      | 'conflict'
    >
  >,
): Promise<AutoSyncSettings> {
  return autoSyncStoreQueue.run(async () => {
    const current = await readSettingsUnlocked();
    const next = normalizeAutoSyncSettings({ ...current, ...patch });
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

  dispose(): void {
    this.disposed = true;
    this.pendingReason = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
