import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diagnosticLogBuffer } from '../core/diagnostics/log-buffer';
import {
  addLocalBackendMcpServer,
  checkLocalBackendHealth,
  executeLocalBackendTool,
  fetchLocalBackendStatus,
  listLocalBackendTools,
  LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
  LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS,
  refreshLocalBackendMcpServer,
  removeLocalBackendMcpServer,
  streamLocalBackendChat,
} from '../core/local-backend/client';
import type { LocalBackendClientConfig } from '../core/local-backend/config';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import type { RuntimeCommandHandler } from '../core/messaging/runtime-command-registry';
import {
  createChatRuntimeService,
  type ChatRuntimeServiceDependencies,
} from '../entrypoints/background/chat-runtime-service';
import {
  createDiagnosticsRuntimeHandlers,
  reportBackgroundError,
} from '../entrypoints/background/diagnostics-handlers';
import {
  createLocalBackendRuntimeHandlers,
  type LocalBackendRuntimeHandlerDependencies,
} from '../entrypoints/background/local-backend-handlers';

const TEST_PAIRING_TOKEN = 'super-secret-pairing-token-999';

const TEST_CONFIG: LocalBackendClientConfig = {
  baseUrl: 'http://127.0.0.1:4318',
  pairingToken: TEST_PAIRING_TOKEN,
  model: 'gemini-helium',
  thinkingLevel: 'medium',
  enableLocalTools: true,
};

const EXTENSION_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'ext-1',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://ext-1/sidepanel.html',
  senderOrigin: 'chrome-extension://ext-1',
  documentSessionId: 'doc-1',
  tabId: 42,
};

function createSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function createImmediateTimeoutAbortSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  return controller.signal;
}

function createHangingFetchMock() {
  return vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      }),
  );
}

async function dispatchHandler(
  handlers: readonly RuntimeCommandHandler[],
  message: { type: string; payload?: unknown },
  context: RuntimeMessageContext = EXTENSION_CONTEXT,
): Promise<unknown> {
  const handler = handlers.find((item) => item.type === message.type);
  if (!handler) throw new Error(`Missing handler for ${message.type}`);
  return handler.handle(message as never, context);
}

function createChatDeps(
  overrides: Partial<ChatRuntimeServiceDependencies> = {},
): ChatRuntimeServiceDependencies {
  return {
    getChatEnabled: vi.fn(async () => true),
    getDeepSeekApiKey: vi.fn(async () => null),
    getOfficialApiChatConfig: vi.fn(async () => ({
      model: 'deepseek-v4-flash' as const,
      thinking: 'disabled' as const,
      reasoningEffort: 'high' as const,
    })),
    loadClientHeaders: vi.fn(async () => null),
    getModelType: vi.fn(async () => null),
    buildPrompt: vi.fn(async () => ({ augmented: '', enabledDescriptors: [] })),
    executeToolCall: vi.fn(),
    createChatSession: vi.fn(),
    createPowHeaders: vi.fn(),
    createUploadPowHeaders: vi.fn(),
    submitWebPrompt: vi.fn(),
    submitOfficialPrompt: vi.fn(),
    uploadFile: vi.fn(),
    markChatLoopStarted: vi.fn(async () => {}),
    markChatLoopFinished: vi.fn(async () => {}),
    reconcileInterruptedChatLoop: vi.fn(async () => null),
    broadcastChunk: vi.fn(),
    continueWithToolResults: vi.fn(() => 'continue'),
    maxToolStepsMessage: vi.fn(() => 'max steps'),
    missingAuthMessage: vi.fn(() => 'missing auth'),
    interruptedMessage: vi.fn(() => 'interrupted'),
    reportError: vi.fn(),
    ...overrides,
  };
}

function createLocalBackendHandlerDeps(
  overrides: Partial<LocalBackendRuntimeHandlerDependencies> = {},
): LocalBackendRuntimeHandlerDependencies {
  return {
    composeAiStudioContext: vi.fn(async () => 'composed context'),
    executeExtensionToolCall: vi.fn(async () => ({
      ok: true,
      name: 'memory_search',
      summary: 'ok',
      detail: 'found 1',
      startedAt: 0,
      completedAt: 1,
      durationMs: 1,
    })),
    refreshToolDescriptors: vi.fn(async () => []),
    broadcastStateUpdate: vi.fn(async () => {}),
    broadcastToolDescriptorsUpdate: vi.fn(async () => {}),
    broadcastLocalBackendStatusUpdate: vi.fn(async () => {}),
    broadcastChatAuthStatus: vi.fn(async () => {}),
    approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
    abortActiveChatTurn: vi.fn(async () => {}),
    ...overrides,
  };
}

function stubChromeStorageLocal(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(values)) store.set(k, v);
        }),
      },
    },
  });
}

async function waitForMockCall(fn: ReturnType<typeof vi.fn>, expectedCalls = 1): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (fn.mock.calls.length >= expectedCalls) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for mock to be called ${expectedCalls} time(s)`);
}

beforeEach(() => {
  diagnosticLogBuffer.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  diagnosticLogBuffer.clear();
});

describe('core/local-backend/client safe error parsing', () => {
  it('throws Errors with HTTP status and text snippet on non-JSON 502/500 responses instead of SyntaxError', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('<html><body>502 Bad Gateway</body></html>', { status: 502 }),
      )
      .mockResolvedValueOnce(
        new Response('Internal Server Error: upstream crashed', { status: 500 }),
      )
      .mockResolvedValueOnce(new Response('<html>502 Proxy Timeout</html>', { status: 502 }))
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      executeLocalBackendTool(TEST_CONFIG, {
        name: 'local_workspace_read',
        arguments: { path: 'README.md' },
        approved: false,
      }),
    ).rejects.toThrow(/HTTP 502.*502 Bad Gateway/);

    await expect(
      addLocalBackendMcpServer(TEST_CONFIG, {
        name: 'github',
        transport: 'http',
        url: 'http://127.0.0.1:9999/mcp',
      }),
    ).rejects.toThrow(/HTTP 500.*Internal Server Error/);

    await expect(refreshLocalBackendMcpServer(TEST_CONFIG, 'srv-1')).rejects.toThrow(
      /HTTP 502.*502 Proxy Timeout/,
    );

    await expect(removeLocalBackendMcpServer(TEST_CONFIG, 'srv-1')).rejects.toThrow(
      /HTTP 503.*Service Unavailable/,
    );

    const entries = diagnosticLogBuffer.snapshot();
    expect(
      entries.filter((entry) => entry.source === 'local-backend-client' && entry.level === 'error'),
    ).toHaveLength(4);
    expect(JSON.stringify(entries)).not.toContain(TEST_PAIRING_TOKEN);
  });

  it('handles non-JSON error and invalid-JSON 200 bodies safely in health, status, and chat stream', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
      .mockResolvedValueOnce(new Response('<html>500 Error</html>', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    const health = await checkLocalBackendHealth(TEST_CONFIG);
    expect(health.ok).toBe(false);
    expect(health.error).toContain('HTTP 502');
    expect(health.error).toContain('Bad Gateway');

    const status = await fetchLocalBackendStatus(TEST_CONFIG);
    expect(status.ok).toBe(false);
    expect(status.error).toContain('HTTP 200');

    await expect(
      streamLocalBackendChat(
        TEST_CONFIG,
        { requestId: 'req-1', messages: [{ role: 'user', content: 'sensitive-user-prompt-xyz' }] },
        {},
        new AbortController().signal,
      ),
    ).rejects.toThrow(/HTTP 500.*500 Error/);

    const entries = diagnosticLogBuffer.snapshot();
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(entries)).not.toContain(TEST_PAIRING_TOKEN);
    expect(JSON.stringify(entries)).not.toContain('sensitive-user-prompt-xyz');
  });
});

describe('core/local-backend/client default timeouts and AbortSignal composition', () => {
  it('aborts control and MCP endpoints via AbortSignal.timeout and records timeout diagnostics', async () => {
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => createImmediateTimeoutAbortSignal());
    vi.stubGlobal('fetch', createHangingFetchMock());

    const health = await checkLocalBackendHealth(TEST_CONFIG);
    expect(health.ok).toBe(false);
    expect(health.reachable).toBe(false);
    expect(health.error).toMatch(/timed out/i);

    const status = await fetchLocalBackendStatus(TEST_CONFIG);
    expect(status.ok).toBe(false);
    expect(status.reachable).toBe(false);
    expect(status.error).toMatch(/timed out/i);

    const tools = await listLocalBackendTools(TEST_CONFIG);
    expect(tools).toEqual([]);

    await expect(addLocalBackendMcpServer(TEST_CONFIG, { name: 'mcp-1' })).rejects.toThrow(
      /timed out/i,
    );
    await expect(removeLocalBackendMcpServer(TEST_CONFIG, 'mcp-1')).rejects.toThrow(/timed out/i);
    await expect(refreshLocalBackendMcpServer(TEST_CONFIG, 'mcp-1')).rejects.toThrow(/timed out/i);

    expect(timeoutSpy).toHaveBeenCalledTimes(6);
    for (const call of timeoutSpy.mock.calls) {
      expect(call[0]).toBe(LOCAL_BACKEND_CONTROL_TIMEOUT_MS);
    }

    const entries = diagnosticLogBuffer.snapshot();
    expect(entries).toHaveLength(6);
    expect(
      entries.every(
        (entry) => entry.source === 'local-backend-client' && entry.message.includes('timed out'),
      ),
    ).toBe(true);
    expect(entries.find((entry) => entry.message.includes('/api/tools'))?.level).toBe('warn');
  });

  it('uses a longer timeout for /api/tools/execute and composes with caller AbortSignal', async () => {
    expect(LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS).toBeGreaterThan(LOCAL_BACKEND_CONTROL_TIMEOUT_MS);

    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal);
    const fetchMock = createHangingFetchMock();
    vi.stubGlobal('fetch', fetchMock);

    const callerController = new AbortController();
    const pending = executeLocalBackendTool(
      TEST_CONFIG,
      { name: 'local_shell_exec', arguments: { command: 'echo' }, approved: true },
      callerController.signal,
    );
    callerController.abort(new DOMException('Cancelled by caller', 'AbortError'));

    await expect(pending).rejects.toThrow();
    expect(timeoutSpy).toHaveBeenCalledWith(LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS);
  });

  it('does not impose AbortSignal.timeout on streamLocalBackendChat when caller AbortSignal is active', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const callerController = new AbortController();
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(callerController.signal);
      return createSseResponse([
        'event: text\ndata: {"text":"hello"}\n\n',
        'event: done\ndata: {"model":"gemini-helium","pendingApprovals":[]}\n\n',
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await streamLocalBackendChat(
      TEST_CONFIG,
      { requestId: 'req-stream', messages: [{ role: 'user', content: 'hi' }] },
      {},
      callerController.signal,
    );

    expect(result.fullText).toBe('hello');
    expect(timeoutSpy).not.toHaveBeenCalled();
  });
});

describe('core/local-backend/client listLocalBackendTools and SSE diagnostics', () => {
  it('returns [] on HTTP or network errors in listLocalBackendTools and logs warn entries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    expect(await listLocalBackendTools(TEST_CONFIG)).toEqual([]);
    expect(await listLocalBackendTools(TEST_CONFIG)).toEqual([]);

    const entries = diagnosticLogBuffer.snapshot();
    expect(entries).toHaveLength(2);
    expect(
      entries.every((entry) => entry.level === 'warn' && entry.source === 'local-backend-client'),
    ).toBe(true);
  });

  it('records warnings on malformed JSON and non-object SSE frames while continuing to process valid frames', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        createSseResponse([
          'event: text\ndata: {malformed-json-secret-payload}\n\n',
          'event: text\ndata: ["array","not","object"]\n\n',
          'event: text\ndata: null\n\n',
          'event: text\ndata: {"text":"valid chunk"}\n\n',
          'event: done\ndata: {"model":"gemini-helium","pendingApprovals":[]}\n\n',
        ]),
      ),
    );

    const chunks: string[] = [];
    const result = await streamLocalBackendChat(
      TEST_CONFIG,
      { requestId: 'req-sse', messages: [{ role: 'user', content: 'hello' }] },
      { onTextChunk: (delta) => chunks.push(delta) },
      new AbortController().signal,
    );

    expect(chunks).toEqual(['valid chunk']);
    expect(result.fullText).toBe('valid chunk');

    const warnings = diagnosticLogBuffer
      .snapshot()
      .filter((entry) => entry.level === 'warn' && entry.source === 'local-backend-client');
    expect(warnings).toHaveLength(3);
    expect(warnings[0]?.message).toContain('malformed JSON');
    expect(warnings[1]?.message).toContain('non-object payload');
    expect(warnings[2]?.message).toContain('non-object payload');
    expect(JSON.stringify(warnings)).not.toContain('malformed-json-secret-payload');
  });
});

describe('background error reporting, chat runtime service, and EXPORT_DIAGNOSTIC_LOGS', () => {
  it('reportBackgroundError writes to both diagnosticLogBuffer and console.error and exports via EXPORT_DIAGNOSTIC_LOGS', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportBackgroundError(
      'chat_turn_failed',
      new Error(`failed with Bearer ${TEST_PAIRING_TOKEN}`),
    );

    expect(consoleSpy).toHaveBeenCalledOnce();
    const handlers = createDiagnosticsRuntimeHandlers({ getVersion: () => '1.14.0' });
    const exported = (await dispatchHandler(handlers, { type: 'EXPORT_DIAGNOSTIC_LOGS' })) as {
      extensionVersion: string;
      entries: Array<{ level: string; source: string; message: string; details?: string }>;
    };

    expect(exported.extensionVersion).toBe('1.14.0');
    expect(exported.entries).toHaveLength(1);
    expect(exported.entries[0]).toMatchObject({
      level: 'error',
      source: 'background',
      message: 'chat_turn_failed',
    });
    expect(exported.entries[0]?.details).not.toContain(TEST_PAIRING_TOKEN);
    expect(exported.entries[0]?.details).toContain('Bearer [redacted]');
  });

  it('calls reportError on non-cancelled runChatTurn and runApprovalResumeTurn failures and surfaces entries in EXPORT_DIAGNOSTIC_LOGS', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const streamChat = vi
      .fn()
      .mockRejectedValueOnce(new Error('backend stream exploded'))
      .mockResolvedValueOnce({
        fullText: '',
        fullReasoning: '',
        model: 'gemini-helium',
        pendingApprovals: [
          {
            callId: 'call-1',
            name: 'local_shell_exec',
            provider: 'local-shell' as const,
            arguments: { command: 'ls' },
            risk: 'exec' as const,
          },
        ],
      })
      .mockRejectedValueOnce(new Error('approval resume stream failed'));

    const reportError = vi.fn((code: string, error: unknown) => reportBackgroundError(code, error));
    const deps = createChatDeps({
      reportError,
      localBackend: {
        getConfig: vi.fn(async () => TEST_CONFIG),
        buildSystemInstruction: vi.fn(async () => 'system'),
        streamChat,
      },
    });
    const service = createChatRuntimeService(deps);

    // 1. runChatTurn failure
    await service.submitPrompt({ text: 'hello', refFileIds: [] }, 42);
    await waitForMockCall(deps.markChatLoopFinished as ReturnType<typeof vi.fn>, 1);
    expect(reportError).toHaveBeenCalledWith('chat_turn_failed', expect.any(Error));

    // 2. Pause for approval, then fail on runApprovalResumeTurn
    await service.submitPrompt({ text: 'run ls', refFileIds: [] }, 42);
    await waitForMockCall(deps.markChatLoopFinished as ReturnType<typeof vi.fn>, 2);

    const approveRes = await service.approvePendingTools(
      {
        approvedCalls: [
          { callId: 'call-1', name: 'local_shell_exec', arguments: { command: 'ls' } },
        ],
      },
      42,
    );
    expect(approveRes).toEqual({ ok: true });
    await waitForMockCall(deps.markChatLoopFinished as ReturnType<typeof vi.fn>, 3);
    expect(reportError).toHaveBeenCalledWith('chat_approval_resume_failed', expect.any(Error));

    const diagHandlers = createDiagnosticsRuntimeHandlers({ getVersion: () => '1.14.0' });
    const exported = (await dispatchHandler(diagHandlers, { type: 'EXPORT_DIAGNOSTIC_LOGS' })) as {
      entries: Array<{ message: string; details?: string }>;
    };
    const messages = exported.entries.map((entry) => entry.message);
    expect(messages).toContain('chat_turn_failed');
    expect(messages).toContain('chat_approval_resume_failed');
    expect(consoleSpy).toHaveBeenCalledTimes(2);
  });

  it('does not call reportError when a chat turn is cancelled by the user', async () => {
    const streamChat = vi.fn(
      (_cfg, _payload, _cb, signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const reportError = vi.fn();
    const deps = createChatDeps({
      reportError,
      localBackend: {
        getConfig: vi.fn(async () => TEST_CONFIG),
        buildSystemInstruction: vi.fn(async () => 'system'),
        streamChat,
      },
    });
    const service = createChatRuntimeService(deps);

    await service.submitPrompt({ text: 'cancel me', refFileIds: [] }, 42);
    await waitForMockCall(streamChat, 1);
    await service.abortActiveTurn();
    await waitForMockCall(deps.markChatLoopFinished as ReturnType<typeof vi.fn>, 1);

    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('entrypoints/background/local-backend-handlers diagnostic logging and approval preservation', () => {
  it('records start and completion for local_ and mcp_ tools and preserves approved flag', async () => {
    stubChromeStorageLocal({ aistudio_pp_local_backend_config: TEST_CONFIG });
    const observedBodies: Array<{ name: string; approved: boolean }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; approved: boolean };
        observedBodies.push({ name: body.name, approved: body.approved });
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              callId: 'c1',
              ok: true,
              name: body.name,
              provider: body.name.startsWith('mcp_') ? 'local-mcp' : 'local-shell',
              summary: 'executed',
              detail: 'done',
              durationMs: 5,
            },
          }),
          { status: 200 },
        );
      }),
    );

    const handlers = createLocalBackendRuntimeHandlers(createLocalBackendHandlerDeps());

    const resUnapproved = (await dispatchHandler(handlers, {
      type: 'LOCAL_BACKEND_EXECUTE_TOOL',
      payload: {
        name: 'local_workspace_write',
        arguments: { path: 'a.txt', content: 'secret' },
        approved: false,
      },
    })) as { ok: boolean };
    expect(resUnapproved.ok).toBe(true);

    const resApproved = (await dispatchHandler(handlers, {
      type: 'LOCAL_BACKEND_EXECUTE_TOOL',
      payload: { name: 'mcp_github_list_issues', arguments: { repo: 'foo' }, approved: true },
    })) as { ok: boolean };
    expect(resApproved.ok).toBe(true);

    expect(observedBodies).toEqual([
      { name: 'local_workspace_write', approved: false },
      { name: 'mcp_github_list_issues', approved: true },
    ]);

    const entries = diagnosticLogBuffer
      .snapshot()
      .filter((e) => e.source === 'local-backend-handlers');
    expect(entries.map((e) => e.message)).toEqual([
      'tool start: local_workspace_write',
      'tool finished: local_workspace_write (ok)',
      'tool start: mcp_github_list_issues',
      'tool finished: mcp_github_list_issues (ok)',
    ]);
    expect(entries[0]?.details).toBe('approved=false');
    expect(entries[2]?.details).toBe('approved=true');
    expect(JSON.stringify(entries)).not.toContain('secret');
  });

  it('records failures for tool execution, MCP operations, context composition, and descriptor refresh callbacks', async () => {
    stubChromeStorageLocal({ aistudio_pp_local_backend_config: TEST_CONFIG });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('<html>502 Bad Gateway</html>', { status: 502 })) // execute tool
      .mockResolvedValueOnce(new Response('<html>500 Add Failed</html>', { status: 500 })) // mcp add
      .mockResolvedValueOnce(new Response('<html>500 Remove Failed</html>', { status: 500 })) // mcp remove
      .mockResolvedValueOnce(new Response('<html>502 Refresh Failed</html>', { status: 502 })); // mcp refresh
    vi.stubGlobal('fetch', fetchMock);

    const deps = createLocalBackendHandlerDeps({
      composeAiStudioContext: vi.fn(async () => {
        throw new Error('context compose boom');
      }),
      refreshToolDescriptors: vi.fn(async () => {
        throw new Error('descriptor refresh boom');
      }),
    });
    const handlers = createLocalBackendRuntimeHandlers(deps);

    expect(
      await dispatchHandler(handlers, {
        type: 'LOCAL_BACKEND_EXECUTE_TOOL',
        payload: { name: 'local_shell_exec', arguments: {}, approved: false },
      }),
    ).toMatchObject({ ok: false });

    expect(
      await dispatchHandler(handlers, {
        type: 'LOCAL_BACKEND_MCP_ADD',
        payload: { name: 'gh', headers: { Authorization: 'Bearer ghp_secret_token' } },
      }),
    ).toMatchObject({ ok: false });

    expect(
      await dispatchHandler(handlers, {
        type: 'LOCAL_BACKEND_MCP_REMOVE',
        payload: { id: 'srv-1' },
      }),
    ).toMatchObject({ ok: false });

    expect(
      await dispatchHandler(handlers, {
        type: 'LOCAL_BACKEND_MCP_REFRESH',
        payload: { id: 'srv-1' },
      }),
    ).toMatchObject({ ok: false });

    expect(
      await dispatchHandler(handlers, {
        type: 'COMPOSE_AISTUDIO_CONTEXT',
      }),
    ).toMatchObject({ ok: false, error: 'context compose boom' });

    await dispatchHandler(handlers, {
      type: 'SAVE_LOCAL_BACKEND_CONFIG',
      payload: { model: 'gemini-helium' },
    });

    const entries = diagnosticLogBuffer
      .snapshot()
      .filter((e) => e.source === 'local-backend-handlers');
    const messages = entries.map((e) => e.message);
    expect(messages).toContain('tool execution failed: local_shell_exec');
    expect(messages).toContain('LOCAL_BACKEND_MCP_ADD failed');
    expect(messages).toContain('LOCAL_BACKEND_MCP_REMOVE failed: srv-1');
    expect(messages).toContain('LOCAL_BACKEND_MCP_REFRESH failed: srv-1');
    expect(messages).toContain('COMPOSE_AISTUDIO_CONTEXT failed');
    expect(messages).toContain('local_backend_refresh_tool_descriptors_failed');
    expect(JSON.stringify(entries)).not.toContain('ghp_secret_token');
    expect(JSON.stringify(entries)).not.toContain(TEST_PAIRING_TOKEN);
  });
});
