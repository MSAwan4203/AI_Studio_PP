import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname } from 'node:path';

const LOG_PREFIX = '[shell-mcp-host]';
export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_FAILURE_NOTICE_INTERVAL_MS = 60_000;

function resolveLogMaxBytes(explicitMaxBytes) {
  const candidate =
    explicitMaxBytes !== undefined ? explicitMaxBytes : process.env.DPP_LOG_MAX_BYTES;
  if (candidate === undefined || candidate === null || candidate === '') {
    return DEFAULT_LOG_MAX_BYTES;
  }
  const parsed = Number(candidate);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }
  return DEFAULT_LOG_MAX_BYTES;
}

export function createHostLogger(logFile = process.env.DPP_LOG_FILE || '', options = {}) {
  const maxBytes = resolveLogMaxBytes(options.maxBytes);
  const failureNoticeIntervalMs =
    typeof options.failureNoticeIntervalMs === 'number' && options.failureNoticeIntervalMs >= 0
      ? options.failureNoticeIntervalMs
      : DEFAULT_FAILURE_NOTICE_INTERVAL_MS;
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const stderr = options.stderr ?? process.stderr;

  let hadWriteFailure = false;
  let lastWriteFailureNoticeAt = 0;
  let suppressedWriteFailures = 0;

  function reportWriteFailure(context, error) {
    hadWriteFailure = true;
    const now = nowFn();
    if (
      lastWriteFailureNoticeAt === 0 ||
      now - lastWriteFailureNoticeAt >= failureNoticeIntervalMs
    ) {
      const suppressedNote =
        suppressedWriteFailures > 0
          ? ` (${suppressedWriteFailures} earlier write failure(s) suppressed)`
          : '';
      stderr.write(
        `${LOG_PREFIX} ${context} ${logFile}${suppressedNote}: ${errorMessage(error)}\n`,
      );
      lastWriteFailureNoticeAt = now;
      suppressedWriteFailures = 0;
    } else {
      suppressedWriteFailures += 1;
    }
  }

  function resetWriteFailureState() {
    if (!hadWriteFailure) return;
    hadWriteFailure = false;
    lastWriteFailureNoticeAt = 0;
    suppressedWriteFailures = 0;
  }

  function rotateIfNeeded(incomingBytes) {
    let stats;
    try {
      stats = statSync(logFile);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return;
      }
      return;
    }
    if (!stats.isFile()) return;
    const currentSize = stats.size;
    if (currentSize <= 0 || currentSize + incomingBytes <= maxBytes) {
      return;
    }
    const backupFile = `${logFile}.1`;
    try {
      renameSync(logFile, backupFile);
    } catch (firstError) {
      try {
        rmSync(backupFile, { force: true });
        renameSync(logFile, backupFile);
      } catch (secondError) {
        reportWriteFailure('failed to rotate log file', secondError || firstError);
      }
    }
  }

  function appendLogEntry(entry, failureContext) {
    const incomingBytes = Buffer.byteLength(entry, 'utf8');
    rotateIfNeeded(incomingBytes);
    try {
      appendFileSync(logFile, entry, { encoding: 'utf8' });
      resetWriteFailureState();
    } catch (error) {
      reportWriteFailure(failureContext, error);
    }
  }

  if (logFile) {
    try {
      mkdirSync(dirname(logFile), { recursive: true });
      appendLogEntry(
        `${new Date().toISOString()} ${LOG_PREFIX} started pid=${process.pid} platform=${platform()} node=${process.version}\n`,
        'failed to initialize log file',
      );
    } catch (error) {
      reportWriteFailure('failed to initialize log file', error);
    }
  }

  return {
    hasFile: Boolean(logFile),
    maxBytes,
    logLine(message) {
      const line = typeof message === 'string' ? message : String(message);
      stderr.write(`${LOG_PREFIX} ${line}\n`);
      if (!logFile) return;
      appendLogEntry(
        `${new Date().toISOString()} ${LOG_PREFIX} ${line}\n`,
        'failed to write log file',
      );
    },
  };
}

export function registerFatalErrorHandlers({
  logger,
  shutdown,
  targetProcess = process,
  exit = (code) => process.exit(code),
}) {
  let shuttingDown = false;

  function handleFatal(event, error) {
    const errObj = error instanceof Error ? error : null;
    const payload = {
      event,
      name: errObj?.name ?? typeof error,
      message: errObj?.message ?? String(error),
      code: errObj && 'code' in errObj ? errObj.code : undefined,
      stack: errObj?.stack,
    };
    try {
      logger.logLine(`Fatal ${event}: ${JSON.stringify(payload)}`);
    } catch {
      // Never throw while handling a fatal process error.
    }
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      if (typeof shutdown === 'function') shutdown();
    } catch (shutdownError) {
      try {
        logger.logLine(`Fatal shutdown error: ${errorMessage(shutdownError)}`);
      } catch {
        // Ignore secondary logging error during fatal exit.
      }
    }
    exit(1);
  }

  const onUncaughtException = (error) => handleFatal('uncaughtException', error);
  const onUnhandledRejection = (reason) => handleFatal('unhandledRejection', reason);

  targetProcess.on('uncaughtException', onUncaughtException);
  targetProcess.on('unhandledRejection', onUnhandledRejection);

  return () => {
    targetProcess.off('uncaughtException', onUncaughtException);
    targetProcess.off('unhandledRejection', onUnhandledRejection);
  };
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} bytes`;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
