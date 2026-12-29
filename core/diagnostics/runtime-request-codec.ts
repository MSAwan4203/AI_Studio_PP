import {
  DIAGNOSTIC_LOG_CONTEXTS,
  type DiagnosticLogContext,
  type DiagnosticLogLevel,
  type DiagnosticLogRecordInput,
} from './log-buffer';

export interface RecordDiagnosticLogsPayload {
  entries: DiagnosticLogRecordInput[];
}

const VALID_LEVELS = new Set<string>(['info', 'warn', 'error']);
const VALID_CONTEXTS = new Set<string>(DIAGNOSTIC_LOG_CONTEXTS);
const MAX_BATCH_ENTRIES = 100;

export function decodeRecordDiagnosticLogsPayload(value: unknown): RecordDiagnosticLogsPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RECORD_DIAGNOSTIC_LOGS payload must be an object.');
  }
  const rawEntries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries)) {
    throw new Error('RECORD_DIAGNOSTIC_LOGS payload requires an entries array.');
  }

  const entries: DiagnosticLogRecordInput[] = [];
  for (const item of rawEntries.slice(0, MAX_BATCH_ENTRIES)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.source !== 'string' || record.source.trim().length === 0) continue;
    if (typeof record.message !== 'string' || record.message.trim().length === 0) continue;
    if (typeof record.level !== 'string' || !VALID_LEVELS.has(record.level)) continue;
    if (typeof record.context !== 'string' || !VALID_CONTEXTS.has(record.context)) continue;

    entries.push({
      ts:
        typeof record.ts === 'number' && Number.isFinite(record.ts) && record.ts > 0
          ? Math.floor(record.ts)
          : undefined,
      level: record.level as DiagnosticLogLevel,
      context: record.context as DiagnosticLogContext,
      source: record.source,
      message: record.message,
      details: typeof record.details === 'string' ? record.details : undefined,
    });
  }

  return { entries };
}
