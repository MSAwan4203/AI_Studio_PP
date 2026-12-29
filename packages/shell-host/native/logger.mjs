import { appendFileSync, mkdirSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname } from 'node:path';

const LOG_PREFIX = '[shell-mcp-host]';
const MAX_LOG_ERROR_CHARS = 4000;

export function createHostLogger(logFile = process.env.DPP_LOG_FILE || '') {
  let logWriteFailureReported = false;

  if (logFile) {
    try {
      mkdirSync(dirname(logFile), { recursive: true });
      appendFileSync(
        logFile,
        `${new Date().toISOString()} ${LOG_PREFIX} started pid=${process.pid} platform=${platform()} node=${process.version}\n`,
        { encoding: 'utf8' },
      );
    } catch (error) {
      process.stderr.write(
        `${LOG_PREFIX} failed to initialize log file ${logFile}: ${formatErrorForLog(error)}\n`,
      );
      logWriteFailureReported = true;
    }
  }

  return {
    hasFile: Boolean(logFile),
    logLine(message) {
      const line = typeof message === 'string' ? message : String(message);
      process.stderr.write(`${LOG_PREFIX} ${line}\n`);
      if (!logFile) return;
      try {
        appendFileSync(logFile, `${new Date().toISOString()} ${LOG_PREFIX} ${line}\n`, {
          encoding: 'utf8',
        });
      } catch (error) {
        if (logWriteFailureReported) return;
        process.stderr.write(
          `${LOG_PREFIX} failed to write log file ${logFile}: ${formatErrorForLog(error)}\n`,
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

export function formatErrorForLog(error, maxChars = MAX_LOG_ERROR_CHARS) {
  let text;
  if (error instanceof Error) {
    text = error.stack || error.message || error.name || 'Error';
  } else {
    try {
      text = String(error);
    } catch {
      text = '[unserializable error]';
    }
  }
  if (maxChars > 0 && text.length > maxChars) {
    return `${text.slice(0, maxChars)}... [truncated]`;
  }
  return text;
}
