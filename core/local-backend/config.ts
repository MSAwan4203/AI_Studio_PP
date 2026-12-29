import {
  booleanValue,
  plainRecordValue,
  stringValue,
} from '../persistence/codec-primitives';
import type {
  StorageSlotPort,
  VersionedValueCodec,
} from '../persistence/versioned-repository';
import {
  createVersionedSettingsStore,
  type VersionedSettingsStore,
} from '../persistence/versioned-settings-store';

export const LOCAL_BACKEND_CONFIG_STORAGE_KEY = 'aistudio_pp_local_backend_config';
export const LOCAL_BACKEND_CONFIG_SCHEMA_VERSION = 1 as const;

export const GEMINI_BACKEND_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export type GeminiBackendModel = typeof GEMINI_BACKEND_MODELS[number];

export const GEMINI_THINKING_LEVELS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export type GeminiThinkingLevel = typeof GEMINI_THINKING_LEVELS[number];

export interface LocalBackendClientConfig {
  schemaVersion: typeof LOCAL_BACKEND_CONFIG_SCHEMA_VERSION;
  baseUrl: string;
  pairingToken: string;
  model: GeminiBackendModel;
  thinkingLevel: GeminiThinkingLevel;
  enableLocalTools: boolean;
}

export const DEFAULT_LOCAL_BACKEND_CONFIG: LocalBackendClientConfig = {
  schemaVersion: LOCAL_BACKEND_CONFIG_SCHEMA_VERSION,
  baseUrl: 'http://127.0.0.1:3456',
  pairingToken: '',
  model: 'gemini-helium',
  thinkingLevel: 'medium',
  enableLocalTools: true,
};

export function createDefaultLocalBackendConfig(): LocalBackendClientConfig {
  return { ...DEFAULT_LOCAL_BACKEND_CONFIG };
}

export function validateLoopbackBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:') {
    throw new Error('Local backend URL must use http:// on loopback.');
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('Local backend URL must point to 127.0.0.1 or localhost.');
  }
  return parsed.origin;
}

function decodeModelValue(value: unknown, path: string): GeminiBackendModel {
  const model = stringValue(value, path);
  if (!(GEMINI_BACKEND_MODELS as readonly string[]).includes(model)) {
    throw new Error(`${path} is not supported`);
  }
  return model as GeminiBackendModel;
}

function decodeThinkingLevelValue(value: unknown, path: string): GeminiThinkingLevel {
  const thinkingLevel = stringValue(value, path);
  if (!(GEMINI_THINKING_LEVELS as readonly string[]).includes(thinkingLevel)) {
    throw new Error(`${path} is not supported`);
  }
  return thinkingLevel as GeminiThinkingLevel;
}

function decodePairingTokenValue(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${path} must be a string`);
  }
  return value.trim();
}

export function decodeLocalBackendConfig(
  value: unknown,
  path = LOCAL_BACKEND_CONFIG_STORAGE_KEY,
): LocalBackendClientConfig {
  const obj = plainRecordValue(value, path);
  if (
    obj.schemaVersion !== undefined
    && obj.schemaVersion !== LOCAL_BACKEND_CONFIG_SCHEMA_VERSION
  ) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }

  const baseUrl = obj.baseUrl === undefined
    ? DEFAULT_LOCAL_BACKEND_CONFIG.baseUrl
    : validateLoopbackBaseUrl(stringValue(obj.baseUrl, `${path}.baseUrl`));

  const pairingToken = obj.pairingToken === undefined
    ? DEFAULT_LOCAL_BACKEND_CONFIG.pairingToken
    : decodePairingTokenValue(obj.pairingToken, `${path}.pairingToken`);

  const model = obj.model === undefined
    ? DEFAULT_LOCAL_BACKEND_CONFIG.model
    : decodeModelValue(obj.model, `${path}.model`);

  const thinkingLevel = obj.thinkingLevel === undefined
    ? DEFAULT_LOCAL_BACKEND_CONFIG.thinkingLevel
    : decodeThinkingLevelValue(obj.thinkingLevel, `${path}.thinkingLevel`);

  const enableLocalTools = obj.enableLocalTools === undefined
    ? DEFAULT_LOCAL_BACKEND_CONFIG.enableLocalTools
    : booleanValue(obj.enableLocalTools, `${path}.enableLocalTools`);

  return {
    ...obj,
    schemaVersion: LOCAL_BACKEND_CONFIG_SCHEMA_VERSION,
    baseUrl,
    pairingToken,
    model,
    thinkingLevel,
    enableLocalTools,
  };
}

export function decodeLocalBackendConfigPatch(
  value: unknown,
  path = 'localBackendConfigPatch',
): Partial<LocalBackendClientConfig> {
  const obj = plainRecordValue(value, path);
  if (
    obj.schemaVersion !== undefined
    && obj.schemaVersion !== LOCAL_BACKEND_CONFIG_SCHEMA_VERSION
  ) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }

  const patch: Partial<LocalBackendClientConfig> = {};
  if (obj.baseUrl !== undefined) {
    patch.baseUrl = validateLoopbackBaseUrl(stringValue(obj.baseUrl, `${path}.baseUrl`));
  }
  if (obj.pairingToken !== undefined) {
    patch.pairingToken = decodePairingTokenValue(obj.pairingToken, `${path}.pairingToken`);
  }
  if (obj.model !== undefined) {
    patch.model = decodeModelValue(obj.model, `${path}.model`);
  }
  if (obj.thinkingLevel !== undefined) {
    patch.thinkingLevel = decodeThinkingLevelValue(obj.thinkingLevel, `${path}.thinkingLevel`);
  }
  if (obj.enableLocalTools !== undefined) {
    patch.enableLocalTools = booleanValue(obj.enableLocalTools, `${path}.enableLocalTools`);
  }
  return patch;
}

export const localBackendConfigCodec: VersionedValueCodec<LocalBackendClientConfig> = {
  decode: decodeLocalBackendConfig,
  encode(value) {
    return decodeLocalBackendConfig(value, LOCAL_BACKEND_CONFIG_STORAGE_KEY);
  },
};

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
