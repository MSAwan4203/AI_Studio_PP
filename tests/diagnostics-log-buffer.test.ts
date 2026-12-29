import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDiagnosticLogBuffer,
  diagnosticLogBuffer,
  type DiagnosticLogEntry,
} from '../core/diagnostics/log-buffer';
import { REDACTED_PLACEHOLDER, redactDiagnosticText } from '../core/diagnostics/redact';
import { createDiagnosticsRuntimeHandlers } from '../entrypoints/background/diagnostics-handlers';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import { ToolProviderRegistry, type RuntimeToolProvider } from '../core/tool/provider-registry';
import { createRuntimeToolRuntime } from '../core/tool/runtime';
import type {
  ToolCall,
  ToolDescriptor,
  ToolProviderIdentity,
  ToolResult,
} from '../core/tool/types';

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

  it('redacts Bearer headers, API keys, JWTs, pairing tokens, URL query secrets, private keys, and sensitive env assignments on record()', () => {
    const buffer = createDiagnosticLogBuffer();
    const geminiKey = 'AIzaSyD4kExampleKeyValue1234567890abcd';
    const openaiKey = 'sk-proj-TestSecretKeyValue1234567890abcdef';
    const githubToken = 'ghp_TestSecretGitHubToken1234567890abcd';
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlRlc3QifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const pairingToken = '9f8e7d6c5b4a3210fedcba9876543210a1b2c3d4e5f60718';
    const privateKey = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    buffer.record({
      level: 'error',
      source: 'tool-runtime',
      message: `Authorization: Bearer ${pairingToken} failed for https://api.example.com/v1?api_key=${geminiKey}&safe=1`,
      details: [
        `GEMINI_API_KEY=${geminiKey}`,
        `GOOGLE_API_KEY="${geminiKey}"`,
        `AISTUDIO_BACKEND_TOKEN=${pairingToken}`,
        `OPENAI_API_KEY=${openaiKey}`,
        `DEEPSEEK_API_KEY=${openaiKey}`,
        `github=${githubToken}`,
        `jwt=${jwt}`,
        `pairing=${pairingToken}`,
        privateKey,
      ].join(' | '),
    });

    const [entry] = buffer.snapshot();
    expect(entry).toBeDefined();
    const serialized = JSON.stringify(entry);

    expect(serialized).not.toContain(geminiKey);
    expect(serialized).not.toContain(openaiKey);
    expect(serialized).not.toContain(githubToken);
    expect(serialized).not.toContain(jwt);
    expect(serialized).not.toContain(pairingToken);
    expect(serialized).not.toContain('BEGIN PRIVATE KEY');
    expect(serialized).not.toContain('MIIEvQIBADAN');

    expect(entry!.message).toContain(`Bearer ${REDACTED_PLACEHOLDER}`);
    expect(entry!.message).toContain(`api_key=${REDACTED_PLACEHOLDER}&safe=1`);
    expect(entry!.details).toContain(`GEMINI_API_KEY=${REDACTED_PLACEHOLDER}`);
    expect(entry!.details).toContain(`AISTUDIO_BACKEND_TOKEN=${REDACTED_PLACEHOLDER}`);
    expect(entry!.details).toContain(`OPENAI_API_KEY=${REDACTED_PLACEHOLDER}`);
    expect(entry!.details).toContain(`DEEPSEEK_API_KEY=${REDACTED_PLACEHOLDER}`);
  });

  it('preserves benign troubleshooting text without false-positive redaction', () => {
    const benign = 'tool_authorization_missing: authorization denied | ok:true | wrote 123 bytes';
    expect(redactDiagnosticText(benign)).toBe(benign);
  });
});

describe('EXPORT_DIAGNOSTIC_LOGS handler', () => {
  const context: RuntimeMessageContext = {
    runtimeId: 'extension-id',
    surface: 'extension_context',
    senderUrl: 'chrome-extension://extension-id/sidepanel.html',
    senderOrigin: 'chrome-extension://extension-id',
    documentSessionId: 'doc-1',
    tabId: 1,
  };

  it('defensively redacts secrets at export time while preserving the response contract', async () => {
    const rawSecret = 'sk-live-UnredactedExportSecret1234567890';
    const rawBearer = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0';
    const unredactedEntries: DiagnosticLogEntry[] = [
      {
        ts: 1700000000000,
        level: 'error',
        source: 'tool-runtime',
        message: `HTTP 401 Bearer ${rawBearer}`,
        details: `OPENAI_API_KEY=${rawSecret} token=${rawBearer}`,
      },
    ];

    const handlers = createDiagnosticsRuntimeHandlers({
      getVersion: () => '1.14.0',
      logBuffer: {
        snapshot: () => unredactedEntries,
      },
    });
    const exportHandler = handlers.find((handler) => handler.type === 'EXPORT_DIAGNOSTIC_LOGS');
    expect(exportHandler).toBeDefined();

    const response = (await exportHandler!.handle({ type: 'EXPORT_DIAGNOSTIC_LOGS' }, context)) as {
      exportedAt: string;
      extensionVersion: string;
      entries: readonly DiagnosticLogEntry[];
    };

    expect(response.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(response.extensionVersion).toBe('1.14.0');
    expect(response.entries).toHaveLength(1);
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain(rawSecret);
    expect(serialized).not.toContain(rawBearer);
    expect(response.entries[0]!.message).toBe(`HTTP 401 Bearer ${REDACTED_PLACEHOLDER}`);
    expect(response.entries[0]!.details).toBe(
      `OPENAI_API_KEY=${REDACTED_PLACEHOLDER} token=${REDACTED_PLACEHOLDER}`,
    );
  });
});

describe('tool runtime diagnostic sanitization', () => {
  afterEach(() => {
    diagnosticLogBuffer.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function stubChromeStorage() {
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
      },
    });
  }

  function createTestRuntime(executeImpl: () => Promise<ToolResult>) {
    const provider: ToolProviderIdentity = {
      kind: 'local',
      id: 'diag-test',
      displayName: 'Diagnostics Test',
      transport: 'in_process',
    };
    const descriptor: ToolDescriptor = {
      id: 'local:diag-test:shell_exec',
      provider,
      name: 'shell_exec',
      invocationName: 'shell_exec',
      title: 'Shell exec',
      description: 'Run shell command',
      inputSchema: { type: 'object' },
      execution: { mode: 'auto', enabled: true, risk: 'high' },
    };
    const runtimeProvider: RuntimeToolProvider = {
      registration: { kind: 'local', id: provider.id },
      listTools: async () => [descriptor],
      execute: executeImpl,
    };
    const call: ToolCall = {
      id: 'call-diag-1',
      name: 'shell_exec',
      invocationName: 'shell_exec',
      provider,
      descriptorId: descriptor.id,
      payload: { command: 'echo hi' },
      raw: '<shell_exec>{"command":"echo hi"}</shell_exec>',
      source: { trigger: 'test', requestId: 'diag-test-request' },
    };
    return {
      runtime: createRuntimeToolRuntime(new ToolProviderRegistry([runtimeProvider])),
      call,
    };
  }

  it('omits raw result.detail payloads and redacts error details in diagnosticLogBuffer', async () => {
    stubChromeStorage();
    diagnosticLogBuffer.clear();
    const rawDetailSentinel = 'RAW_STDOUT_PRIVATE_FILE_CONTENTS_NEVER_LOG_ME';
    const leakedApiKey = 'AIzaSyC9LeakedToolErrorKey1234567890abcd';
    const { runtime, call } = createTestRuntime(async () => ({
      ok: false,
      name: 'shell_exec',
      summary: `Command failed with GEMINI_API_KEY=${leakedApiKey}`,
      detail: `${rawDetailSentinel} ${'x'.repeat(450)}`,
      error: {
        code: 'shell_exit_nonzero',
        message: `Auth failed: Bearer ${'9f8e7d6c5b4a3210fedcba9876543210a1b2c3d4e5f60718'}`,
        retryable: false,
      },
    }));

    const result = await runtime.executeToolCall(call, 'test', 'en');
    expect(result.ok).toBe(false);

    const finished = diagnosticLogBuffer
      .snapshot()
      .find((entry) => entry.message.startsWith('tool finished: shell_exec'));
    expect(finished).toBeDefined();
    expect(finished!.message).toBe('tool finished: shell_exec (error)');
    expect(finished!.details).toContain('code=shell_exit_nonzero');
    expect(finished!.details).toContain(`GEMINI_API_KEY=${REDACTED_PLACEHOLDER}`);
    expect(finished!.details).toContain(`Bearer ${REDACTED_PLACEHOLDER}`);
    expect(finished!.details).toContain('detailLength=');
    expect(finished!.details).not.toContain(rawDetailSentinel);
    expect(finished!.details).not.toContain(leakedApiKey);
  });

  it('redacts secrets in thrown execution errors before storing in diagnosticLogBuffer', async () => {
    stubChromeStorage();
    diagnosticLogBuffer.clear();
    const secretToken = 'sk-proj-ThrownProviderErrorSecret1234567890';
    const { runtime, call } = createTestRuntime(async () => {
      throw new Error(`Request rejected with Authorization: Bearer ${secretToken}`);
    });

    await expect(runtime.executeToolCall(call, 'test', 'en')).rejects.toThrow();

    const failed = diagnosticLogBuffer
      .snapshot()
      .find((entry) => entry.message === 'tool execution failed: shell_exec');
    expect(failed).toBeDefined();
    expect(failed!.details).not.toContain(secretToken);
    expect(failed!.details).toContain(`Bearer ${REDACTED_PLACEHOLDER}`);
  });
});
