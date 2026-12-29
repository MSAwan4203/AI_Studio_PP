import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ignoreBestEffortError,
  recordCaughtError,
  sanitizeDiagnosticMessage,
} from '../core/diagnostics/error-reporting';
import {
  createDiagnosticLogBuffer,
  diagnosticLogBuffer,
  type DiagnosticLogEntry,
} from '../core/diagnostics/log-buffer';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import type { RuntimeCommandHandler } from '../core/messaging/runtime-command-registry';
import { createDiagnosticsRuntimeHandlers } from '../entrypoints/background/diagnostics-handlers';
import {
  createLocalBackendRuntimeHandlers,
  type LocalBackendRuntimeHandlerDependencies,
} from '../entrypoints/background/local-backend-handlers';
import { LocalMcpManager } from '../packages/local-backend/src/mcp-manager';

const EXTENSION_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'test-extension-id',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://test-extension-id/sidepanel.html',
  senderOrigin: 'chrome-extension://test-extension-id',
  documentSessionId: 'doc-1',
  tabId: 42,
};

async function invokeHandler(
  handlers: readonly RuntimeCommandHandler[],
  message: { type: string; payload?: unknown },
): Promise<unknown> {
  const handler = handlers.find((item) => item.type === message.type);
  if (!handler) throw new Error(`Missing handler for ${String(message.type)}`);
  return handler.handle(message, EXTENSION_CONTEXT);
}

describe('diagnostic error reporting helpers', () => {
  afterEach(() => {
    diagnosticLogBuffer.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('appends sanitized entries to diagnosticLogBuffer, strips secret-like tokens, and stays bounded', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const buffer = createDiagnosticLogBuffer(3, 1024);

    recordCaughtError(
      'local-backend-handlers',
      'SAVE_LOCAL_BACKEND_CONFIG:refreshToolDescriptors',
      new Error(
        'Request failed with Authorization: Bearer super_secret_token_999 ' +
          'ghp_1234567890abcdef1234 sntrys_secret987654321 ' +
          'sk-secretKey1234567890 AIzaSyAbCdEfGhIjKlMnOpQr ' +
          'https://alice:hunter2@example.com/mcp?api_key=my_api_key_123&token=tok_xyz',
      ),
      { buffer, details: 'token=detail_secret_456' },
    );

    const [entry] = buffer.snapshot();
    expect(entry).toBeDefined();
    expect(entry?.level).toBe('warn');
    expect(entry?.source).toBe('local-backend-handlers');
    expect(entry?.message).toContain('SAVE_LOCAL_BACKEND_CONFIG:refreshToolDescriptors');
    expect(entry?.message).not.toContain('super_secret_token_999');
    expect(entry?.message).not.toContain('ghp_1234567890abcdef1234');
    expect(entry?.message).not.toContain('sntrys_secret987654321');
    expect(entry?.message).not.toContain('sk-secretKey1234567890');
    expect(entry?.message).not.toContain('AIzaSyAbCdEfGhIjKlMnOpQr');
    expect(entry?.message).not.toContain('hunter2');
    expect(entry?.message).not.toContain('my_api_key_123');
    expect(entry?.message).not.toContain('tok_xyz');
    expect(entry?.details).not.toContain('detail_secret_456');
    expect(entry?.details).toContain('[REDACTED]');
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Bounded buffer eviction
    recordCaughtError('test', 'op-2', new Error('err-2'), { buffer });
    recordCaughtError('test', 'op-3', new Error('err-3'), { buffer });
    recordCaughtError('test', 'op-4', new Error('err-4'), { buffer });
    expect(buffer.snapshot()).toHaveLength(3);
    expect(buffer.snapshot().map((item) => item.message)).toEqual([
      'op-2: err-2',
      'op-3: err-3',
      'op-4: err-4',
    ]);
  });

  it('truncates long error messages safely in sanitizeDiagnosticMessage', () => {
    const sanitized = sanitizeDiagnosticMessage('x'.repeat(500), 60);
    expect(sanitized.length).toBeLessThanOrEqual(60);
    expect(sanitized.endsWith('...')).toBe(true);
  });

  it('emits debug-level notes for ignoreBestEffortError without polluting warning logs or buffer', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    ignoreBestEffortError(
      'mcp-transport',
      'readChunkWithDeadline:cancelReader',
      new Error('already closed'),
    );

    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(debugSpy.mock.calls[0]?.[0]).toContain('[mcp-transport]');
    expect(debugSpy.mock.calls[0]?.[0]).toContain('readChunkWithDeadline:cancelReader');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(diagnosticLogBuffer.snapshot()).toHaveLength(0);
  });
});

describe('background local-backend handler diagnostics', () => {
  afterEach(() => {
    diagnosticLogBuffer.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('surfaces failed refreshToolDescriptors and broadcastStateUpdate entries via EXPORT_DIAGNOSTIC_LOGS', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storageData: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: storageData[key] })),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(storageData, patch);
          }),
        },
      },
    });

    const dependencies: LocalBackendRuntimeHandlerDependencies = {
      composeAiStudioContext: vi.fn(async () => ''),
      executeExtensionToolCall: vi.fn(async () => ({
        ok: true,
        name: 'memory_save',
        summary: 'Saved memory',
        detail: 'ok',
      })),
      refreshToolDescriptors: vi.fn(async () => {
        throw new Error('Descriptor refresh failed with Bearer secret_refresh_token');
      }),
      broadcastStateUpdate: vi.fn(async () => {
        throw new Error('State broadcast disconnected');
      }),
      broadcastToolDescriptorsUpdate: vi.fn(async () => {}),
      broadcastLocalBackendStatusUpdate: vi.fn(async () => {}),
      broadcastChatAuthStatus: vi.fn(async () => {}),
      approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
      abortActiveChatTurn: vi.fn(async () => {}),
    };

    const localBackendHandlers = createLocalBackendRuntimeHandlers(dependencies);
    const diagnosticsHandlers = createDiagnosticsRuntimeHandlers({ getVersion: () => '1.14.0' });

    await invokeHandler(localBackendHandlers, {
      type: 'SAVE_LOCAL_BACKEND_CONFIG',
      payload: { baseUrl: 'http://127.0.0.1:3456' },
    });

    await invokeHandler(localBackendHandlers, {
      type: 'LOCAL_BACKEND_EXECUTE_TOOL',
      payload: { name: 'memory_save', arguments: { content: 'hello' }, approved: true },
    });

    const exported = (await invokeHandler(diagnosticsHandlers, {
      type: 'EXPORT_DIAGNOSTIC_LOGS',
    })) as { entries: DiagnosticLogEntry[] };

    const messages = exported.entries.map((entry) => entry.message);
    expect(
      messages.some((msg) => msg.includes('SAVE_LOCAL_BACKEND_CONFIG:refreshToolDescriptors')),
    ).toBe(true);
    expect(
      messages.some((msg) => msg.includes('LOCAL_BACKEND_EXECUTE_TOOL:broadcastStateUpdate')),
    ).toBe(true);
    expect(JSON.stringify(exported.entries)).not.toContain('secret_refresh_token');
  });
});

describe('local backend MCP manager diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('emits structured warnings containing the server ID on failed refreshServer and sendNotification', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-mcp-diag-'));

    try {
      const fetchMock = vi.fn(async (_input: unknown, init?: { body?: string }) => {
        const body = init?.body ? (JSON.parse(init.body) as { method?: string }) : {};
        if (body.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (body.method === 'notifications/initialized') {
          throw new Error('Notification transport reset');
        }
        if (body.method === 'tools/list') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error('Unexpected MCP method');
      });
      vi.stubGlobal('fetch', fetchMock);

      const manager = new LocalMcpManager(tempDir);
      const added = await manager.addServer({
        id: 'srv-notify-warn',
        name: 'Notify Server',
        transport: 'http',
        url: 'http://127.0.0.1:43210/mcp',
        enabled: true,
        readOnly: true,
      });
      expect(added.id).toBe('srv-notify-warn');
      expect(added.connected).toBe(false);
      expect(
        warnSpy.mock.calls.some(
          (args) =>
            String(args[0]).includes('addServer:refreshServer') &&
            String(args[0]).includes('serverId=srv-notify-warn') &&
            String(args[0]).includes('Notification transport reset'),
        ),
      ).toBe(true);

      warnSpy.mockClear();
      fetchMock.mockRejectedValue(new Error('Connection refused during initialize'));

      const failed = await manager.addServer({
        id: 'srv-refresh-warn',
        name: 'Failing Server',
        transport: 'http',
        url: 'http://127.0.0.1:43211/mcp',
        enabled: true,
        readOnly: true,
      });
      expect(failed.id).toBe('srv-refresh-warn');
      expect(failed.connected).toBe(false);
      expect(
        warnSpy.mock.calls.some(
          (args) =>
            String(args[0]).includes('addServer:refreshServer') &&
            String(args[0]).includes('serverId=srv-refresh-warn'),
        ),
      ).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('verify-no-silent-catches CI guard', () => {
  it('passes on the repository source roots', () => {
    const output = execFileSync(process.execPath, ['scripts/verify-no-silent-catches.mjs'], {
      encoding: 'utf8',
    });
    expect(output).toContain('Silent-catch verification passed');
  });

  it('fails on fixtures containing empty catch, .catch(() => {}), or .catch(() => undefined)', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'silent-catch-fixture-'));
    try {
      const fixtureFile = join(tempDir, 'bad.ts');
      writeFileSync(
        fixtureFile,
        [
          'export async function bad(p: Promise<void>, opt?: { run(): Promise<void> }) {',
          '  try { await p; } catch {}',
          '  await p.catch(() => {});',
          '  await p.catch(() => undefined);',
          '  await opt?.run().catch(() => undefined);',
          '}',
          '',
        ].join('\n'),
        'utf8',
      );

      let failed = false;
      let stderr = '';
      try {
        execFileSync(process.execPath, ['scripts/verify-no-silent-catches.mjs', fixtureFile], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        failed = true;
        stderr = String((error as { stderr?: string }).stderr ?? '');
      }

      expect(failed).toBe(true);
      expect(stderr).toContain('4 violation(s) found');
      expect(stderr).toContain('[empty-catch]');
      expect(stderr).toContain('[noop-promise-catch]');
      expect(stderr).toContain('recordCaughtError');
      expect(stderr).toContain('ignoreBestEffortError');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
