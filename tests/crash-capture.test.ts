import { describe, expect, it } from 'vitest';
import {
  buildCrashReportFromError,
  createCrashRateLimiter,
  decodeRuntimeCrashReport,
  formatCrashDiagnosticEntry,
  installGlobalCrashCapture,
  isExtensionOwnedCrashEvent,
  recordCrashToBuffer,
  sanitizeCrashReport,
  sanitizeCrashText,
  type CrashEventTargetLike,
  type RuntimeCrashReport,
} from '../core/diagnostics/crash-capture';
import { createDiagnosticLogBuffer } from '../core/diagnostics/log-buffer';
import { createDiagnosticsRuntimeHandlers } from '../entrypoints/background/diagnostics-handlers';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';

const MOCK_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'test-ext',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://test-ext/sidepanel.html',
  senderOrigin: 'chrome-extension://test-ext',
  documentSessionId: 'doc-1',
};

function createMockEventTarget(): CrashEventTargetLike & {
  emit(type: string, event: unknown): void;
  listenerCount(type: string): number;
} {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emit(type, event) {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe('crash capture sanitization, rate limiting, and intake', () => {
  it('strips API keys, bearer tokens, URL query parameters, and credentials from crash payloads', () => {
    const rawMessage = [
      'Request failed for https://alice:s3cr3t@api.example.com/v1/chat?api_key=AIzaSyDummyKey1234567890&prompt=private#frag',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      'Header Bearer standalone_secret_token_999',
      'key=sk-1234567890abcdef12345678',
      'token="ghp_abcdefghijklmnopqrstuvwxyz123456"',
    ].join(' | ');

    const sanitized = sanitizeCrashText(rawMessage, 500);
    expect(sanitized).toContain('https://api.example.com/v1/chat');
    expect(sanitized).not.toContain('s3cr3t');
    expect(sanitized).not.toContain('AIzaSyDummyKey1234567890');
    expect(sanitized).not.toContain('prompt=private');
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(sanitized).not.toContain('standalone_secret_token_999');
    expect(sanitized).not.toContain('sk-1234567890abcdef12345678');
    expect(sanitized).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz123456');
    expect(sanitized).toContain('Bearer [REDACTED]');
  });

  it('caps message, stack, and details length well within diagnosticLogBuffer limits', () => {
    const hugeError = new Error('A'.repeat(2000));
    hugeError.stack = Array.from(
      { length: 40 },
      (_, i) => `    at fn${i} (chrome-extension://ext/chunk.js:${i}:1?secret=xyz)`,
    ).join('\n');

    const report = buildCrashReportFromError({
      runtime: 'sidepanel',
      kind: 'error',
      error: hugeError,
      context: 'C'.repeat(500),
    });

    expect(report.message.length).toBeLessThanOrEqual(300);
    expect(report.stack!.split('\n').length).toBeLessThanOrEqual(12);
    expect(report.stack!.length).toBeLessThanOrEqual(1200);
    expect(report.stack).not.toContain('secret=xyz');
    expect(report.context!.length).toBeLessThanOrEqual(120);

    const entry = formatCrashDiagnosticEntry(report);
    expect(entry.level).toBe('error');
    expect(entry.source).toBe('crash:sidepanel');
    expect((entry.details ?? '').length).toBeLessThanOrEqual(1600);
  });

  it('deduplicates identical crashes and enforces per-runtime rate limits', () => {
    let now = 1000;
    const limiter = createCrashRateLimiter({
      dedupeWindowMs: 5_000,
      rateWindowMs: 60_000,
      maxPerWindow: 3,
      now: () => now,
    });

    const base: RuntimeCrashReport = {
      runtime: 'content',
      kind: 'error',
      name: 'TypeError',
      message: 'Cannot read property x',
      reportId: 'cr_11111111',
    };

    // First report allowed; immediate duplicate suppressed.
    expect(limiter.allow(base)).toBe(true);
    expect(limiter.allow(base)).toBe(false);

    // After dedupe window expires, same error is allowed again.
    now += 6_000;
    expect(limiter.allow(base)).toBe(true);

    // Distinct message allowed until maxPerWindow (3) is reached.
    expect(limiter.allow({ ...base, message: 'Other failure' })).toBe(true);
    expect(limiter.allow({ ...base, message: 'Fourth failure within window' })).toBe(false);

    // Another runtime source has an independent rate bucket.
    expect(limiter.allow({ ...base, runtime: 'background', message: 'Background failure' })).toBe(
      true,
    );

    // After rate window elapses, content runtime can report again.
    now += 61_000;
    expect(limiter.allow({ ...base, message: 'Recovered window failure' })).toBe(true);
  });

  it('filters content-script crash events to extension-owned origins only', () => {
    const extOrigin = 'chrome-extension://abcdef123456/';

    expect(
      isExtensionOwnedCrashEvent(
        {
          filename: 'https://thirdparty.example.com/analytics.js',
          error: Object.assign(new Error('Host page boom'), {
            stack: 'Error: Host page boom\n    at https://thirdparty.example.com/analytics.js:12:4',
          }),
        },
        extOrigin,
      ),
    ).toBe(false);

    expect(
      isExtensionOwnedCrashEvent(
        {
          filename: 'chrome-extension://abcdef123456/content-scripts/content.js',
          error: new Error('Extension error'),
        },
        extOrigin,
      ),
    ).toBe(true);

    expect(
      isExtensionOwnedCrashEvent(
        {
          reason: Object.assign(new Error('Async chain error'), {
            stack:
              'Error: Async chain error\n    at chrome-extension://abcdef123456/chunks/shared.js:42:9',
          }),
        },
        extOrigin,
      ),
    ).toBe(true);
  });

  it('registers and disposes global error and unhandledrejection listeners cleanly', () => {
    const target = createMockEventTarget();
    const captured: RuntimeCrashReport[] = [];

    const handle = installGlobalCrashCapture({
      runtime: 'floating-chat',
      target,
      filterToExtensionOrigin: true,
      extensionOrigin: 'chrome-extension://myext/',
      onCrash: (report) => captured.push(report),
    });

    expect(target.listenerCount('error')).toBe(1);
    expect(target.listenerCount('unhandledrejection')).toBe(1);

    // Host page error is ignored.
    target.emit('error', {
      filename: 'https://host.example/app.js',
      message: 'Host crash',
      error: new Error('Host crash'),
    });
    expect(captured).toHaveLength(0);

    // Extension-owned error is captured.
    target.emit('error', {
      filename: 'chrome-extension://myext/content-scripts/floating-chat.js?v=1',
      message: 'Launcher failed',
      error: Object.assign(new TypeError('Launcher failed'), {
        stack:
          'TypeError: Launcher failed\n    at chrome-extension://myext/content-scripts/floating-chat.js:10:2',
      }),
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      runtime: 'floating-chat',
      kind: 'error',
      name: 'TypeError',
      message: 'Launcher failed',
    });

    // Extension-owned unhandledrejection is captured.
    target.emit('unhandledrejection', {
      reason: Object.assign(new Error('Promise rejected'), {
        stack: 'Error: Promise rejected\n    at chrome-extension://myext/chunks/chat.js:88:3',
      }),
    });
    expect(captured).toHaveLength(2);
    expect(captured[1]).toMatchObject({
      runtime: 'floating-chat',
      kind: 'unhandledrejection',
      message: 'Promise rejected',
    });

    // Dispose removes listeners and is idempotent.
    handle.dispose();
    handle.dispose();
    expect(target.listenerCount('error')).toBe(0);
    expect(target.listenerCount('unhandledrejection')).toBe(0);
  });

  it('validates REPORT_RUNTIME_CRASH payloads and exposes them in EXPORT_DIAGNOSTIC_LOGS', async () => {
    const buffer = createDiagnosticLogBuffer();
    const handlers = createDiagnosticsRuntimeHandlers({
      getVersion: () => '1.14.0',
      buffer,
    });
    const reportHandler = handlers.find((h) => h.type === 'REPORT_RUNTIME_CRASH')!;
    const exportHandler = handlers.find((h) => h.type === 'EXPORT_DIAGNOSTIC_LOGS')!;

    // Rejects malformed payloads.
    await expect(
      reportHandler.handle(
        {
          type: 'REPORT_RUNTIME_CRASH',
          payload: { runtime: 'invalid', kind: 'error', name: 'E', message: 'm' },
        },
        MOCK_CONTEXT,
      ),
    ).rejects.toThrow('valid sanitized crash payload');

    // Accepts valid crash reports from all 6 runtimes and sanitizes them.
    const runtimes = [
      'background',
      'sidepanel',
      'content',
      'floating-chat',
      'sandbox-offscreen',
      'sandbox-runner',
    ] as const;

    for (const runtime of runtimes) {
      const ack = await reportHandler.handle(
        {
          type: 'REPORT_RUNTIME_CRASH',
          payload: {
            runtime,
            kind: 'error',
            name: 'Error',
            message: `Crash in ${runtime} with sk-secretkey1234567890`,
            reportId: `cr_${runtime.replace(/-/g, '')}`,
          },
        },
        MOCK_CONTEXT,
      );
      expect(ack).toEqual({ ok: true });
    }

    const exported = (await exportHandler.handle(
      { type: 'EXPORT_DIAGNOSTIC_LOGS' },
      MOCK_CONTEXT,
    )) as {
      exportedAt: string;
      extensionVersion: string;
      entries: Array<{ level: string; source: string; message: string; details?: string }>;
    };

    expect(exported.extensionVersion).toBe('1.14.0');
    expect(exported.entries).toHaveLength(6);
    for (const runtime of runtimes) {
      const match = exported.entries.find((e) => e.source === `crash:${runtime}`);
      expect(match).toBeDefined();
      expect(match?.level).toBe('error');
      expect(match?.message).not.toContain('sk-secretkey1234567890');
      expect(match?.message).toContain('[REDACTED_KEY]');
    }
  });

  it('decodes and sanitizes valid reports while rejecting invalid structures', () => {
    expect(decodeRuntimeCrashReport(null)).toBeNull();
    expect(
      decodeRuntimeCrashReport({ runtime: 'sidepanel', kind: 'error', name: '', message: 'x' }),
    ).toBeNull();
    expect(
      decodeRuntimeCrashReport({ runtime: 'sidepanel', kind: 'unknown', name: 'E', message: 'x' }),
    ).toBeNull();

    const decoded = decodeRuntimeCrashReport({
      runtime: 'sandbox-runner',
      kind: 'unhandledrejection',
      name: 'RangeError',
      message: 'Failed at https://x.test/p?api_key=secret',
    });
    expect(decoded).not.toBeNull();
    expect(decoded?.message).toBe('Failed at https://x.test/p');
    expect(decoded?.reportId).toMatch(/^cr_/);

    const buf = createDiagnosticLogBuffer();
    const limiter = createCrashRateLimiter();
    expect(recordCrashToBuffer(buf, sanitizeCrashReport(decoded!), limiter)).toBe(true);
    expect(recordCrashToBuffer(buf, sanitizeCrashReport(decoded!), limiter)).toBe(false);
    expect(buf.snapshot()).toHaveLength(1);
  });
});
