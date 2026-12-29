import type { DiagnosticLogBuffer, DiagnosticLogEntry } from './log-buffer';

export const CRASH_RUNTIME_SOURCES = [
  'background',
  'sidepanel',
  'content',
  'floating-chat',
  'sandbox-offscreen',
  'sandbox-runner',
] as const;

export type CrashRuntimeSource = (typeof CRASH_RUNTIME_SOURCES)[number];

export const CRASH_KINDS = ['error', 'unhandledrejection', 'react-error-boundary'] as const;

export type CrashKind = (typeof CRASH_KINDS)[number];

export interface RuntimeCrashReport {
  runtime: CrashRuntimeSource;
  kind: CrashKind;
  name: string;
  message: string;
  stack?: string;
  context?: string;
  reportId: string;
}

export interface CrashRateLimitConfig {
  /** Minimum interval before accepting an identical (runtime, kind, name, message) crash. */
  dedupeWindowMs?: number;
  /** Sliding window duration for per-runtime rate limiting. */
  rateWindowMs?: number;
  /** Maximum accepted crash entries per runtime source within `rateWindowMs`. */
  maxPerWindow?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export interface CrashRateLimiter {
  allow(report: Pick<RuntimeCrashReport, 'runtime' | 'kind' | 'name' | 'message'>): boolean;
  reset(): void;
}

export interface CrashEventTargetLike {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface GlobalCrashCaptureOptions {
  runtime: CrashRuntimeSource;
  onCrash: (report: RuntimeCrashReport) => void;
  target?: CrashEventTargetLike | null;
  /** When true, only capture events whose filename or stack references `extensionOrigin`. */
  filterToExtensionOrigin?: boolean;
  extensionOrigin?: string;
  rateLimit?: CrashRateLimitConfig;
}

export interface GlobalCrashCaptureHandle {
  dispose(): void;
}

const RUNTIME_SOURCE_SET: ReadonlySet<string> = new Set(CRASH_RUNTIME_SOURCES);
const CRASH_KIND_SET: ReadonlySet<string> = new Set(CRASH_KINDS);

const MAX_NAME_CHARS = 80;
const MAX_MESSAGE_CHARS = 300;
const MAX_STACK_LINES = 12;
const MAX_STACK_CHARS = 1200;
const MAX_CONTEXT_CHARS = 120;
const MAX_DETAILS_CHARS = 1600;
const MAX_REPORT_ID_CHARS = 48;

const DEFAULT_DEDUPE_WINDOW_MS = 10_000;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_MAX_PER_WINDOW = 20;

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // Strip credentials embedded in URLs: https://user:pass@host -> https://host
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, replacement: '$1' },
  // Strip URL query parameters and fragments while keeping scheme/host/path
  {
    pattern:
      /\b((?:https?|wss?|chrome-extension|moz-extension):\/\/[^\s?#)'"`<>]+)[?#][^\s)'"`<>]*/gi,
    replacement: '$1',
  },
  // Bearer / Basic auth tokens
  { pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, replacement: '$1 [REDACTED]' },
  // Common provider API keys (OpenAI/DeepSeek sk-..., Google AIza..., GitHub ghp_/gho_/github_pat_, Slack xox...)
  {
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pou]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replacement: '[REDACTED_KEY]',
  },
  // Key/value secret assignments in error strings or JSON
  {
    pattern:
      /(["']?(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|authorization|secret|password|passwd|session[_-]?token|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    replacement: '$1[REDACTED]',
  },
];

export function createCrashReportId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `cr_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
    }
  } catch {
    // Fall back to timestamp + random suffix.
  }
  const suffix = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `cr_${suffix}`;
}

export function sanitizeCrashText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\r\0]+/g, '').trim();
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function sanitizeCrashStack(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const lines = value
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => sanitizeCrashText(line, 240))
    .filter(Boolean)
    .slice(0, MAX_STACK_LINES);
  if (lines.length === 0) return undefined;
  const joined = lines.join('\n');
  if (joined.length <= MAX_STACK_CHARS) return joined;
  return `${joined.slice(0, MAX_STACK_CHARS - 1)}…`;
}

export function sanitizeCrashReport(report: RuntimeCrashReport): RuntimeCrashReport {
  const name = sanitizeCrashText(report.name || 'Error', MAX_NAME_CHARS) || 'Error';
  const message =
    sanitizeCrashText(report.message || 'Unhandled error', MAX_MESSAGE_CHARS) || 'Unhandled error';
  const stack = sanitizeCrashStack(report.stack);
  const context = report.context
    ? sanitizeCrashText(report.context, MAX_CONTEXT_CHARS) || undefined
    : undefined;
  const reportId =
    sanitizeCrashText(report.reportId || createCrashReportId(), MAX_REPORT_ID_CHARS).replace(
      /[^A-Za-z0-9_-]/g,
      '',
    ) || createCrashReportId();

  return {
    runtime: report.runtime,
    kind: report.kind,
    name,
    message,
    ...(stack ? { stack } : {}),
    ...(context ? { context } : {}),
    reportId,
  };
}

export function decodeRuntimeCrashReport(value: unknown): RuntimeCrashReport | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.runtime !== 'string' || !RUNTIME_SOURCE_SET.has(value.runtime)) return null;
  if (typeof value.kind !== 'string' || !CRASH_KIND_SET.has(value.kind)) return null;
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return null;
  if (typeof value.message !== 'string' || value.message.trim().length === 0) return null;
  if (value.stack !== undefined && typeof value.stack !== 'string') return null;
  if (value.context !== undefined && typeof value.context !== 'string') return null;
  if (value.reportId !== undefined && typeof value.reportId !== 'string') return null;

  return sanitizeCrashReport({
    runtime: value.runtime as CrashRuntimeSource,
    kind: value.kind as CrashKind,
    name: value.name,
    message: value.message,
    stack: value.stack,
    context: value.context,
    reportId: value.reportId && value.reportId.trim() ? value.reportId : createCrashReportId(),
  });
}

export function buildCrashReportFromError(options: {
  runtime: CrashRuntimeSource;
  kind: CrashKind;
  error: unknown;
  fallbackMessage?: string;
  context?: string;
  componentStack?: string;
  reportId?: string;
}): RuntimeCrashReport {
  const extracted = extractErrorFields(options.error, options.fallbackMessage);
  const combinedStack = [extracted.stack, options.componentStack]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');

  return sanitizeCrashReport({
    runtime: options.runtime,
    kind: options.kind,
    name: extracted.name,
    message: extracted.message,
    stack: combinedStack || undefined,
    context: options.context,
    reportId: options.reportId ?? createCrashReportId(),
  });
}

export function formatCrashDiagnosticEntry(
  report: RuntimeCrashReport,
): Omit<DiagnosticLogEntry, 'ts'> {
  const sanitized = sanitizeCrashReport(report);
  const detailParts: string[] = [`reportId=${sanitized.reportId}`, `kind=${sanitized.kind}`];
  if (sanitized.context) {
    detailParts.push(`context=${sanitized.context}`);
  }
  if (sanitized.stack) {
    detailParts.push(`stack:\n${sanitized.stack}`);
  }
  const details = sanitizeCrashText(detailParts.join(' | '), MAX_DETAILS_CHARS);

  return {
    level: 'error',
    source: `crash:${sanitized.runtime}`,
    message: `${sanitized.name}: ${sanitized.message}`,
    details,
  };
}

export function createCrashRateLimiter(config: CrashRateLimitConfig = {}): CrashRateLimiter {
  const dedupeWindowMs = config.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  const rateWindowMs = config.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
  const maxPerWindow = config.maxPerWindow ?? DEFAULT_MAX_PER_WINDOW;
  const now = config.now ?? Date.now;

  const recentFingerprints = new Map<string, number>();
  const runtimeTimestamps = new Map<CrashRuntimeSource, number[]>();

  return {
    allow(report) {
      const ts = now();
      const fingerprint = `${report.runtime}|${report.kind}|${report.name}|${report.message}`;
      const lastSeen = recentFingerprints.get(fingerprint);
      if (lastSeen !== undefined && ts - lastSeen < dedupeWindowMs) {
        return false;
      }

      const timestamps = runtimeTimestamps.get(report.runtime) ?? [];
      const active = timestamps.filter((stamp) => ts - stamp < rateWindowMs);
      if (active.length >= maxPerWindow) {
        runtimeTimestamps.set(report.runtime, active);
        return false;
      }

      active.push(ts);
      runtimeTimestamps.set(report.runtime, active);
      recentFingerprints.set(fingerprint, ts);

      // Bound fingerprint map size to avoid unbounded memory growth.
      if (recentFingerprints.size > 200) {
        for (const [key, stamp] of recentFingerprints) {
          if (ts - stamp >= dedupeWindowMs) recentFingerprints.delete(key);
        }
      }

      return true;
    },
    reset() {
      recentFingerprints.clear();
      runtimeTimestamps.clear();
    },
  };
}

export function recordCrashToBuffer(
  buffer: DiagnosticLogBuffer,
  report: RuntimeCrashReport,
  limiter?: CrashRateLimiter,
): boolean {
  const sanitized = sanitizeCrashReport(report);
  if (limiter && !limiter.allow(sanitized)) {
    return false;
  }
  buffer.record(formatCrashDiagnosticEntry(sanitized));
  return true;
}

export function isExtensionOwnedCrashEvent(
  event: unknown,
  extensionOrigin: string | undefined,
): boolean {
  if (!extensionOrigin) return false;
  const normalizedOrigin = normalizeExtensionOriginPrefix(extensionOrigin);
  if (!normalizedOrigin) return false;

  if (!event || typeof event !== 'object') return false;
  const record = event as Record<string, unknown>;

  if (typeof record.filename === 'string' && record.filename.startsWith(normalizedOrigin)) {
    return true;
  }

  const candidateError = record.error ?? record.reason;
  if (candidateError && typeof candidateError === 'object') {
    const stack = (candidateError as { stack?: unknown }).stack;
    if (typeof stack === 'string' && stack.includes(normalizedOrigin)) {
      return true;
    }
  }
  if (typeof candidateError === 'string' && candidateError.includes(normalizedOrigin)) {
    return true;
  }

  return false;
}

export function installGlobalCrashCapture(
  options: GlobalCrashCaptureOptions,
): GlobalCrashCaptureHandle {
  const target =
    options.target ??
    (typeof globalThis !== 'undefined' ? (globalThis as unknown as CrashEventTargetLike) : null);
  if (
    !target ||
    typeof target.addEventListener !== 'function' ||
    typeof target.removeEventListener !== 'function'
  ) {
    return { dispose() {} };
  }

  const limiter = createCrashRateLimiter(options.rateLimit);
  let disposed = false;

  const emit = (report: RuntimeCrashReport) => {
    if (disposed) return;
    if (!limiter.allow(report)) return;
    try {
      options.onCrash(report);
    } catch {
      // Crash reporting must never trigger a secondary unhandled error loop.
    }
  };

  const onError = (event: unknown) => {
    if (
      options.filterToExtensionOrigin &&
      !isExtensionOwnedCrashEvent(event, options.extensionOrigin)
    ) {
      return;
    }
    const record = (event && typeof event === 'object' ? event : {}) as Record<string, unknown>;
    const fallbackMessage =
      typeof record.message === 'string' && record.message.trim()
        ? record.message
        : 'Uncaught runtime error';
    const filename =
      typeof record.filename === 'string' && record.filename.trim()
        ? sanitizeCrashText(record.filename, 120)
        : undefined;
    const report = buildCrashReportFromError({
      runtime: options.runtime,
      kind: 'error',
      error: record.error ?? fallbackMessage,
      fallbackMessage,
      context: filename,
    });
    emit(report);
  };

  const onUnhandledRejection = (event: unknown) => {
    if (
      options.filterToExtensionOrigin &&
      !isExtensionOwnedCrashEvent(event, options.extensionOrigin)
    ) {
      return;
    }
    const record = (event && typeof event === 'object' ? event : {}) as Record<string, unknown>;
    const report = buildCrashReportFromError({
      runtime: options.runtime,
      kind: 'unhandledrejection',
      error: record.reason,
      fallbackMessage: 'Unhandled promise rejection',
    });
    emit(report);
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onUnhandledRejection);

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      target.removeEventListener('error', onError);
      target.removeEventListener('unhandledrejection', onUnhandledRejection);
    },
  };
}

export function sendCrashReportViaRuntime(report: RuntimeCrashReport): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    const maybePromise = chrome.runtime.sendMessage(
      {
        type: 'REPORT_RUNTIME_CRASH',
        payload: sanitizeCrashReport(report),
      },
      () => {
        // Consume chrome.runtime.lastError so disconnected workers do not log noise.
        void chrome.runtime?.lastError;
      },
    ) as unknown;
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      void (maybePromise as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // Extension context invalidated or background unavailable.
  }
}

function extractErrorFields(
  value: unknown,
  fallbackMessage = 'Unhandled error',
): { name: string; message: string; stack?: string } {
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      message: value.message || fallbackMessage,
      stack: value.stack,
    };
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const name = typeof record.name === 'string' && record.name.trim() ? record.name : 'Error';
    const message =
      typeof record.message === 'string' && record.message.trim()
        ? record.message
        : fallbackMessage;
    const stack = typeof record.stack === 'string' ? record.stack : undefined;
    return { name, message, stack };
  }
  if (typeof value === 'string' && value.trim()) {
    return { name: 'Error', message: value };
  }
  return { name: 'Error', message: fallbackMessage };
}

function normalizeExtensionOriginPrefix(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'chrome-extension:' && url.protocol !== 'moz-extension:') {
      return null;
    }
    return `${url.protocol}//${url.host}/`;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
