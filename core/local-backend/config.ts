export const LOCAL_BACKEND_CONFIG_STORAGE_KEY = 'aistudio_pp_local_backend_config';

export const GEMINI_BACKEND_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export type GeminiBackendModel = (typeof GEMINI_BACKEND_MODELS)[number];

export const GEMINI_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

export interface LocalBackendClientConfig {
  baseUrl: string;
  pairingToken: string;
  model: GeminiBackendModel;
  thinkingLevel: GeminiThinkingLevel;
  enableLocalTools: boolean;
}

export const DEFAULT_LOCAL_BACKEND_CONFIG: LocalBackendClientConfig = {
  baseUrl: 'http://127.0.0.1:3456',
  pairingToken: '',
  model: 'gemini-helium',
  thinkingLevel: 'medium',
  enableLocalTools: true,
};

export function normalizeLoopbackBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return DEFAULT_LOCAL_BACKEND_CONFIG.baseUrl;
  }
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:') {
      throw new Error('Local backend URL must use http://.');
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('Local backend URL must target 127.0.0.1 or localhost only.');
    }
    return parsed.origin;
  } catch {
    return DEFAULT_LOCAL_BACKEND_CONFIG.baseUrl;
  }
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

export function normalizeLocalBackendConfig(value: unknown): LocalBackendClientConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_LOCAL_BACKEND_CONFIG };
  }
  const obj = value as Record<string, unknown>;
  const model =
    typeof obj.model === 'string' &&
    (GEMINI_BACKEND_MODELS as readonly string[]).includes(obj.model)
      ? (obj.model as GeminiBackendModel)
      : DEFAULT_LOCAL_BACKEND_CONFIG.model;
  const thinkingLevel =
    typeof obj.thinkingLevel === 'string' &&
    (GEMINI_THINKING_LEVELS as readonly string[]).includes(obj.thinkingLevel)
      ? (obj.thinkingLevel as GeminiThinkingLevel)
      : DEFAULT_LOCAL_BACKEND_CONFIG.thinkingLevel;

  return {
    baseUrl: normalizeLoopbackBaseUrl(obj.baseUrl),
    pairingToken: typeof obj.pairingToken === 'string' ? obj.pairingToken.trim() : '',
    model,
    thinkingLevel,
    enableLocalTools: obj.enableLocalTools !== false,
  };
}

export async function getLocalBackendConfig(): Promise<LocalBackendClientConfig> {
  const data = (await chrome.storage.local.get(LOCAL_BACKEND_CONFIG_STORAGE_KEY)) as Record<
    string,
    unknown
  >;
  return normalizeLocalBackendConfig(data[LOCAL_BACKEND_CONFIG_STORAGE_KEY]);
}

export async function saveLocalBackendConfig(
  patch: Partial<LocalBackendClientConfig>,
): Promise<LocalBackendClientConfig> {
  const current = await getLocalBackendConfig();
  if (typeof patch.baseUrl === 'string') {
    validateLoopbackBaseUrl(patch.baseUrl);
  }
  const next = normalizeLocalBackendConfig({ ...current, ...patch });
  await chrome.storage.local.set({ [LOCAL_BACKEND_CONFIG_STORAGE_KEY]: next });
  return next;
}
