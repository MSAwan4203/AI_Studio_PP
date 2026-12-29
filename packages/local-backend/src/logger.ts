import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { SENSITIVE_ENV_KEYS } from './security';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

export const DEFAULT_MAX_LOG_ENTRIES = 500;
export const DEFAULT_MAX_CRASH_RECORDS = 50;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;
const REDACTED = '[REDACTED]';
const MAX_REQUEST_ID_LENGTH = 128;

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  component: string;
  message: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

export interface LogQueryOptions {
  level?: LogLevel;
  limit?: number;
  requestId?: string;
}

export interface LoggerOptions {
  maxEntries?: number;
  maxCrashRecords?: number;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

const SENSITIVE_KEY_PATTERN =
  /(?:^|[_-])(authorization|x-preview-token|preview[_-]?session[_-]?token|auth[_-]?token|pairing[_-]?token|api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|credential|private[_-]?key|token)$/i;

function isSensitiveKey(key: string): boolean {
  if (SENSITIVE_ENV_KEYS.has(key) || SENSITIVE_ENV_KEYS.has(key.toUpperCase())) {
    return true;
  }
  const normalized = key.trim().toLowerCase();
  if (
    normalized === 'authorization' ||
    normalized === 'x-preview-token' ||
    normalized === 'cookie' ||
    normalized === 'set-cookie'
  ) {
    return true;
  }
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function isValidLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && value in LOG_LEVEL_PRIORITY;
}

export function parseLogLevel(value: string | null | undefined): LogLevel | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  return isValidLogLevel(normalized) ? normalized : undefined;
}

export function sanitizeRequestId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Strip CR/LF and non-printable ASCII to prevent header injection
  const cleaned = trimmed.replace(/[^\x21-\x7E]/g, '').slice(0, MAX_REQUEST_ID_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveRequestId(req?: IncomingMessage, bodyRequestId?: unknown): string {
  const fromBody = sanitizeRequestId(bodyRequestId);
  if (fromBody) return fromBody;

  const rawHeader = req?.headers?.['x-request-id'];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const fromHeader = sanitizeRequestId(headerValue);
  if (fromHeader) return fromHeader;

  return crypto.randomUUID();
}

export function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const serialized: Record<string, unknown> = {
      name: error.name,
      message: error.message,
    };
    if (error.stack) {
      serialized.stack = error.stack;
    }
    const errWithCode = error as NodeJS.ErrnoException;
    if (typeof errWithCode.code === 'string' || typeof errWithCode.code === 'number') {
      serialized.code = errWithCode.code;
    }
    if ('cause' in error && error.cause !== undefined) {
      serialized.cause =
        error.cause instanceof Error
          ? { name: error.cause.name, message: error.cause.message }
          : String(error.cause);
    }
    return serialized;
  }
  return {
    message: typeof error === 'string' ? error : String(error),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SENSITIVE_ENV_INLINE_PATTERN = new RegExp(
  `\\b(${[...SENSITIVE_ENV_KEYS].map(escapeRegExp).join('|')})\\s*([=:])\\s*("[^"]*"|'[^']*'|[^\\s,;]+)`,
  'gi',
);

export class StructuredLogger {
  private readonly maxEntries: number;
  private readonly maxCrashRecords: number;
  private readonly stdoutWriter: (line: string) => void;
  private readonly stderrWriter: (line: string) => void;
  private readonly entries: LogEntry[] = [];
  private readonly crashes: LogEntry[] = [];
  private readonly registeredSecrets = new Set<string>();

  constructor(options: LoggerOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_LOG_ENTRIES));
    this.maxCrashRecords = Math.max(
      1,
      Math.floor(options.maxCrashRecords ?? DEFAULT_MAX_CRASH_RECORDS),
    );
    this.stdoutWriter =
      options.stdout ??
      ((line: string) => {
        process.stdout.write(line);
      });
    this.stderrWriter =
      options.stderr ??
      ((line: string) => {
        process.stderr.write(line);
      });
  }

  registerSecret(secret: string | null | undefined): void {
    if (typeof secret !== 'string') return;
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      this.registeredSecrets.add(trimmed);
    }
  }

  redactString(input: string): string {
    let output = input;

    // Redact Bearer tokens
    output = output.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`);

    // Redact X-Preview-Token header/query patterns
    output = output.replace(
      /\b(x-preview-token)\s*([=:])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      `$1$2 ${REDACTED}`,
    );

    // Redact inline SENSITIVE_ENV_KEYS assignments
    output = output.replace(SENSITIVE_ENV_INLINE_PATTERN, `$1$2${REDACTED}`);

    // Redact registered runtime secrets (pairing tokens, preview session tokens)
    for (const secret of this.registeredSecrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join(REDACTED);
      }
    }

    // Redact active process.env values for SENSITIVE_ENV_KEYS
    for (const envKey of SENSITIVE_ENV_KEYS) {
      const envValue = process.env[envKey]?.trim();
      if (envValue && envValue.length >= 4 && output.includes(envValue)) {
        output = output.split(envValue).join(REDACTED);
      }
    }

    return output;
  }

  redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return this.redactString(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'symbol' || typeof value === 'function') return String(value);

    if (value instanceof Error) {
      return this.redactValue(serializeError(value), seen);
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (typeof value === 'object') {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);

      if (Array.isArray(value)) {
        return value.map((item) => this.redactValue(item, seen));
      }

      const redacted: Record<string, unknown> = {};
      for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
        if (isSensitiveKey(key)) {
          redacted[key] = REDACTED;
        } else {
          redacted[key] = this.redactValue(entryValue, seen);
        }
      }
      return redacted;
    }

    return String(value);
  }

  log(
    level: LogLevel,
    component: string,
    message: string,
    options?: { requestId?: string; metadata?: Record<string, unknown> },
  ): LogEntry {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      component: this.redactString(component),
      message: this.redactString(message),
    };

    const requestId = sanitizeRequestId(options?.requestId);
    if (requestId) {
      entry.requestId = this.redactString(requestId);
    }

    if (options?.metadata && Object.keys(options.metadata).length > 0) {
      entry.metadata = this.redactValue(options.metadata) as Record<string, unknown>;
    }

    this.pushRing(this.entries, entry, this.maxEntries);
    if (level === 'fatal') {
      this.pushRing(this.crashes, entry, this.maxCrashRecords);
    }

    const serializedLine = `${JSON.stringify(entry)}\n`;
    if (level === 'error' || level === 'fatal') {
      this.stderrWriter(serializedLine);
    } else {
      this.stdoutWriter(serializedLine);
    }

    return entry;
  }

  debug(
    component: string,
    message: string,
    metadata?: Record<string, unknown>,
    requestId?: string,
  ): LogEntry {
    return this.log('debug', component, message, { metadata, requestId });
  }

  info(
    component: string,
    message: string,
    metadata?: Record<string, unknown>,
    requestId?: string,
  ): LogEntry {
    return this.log('info', component, message, { metadata, requestId });
  }

  warn(
    component: string,
    message: string,
    metadata?: Record<string, unknown>,
    requestId?: string,
  ): LogEntry {
    return this.log('warn', component, message, { metadata, requestId });
  }

  error(
    component: string,
    message: string,
    metadata?: Record<string, unknown>,
    requestId?: string,
  ): LogEntry {
    return this.log('error', component, message, { metadata, requestId });
  }

  fatal(
    component: string,
    message: string,
    metadata?: Record<string, unknown>,
    requestId?: string,
  ): LogEntry {
    return this.log('fatal', component, message, { metadata, requestId });
  }

  getLogs(query: LogQueryOptions = {}): LogEntry[] {
    const minPriority = query.level ? LOG_LEVEL_PRIORITY[query.level] : 0;
    const requestIdFilter = sanitizeRequestId(query.requestId);

    let filtered = this.entries.filter((entry) => {
      if (minPriority > 0 && LOG_LEVEL_PRIORITY[entry.level] < minPriority) {
        return false;
      }
      if (requestIdFilter && entry.requestId !== requestIdFilter) {
        return false;
      }
      return true;
    });

    if (typeof query.limit === 'number' && Number.isFinite(query.limit) && query.limit > 0) {
      const clampedLimit = Math.min(Math.floor(query.limit), this.maxEntries);
      if (filtered.length > clampedLimit) {
        filtered = filtered.slice(-clampedLimit);
      }
    }

    return filtered.map((entry) => ({
      ...entry,
      metadata: entry.metadata
        ? (this.redactValue(entry.metadata) as Record<string, unknown>)
        : undefined,
    }));
  }

  getCrashes(limit?: number): LogEntry[] {
    let slice = this.crashes;
    if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
      const clampedLimit = Math.min(Math.floor(limit), this.maxCrashRecords);
      if (slice.length > clampedLimit) {
        slice = slice.slice(-clampedLimit);
      }
    }
    return slice.map((entry) => ({
      ...entry,
      metadata: entry.metadata
        ? (this.redactValue(entry.metadata) as Record<string, unknown>)
        : undefined,
    }));
  }

  getStats(): {
    bufferedLogs: number;
    logCapacity: number;
    recordedCrashes: number;
    crashCapacity: number;
  } {
    return {
      bufferedLogs: this.entries.length,
      logCapacity: this.maxEntries,
      recordedCrashes: this.crashes.length,
      crashCapacity: this.maxCrashRecords,
    };
  }

  clear(): void {
    this.entries.length = 0;
    this.crashes.length = 0;
  }

  private pushRing(buffer: LogEntry[], entry: LogEntry, capacity: number): void {
    if (buffer.length >= capacity) {
      buffer.shift();
    }
    buffer.push(entry);
  }
}

export function createLogger(options?: LoggerOptions): StructuredLogger {
  return new StructuredLogger(options);
}

export const backendLogger = new StructuredLogger();

export interface ProcessLifecycleTarget {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface ProcessLifecycleOptions {
  component: string;
  logger?: StructuredLogger;
  shutdown: () => Promise<void> | void;
  shutdownTimeoutMs?: number;
  processTarget?: ProcessLifecycleTarget;
  exitFn?: (code: number) => void;
}

export function registerProcessLifecycleHandlers(options: ProcessLifecycleOptions): () => void {
  const log = options.logger ?? backendLogger;
  const target: ProcessLifecycleTarget = options.processTarget ?? process;
  const exitFn = options.exitFn ?? ((code: number) => process.exit(code));
  const shutdownTimeoutMs = Math.max(50, options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS);

  let shuttingDown = false;

  const beginShutdown = (reason: string, exitCode: number): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    let exited = false;
    const finishExit = () => {
      if (exited) return;
      exited = true;
      clearTimeout(forceTimer);
      exitFn(exitCode);
    };

    const forceTimer = setTimeout(() => {
      log.fatal(options.component, 'Forced process exit after shutdown timeout', {
        reason,
        shutdownTimeoutMs,
        exitCode,
      });
      finishExit();
    }, shutdownTimeoutMs);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }

    try {
      Promise.resolve(options.shutdown())
        .catch((shutdownError) => {
          log.error(options.component, 'Error during graceful shutdown', {
            reason,
            error: serializeError(shutdownError),
          });
        })
        .finally(() => {
          finishExit();
        });
    } catch (syncShutdownError) {
      log.error(options.component, 'Synchronous error during graceful shutdown', {
        reason,
        error: serializeError(syncShutdownError),
      });
      finishExit();
    }
  };

  const onSigint = () => {
    log.info(options.component, 'Received SIGINT, shutting down gracefully', { signal: 'SIGINT' });
    beginShutdown('SIGINT', 0);
  };

  const onSigterm = () => {
    log.info(options.component, 'Received SIGTERM, shutting down gracefully', {
      signal: 'SIGTERM',
    });
    beginShutdown('SIGTERM', 0);
  };

  const onUncaughtException = (error: unknown) => {
    if (shuttingDown) return;
    log.fatal(options.component, 'Uncaught exception', {
      crashType: 'uncaughtException',
      error: serializeError(error),
    });
    beginShutdown('uncaughtException', 1);
  };

  const onUnhandledRejection = (reason: unknown) => {
    if (shuttingDown) return;
    log.fatal(options.component, 'Unhandled promise rejection', {
      crashType: 'unhandledRejection',
      error: serializeError(reason),
    });
    beginShutdown('unhandledRejection', 1);
  };

  target.on('SIGINT', onSigint);
  target.on('SIGTERM', onSigterm);
  target.on('uncaughtException', onUncaughtException);
  target.on('unhandledRejection', onUnhandledRejection);

  return () => {
    target.off('SIGINT', onSigint);
    target.off('SIGTERM', onSigterm);
    target.off('uncaughtException', onUncaughtException);
    target.off('unhandledRejection', onUnhandledRejection);
  };
}
