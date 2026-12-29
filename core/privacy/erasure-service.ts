import { ARTIFACT_PERSISTENCE_CONTRACT } from '../artifact/schema';
import { clearArtifacts, db as artifactDb, resetArtifactStoreSession } from '../artifact/store';
import { AUTOMATION_STORAGE_KEY } from '../automation/storage-codec';
import { DEEPSEEK_API_KEY_STORAGE_KEY } from '../chat/api-key';
import { clearCachedClientHeaders } from '../deepseek/active-client';
import { diagnosticLogBuffer } from '../diagnostics/log-buffer';
import { wipeLocalBackendPrivacyData } from '../local-backend/client';
import {
  getLocalBackendConfig,
  LOCAL_BACKEND_CONFIG_STORAGE_KEY,
  type LocalBackendClientConfig,
} from '../local-backend/config';
import { MCP_CAPABILITY_LEASE_STORAGE_KEY } from '../mcp/capability-lease';
import { MCP_STORAGE_KEY } from '../mcp/storage-codec';
import { MEMORY_DATABASE_NAME } from '../memory/schema';
import { clearAllMemoriesAlreadyLocked, db as memoryDb } from '../memory/store';
import { MULTIMODAL_SETTINGS_STORAGE_KEY } from '../multimodal/settings';
import { withSyncLocalStateLock } from '../persistence/local-state-lock';
import { ACTIVE_PRESET_STORAGE_KEY, PRESETS_STORAGE_KEY } from '../preset/store';
import { PROJECT_CONTEXT_STORAGE_KEY } from '../project/store';
import { SAVED_ITEMS_STORAGE_KEY } from '../saved-items/store';
import { SCENARIO_STORAGE_KEY } from '../scenario/store';
import { SKILL_SOURCES_STORAGE_KEY, SKILLS_STORAGE_KEY } from '../skill/registry';
import { SYNC_RECOVERY_DATABASE_NAME, syncRecoveryDb } from '../sync/apply-journal';
import {
  AUTO_SYNC_ALARM_NAME,
  AUTO_SYNC_SETTINGS_STORAGE_KEY,
  type AutoSyncScheduler,
} from '../sync/auto-sync';
import { SYNC_CONFIG_STORAGE_KEY } from '../sync/config';
import { clearToolCallHistory } from '../tool/history';
import { clearUsageRecords } from '../usage/store';
import {
  ERASURE_CATEGORIES,
  type ErasureCategory,
  type LocalBackendWipeOutcome,
  type LocalErasureReport,
  type LocalErasureRequest,
} from './types';

export const LEGACY_TOOL_EXECUTION_BLOCKS_KEY = 'dpp_tool_execution_blocks';
export const LEGACY_INLINE_AGENT_TRACES_KEY = 'dpp_inline_agent_traces';
export const CACHED_CLIENT_HEADERS_KEY = 'deepseekCachedClientHeaders';
export const TOOL_AUTHORIZATIONS_SESSION_KEY = 'deepseek_pp_tool_authorizations';
export const BUNDLED_SKILL_ENABLED_KEY = 'deepseek_pp_bundled_skill_enabled';
export const SKILL_AUTO_ACTIVATION_KEY = 'deepseek_pp_skill_auto_activation';
export const HISTORY_ORGANIZER_KEY = 'deepseek_pp_history_organizer';

export const LIBRARY_LOCAL_STORAGE_KEYS: readonly string[] = [
  SKILLS_STORAGE_KEY,
  SKILL_SOURCES_STORAGE_KEY,
  BUNDLED_SKILL_ENABLED_KEY,
  SKILL_AUTO_ACTIVATION_KEY,
  PRESETS_STORAGE_KEY,
  ACTIVE_PRESET_STORAGE_KEY,
  SAVED_ITEMS_STORAGE_KEY,
  PROJECT_CONTEXT_STORAGE_KEY,
  SCENARIO_STORAGE_KEY,
  AUTOMATION_STORAGE_KEY,
  HISTORY_ORGANIZER_KEY,
];

export const CREDENTIALS_AND_SYNC_LOCAL_STORAGE_KEYS: readonly string[] = [
  MCP_STORAGE_KEY,
  DEEPSEEK_API_KEY_STORAGE_KEY,
  MULTIMODAL_SETTINGS_STORAGE_KEY,
  CACHED_CLIENT_HEADERS_KEY,
  SYNC_CONFIG_STORAGE_KEY,
  AUTO_SYNC_SETTINGS_STORAGE_KEY,
  LOCAL_BACKEND_CONFIG_STORAGE_KEY,
];

export const CREDENTIALS_AND_SYNC_SESSION_STORAGE_KEYS: readonly string[] = [
  TOOL_AUTHORIZATIONS_SESSION_KEY,
  MCP_CAPABILITY_LEASE_STORAGE_KEY,
];

export const FACTORY_RESET_INDEXEDDB_NAMES: readonly string[] = [
  MEMORY_DATABASE_NAME,
  ARTIFACT_PERSISTENCE_CONTRACT.databaseName,
  SYNC_RECOVERY_DATABASE_NAME,
];

export const MANUAL_CLEANUP_NATIVE_LOG_HINT =
  'DPP_LOG_FILE (native shell-host log file on disk, if enabled)';
export const MANUAL_CLEANUP_MCP_FILE_HINT =
  '.aistudio-mcp-servers.json (local companion backend MCP config)';

export interface LocalErasureDependencies {
  autoSyncScheduler?: Pick<AutoSyncScheduler, 'pause' | 'resume' | 'cancelPending'>;
  clearAutoSyncAlarm?: () => Promise<boolean>;
  clearMemories?: () => Promise<void>;
  clearArtifacts?: () => Promise<void>;
  clearToolCallHistory?: () => Promise<void>;
  clearUsageStats?: () => Promise<void>;
  clearCachedClientHeaders?: () => Promise<void>;
  clearDiagnosticLogs?: () => void;
  closeIndexedDbHandles?: () => void;
  deleteIndexedDatabase?: (name: string) => Promise<void>;
  removeLocalStorageKeys?: (keys: readonly string[]) => Promise<void>;
  removeSessionStorageKeys?: (keys: readonly string[]) => Promise<void>;
  clearLocalStorage?: () => Promise<void>;
  clearSessionStorage?: () => Promise<void>;
  getLocalBackendConfig?: () => Promise<LocalBackendClientConfig>;
  wipeLocalBackend?: (config: LocalBackendClientConfig) => Promise<LocalBackendWipeOutcome>;
  now?: () => number;
}

export async function deleteIndexedDatabaseByName(name: string): Promise<void> {
  if (typeof indexedDB === 'undefined' || indexedDB === null) return;
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callback();
    };
    request.onsuccess = () => finish(resolve);
    request.onerror = () =>
      finish(() => reject(request.error ?? new Error(`Failed to delete IndexedDB "${name}"`)));
    request.onblocked = () => {
      // Wait briefly for handles to finish closing; if still blocked, resolve
      // only if onsuccess fires, otherwise fail visibly after timeout.
      setTimeout(() => {
        finish(() =>
          reject(new Error(`Deleting IndexedDB "${name}" was blocked by an open connection.`)),
        );
      }, 2_000);
    };
  });
}

async function defaultClearAutoSyncAlarm(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.clear) return false;
  await chrome.alarms.clear(AUTO_SYNC_ALARM_NAME);
  return true;
}

function defaultCloseIndexedDbHandles(): void {
  memoryDb.close();
  resetArtifactStoreSession();
  artifactDb.close();
  syncRecoveryDb.close();
}

async function defaultRemoveLocalStorageKeys(keys: readonly string[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.remove || keys.length === 0) return;
  await chrome.storage.local.remove([...keys]);
}

async function defaultRemoveSessionStorageKeys(keys: readonly string[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session?.remove || keys.length === 0)
    return;
  await chrome.storage.session.remove([...keys]);
}

async function defaultClearLocalStorage(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.clear) return;
  await chrome.storage.local.clear();
}

async function defaultClearSessionStorage(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session?.clear) return;
  await chrome.storage.session.clear();
}

/**
 * Coordinates ordered local erasure and full factory reset under the shared
 * local-state lock. Always pauses auto-sync and clears the auto-sync alarm
 * BEFORE deleting any store so empty state is never uploaded to cloud storage.
 */
export async function executeLocalErasure(
  request: LocalErasureRequest,
  dependencies: LocalErasureDependencies = {},
): Promise<LocalErasureReport> {
  if (request.confirmed !== true) {
    throw new Error('Explicit user confirmation is required before erasing local data.');
  }

  const clearAutoSyncAlarm = dependencies.clearAutoSyncAlarm ?? defaultClearAutoSyncAlarm;
  const clearMemoriesFn = dependencies.clearMemories ?? clearAllMemoriesAlreadyLocked;
  const clearArtifactsFn = dependencies.clearArtifacts ?? clearArtifacts;
  const clearToolHistoryFn = dependencies.clearToolCallHistory ?? clearToolCallHistory;
  const clearUsageStatsFn = dependencies.clearUsageStats ?? clearUsageRecords;
  const clearHeadersFn = dependencies.clearCachedClientHeaders ?? clearCachedClientHeaders;
  const clearDiagnosticsFn =
    dependencies.clearDiagnosticLogs ?? (() => diagnosticLogBuffer.clear());
  const closeHandlesFn = dependencies.closeIndexedDbHandles ?? defaultCloseIndexedDbHandles;
  const deleteDbFn = dependencies.deleteIndexedDatabase ?? deleteIndexedDatabaseByName;
  const removeLocalKeysFn = dependencies.removeLocalStorageKeys ?? defaultRemoveLocalStorageKeys;
  const removeSessionKeysFn =
    dependencies.removeSessionStorageKeys ?? defaultRemoveSessionStorageKeys;
  const clearLocalStorageFn = dependencies.clearLocalStorage ?? defaultClearLocalStorage;
  const clearSessionStorageFn = dependencies.clearSessionStorage ?? defaultClearSessionStorage;
  const getLocalBackendConfigFn = dependencies.getLocalBackendConfig ?? getLocalBackendConfig;
  const wipeLocalBackendFn = dependencies.wipeLocalBackend ?? wipeLocalBackendPrivacyData;
  const nowFn = dependencies.now ?? (() => Date.now());

  return withSyncLocalStateLock(async () => {
    const errors: string[] = [];
    const clearedCategories: ErasureCategory[] = [];
    const deletedDatabases: string[] = [];
    const clearedStorageAreas: ('local' | 'session')[] = [];
    const manualCleanupPaths: string[] = [];

    // 1. Suppress auto-sync BEFORE touching any store.
    dependencies.autoSyncScheduler?.pause();
    const syncPaused = true;
    let autoSyncAlarmCleared = false;
    try {
      autoSyncAlarmCleared = await clearAutoSyncAlarm();
    } catch (error) {
      errors.push(`Failed to clear auto-sync alarm: ${errorMessage(error)}`);
    }

    const shouldWipeLocalBackend =
      request.mode === 'factory_reset'
        ? request.includeLocalBackend === true
        : Boolean(request.categories?.includes('local_backend'));

    // Capture local backend pairing info BEFORE clearing chrome.storage.local
    // (never log pairingToken).
    let capturedBackendConfig: LocalBackendClientConfig | null = null;
    if (shouldWipeLocalBackend) {
      try {
        capturedBackendConfig = await getLocalBackendConfigFn();
      } catch (error) {
        errors.push(`Failed to read local backend config: ${errorMessage(error)}`);
      }
    }

    try {
      if (request.mode === 'factory_reset') {
        // 2. Close open IndexedDB handles, then delete all extension databases.
        closeHandlesFn();
        for (const dbName of FACTORY_RESET_INDEXEDDB_NAMES) {
          try {
            await deleteDbFn(dbName);
            deletedDatabases.push(dbName);
          } catch (error) {
            errors.push(`Failed to delete IndexedDB "${dbName}": ${errorMessage(error)}`);
          }
        }

        // 3. Clear chrome.storage.local and chrome.storage.session.
        try {
          await clearLocalStorageFn();
          clearedStorageAreas.push('local');
        } catch (error) {
          errors.push(`Failed to clear local storage: ${errorMessage(error)}`);
        }
        try {
          await clearSessionStorageFn();
          clearedStorageAreas.push('session');
        } catch (error) {
          errors.push(`Failed to clear session storage: ${errorMessage(error)}`);
        }

        // Clear in-memory caches.
        await clearHeadersFn().catch(() => undefined);
        clearDiagnosticsFn();

        for (const category of ERASURE_CATEGORIES) {
          if (category !== 'local_backend') {
            clearedCategories.push(category);
          }
        }
      } else {
        const selected = new Set<ErasureCategory>(request.categories ?? []);

        if (selected.has('memories')) {
          try {
            await clearMemoriesFn();
            clearedCategories.push('memories');
          } catch (error) {
            errors.push(`Failed to clear memories: ${errorMessage(error)}`);
          }
        }

        if (selected.has('artifacts')) {
          try {
            await clearArtifactsFn();
            clearedCategories.push('artifacts');
          } catch (error) {
            errors.push(`Failed to clear artifacts: ${errorMessage(error)}`);
          }
        }

        if (selected.has('tool_history')) {
          try {
            await clearToolHistoryFn();
            await clearUsageStatsFn();
            await removeLocalKeysFn([
              LEGACY_TOOL_EXECUTION_BLOCKS_KEY,
              LEGACY_INLINE_AGENT_TRACES_KEY,
            ]);
            clearDiagnosticsFn();
            clearedCategories.push('tool_history');
          } catch (error) {
            errors.push(`Failed to clear tool history and traces: ${errorMessage(error)}`);
          }
        }

        if (selected.has('library')) {
          try {
            await removeLocalKeysFn(LIBRARY_LOCAL_STORAGE_KEYS);
            clearedCategories.push('library');
          } catch (error) {
            errors.push(`Failed to clear library items: ${errorMessage(error)}`);
          }
        }

        if (selected.has('credentials_sync')) {
          try {
            await removeLocalKeysFn(CREDENTIALS_AND_SYNC_LOCAL_STORAGE_KEYS);
            await removeSessionKeysFn(CREDENTIALS_AND_SYNC_SESSION_STORAGE_KEYS);
            await clearHeadersFn().catch(() => undefined);
            clearedCategories.push('credentials_sync');
          } catch (error) {
            errors.push(`Failed to clear credentials and sync config: ${errorMessage(error)}`);
          }
        }
      }

      // 4. Optional local companion backend wipe (never blocks/aborts browser wipe).
      let localBackend: LocalBackendWipeOutcome = {
        attempted: false,
        status: 'skipped',
      };
      if (shouldWipeLocalBackend) {
        if (!capturedBackendConfig || !capturedBackendConfig.pairingToken) {
          localBackend = {
            attempted: false,
            status: 'not_configured',
            error: 'Local backend is not paired.',
          };
          manualCleanupPaths.push(MANUAL_CLEANUP_MCP_FILE_HINT);
        } else {
          try {
            localBackend = await wipeLocalBackendFn(capturedBackendConfig);
            if (localBackend.status === 'wiped') {
              clearedCategories.push('local_backend');
            } else {
              manualCleanupPaths.push(MANUAL_CLEANUP_MCP_FILE_HINT);
            }
          } catch (error) {
            localBackend = {
              attempted: true,
              status: 'unreachable',
              error: errorMessage(error),
            };
            manualCleanupPaths.push(MANUAL_CLEANUP_MCP_FILE_HINT);
          }
        }
      } else if (request.mode === 'factory_reset') {
        manualCleanupPaths.push(MANUAL_CLEANUP_MCP_FILE_HINT);
      }

      manualCleanupPaths.push(MANUAL_CLEANUP_NATIVE_LOG_HINT);

      return {
        ok: true,
        mode: request.mode,
        clearedCategories,
        deletedDatabases,
        clearedStorageAreas,
        localBackend,
        manualCleanupPaths,
        syncPaused,
        autoSyncAlarmCleared,
        errors,
        completedAt: nowFn(),
      };
    } finally {
      // For selective wipes that did not touch sync credentials, resume the
      // scheduler (with no pending timers) so future normal edits keep syncing.
      // For factory reset or credential wipes, keep the scheduler paused until
      // the user explicitly re-configures sync.
      const keepSyncPaused =
        request.mode === 'factory_reset' ||
        Boolean(request.categories?.includes('credentials_sync'));
      if (!keepSyncPaused) {
        dependencies.autoSyncScheduler?.resume();
      }
    }
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
