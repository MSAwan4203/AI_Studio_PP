import type { ToolCall, ToolCallHistoryRecord, ToolExecutionTrigger, ToolResult } from './types';
import { decodeToolCallHistory, encodeToolCallHistory } from './history-codec';
import { createCoalescingMutationQueue } from '../persistence/coalescing-mutation-queue';
import { getStorageKeyBudgetBytes, measureStorageEntryBytes } from '../persistence/storage-quota';

export const TOOL_HISTORY_STORAGE_KEY = 'deepseek_pp_tool_history';
// Lowered from 200 → 100. Each record carries detail/output snapshots, and each
// persisted burst replaces the whole key. 200 records of untrimmed MCP output
// easily pushed the serialized payload past chrome.storage.local's QUOTA_BYTES
// (10 MB), which then failed on every subsequent write (issue #297). 100
// trimmed records keep the working set well under quota.
const MAX_HISTORY = 100;
// Cap tool history to at most 50% of QUOTA_BYTES even when other keys are
// empty; dynamic headroom from getBytesInUse() further shrinks this whenever
// other stores occupy storage.
const TOOL_HISTORY_MAX_QUOTA_RATIO = 0.5;
type ToolHistoryMutation = {
  call: ToolCall;
  result: ToolResult;
  source: ToolExecutionTrigger;
};
const toolHistoryOperations = createCoalescingMutationQueue<
  ToolHistoryMutation,
  ToolCallHistoryRecord
>(persistToolHistoryBurst);

export async function appendToolCallHistory(
  call: ToolCall,
  result: ToolResult,
  source: ToolExecutionTrigger,
): Promise<ToolCallHistoryRecord> {
  return toolHistoryOperations.mutate({ call, result, source });
}

async function persistToolHistoryBurst(
  mutations: readonly ToolHistoryMutation[],
): Promise<ToolCallHistoryRecord[]> {
  const existing = orderToolCallHistory(await readToolCallHistoryAlreadyOwned());
  const results: ToolCallHistoryRecord[] = [];
  for (const { call, result, source } of mutations) {
    results.push({
      id: crypto.randomUUID(),
      call: sanitizeCall(call),
      result: sanitizeResult(result),
      source,
      createdAt: Date.now(),
    });
  }
  const combined = [...[...results].reverse(), ...existing].slice(0, MAX_HISTORY);
  const budgetBytes = await getStorageKeyBudgetBytes(TOOL_HISTORY_STORAGE_KEY, {
    maxQuotaRatio: TOOL_HISTORY_MAX_QUOTA_RATIO,
  });
  const history = trimToFit(combined, budgetBytes);
  await chrome.storage.local.set({
    [TOOL_HISTORY_STORAGE_KEY]: encodeToolCallHistory(history),
  });
  return results;
}

export async function getToolCallHistory(
  limit: number = MAX_HISTORY,
): Promise<ToolCallHistoryRecord[]> {
  return toolHistoryOperations.barrier(async () => {
    const history = orderToolCallHistory(await readToolCallHistoryAlreadyOwned());
    return history.slice(0, limit);
  });
}

export async function clearToolCallHistory(): Promise<void> {
  await toolHistoryOperations.barrier(async () => {
    await readToolCallHistoryAlreadyOwned();
    await chrome.storage.local.remove(TOOL_HISTORY_STORAGE_KEY);
  });
}

async function readToolCallHistoryAlreadyOwned(): Promise<ToolCallHistoryRecord[]> {
  const data = (await chrome.storage.local.get(TOOL_HISTORY_STORAGE_KEY)) as Record<
    string,
    unknown
  >;
  return decodeToolCallHistory(data[TOOL_HISTORY_STORAGE_KEY]);
}

function orderToolCallHistory(history: readonly ToolCallHistoryRecord[]): ToolCallHistoryRecord[] {
  return [...history].sort((a, b) => b.createdAt - a.createdAt);
}

function sanitizeCall(call: ToolCall): ToolCall {
  return {
    ...call,
    payload: truncateRecord(call.payload, 4_000),
    raw: call.raw.length > 4_000 ? `${call.raw.slice(0, 4_000)}\n...[truncated]` : call.raw,
  };
}

function sanitizeResult(result: ToolResult): ToolResult {
  return {
    ...result,
    detail: truncateString(result.detail, 4_000),
    output:
      result.output === undefined
        ? undefined
        : truncateString(JSON.stringify(result.output), 8_000),
    error: result.error
      ? {
          ...result.error,
          message: truncateString(result.error.message, 2_000) ?? '',
          details: result.error.details ? truncateRecord(result.error.details, 2_000) : undefined,
        }
      : undefined,
  };
}

function truncateRecord(
  value: Record<string, unknown>,
  maxLength: number,
): Record<string, unknown> {
  const json = JSON.stringify(value);
  if (json.length <= maxLength) return value;
  return { truncated: true, preview: json.slice(0, maxLength) };
}

function truncateString(value: string | undefined, maxLength: number): string | undefined {
  if (!value || value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}\n...[truncated]`;
}

/**
 * Drop the oldest records until the serialized history fits within the budget.
 * Prevents the chrome.storage.local.set() call from throwing QUOTA_BYTES on
 * every tool call once the key fills up (issue #297). The newest record is
 * always retained so the current execution is never lost.
 */
function trimToFit(records: ToolCallHistoryRecord[], budgetBytes: number): ToolCallHistoryRecord[] {
  if (records.length <= 1) return records;
  const fits = (count: number): boolean =>
    measureStorageEntryBytes(
      TOOL_HISTORY_STORAGE_KEY,
      encodeToolCallHistory(records.slice(0, count)),
    ) <= budgetBytes;
  if (fits(records.length)) return records;

  // Binary search for the largest prefix (at least 1 newest record) that fits.
  let low = 1;
  let high = records.length - 1;
  let best = 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return records.slice(0, best);
}
