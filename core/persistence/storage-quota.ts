export const DEFAULT_LOCAL_STORAGE_QUOTA_BYTES = 10_485_760;
export const STORAGE_SAFETY_MARGIN_BYTES = 512 * 1024;
export const STORAGE_SAFETY_MARGIN_RATIO = 0.25;

export interface StorageBudgetOptions {
  /**
   * Optional upper bound on the share of QUOTA_BYTES a single key may occupy,
   * even when the rest of chrome.storage.local is empty.
   */
  maxQuotaRatio?: number;
}

export class StorageQuotaExceededError extends Error {
  readonly code = 'storage_quota_exceeded';
  readonly key: string;
  readonly requiredBytes: number;
  readonly budgetBytes: number;
  readonly quotaBytes: number;

  constructor(
    key: string,
    requiredBytes: number,
    budgetBytes: number,
    quotaBytes: number,
  ) {
    super(
      `Storage quota exceeded for "${key}": requires ${requiredBytes} bytes, `
      + `but available budget is ${budgetBytes} bytes (total quota ${quotaBytes} bytes).`,
    );
    this.name = 'StorageQuotaExceededError';
    this.key = key;
    this.requiredBytes = requiredBytes;
    this.budgetBytes = budgetBytes;
    this.quotaBytes = quotaBytes;
  }
}

const utf8Encoder = new TextEncoder();

export function measureUtf8Bytes(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export function measureStorageEntryBytes(key: string, value: unknown): number {
  const serialized = JSON.stringify({ [key]: value });
  return serialized === undefined ? 0 : measureUtf8Bytes(serialized);
}

export function measureStoragePatchBytes(patch: Record<string, unknown>): number {
  let total = 0;
  for (const [key, value] of Object.entries(patch)) {
    total += measureStorageEntryBytes(key, value);
  }
  return total;
}

export function getLocalStorageQuotaBytes(): number {
  const rawQuota = (
    typeof chrome !== 'undefined'
      ? (chrome.storage?.local as { QUOTA_BYTES?: unknown } | undefined)?.QUOTA_BYTES
      : undefined
  );
  return typeof rawQuota === 'number' && Number.isFinite(rawQuota) && rawQuota > 0
    ? rawQuota
    : DEFAULT_LOCAL_STORAGE_QUOTA_BYTES;
}

export async function getLocalStorageBytesInUse(
  keys?: string | string[] | null,
): Promise<number | null> {
  if (typeof chrome === 'undefined') return null;
  const local = chrome.storage?.local as
    | { getBytesInUse?: (query?: string | string[] | null) => Promise<number> | number }
    | undefined;
  if (!local || typeof local.getBytesInUse !== 'function') return null;
  try {
    const bytes = await local.getBytesInUse(keys ?? null);
    return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

export function getStorageSafetyMarginBytes(quotaBytes: number): number {
  return Math.min(
    STORAGE_SAFETY_MARGIN_BYTES,
    Math.floor(quotaBytes * STORAGE_SAFETY_MARGIN_RATIO),
  );
}

export async function getStorageKeyBudgetBytes(
  key: string,
  options: StorageBudgetOptions = {},
): Promise<number> {
  return getStorageKeysBudgetBytes([key], options);
}

export async function getStorageKeysBudgetBytes(
  keys: readonly string[],
  options: StorageBudgetOptions = {},
): Promise<number> {
  const quotaBytes = getLocalStorageQuotaBytes();
  const safetyMarginBytes = getStorageSafetyMarginBytes(quotaBytes);
  const [totalBytesInUse, targetBytesInUse] = await Promise.all([
    getLocalStorageBytesInUse(null),
    keys.length === 1
      ? getLocalStorageBytesInUse(keys[0])
      : getLocalStorageBytesInUse([...keys]),
  ]);

  const otherKeysBytes = totalBytesInUse !== null && targetBytesInUse !== null
    ? Math.max(0, totalBytesInUse - targetBytesInUse)
    : 0;
  const dynamicHeadroom = Math.max(0, quotaBytes - otherKeysBytes - safetyMarginBytes);

  const ratio = options.maxQuotaRatio;
  if (typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0 && ratio <= 1) {
    return Math.min(Math.floor(quotaBytes * ratio), dynamicHeadroom);
  }
  return dynamicHeadroom;
}

export async function assertStorageEntryWithinBudget(
  key: string,
  value: unknown,
  options: StorageBudgetOptions = {},
): Promise<void> {
  const requiredBytes = measureStorageEntryBytes(key, value);
  const quotaBytes = getLocalStorageQuotaBytes();
  const budgetBytes = await getStorageKeyBudgetBytes(key, options);
  if (requiredBytes > budgetBytes) {
    throw new StorageQuotaExceededError(key, requiredBytes, budgetBytes, quotaBytes);
  }
}

export async function assertStoragePatchWithinBudget(
  patch: Record<string, unknown>,
  options: StorageBudgetOptions = {},
): Promise<void> {
  const keys = Object.keys(patch);
  if (keys.length === 0) return;
  const requiredBytes = measureStoragePatchBytes(patch);
  const quotaBytes = getLocalStorageQuotaBytes();
  const budgetBytes = await getStorageKeysBudgetBytes(keys, options);
  if (requiredBytes > budgetBytes) {
    throw new StorageQuotaExceededError(keys.join(', '), requiredBytes, budgetBytes, quotaBytes);
  }
}
