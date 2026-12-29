import type { StorageSlotPort } from '../persistence/versioned-repository';
import {
  createVersionedSettingsStore,
  type VersionedSettingsStore,
} from '../persistence/versioned-settings-store';
import {
  LOCAL_BACKEND_CONFIG_SCHEMA_VERSION,
  LOCAL_BACKEND_CONFIG_STORAGE_KEY,
  createDefaultLocalBackendConfig,
  decodeLocalBackendConfigPatch,
  localBackendConfigCodec,
  type LocalBackendClientConfig,
} from './codec';

export {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  GEMINI_BACKEND_MODELS,
  GEMINI_THINKING_LEVELS,
  LOCAL_BACKEND_CONFIG_SCHEMA_VERSION,
  LOCAL_BACKEND_CONFIG_STORAGE_KEY,
  createDefaultLocalBackendConfig,
  decodeLocalBackendConfig,
  decodeLocalBackendConfigPatch,
  localBackendConfigCodec,
  validateLoopbackBaseUrl,
  type GeminiBackendModel,
  type GeminiThinkingLevel,
  type LocalBackendClientConfig,
} from './codec';

export function createLocalBackendConfigStore(
  storage?: StorageSlotPort,
): VersionedSettingsStore<LocalBackendClientConfig> {
  return createVersionedSettingsStore<LocalBackendClientConfig>({
    key: LOCAL_BACKEND_CONFIG_STORAGE_KEY,
    label: LOCAL_BACKEND_CONFIG_STORAGE_KEY,
    createDefault: createDefaultLocalBackendConfig,
    codec: localBackendConfigCodec,
    storage,
  });
}

const localBackendConfigStore = createLocalBackendConfigStore();

export function getLocalBackendConfig(): Promise<LocalBackendClientConfig> {
  return localBackendConfigStore.read();
}

export function saveLocalBackendConfig(
  patch: Partial<LocalBackendClientConfig>,
): Promise<LocalBackendClientConfig> {
  const validatedPatch = decodeLocalBackendConfigPatch(patch);
  return localBackendConfigStore.update((current) => ({
    ...current,
    ...validatedPatch,
    schemaVersion: LOCAL_BACKEND_CONFIG_SCHEMA_VERSION,
  }));
}
