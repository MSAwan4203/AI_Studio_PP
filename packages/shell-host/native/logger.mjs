import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname } from 'node:path';

const LOG_PREFIX = '[shell-mcp-host]';
export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;

function resolveMaxLogBytes(explicitMaxBytes) {
  if (
    typeof explicitMaxBytes === 'number' &&
    Number.isFinite(explicitMaxBytes) &&
    explicitMaxBytes > 0
  ) {
    return Math.floor(explicitMaxBytes);
  }
  const envRaw = process.env.DPP_LOG_MAX_BYTES;
  if (typeof envRaw === 'string' && envRaw.trim() !== '') {
    const parsed = Number.parseInt(envRaw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_LOG_BYTES;
}

function getFileSizeOrZero(filePath) {
  try {
    return statSync(filePath).size;
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return 0;
    throw error;
  }
}

function rotateLogFile(logFile) {
  const backupFile = `${logFile}.1`;
  try {
    rmSync(backupFile, { force: true });
  } catch {
    // Ignore cleanup errors and attempt rename directly.
  }
  renameSync(logFile, backupFile);
}

function boundEntryBytes(entry, maxBytes) {
  const buf = Buffer.from(entry, 'utf8');
  if (buf.byteLength <= maxBytes) return entry;
  const newline = Buffer.from('\n', 'utf8');
  if (maxBytes <= newline.byteLength) return '\n'.slice(0, maxBytes);
  const sliced = buf.subarray(0, maxBytes - newline.byteLength).toString('utf8');
  return `${sliced}\n`;
}

export function createHostLogger(logFile = process.env.DPP_LOG_FILE || '', options = {}) {
  let logWriteFailureReported = false;
  const maxBytes = resolveMaxLogBytes(options?.maxBytes);

  function appendWithRotation(entry) {
    const bounded = boundEntryBytes(entry, maxBytes);
    const entryBytes = Buffer.byteLength(bounded, 'utf8');
    const currentSize = getFileSizeOrZero(logFile);
    if (currentSize > 0 && currentSize + entryBytes > maxBytes) {
      rotateLogFile(logFile);
    }
    appendFileSync(logFile, bounded, { encoding: 'utf8' });
  }

  if (logFile) {
    try {
      mkdirSync(dirname(logFile), { recursive: true });
      appendWithRotation(
        `${new Date().toISOString()} ${LOG_PREFIX} started pid=${process.pid} platform=${platform()} node=${process.version}\n`,
      );
    } catch (error) {
      process.stderr.write(
        `${LOG_PREFIX} failed to initialize log file ${logFile}: ${errorMessage(error)}\n`,
      );
      logWriteFailureReported = true;
    }
  }

  return {
    hasFile: Boolean(logFile),
    maxBytes,
    logLine(message) {
      const line = typeof message === 'string' ? message : String(message);
      process.stderr.write(`${LOG_PREFIX} ${line}\n`);
      if (!logFile) return;
      try {
        appendWithRotation(`${new Date().toISOString()} ${LOG_PREFIX} ${line}\n`);
      } catch (error) {
        if (logWriteFailureReported) return;
        process.stderr.write(
          `${LOG_PREFIX} failed to write log file ${logFile}: ${errorMessage(error)}\n`,
        );
        logWriteFailureReported = true;
      }
    },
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
