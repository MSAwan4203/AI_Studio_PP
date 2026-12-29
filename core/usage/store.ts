import { normalizeUsageRangeDays, summarizeUsage, toLocalDayKey } from './stats';
import type { UsageRangeDays, UsageSummary, UsageTurnInput, UsageTurnRecord } from './types';
import { decodeUsageRecords, encodeUsageRecords } from './codec';
import { createCoalescingMutationQueue } from '../persistence/coalescing-mutation-queue';
import { getStorageKeyBudgetBytes, measureStorageEntryBytes } from '../persistence/storage-quota';
import { normalizeUsageTurnInput } from './input-codec';
import type { TokenMetricSource } from '../deepseek/stream-metrics';

export const USAGE_STORAGE_KEY = 'deepseek_pp_usage_turns_v1';
const MAX_RECORDS = 5_000;
const RETENTION_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;
const USAGE_MAX_QUOTA_RATIO = 0.25;
const usageOperations = createCoalescingMutationQueue<UsageTurnRecord, UsageTurnRecord>(
  persistUsageBurst,
);

export async function recordUsageTurn(input: UsageTurnInput): Promise<UsageTurnRecord> {
  const incoming = normalizeUsageTurnInput(input);
  return usageOperations.mutate(incoming);
}

async function persistUsageBurst(
  incomingRecords: readonly UsageTurnRecord[],
): Promise<UsageTurnRecord[]> {
  const existingRecords = await readUsageRecordsAlreadyOwned();
  const recordsById = new Map<string, UsageTurnRecord>();
  for (const record of existingRecords) {
    recordsById.set(record.id, record);
  }

  const results: UsageTurnRecord[] = [];
  for (const incoming of incomingRecords) {
    const existing = recordsById.get(incoming.id);
    const nextRecord = existing ? mergeUsageRecord(existing, incoming) : incoming;
    recordsById.set(nextRecord.id, nextRecord);
    results.push(nextRecord);
  }

  const pruned = pruneUsageRecords([...recordsById.values()]);
  const budgetBytes = await getStorageKeyBudgetBytes(USAGE_STORAGE_KEY, {
    maxQuotaRatio: USAGE_MAX_QUOTA_RATIO,
  });
  const fitted = trimUsageRecordsToFit(pruned, budgetBytes);
  await saveUsageRecordsAlreadyOwned(fitted);
  return results;
}

export async function getUsageSummary(rangeDaysInput: unknown): Promise<UsageSummary> {
  const rangeDays = normalizeUsageRangeDays(rangeDaysInput);
  const records = await getUsageRecords();
  return summarizeUsage(records, { rangeDays });
}

export async function clearUsageRecords(): Promise<void> {
  await usageOperations.barrier(async () => {
    await readUsageRecordsAlreadyOwned();
    await chrome.storage.local.remove(USAGE_STORAGE_KEY);
  });
}

export async function getUsageRecords(): Promise<UsageTurnRecord[]> {
  return usageOperations.barrier(async () => {
    const records = await readUsageRecordsAlreadyOwned();
    return [...records].sort((a, b) => a.recordedAt - b.recordedAt);
  });
}

function mergeUsageRecord(existing: UsageTurnRecord, incoming: UsageTurnRecord): UsageTurnRecord {
  const preferIncomingTokens = shouldPreferIncomingMetric(
    existing.tokenSource,
    incoming.tokenSource,
    incoming.recordedAt,
    existing.recordedAt,
  );
  const preferIncomingSpeed = shouldPreferIncomingMetric(
    existing.speedSource,
    incoming.speedSource,
    incoming.recordedAt,
    existing.recordedAt,
  );
  const preferIncomingMetadata = incoming.recordedAt >= existing.recordedAt;
  const recordedAt = Math.max(existing.recordedAt, incoming.recordedAt);

  return {
    ...existing,
    id: existing.id,
    recordedAt,
    day: toLocalDayKey(recordedAt),
    source: preferIncomingMetadata ? incoming.source : existing.source,
    chatSessionId: preferIncomingMetadata
      ? (incoming.chatSessionId ?? existing.chatSessionId)
      : (existing.chatSessionId ?? incoming.chatSessionId),
    assistantMessageId: preferIncomingMetadata
      ? (incoming.assistantMessageId ?? existing.assistantMessageId)
      : (existing.assistantMessageId ?? incoming.assistantMessageId),
    modelType: preferIncomingMetadata
      ? (incoming.modelType ?? existing.modelType)
      : (existing.modelType ?? incoming.modelType),
    totalTokens: preferIncomingTokens ? incoming.totalTokens : existing.totalTokens,
    tokenSource: preferIncomingTokens ? incoming.tokenSource : existing.tokenSource,
    tps: preferIncomingSpeed ? incoming.tps : existing.tps,
    speedSource: preferIncomingSpeed ? incoming.speedSource : existing.speedSource,
    elapsedMs: preferIncomingSpeed ? incoming.elapsedMs : existing.elapsedMs,
    messageCount: Math.max(existing.messageCount, incoming.messageCount),
  };
}

function shouldPreferIncomingMetric(
  existing: TokenMetricSource,
  incoming: TokenMetricSource,
  incomingAt: number,
  existingAt: number,
): boolean {
  if (incoming === 'server' && existing !== 'server') return true;
  if (incoming !== 'server' && existing === 'server') return false;
  return incomingAt >= existingAt;
}

function pruneUsageRecords(records: readonly UsageTurnRecord[]): UsageTurnRecord[] {
  const cutoff = Date.now() - RETENTION_DAYS * DAY_MS;
  const retained = records
    .filter((record) => record.recordedAt >= cutoff)
    .sort((a, b) => a.recordedAt - b.recordedAt);
  return retained.length > MAX_RECORDS ? retained.slice(retained.length - MAX_RECORDS) : retained;
}

function trimUsageRecordsToFit(records: UsageTurnRecord[], budgetBytes: number): UsageTurnRecord[] {
  if (records.length <= 1) return records;
  const fitsFrom = (startIndex: number): boolean =>
    measureStorageEntryBytes(USAGE_STORAGE_KEY, encodeUsageRecords(records.slice(startIndex))) <=
    budgetBytes;
  if (fitsFrom(0)) return records;

  // Binary search for the smallest number of oldest records to evict while
  // always retaining at least the newest record.
  let low = 1;
  let high = records.length - 1;
  let bestStart = records.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fitsFrom(mid)) {
      bestStart = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return records.slice(bestStart);
}

async function readUsageRecordsAlreadyOwned(): Promise<UsageTurnRecord[]> {
  const data = (await chrome.storage.local.get(USAGE_STORAGE_KEY)) as Record<string, unknown>;
  return decodeUsageRecords(data[USAGE_STORAGE_KEY]);
}

async function saveUsageRecordsAlreadyOwned(records: readonly UsageTurnRecord[]): Promise<void> {
  await chrome.storage.local.set({ [USAGE_STORAGE_KEY]: encodeUsageRecords(records) });
}

export type { UsageRangeDays };
