/**
 * Lightweight cross-context diagnostic logger.
 *
 * Batches and forwards warn/error (and optional info) events from sidepanel,
 * content scripts, floating chat, and offscreen/sandbox contexts to the
 * background service worker via `RECORD_DIAGNOSTIC_LOGS`.
 *
 * Completely best-effort: transport failures and invalidated extension contexts
 * are swallowed silently so logging never causes cascading errors.
 */

import type {
  DiagnosticLogContext,
  DiagnosticLogLevel,
  DiagnosticLogRecordInput,
} from './log-buffer';
import {
  formatDiagnosticError,
  sanitizeDiagnosticDetails,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticSource,
} from './redact';

export type DiagnosticClientTransport = (message: {
  type: 'RECORD_DIAGNOSTIC_LOGS';
  payload: { entries: DiagnosticLogRecordInput[] };
}) => Promise<unknown> | void;

export interface DiagnosticClientLoggerOptions {
  context: DiagnosticLogContext;
  defaultSource: string;
  flushDelayMs?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
  transport?: DiagnosticClientTransport;
}

export interface DiagnosticClientLogger {
  log(level: DiagnosticLogLevel, source: string, message: string, details?: string): void;
  info(message: string, details?: string, source?: string): void;
  warn(message: string, details?: string, source?: string): void;
  error(message: string, errorOrDetails?: unknown, source?: string): void;
  flush(): Promise<void>;
  installGlobalErrorListeners(target?: EventTarget): () => void;
}

const DEFAULT_FLUSH_DELAY_MS = 400;
const DEFAULT_MAX_BATCH_SIZE = 20;
const DEFAULT_MAX_QUEUE_SIZE = 100;

function defaultTransport(message: {
  type: 'RECORD_DIAGNOSTIC_LOGS';
  payload: { entries: DiagnosticLogRecordInput[] };
}): Promise<unknown> | void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    return chrome.runtime.sendMessage(message);
  } catch {
    return undefined;
  }
}

export function createDiagnosticClientLogger(
  options: DiagnosticClientLoggerOptions,
): DiagnosticClientLogger {
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const maxBatchSize = options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
  const maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
  const transport = options.transport ?? defaultTransport;

  let queue: DiagnosticLogRecordInput[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const scheduleFlush = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, flushDelayMs);
  };

  const flush = async (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (queue.length === 0) return;
    const batch = queue.splice(0, maxBatchSize);
    if (queue.length > 0) {
      scheduleFlush();
    }
    try {
      await transport({
        type: 'RECORD_DIAGNOSTIC_LOGS',
        payload: { entries: batch },
      });
    } catch {
      // Best-effort forwarding: never throw or recurse on transport failures.
    }
  };

  const enqueue = (
    level: DiagnosticLogLevel,
    source: string,
    message: string,
    details?: string,
  ): void => {
    const entry: DiagnosticLogRecordInput = {
      ts: Date.now(),
      level,
      context: options.context,
      source: sanitizeDiagnosticSource(source),
      message: sanitizeDiagnosticMessage(message),
    };
    const cleanedDetails = sanitizeDiagnosticDetails(details);
    if (cleanedDetails !== undefined) {
      entry.details = cleanedDetails;
    }
    queue.push(entry);
    if (queue.length > maxQueueSize) {
      queue = queue.slice(queue.length - maxQueueSize);
    }
    if (queue.length >= maxBatchSize) {
      void flush();
    } else {
      scheduleFlush();
    }
  };

  return {
    log(level, source, message, details) {
      enqueue(level, source, message, details);
    },
    info(message, details, source = options.defaultSource) {
      enqueue('info', source, message, details);
    },
    warn(message, details, source = options.defaultSource) {
      enqueue('warn', source, message, details);
    },
    error(message, errorOrDetails, source = options.defaultSource) {
      const details =
        errorOrDetails === undefined
          ? undefined
          : typeof errorOrDetails === 'string'
            ? errorOrDetails
            : formatDiagnosticError(errorOrDetails);
      enqueue('error', source, message, details);
    },
    flush,
    installGlobalErrorListeners(target = typeof window !== 'undefined' ? window : undefined) {
      if (!target || typeof target.addEventListener !== 'function') {
        return () => {};
      }
      const onError = (event: Event) => {
        const errEvent = event as ErrorEvent;
        const msg = errEvent.message || 'Unhandled error';
        const detail = errEvent.error
          ? formatDiagnosticError(errEvent.error)
          : errEvent.filename
            ? `${errEvent.filename}:${errEvent.lineno ?? 0}`
            : undefined;
        enqueue('error', options.defaultSource, msg, detail);
      };
      const onRejection = (event: Event) => {
        const rejEvent = event as PromiseRejectionEvent;
        enqueue(
          'error',
          options.defaultSource,
          'Unhandled promise rejection',
          formatDiagnosticError(rejEvent.reason),
        );
      };
      const onPageHide = () => {
        void flush();
      };
      target.addEventListener('error', onError);
      target.addEventListener('unhandledrejection', onRejection);
      target.addEventListener('pagehide', onPageHide);
      return () => {
        target.removeEventListener('error', onError);
        target.removeEventListener('unhandledrejection', onRejection);
        target.removeEventListener('pagehide', onPageHide);
      };
    },
  };
}
