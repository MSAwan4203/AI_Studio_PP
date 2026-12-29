import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createHostLogger, DEFAULT_MAX_LOG_BYTES } from '../packages/shell-host/native/logger.mjs';

const tempDirs: string[] = [];
const originalEnvMaxBytes = process.env.DPP_LOG_MAX_BYTES;

afterEach(() => {
  if (originalEnvMaxBytes === undefined) {
    delete process.env.DPP_LOG_MAX_BYTES;
  } else {
    process.env.DPP_LOG_MAX_BYTES = originalEnvMaxBytes;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('shell host rotating log writer', () => {
  it('defaults to a 5 MB per-file cap and honors DPP_LOG_MAX_BYTES', () => {
    expect(DEFAULT_MAX_LOG_BYTES).toBe(5 * 1024 * 1024);

    const dir = mkdtempSync(join(tmpdir(), 'dpp-log-env-'));
    tempDirs.push(dir);
    process.env.DPP_LOG_MAX_BYTES = '2048';

    const logger = createHostLogger(join(dir, 'host.log'));
    expect(logger.maxBytes).toBe(2048);
  });

  it('rotates DPP_LOG_FILE at the byte cap and bounds disk usage to two files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-log-rotate-'));
    tempDirs.push(dir);
    const logFile = join(dir, 'host.log');
    const backupFile = `${logFile}.1`;
    const maxBytes = 256;

    const logger = createHostLogger(logFile, { maxBytes });
    for (let i = 0; i < 20; i += 1) {
      logger.logLine(`event-${String(i).padStart(2, '0')} ${'x'.repeat(40)}`);
    }

    expect(existsSync(logFile)).toBe(true);
    expect(existsSync(backupFile)).toBe(true);

    const files = readdirSync(dir).sort();
    expect(files).toEqual(['host.log', 'host.log.1']);

    const activeSize = statSync(logFile).size;
    const backupSize = statSync(backupFile).size;
    expect(activeSize).toBeLessThanOrEqual(maxBytes);
    expect(backupSize).toBeLessThanOrEqual(maxBytes);
    expect(activeSize + backupSize).toBeLessThanOrEqual(maxBytes * 2);

    // Latest entry is always present in the active log file.
    expect(readFileSync(logFile, 'utf8')).toContain('event-19');
  });

  it('truncates a single oversized log entry so it never exceeds maxBytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-log-oversize-'));
    tempDirs.push(dir);
    const logFile = join(dir, 'host.log');
    const maxBytes = 128;

    const logger = createHostLogger(logFile, { maxBytes });
    logger.logLine('y'.repeat(500));

    expect(statSync(logFile).size).toBeLessThanOrEqual(maxBytes);
  });
});
