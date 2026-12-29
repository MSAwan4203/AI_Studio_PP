import { describe, expect, it, vi } from 'vitest';
import {
  createDiagnosticLogBuffer,
  DIAGNOSTIC_LOG_STORAGE_KEY,
  type DiagnosticLogStorageArea,
} from '../core/diagnostics/log-buffer';

function createMemoryStorage(): DiagnosticLogStorageArea & { store: Record<string, unknown> } {
  const store: Record<string, unknown> = {};
  return {
    store,
    async get(key: string) {
      return key in store ? { [key]: store[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(store, items);
    },
  };
}

describe('diagnostic log buffer', () => {
  it('keeps entries in insertion order and clears on demand', () => {
    const buffer = createDiagnosticLogBuffer(100, 1024 * 1024);
    buffer.record({ level: 'info', source: 'tool-runtime', message: 'tool start: shell_exec' });
    buffer.record({
      level: 'warn',
      source: 'tool-runtime',
      message: 'authorization denied',
      details: 'tool_authorization_missing: ...',
    });

    const snapshot = buffer.snapshot();
    expect(snapshot).toHaveLength(2);
    expect(snapshot[0]?.message).toBe('tool start: shell_exec');
    expect(snapshot[1]?.level).toBe('warn');
    expect(snapshot[1]?.ts).toEqual(expect.any(Number));

    buffer.clear();
    expect(buffer.snapshot()).toHaveLength(0);
  });

  it('bounded by entry count, evicting the oldest entries', () => {
    const buffer = createDiagnosticLogBuffer(3, 1024 * 1024);
    buffer.record({ level: 'info', source: 's', message: 'a' });
    buffer.record({ level: 'info', source: 's', message: 'b' });
    buffer.record({ level: 'info', source: 's', message: 'c' });
    buffer.record({ level: 'error', source: 's', message: 'd' });

    expect(buffer.snapshot().map((entry) => entry.message)).toEqual(['b', 'c', 'd']);
  });

  it('bounded by total byte budget', () => {
    const buffer = createDiagnosticLogBuffer(100, 60);
    buffer.record({ level: 'info', source: 's', message: 'x'.repeat(30) });
    buffer.record({ level: 'info', source: 's', message: 'y'.repeat(30) });
    buffer.record({ level: 'info', source: 's', message: 'z'.repeat(30) });

    const snapshot = buffer.snapshot();
    expect(snapshot.length).toBeLessThanOrEqual(2);
  });

  it('never exposes raw payloads through the message field contract', () => {
    const buffer = createDiagnosticLogBuffer();
    buffer.record({
      level: 'info',
      source: 'tool-runtime',
      message: 'tool start: shell_exec',
      details: 'ok:true | wrote 123 bytes',
    });
    for (const entry of buffer.snapshot()) {
      expect(entry).toEqual(
        expect.objectContaining({
          ts: expect.any(Number),
          level: expect.stringMatching(/^(info|warn|error)$/),
          source: expect.any(String),
          message: expect.any(String),
        }),
      );
      expect(JSON.stringify(entry)).not.toContain('secret');
    }
  });

  it('persists entries across simulated service worker restarts and merges early-startup logs on hydrate', async () => {
    const sessionStorage = createMemoryStorage();
    const firstWorkerBuffer = createDiagnosticLogBuffer(100, 512 * 1024, {
      storage: sessionStorage,
      flushDelayMs: 5,
    });
    firstWorkerBuffer.record({
      level: 'error',
      context: 'background',
      source: 'sync',
      message: 'WEBDAV_UPLOAD_LOCAL failed',
      details: 'timeout',
    });
    await firstWorkerBuffer.flush();

    expect(Array.isArray(sessionStorage.store[DIAGNOSTIC_LOG_STORAGE_KEY])).toBe(true);

    // Simulate MV3 service worker restart with a fresh buffer instance
    const restartedWorkerBuffer = createDiagnosticLogBuffer(100, 512 * 1024, {
      storage: sessionStorage,
      flushDelayMs: 5,
    });
    restartedWorkerBuffer.record({
      level: 'info',
      context: 'background',
      source: 'startup',
      message: 'worker woke',
    });
    await restartedWorkerBuffer.hydrate();

    const snapshot = restartedWorkerBuffer.snapshot();
    expect(snapshot.map((entry) => entry.message)).toEqual([
      'WEBDAV_UPLOAD_LOCAL failed',
      'worker woke',
    ]);
  });

  it('falls back to secondary storage when session storage throws', async () => {
    const failingSession: DiagnosticLogStorageArea = {
      get: vi.fn(async () => {
        throw new Error('session storage unavailable');
      }),
      set: vi.fn(async () => {
        throw new Error('session storage unavailable');
      }),
    };
    const localFallback = createMemoryStorage();

    const buffer = createDiagnosticLogBuffer(50, 512 * 1024, {
      storage: failingSession,
      fallbackStorage: localFallback,
      flushDelayMs: 5,
    });
    buffer.record({
      level: 'warn',
      context: 'background',
      source: 'mcp',
      message: 'fallback test',
    });
    await buffer.flush();

    expect(failingSession.set).toHaveBeenCalledTimes(1);
    expect(Array.isArray(localFallback.store[DIAGNOSTIC_LOG_STORAGE_KEY])).toBe(true);

    const hydrated = createDiagnosticLogBuffer(50, 512 * 1024, {
      storage: failingSession,
      fallbackStorage: localFallback,
    });
    await hydrated.hydrate();
    expect(hydrated.snapshot().map((entry) => entry.message)).toEqual(['fallback test']);
  });

  it('redacts authorization headers, API keys, pairing tokens, and base64 payloads before storage', async () => {
    const storage = createMemoryStorage();
    const buffer = createDiagnosticLogBuffer(50, 512 * 1024, { storage });
    buffer.record({
      level: 'error',
      context: 'background',
      source: 'local-backend',
      message: 'Request failed with Authorization: Bearer super_secret_pairing_token_12345',
      details:
        'api_key=AIzaSyDummyKey12345678901234567890 token=ghp_1234567890abcdef1234567890 data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA',
    });
    await buffer.flush();

    const serialized = JSON.stringify(buffer.snapshot());
    expect(serialized).not.toContain('super_secret_pairing_token_12345');
    expect(serialized).not.toContain('AIzaSyDummyKey12345678901234567890');
    expect(serialized).not.toContain('ghp_1234567890abcdef1234567890');
    expect(serialized).not.toContain('iVBORw0KGgoAAAANSUhEUgAAAAUA');
    expect(serialized).toContain('[REDACTED]');

    const persistedSerialized = JSON.stringify(storage.store[DIAGNOSTIC_LOG_STORAGE_KEY]);
    expect(persistedSerialized).not.toContain('super_secret_pairing_token_12345');
  });
});
