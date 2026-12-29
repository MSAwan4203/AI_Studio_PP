import { normalizeUsageRangeDays, summarizeUsage, toLocalDayKey } from './stats';
import type { UsageRangeDays, UsageSummary, UsageTurnInput, UsageTurnRecord } from './types';
import { decodeUsageRecords, encodeUsageRecords } from './codec';
import { createCoalescingMutationQueue } from '../persistence/coalescing-mutation-queue';
import { normalizeUsageTurnInput } from './input-codec';
import type { TokenMetricSource } from '../deepseek/stream-metrics';
import { getCategoryRetentionTtlMs } from '../privacy/retention-policy';

export const USAGE_STORAGE_KEY = 'deepseek_pp_usage_turns_v1';
const MAX_RECORDS = 5_000;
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
  const ttlMs = await getCategoryRetentionTtlMs('usageMetrics');
  const now = Date.now();
  let records = await readUsageRecordsAlreadyOwned();
  const results: UsageTurnRecord[] = [];
  for (const incoming of incomingRecords) {
    const existingIndex = records.findIndex((record) => record.id === incoming.id);
    const nextRecord =
      existingIndex >= 0 ? mergeUsageRecord(records[existingIndex], incoming) : incoming;

    records = pruneUsageRecords(
      existingIndex >= 0
        ? [...records.slice(0, existingIndex), nextRecord, ...records.slice(existingIndex + 1)]
        : [...records, nextRecord],
      now,
      ttlMs,
    );
    results.push(nextRecord);
  }

  await saveUsageRecordsAlreadyOwned(records);
  return results;
}

export async function getUsageSummary(rangeDaysInput: unknown): Promise<UsageSummary> {
  const rangeDays = normalizeUsageRangeDays(rangeDaysInput);
  const records = await getUsageRecords();
  return summarizeUsage(records, { rangeDays });
}

export async function pruneUsageTurns(
  now: number = Date.now(),
  ttlMs?: number | null,
): Promise<number> {
  const effectiveTtlMs =
    ttlMs !== undefined ? ttlMs : await getCategoryRetentionTtlMs('usageMetrics');
  if (effectiveTtlMs === null) return 0;
  return usageOperations.barrier(async () => {
    const current = await readUsageRecordsAlreadyOwned();
    const retained = pruneUsageRecords(current, now, effectiveTtlMs);
    const removed = current.length - retained.length;
    if (removed > 0) {
      if (retained.length === 0) {
        await chrome.storage.local.remove(USAGE_STORAGE_KEY);
      } else {
        await saveUsageRecordsAlreadyOwned(retained);
      }
    }
    return removed;
  });
}

export async function clearUsageRecords(): Promise<void> {
  await usageOperations.barrier(async () => {
    await readUsageRecordsAlreadyOwned();
    await chrome.storage.local.remove(USAGE_STORAGE_KEY);
  });
}

export async function getUsageRecords(): Promise<UsageTurnRecord[]> {
  return usageOperations.barrier(async () => {
    const ttlMs = await getCategoryRetentionTtlMs('usageMetrics');
    const records = filterUnexpiredUsageRecords(
      await readUsageRecordsAlreadyOwned(),
      Date.now(),
      ttlMs,
    );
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

function filterUnexpiredUsageRecords(
  records: readonly UsageTurnRecord[],
  now: number,
  ttlMs: number | null,
): UsageTurnRecord[] {
  if (ttlMs === null) return [...records];
  const cutoff = now - ttlMs;
  return records.filter((record) => record.recordedAt >= cutoff);
}

function pruneUsageRecords(
  records: readonly UsageTurnRecord[],
  now: number,
  ttlMs: number | null,
): UsageTurnRecord[] {
  return filterUnexpiredUsageRecords(records, now, ttlMs)
    .sort((a, b) => b.recordedAt - a.recordedAt)
    .slice(0, MAX_RECORDS)
    .sort((a, b) => a.recordedAt - b.recordedAt);
}

async function readUsageRecordsAlreadyOwned(): Promise<UsageTurnRecord[]> {
  const data = (await chrome.storage.local.get(USAGE_STORAGE_KEY)) as Record<string, unknown>;
  return decodeUsageRecords(data[USAGE_STORAGE_KEY]);
}

async function saveUsageRecordsAlreadyOwned(records: readonly UsageTurnRecord[]): Promise<void> {
  await chrome.storage.local.set({ [USAGE_STORAGE_KEY]: encodeUsageRecords(records) });
}

export type { UsageRangeDays };
