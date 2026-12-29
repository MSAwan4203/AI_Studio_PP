/**
 * Bounded persistent diagnostic log ring buffer.
 *
 * Retains recent operational events (tool starts/results, authorization denials,
 * cross-context warnings/errors, sync/chat/MCP/automation failures) in memory
 * and persists them to `chrome.storage.session` (with automatic fallback to
 * `chrome.storage.local` when session storage is unavailable) on a short
 * debounce interval so logs survive Manifest V3 service worker restarts.
 *
 * Every entry is redacted and size-bounded before storage or export.
 */

import {
  sanitizeDiagnosticDetails,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticSource,
} from './redact';

export type DiagnosticLogLevel = 'info' | 'warn' | 'error';

export const DIAGNOSTIC_LOG_CONTEXTS = [
  'background',
  'sidepanel',
  'content',
  'floating-chat',
  'offscreen',
  'sandbox',
] as const;

export type DiagnosticLogContext = (typeof DIAGNOSTIC_LOG_CONTEXTS)[number];

export interface DiagnosticLogEntry {
  ts: number;
  level: DiagnosticLogLevel;
  source: string;
  message: string;
  /** Short context (never raw payloads or credentials). */
  details?: string;
  /** Extension execution context where the event originated. */
  context?: DiagnosticLogContext;
}

export interface DiagnosticLogRecordInput {
  ts?: number;
  level: DiagnosticLogLevel;
  source: string;
  message: string;
  details?: string;
  context?: DiagnosticLogContext;
}

export interface DiagnosticLogStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove?(key: string): Promise<void>;
}

export interface DiagnosticLogBufferOptions {
  storageKey?: string;
  flushDelayMs?: number;
  /** Explicit storage override for tests; defaults to chrome.storage.session -> chrome.storage.local. */
  storage?: DiagnosticLogStorageArea | null;
  /** Optional fallback storage when primary storage throws (defaults to chrome.storage.local). */
  fallbackStorage?: DiagnosticLogStorageArea | null;
}

export interface DiagnosticLogBuffer {
  record(entry: DiagnosticLogRecordInput): void;
  recordBatch(entries: readonly DiagnosticLogRecordInput[]): void;
  snapshot(): readonly DiagnosticLogEntry[];
  hydrate(): Promise<void>;
  flush(): Promise<void>;
  clear(): void;
}

export const DEFAULT_MAX_ENTRIES = 1000;
export const DEFAULT_MAX_BYTES = 512 * 1024;
export const DIAGNOSTIC_LOG_STORAGE_KEY = 'aistudio_pp_diagnostic_logs_v1';
const DEFAULT_FLUSH_DELAY_MS = 250;

const VALID_LEVELS = new Set<string>(['info', 'warn', 'error']);
const VALID_CONTEXTS = new Set<string>(DIAGNOSTIC_LOG_CONTEXTS);

function isStorageArea(value: unknown): value is DiagnosticLogStorageArea {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as DiagnosticLogStorageArea).get === 'function' &&
      typeof (value as DiagnosticLogStorageArea).set === 'function',
  );
}

function resolveDefaultStorageAreas(): {
  primary: DiagnosticLogStorageArea | null;
  fallback: DiagnosticLogStorageArea | null;
} {
  if (typeof chrome === 'undefined' || !chrome.storage) {
    return { primary: null, fallback: null };
  }
  const session = isStorageArea(chrome.storage.session) ? chrome.storage.session : null;
  const local = isStorageArea(chrome.storage.local) ? chrome.storage.local : null;
  if (session) {
    return { primary: session, fallback: local };
  }
  return { primary: local, fallback: null };
}

function normalizeEntry(input: DiagnosticLogRecordInput): DiagnosticLogEntry {
  const level: DiagnosticLogLevel = VALID_LEVELS.has(input.level) ? input.level : 'info';
  const ts =
    typeof input.ts === 'number' && Number.isFinite(input.ts) && input.ts > 0
      ? Math.floor(input.ts)
      : Date.now();
  const entry: DiagnosticLogEntry = {
    ts,
    level,
    source: sanitizeDiagnosticSource(input.source),
    message: sanitizeDiagnosticMessage(input.message),
  };
  const details = sanitizeDiagnosticDetails(input.details);
  if (details !== undefined) {
    entry.details = details;
  }
  if (input.context && VALID_CONTEXTS.has(input.context)) {
    entry.context = input.context;
  }
  return entry;
}

function parsePersistedEntries(raw: unknown): DiagnosticLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const parsed: DiagnosticLogEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.source !== 'string' || typeof obj.message !== 'string') continue;
    const level =
      typeof obj.level === 'string' && VALID_LEVELS.has(obj.level)
        ? (obj.level as DiagnosticLogLevel)
        : 'info';
    const context =
      typeof obj.context === 'string' && VALID_CONTEXTS.has(obj.context)
        ? (obj.context as DiagnosticLogContext)
        : undefined;
    parsed.push(
      normalizeEntry({
        ts: typeof obj.ts === 'number' ? obj.ts : undefined,
        level,
        source: obj.source,
        message: obj.message,
        details: typeof obj.details === 'string' ? obj.details : undefined,
        context,
      }),
    );
  }
  return parsed;
}

export function createDiagnosticLogBuffer(
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
  options: DiagnosticLogBufferOptions = {},
): DiagnosticLogBuffer {
  const storageKey = options.storageKey ?? DIAGNOSTIC_LOG_STORAGE_KEY;
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;

  let entries: DiagnosticLogEntry[] = [];
  let totalBytes = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let hydratePromise: Promise<void> | null = null;
  let hydrated = false;
  let dirty = false;
  let useFallbackStorage = false;

  const getStorageAreas = (): {
    primary: DiagnosticLogStorageArea | null;
    fallback: DiagnosticLogStorageArea | null;
  } => {
    if (options.storage !== undefined) {
      return {
        primary: options.storage,
        fallback: options.fallbackStorage ?? null,
      };
    }
    return resolveDefaultStorageAreas();
  };

  const entrySize = (entry: DiagnosticLogEntry): number => JSON.stringify(entry).length;

  const evict = (): void => {
    while (entries.length > 0 && (entries.length > maxEntries || totalBytes > maxBytes)) {
      const removed = entries.shift();
      if (removed) totalBytes -= entrySize(removed);
    }
    if (entries.length === 0) totalBytes = 0;
  };

  const pushEntry = (input: DiagnosticLogRecordInput): void => {
    const stamped = normalizeEntry(input);
    entries.push(stamped);
    totalBytes += entrySize(stamped);
    evict();
    dirty = true;
  };

  const persistSnapshot = async (snapshotToWrite: DiagnosticLogEntry[]): Promise<void> => {
    const { primary, fallback } = getStorageAreas();
    const target = useFallbackStorage ? fallback : primary;
    if (!target) return;
    try {
      await target.set({ [storageKey]: snapshotToWrite });
    } catch {
      if (!useFallbackStorage && fallback && fallback !== primary) {
        useFallbackStorage = true;
        try {
          await fallback.set({ [storageKey]: snapshotToWrite });
        } catch {
          // Best-effort persistence: never throw into callers.
        }
      }
    }
  };

  const readPersisted = async (): Promise<DiagnosticLogEntry[]> => {
    const { primary, fallback } = getStorageAreas();
    const target = useFallbackStorage ? fallback : primary;
    if (!target) return [];
    try {
      const data = await target.get(storageKey);
      return parsePersistedEntries(data?.[storageKey]);
    } catch {
      if (!useFallbackStorage && fallback && fallback !== primary) {
        useFallbackStorage = true;
        try {
          const data = await fallback.get(storageKey);
          return parsePersistedEntries(data?.[storageKey]);
        } catch {
          return [];
        }
      }
      return [];
    }
  };

  const scheduleFlush = (): void => {
    const { primary, fallback } = getStorageAreas();
    if (!primary && !fallback) return;
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, flushDelayMs);
  };

  const flush = async (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    await persistSnapshot([...entries]);
  };

  const hydrate = async (): Promise<void> => {
    if (hydrated) return;
    if (!hydratePromise) {
      hydratePromise = (async () => {
        const persisted = await readPersisted();
        hydrated = true;
        if (persisted.length === 0) return;

        // Prepend persisted entries before any early-startup in-memory entries
        // and enforce entry count + byte limits.
        const merged = [...persisted, ...entries];
        entries = [];
        totalBytes = 0;
        for (const item of merged) {
          entries.push(item);
          totalBytes += entrySize(item);
        }
        evict();
        if (dirty) {
          scheduleFlush();
        }
      })();
    }
    await hydratePromise;
  };

  return {
    record(entry) {
      pushEntry(entry);
      scheduleFlush();
    },
    recordBatch(batch) {
      if (!Array.isArray(batch) || batch.length === 0) return;
      for (const entry of batch) {
        pushEntry(entry);
      }
      scheduleFlush();
    },
    snapshot() {
      return [...entries];
    },
    hydrate,
    flush,
    clear() {
      entries = [];
      totalBytes = 0;
      dirty = false;
      hydrated = true;
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      void persistSnapshot([]);
    },
  };
}

/** Process-wide buffer used by the background runtime and tool runtime. */
export const diagnosticLogBuffer = createDiagnosticLogBuffer();
