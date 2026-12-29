import { describe, expect, it, vi } from 'vitest';
import { createDiagnosticClientLogger } from '../core/diagnostics/client-logger';
import {
  createDiagnosticLogBuffer,
  DIAGNOSTIC_LOG_CONTEXTS,
  type DiagnosticLogStorageArea,
} from '../core/diagnostics/log-buffer';
import { decodeRecordDiagnosticLogsPayload } from '../core/diagnostics/runtime-request-codec';
import { fetchLocalBackendDiagnostics } from '../core/local-backend/client';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import { createDiagnosticsRuntimeHandlers } from '../entrypoints/background/diagnostics-handlers';

const EXTENSION_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'ext-1',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://ext-1/sidepanel.html',
  senderOrigin: 'chrome-extension://ext-1',
  documentSessionId: 'doc-1',
};

function createMemoryStorage(): DiagnosticLogStorageArea {
  const store: Record<string, unknown> = {};
  return {
    async get(key: string) {
      return key in store ? { [key]: store[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(store, items);
    },
  };
}

describe('cross-context diagnostic logging pipeline', () => {
  it('decodes valid RECORD_DIAGNOSTIC_LOGS batches for every context and rejects invalid payloads', () => {
    expect(() => decodeRecordDiagnosticLogsPayload(null)).toThrow('must be an object');
    expect(() => decodeRecordDiagnosticLogsPayload({})).toThrow('entries array');

    const decoded = decodeRecordDiagnosticLogsPayload({
      entries: [
        ...DIAGNOSTIC_LOG_CONTEXTS.map((context) => ({
          level: 'warn',
          context,
          source: `src-${context}`,
          message: `msg-${context}`,
          details: 'Bearer secret_token_123456',
          ts: 1700000000000,
        })),
        // Invalid entries are skipped cleanly
        { level: 'debug', context: 'sidepanel', source: 'x', message: 'bad level' },
        { level: 'error', context: 'unknown-ctx', source: 'x', message: 'bad context' },
        { level: 'error', context: 'sidepanel', source: '', message: 'empty source' },
      ],
    });

    expect(decoded.entries).toHaveLength(DIAGNOSTIC_LOG_CONTEXTS.length);
    expect(decoded.entries.map((entry) => entry.context)).toEqual([...DIAGNOSTIC_LOG_CONTEXTS]);
  });

  it('batches and forwards cross-context events via client logger and swallows transport errors', async () => {
    const sent: Array<{ type: string; payload: { entries: unknown[] } }> = [];
    const logger = createDiagnosticClientLogger({
      context: 'sidepanel',
      defaultSource: 'sidepanel',
      flushDelayMs: 5000,
      transport: async (message) => {
        sent.push(message);
      },
    });

    logger.warn('Theme sync delayed', 'retry=1');
    logger.error('Failed to load settings', new Error('Authorization: Bearer secret_abc123456'));
    await logger.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.type).toBe('RECORD_DIAGNOSTIC_LOGS');
    expect(sent[0]?.payload.entries).toHaveLength(2);
    expect(JSON.stringify(sent[0])).not.toContain('secret_abc123456');

    const failingLogger = createDiagnosticClientLogger({
      context: 'content',
      defaultSource: 'aistudio-content',
      transport: async () => {
        throw new Error('Extension context invalidated');
      },
    });
    failingLogger.error('Non-fatal error');
    await expect(failingLogger.flush()).resolves.toBeUndefined();
  });

  it('hydrates persisted logs, ingests cross-context batches, and merges environment + offline backend fallback on export', async () => {
    const storage = createMemoryStorage();
    const preRestartBuffer = createDiagnosticLogBuffer(100, 512 * 1024, { storage });
    preRestartBuffer.record({
      level: 'error',
      context: 'background',
      source: 'sync',
      message: 'Pre-restart sync failure',
    });
    await preRestartBuffer.flush();

    // Fresh buffer simulating service worker restart
    const restartedBuffer = createDiagnosticLogBuffer(100, 512 * 1024, { storage });
    const handlers = createDiagnosticsRuntimeHandlers({
      getVersion: () => '1.14.0',
      buffer: restartedBuffer,
      fetchLocalBackendDiagnostics: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const recordHandler = handlers.find((h) => h.type === 'RECORD_DIAGNOSTIC_LOGS')!;
    const exportHandler = handlers.find((h) => h.type === 'EXPORT_DIAGNOSTIC_LOGS')!;

    await expect(
      recordHandler.handle(
        {
          type: 'RECORD_DIAGNOSTIC_LOGS',
          payload: {
            entries: [
              {
                level: 'warn',
                context: 'content',
                source: 'aistudio-content',
                message: 'Prompt input delayed',
              },
              {
                level: 'error',
                context: 'sandbox',
                source: 'sandbox-runner',
                message: 'Execution timed out',
              },
            ],
          },
        },
        EXTENSION_CONTEXT,
      ),
    ).resolves.toEqual({ ok: true });

    const exported = (await exportHandler.handle(
      { type: 'EXPORT_DIAGNOSTIC_LOGS' },
      EXTENSION_CONTEXT,
    )) as Record<string, unknown>;

    expect(exported.extensionVersion).toBe('1.14.0');
    expect(typeof exported.exportedAt).toBe('string');
    expect(exported.environment).toEqual(
      expect.objectContaining({
        platform: expect.objectContaining({
          kind: expect.any(String),
          capabilities: expect.any(Object),
        }),
      }),
    );
    const entries = exported.entries as Array<{ context?: string; message: string }>;
    expect(entries.map((entry) => entry.message)).toEqual([
      'Pre-restart sync failure',
      'Prompt input delayed',
      'Execution timed out',
    ]);
    expect(entries.map((entry) => entry.context)).toEqual(['background', 'content', 'sandbox']);
    expect(exported.localBackend).toEqual(
      expect.objectContaining({
        ok: false,
        reachable: false,
        authorized: false,
        entries: [],
        error: 'ECONNREFUSED',
      }),
    );
  });

  it('fetchLocalBackendDiagnostics handles 401 unauthorized, offline errors, and strict timeouts without throwing', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(
        async () => new Response(JSON.stringify({ ok: false }), { status: 401 }),
      ) as unknown as typeof fetch;
      const unauth = await fetchLocalBackendDiagnostics({
        baseUrl: 'http://127.0.0.1:3456',
        pairingToken: 'wrong',
        model: 'gemini-helium',
        thinkingLevel: 'medium',
        enableLocalTools: true,
      });
      expect(unauth).toEqual(
        expect.objectContaining({
          ok: false,
          reachable: true,
          authorized: false,
          entries: [],
        }),
      );

      globalThis.fetch = vi.fn(async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch;
      const offline = await fetchLocalBackendDiagnostics({
        baseUrl: 'http://127.0.0.1:3456',
        pairingToken: 'tok',
        model: 'gemini-helium',
        thinkingLevel: 'medium',
        enableLocalTools: true,
      });
      expect(offline).toEqual(
        expect.objectContaining({
          ok: false,
          reachable: false,
          authorized: false,
          entries: [],
        }),
      );

      globalThis.fetch = vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('The operation was aborted.');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ) as unknown as typeof fetch;
      const timedOut = await fetchLocalBackendDiagnostics(
        {
          baseUrl: 'http://127.0.0.1:3456',
          pairingToken: 'tok',
          model: 'gemini-helium',
          thinkingLevel: 'medium',
          enableLocalTools: true,
        },
        { timeoutMs: 25 },
      );
      expect(timedOut.ok).toBe(false);
      expect(timedOut.reachable).toBe(false);
      expect(timedOut.error).toContain('timed out');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
