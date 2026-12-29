import fs from 'node:fs';
import {
  formatDiagnosticError,
  sanitizeDiagnosticDetails,
  sanitizeDiagnosticMessage,
  sanitizeDiagnosticSource,
} from '../../../core/diagnostics/redact';

export type LocalBackendDiagnosticLevel = 'info' | 'warn' | 'error';

export interface LocalBackendDiagnosticEntry {
  ts: number;
  level: LocalBackendDiagnosticLevel;
  source: string;
  message: string;
  details?: string;
}

export interface ShellHostLogStatus {
  configured: boolean;
  exists: boolean;
  sizeBytes?: number;
  updatedAt?: string;
}

export interface LocalBackendDiagnosticBuffer {
  record(entry: Omit<LocalBackendDiagnosticEntry, 'ts'>): void;
  snapshot(): readonly LocalBackendDiagnosticEntry[];
  clear(): void;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_BYTES = 256 * 1024;

export function createLocalBackendDiagnosticBuffer(
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
): LocalBackendDiagnosticBuffer {
  let entries: LocalBackendDiagnosticEntry[] = [];
  let totalBytes = 0;

  const entrySize = (entry: LocalBackendDiagnosticEntry): number =>
    JSON.stringify(entry).length;

  const evict = (): void => {
    while (entries.length > 0 && (entries.length > maxEntries || totalBytes > maxBytes)) {
      const removed = entries.shift();
      if (removed) totalBytes -= entrySize(removed);
    }
    if (entries.length === 0) totalBytes = 0;
  };

  return {
    record(input) {
      const entry: LocalBackendDiagnosticEntry = {
        ts: Date.now(),
        level: input.level,
        source: sanitizeDiagnosticSource(input.source),
        message: sanitizeDiagnosticMessage(input.message),
      };
      const details = sanitizeDiagnosticDetails(input.details);
      if (details !== undefined) {
        entry.details = details;
      }
      entries.push(entry);
      totalBytes += entrySize(entry);
      evict();
    },
    snapshot() {
      return [...entries];
    },
    clear() {
      entries = [];
      totalBytes = 0;
    },
  };
}

export function inspectShellHostLogStatus(
  logFile: string = process.env.DPP_LOG_FILE || '',
): ShellHostLogStatus {
  const trimmed = logFile.trim();
  if (!trimmed) {
    return { configured: false, exists: false };
  }
  try {
    const stat = fs.statSync(trimmed);
    if (!stat.isFile()) {
      return { configured: true, exists: false };
    }
    return {
      configured: true,
      exists: true,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  } catch {
    return { configured: true, exists: false };
  }
}

export { formatDiagnosticError, sanitizeDiagnosticDetails };
