import { createSerialOperationQueue } from '../persistence/serial-operation-queue';

export const RETENTION_POLICY_STORAGE_KEY = 'aistudio_pp_retention_policy';
export const RETENTION_SWEEP_ALARM_NAME = 'aistudio_pp_retention_sweep';
export const RETENTION_SWEEP_INTERVAL_MINUTES = 24 * 60;

export const DAY_MS = 24 * 60 * 60 * 1000;

export const RETENTION_PRESETS = ['7d', '30d', '90d', 'never'] as const;
export type RetentionPreset = (typeof RETENTION_PRESETS)[number];

export const RETENTION_CATEGORIES = [
  'toolHistory',
  'artifacts',
  'automationRuns',
  'usageMetrics',
  'staleMemories',
] as const;
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

export interface RetentionPolicy {
  version: 1;
  categories: Record<RetentionCategory, RetentionPreset>;
}

export type RetentionPolicyPatch = Partial<Record<RetentionCategory, RetentionPreset>>;

export const DEFAULT_RETENTION_CATEGORIES: Readonly<Record<RetentionCategory, RetentionPreset>> =
  Object.freeze({
    toolHistory: 'never',
    artifacts: 'never',
    automationRuns: 'never',
    usageMetrics: '90d',
    staleMemories: '90d',
  });

export const DEFAULT_RETENTION_POLICY: Readonly<RetentionPolicy> = Object.freeze({
  version: 1,
  categories: DEFAULT_RETENTION_CATEGORIES,
});

const PRESET_TO_DAYS: Readonly<Record<RetentionPreset, number | null>> = Object.freeze({
  '7d': 7,
  '30d': 30,
  '90d': 90,
  never: null,
});

const retentionPolicyQueue = createSerialOperationQueue();
const listeners = new Set<(policy: RetentionPolicy) => void>();

export function isRetentionPreset(value: unknown): value is RetentionPreset {
  return typeof value === 'string' && (RETENTION_PRESETS as readonly string[]).includes(value);
}

export function isRetentionCategory(value: unknown): value is RetentionCategory {
  return typeof value === 'string' && (RETENTION_CATEGORIES as readonly string[]).includes(value);
}

export function retentionPresetToDays(preset: RetentionPreset): number | null {
  return PRESET_TO_DAYS[preset];
}

export function retentionPresetToMs(preset: RetentionPreset): number | null {
  const days = PRESET_TO_DAYS[preset];
  return days === null ? null : days * DAY_MS;
}

export function cloneRetentionPolicy(policy: RetentionPolicy): RetentionPolicy {
  return {
    version: 1,
    categories: { ...policy.categories },
  };
}

export function normalizeRetentionPolicy(raw: unknown): RetentionPolicy {
  const categories: Record<RetentionCategory, RetentionPreset> = {
    ...DEFAULT_RETENTION_CATEGORIES,
  };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const rawCategories =
      obj.categories && typeof obj.categories === 'object' && !Array.isArray(obj.categories)
        ? (obj.categories as Record<string, unknown>)
        : obj;
    for (const category of RETENTION_CATEGORIES) {
      const candidate = rawCategories[category];
      if (isRetentionPreset(candidate)) {
        categories[category] = candidate;
      }
    }
  }
  return { version: 1, categories };
}

export function validateRetentionPolicyPatch(patch: unknown): RetentionPolicyPatch {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Retention policy patch must be a plain object.');
  }
  const validated: RetentionPolicyPatch = {};
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!isRetentionCategory(key)) {
      throw new Error(`Unknown retention category: ${key}`);
    }
    if (!isRetentionPreset(value)) {
      throw new Error(`Invalid retention preset for ${key}: ${String(value)}`);
    }
    validated[key] = value;
  }
  return validated;
}

async function readRetentionPolicyUnlocked(): Promise<RetentionPolicy> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.get) {
    return cloneRetentionPolicy(DEFAULT_RETENTION_POLICY);
  }
  const data = (await chrome.storage.local.get(RETENTION_POLICY_STORAGE_KEY)) as Record<
    string,
    unknown
  >;
  return normalizeRetentionPolicy(data[RETENTION_POLICY_STORAGE_KEY]);
}

export function getRetentionPolicy(): Promise<RetentionPolicy> {
  return retentionPolicyQueue.run(() => readRetentionPolicyUnlocked());
}

export async function getCategoryRetentionTtlMs(
  category: RetentionCategory,
): Promise<number | null> {
  const policy = await getRetentionPolicy();
  return retentionPresetToMs(policy.categories[category]);
}

export function updateRetentionPolicy(patch: RetentionPolicyPatch): Promise<RetentionPolicy> {
  const validated = validateRetentionPolicyPatch(patch);
  return retentionPolicyQueue.run(async () => {
    const current = await readRetentionPolicyUnlocked();
    const next: RetentionPolicy = {
      version: 1,
      categories: {
        ...current.categories,
        ...validated,
      },
    };
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
      await chrome.storage.local.set({ [RETENTION_POLICY_STORAGE_KEY]: next });
    }
    notifyListeners(next);
    return cloneRetentionPolicy(next);
  });
}

function notifyListeners(policy: RetentionPolicy): void {
  for (const listener of listeners) {
    try {
      listener(cloneRetentionPolicy(policy));
    } catch {
      // Keep notifying other subscribers if one listener throws.
    }
  }
}

export function subscribeRetentionPolicy(
  listener: (policy: RetentionPolicy) => void,
): () => void {
  listeners.add(listener);
  const storageListener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== 'local' || !(RETENTION_POLICY_STORAGE_KEY in changes)) return;
    listener(normalizeRetentionPolicy(changes[RETENTION_POLICY_STORAGE_KEY]?.newValue));
  };
  const hasStorageOnChanged =
    typeof chrome !== 'undefined' && typeof chrome.storage?.onChanged?.addListener === 'function';
  if (hasStorageOnChanged) {
    chrome.storage.onChanged.addListener(storageListener);
  }
  return () => {
    listeners.delete(listener);
    if (
      hasStorageOnChanged &&
      typeof chrome.storage?.onChanged?.removeListener === 'function'
    ) {
      chrome.storage.onChanged.removeListener(storageListener);
    }
  };
}
