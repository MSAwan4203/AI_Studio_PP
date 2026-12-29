import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MCP_PROTOCOL_VERSION,
  McpTransportError,
  callMcpTool,
  computeRetryDelayMs,
  createMcpHttpTransport,
  createMcpRequest,
  createMcpSseTransport,
  createMcpStreamableHttpTransport,
  initializeMcpServer,
  isRetryableHttpStatus,
  parseRetryAfterMs,
  parseSseEvent,
  readJsonRpcResponse,
  sleepWithAbort,
  type McpServerConfig,
} from '../core/mcp';
import type { ToolCall, ToolDescriptor } from '../core/tool/types';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubChrome(): void {
  vi.stubGlobal('chrome', {
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
    },
    runtime: {
      getManifest: () => ({ version: '1.14.0' }),
    },
  });
}

function createServerConfig(
  kind: 'http' | 'streamable_http' | 'sse' = 'streamable_http',
  overrides?: Partial<McpServerConfig>,
): McpServerConfig {
  return {
    version: 1,
    id: 'retry-test',
    displayName: 'Retry Test MCP',
    enabled: true,
    transport: {
      kind,
      url: kind === 'sse' ? 'http://127.0.0.1:48123/sse' : 'http://127.0.0.1:48123/mcp',
    },
    headers: [],
    secrets: [],
    timeouts: {
      connectMs: 2_000,
      requestMs: 2_000,
      discoveryMs: 2_000,
    },
    limits: {
      maxResultBytes: 64_000,
      maxToolCount: 128,
    },
    allowlist: {
      mode: 'all',
      toolNames: [],
    },
    execution: {
      mode: 'auto',
      enabled: true,
    },
    status: 'unknown',
    lastConnectedAt: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function createToolCall(name = 'delete_item'): ToolCall {
  return {
    name,
    invocationName: `mcp_retry_test_${name}`,
    descriptorId: `mcp:retry-test:${name}`,
    provider: {
      kind: 'mcp',
      id: 'retry-test',
      displayName: 'Retry Test MCP',
      transport: 'streamable_http',
    },
    payload: { id: '42' },
    raw: '',
  };
}

function createToolDescriptor(name: string, annotations?: Record<string, string>): ToolDescriptor {
  return {
    id: `mcp:retry-test:${name}`,
    provider: {
      kind: 'mcp',
      id: 'retry-test',
      displayName: 'Retry Test MCP',
      transport: 'streamable_http',
    },
    name,
    invocationName: `mcp_retry_test_${name}`,
    title: name,
    description: `${name} tool`,
    inputSchema: { type: 'object', properties: {} },
    execution: {
      mode: 'auto',
      enabled: true,
      risk: 'medium',
      timeoutMs: 2_000,
      maxResultBytes: 64_000,
    },
    annotations: {
      mcpServerId: 'retry-test',
      mcpToolName: name,
      ...annotations,
    },
  };
}

describe('MCP retry helpers and HTTP status classification', () => {
  it('classifies HTTP 429 and 5xx as retryable and 400/401/403/404/410 as non-retryable', () => {
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(500)).toBe(true);
    expect(isRetryableHttpStatus(502)).toBe(true);
    expect(isRetryableHttpStatus(503)).toBe(true);
    expect(isRetryableHttpStatus(400)).toBe(false);
    expect(isRetryableHttpStatus(401)).toBe(false);
    expect(isRetryableHttpStatus(403)).toBe(false);
    expect(isRetryableHttpStatus(404)).toBe(false);
    expect(isRetryableHttpStatus(410)).toBe(false);
  });

  it('parses Retry-After in delta-seconds and HTTP-date formats', () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(parseRetryAfterMs('0', now)).toBe(0);
    expect(parseRetryAfterMs('2', now)).toBe(2000);
    expect(parseRetryAfterMs('1.5', now)).toBe(1500);
    expect(parseRetryAfterMs('Mon, 01 Jun 2026 12:00:03 GMT', now)).toBe(3000);
    expect(parseRetryAfterMs('Mon, 01 Jun 2026 11:59:55 GMT', now)).toBe(0);
    expect(parseRetryAfterMs('not-a-date', now)).toBeUndefined();
    expect(parseRetryAfterMs('', now)).toBeUndefined();
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
  });

  it('computes bounded jittered backoff capped by maxDelayMs and remaining deadline', () => {
    expect(
      computeRetryDelayMs({
        attempt: 0,
        remainingMs: 5_000,
        baseDelayMs: 200,
        maxDelayMs: 1_000,
        random: () => 0,
      }),
    ).toBe(100);
    expect(
      computeRetryDelayMs({
        attempt: 0,
        remainingMs: 5_000,
        baseDelayMs: 200,
        maxDelayMs: 1_000,
        random: () => 1,
      }),
    ).toBe(200);
    expect(
      computeRetryDelayMs({
        attempt: 4,
        remainingMs: 5_000,
        baseDelayMs: 200,
        maxDelayMs: 1_000,
        random: () => 1,
      }),
    ).toBe(1_000);
    expect(
      computeRetryDelayMs({
        attempt: 0,
        retryAfterMs: 300,
        remainingMs: 1_000,
        maxDelayMs: 5_000,
      }),
    ).toBe(300);
    expect(
      computeRetryDelayMs({
        attempt: 0,
        retryAfterMs: 2_000,
        remainingMs: 500,
        maxDelayMs: 5_000,
      }),
    ).toBeNull();
    expect(computeRetryDelayMs({ attempt: 0, remainingMs: 0 })).toBeNull();
  });

  it('aborts sleepWithAbort immediately when caller AbortSignal fires', async () => {
    const controller = new AbortController();
    const reason = new Error('caller aborted backoff');
    const pending = sleepWithAbort(10_000, controller.signal);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it('marks HTTP 429 retryable and 400/401/403 non-retryable in readJsonRpcResponse', async () => {
    await expect(
      readJsonRpcResponse(
        new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }),
      ),
    ).rejects.toMatchObject({
      code: 'mcp_http_error',
      retryable: true,
      status: 429,
      retryAfterMs: 1000,
    } satisfies Partial<McpTransportError>);

    for (const status of [400, 401, 403]) {
      await expect(readJsonRpcResponse(new Response('denied', { status }))).rejects.toMatchObject({
        code: 'mcp_http_error',
        retryable: false,
        status,
      } satisfies Partial<McpTransportError>);
    }
  });
});

describe('MCP HTTP transport retry and session recovery', () => {
  it('retries HTTP 429 with Retry-After and succeeds on subsequent HTTP 200', async () => {
    vi.useFakeTimers();
    stubChrome();

    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        attempts += 1;
        const body = JSON.parse(String(init?.body));
        if (attempts === 1) {
          return new Response('rate limited', {
            status: 429,
            headers: { 'retry-after': '0.05' },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'recovered' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const transport = createMcpHttpTransport(createServerConfig('http'));
    const promise = transport.request(
      createMcpRequest('tools/call', { name: 'delete_item', arguments: {} }),
    );
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toMatchObject({
      jsonrpc: '2.0',
      result: { content: [{ type: 'text', text: 'recovered' }] },
    });
    expect(attempts).toBe(2);
  });

  it('retries HTTP 429 with HTTP-date Retry-After on notifications', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    stubChrome();

    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response('rate limited', {
            status: 429,
            headers: { 'retry-after': 'Mon, 01 Jun 2026 12:00:01 GMT' },
          });
        }
        return new Response(null, { status: 202 });
      }),
    );

    const transport = createMcpStreamableHttpTransport(createServerConfig());
    const promise = transport.notify!({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    await vi.advanceTimersByTimeAsync(1_050);
    await expect(promise).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it('never retries HTTP 400, 401, or 403 and preserves retryable: false through callMcpTool', async () => {
    stubChrome();
    const server = createServerConfig();

    for (const status of [400, 401, 403]) {
      const fetchMock = vi.fn(async () => new Response('denied', { status }));
      vi.stubGlobal('fetch', fetchMock);
      const transport = createMcpHttpTransport(server);
      const result = await callMcpTool(server, transport, {
        call: createToolCall('get_status'),
        descriptor: createToolDescriptor('get_status', { readOnlyHint: 'true' }),
      });

      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('mcp_http_error');
      expect(result.error?.retryable).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it.each([404, 410])(
    'recovers expired Streamable HTTP session on HTTP %i by re-initializing once and retrying tools/call',
    async (expiredStatus) => {
      stubChrome();
      const observed: Array<{ method: string; sessionId: string | null }> = [];
      let initCount = 0;
      let toolCallCount = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          const headers = new Headers(init?.headers as HeadersInit);
          observed.push({ method: body.method, sessionId: headers.get('Mcp-Session-Id') });

          if (body.method === 'initialize') {
            initCount += 1;
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} } },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'Mcp-Session-Id': `session-${initCount}`,
                },
              },
            );
          }

          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }

          toolCallCount += 1;
          if (toolCallCount === 1) {
            return new Response('session expired', { status: expiredStatus });
          }

          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { content: [{ type: 'text', text: 'ok after reinit' }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }),
      );

      const server = createServerConfig('streamable_http');
      const transport = createMcpStreamableHttpTransport(server);
      await initializeMcpServer(server, transport);

      const result = await callMcpTool(server, transport, {
        call: createToolCall('delete_item'),
        descriptor: createToolDescriptor('delete_item'),
      });

      expect(result.ok).toBe(true);
      expect(result.detail).toContain('ok after reinit');
      expect(observed).toEqual([
        { method: 'initialize', sessionId: null },
        { method: 'notifications/initialized', sessionId: 'session-1' },
        { method: 'tools/call', sessionId: 'session-1' },
        { method: 'initialize', sessionId: null },
        { method: 'notifications/initialized', sessionId: 'session-2' },
        { method: 'tools/call', sessionId: 'session-2' },
      ]);
    },
  );

  it.each([404, 410])(
    'stops recovery after a second consecutive HTTP %i without looping',
    async (expiredStatus) => {
      stubChrome();
      const observed: string[] = [];
      let initCount = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          observed.push(body.method);

          if (body.method === 'initialize') {
            initCount += 1;
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} } },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'Mcp-Session-Id': `session-${initCount}`,
                },
              },
            );
          }

          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }

          return new Response('still expired', { status: expiredStatus });
        }),
      );

      const server = createServerConfig('streamable_http');
      const transport = createMcpStreamableHttpTransport(server);
      await initializeMcpServer(server, transport);

      const result = await callMcpTool(server, transport, {
        call: createToolCall('delete_item'),
        descriptor: createToolDescriptor('delete_item'),
      });

      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('mcp_http_error');
      expect(result.error?.retryable).toBe(false);
      expect(observed).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/call',
        'initialize',
        'notifications/initialized',
        'tools/call',
      ]);
    },
  );

  it('does not retry mutating tools/call on ambiguous HTTP 500 or socket drop errors', async () => {
    stubChrome();
    const server = createServerConfig('http');

    const http500Fetch = vi.fn(async () => new Response('internal error', { status: 500 }));
    vi.stubGlobal('fetch', http500Fetch);
    const http500Result = await callMcpTool(server, createMcpHttpTransport(server), {
      call: createToolCall('delete_item'),
      descriptor: createToolDescriptor('delete_item'),
    });
    expect(http500Result.ok).toBe(false);
    expect(http500Result.error?.code).toBe('mcp_http_error');
    expect(http500Result.error?.retryable).toBe(true);
    expect(http500Fetch).toHaveBeenCalledTimes(1);

    const socketDropFetch = vi.fn(async () => {
      throw new TypeError('socket hang up');
    });
    vi.stubGlobal('fetch', socketDropFetch);
    const socketDropResult = await callMcpTool(server, createMcpHttpTransport(server), {
      call: createToolCall('delete_item'),
      descriptor: createToolDescriptor('delete_item'),
    });
    expect(socketDropResult.ok).toBe(false);
    expect(socketDropResult.error?.code).toBe('mcp_network_error');
    expect(socketDropResult.error?.retryable).toBe(true);
    expect(socketDropFetch).toHaveBeenCalledTimes(1);
  });

  it('retries read-only tools/call on transient HTTP 503 and succeeds', async () => {
    vi.useFakeTimers();
    stubChrome();
    const server = createServerConfig('http');

    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        attempts += 1;
        const body = JSON.parse(String(init?.body));
        if (attempts === 1) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'read ok' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const promise = callMcpTool(server, createMcpHttpTransport(server), {
      call: createToolCall('get_issue'),
      descriptor: createToolDescriptor('get_issue', { readOnlyHint: 'true' }),
    });
    await vi.advanceTimersByTimeAsync(500);
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(result.detail).toContain('read ok');
    expect(attempts).toBe(2);
  });

  it('aborts HTTP retry backoff immediately when caller AbortSignal fires', async () => {
    vi.useFakeTimers();
    stubChrome();
    const server = createServerConfig('http');

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('rate limited', {
            status: 429,
            headers: { 'retry-after': '1' },
          }),
      ),
    );

    const controller = new AbortController();
    const reason = new Error('user cancelled');
    const transport = createMcpHttpTransport(server);
    const pending = transport.request(createMcpRequest('tools/list'), {
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(10);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });
});

describe('MCP SSE parsing, reconnect with Last-Event-ID, and shared deadline', () => {
  it('parses id and retry fields in parseSseEvent while ignoring invalid retry and NUL id', () => {
    expect(
      parseSseEvent(['id: evt-42', 'retry: 250', 'event: message', 'data: {"ok":true}'].join('\n')),
    ).toEqual({
      event: 'message',
      data: '{"ok":true}',
      id: 'evt-42',
      retry: 250,
    });

    expect(
      parseSseEvent([': comment', 'id: bad\0id', 'retry: abc', 'data: hello'].join('\n')),
    ).toEqual({
      event: 'message',
      data: 'hello',
    });

    expect(parseSseEvent('retry: 150\n')).toEqual({
      event: 'message',
      data: '',
      retry: 150,
    });

    expect(parseSseEvent(': keepalive')).toBeNull();
  });

  it('reconnects dropped SSE stream using Last-Event-ID and retry hint without re-POSTing', async () => {
    vi.useFakeTimers();
    stubChrome();

    const encoder = new TextEncoder();
    const getHeaders: Array<string | null> = [];
    let postCount = 0;
    let activeRequestId: string | number | null = null;
    let firstStreamController: ReadableStreamDefaultController<Uint8Array> | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (method === 'GET') {
          const headers = new Headers(init?.headers as HeadersInit);
          const lastEventId = headers.get('Last-Event-ID');
          getHeaders.push(lastEventId);

          if (getHeaders.length === 1) {
            const body = new ReadableStream<Uint8Array>({
              start(controller) {
                firstStreamController = controller;
                controller.enqueue(
                  encoder.encode('event: endpoint\ndata: /messages?session=1\n\n'),
                );
              },
            });
            return new Response(body, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          }

          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  [
                    'id: evt-2',
                    'event: message',
                    `data: ${JSON.stringify({ jsonrpc: '2.0', id: activeRequestId, result: { ok: true } })}`,
                    '',
                    '',
                  ].join('\n'),
                ),
              );
              controller.close();
            },
          });
          return new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }

        postCount += 1;
        const parsed = JSON.parse(String(init?.body));
        activeRequestId = parsed.id;
        firstStreamController?.enqueue(
          encoder.encode(
            [
              'id: evt-1',
              'retry: 40',
              'event: message',
              'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
              '',
              '',
            ].join('\n'),
          ),
        );
        firstStreamController?.close();
        return new Response(null, { status: 202 });
      }),
    );

    const transport = createMcpSseTransport(createServerConfig('sse'));
    const request = createMcpRequest('tools/call', { name: 'delete_item', arguments: {} });
    const promise = transport.request(request, { timeoutMs: 1_000 });

    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toEqual({
      jsonrpc: '2.0',
      id: request.id,
      result: { ok: true },
    });
    expect(postCount).toBe(1);
    expect(getHeaders).toEqual([null, 'evt-1']);
  });

  it('preserves SSE POST origin validation on reconnect', async () => {
    vi.useFakeTimers();
    stubChrome();

    const encoder = new TextEncoder();
    let getCount = 0;
    let firstController: ReadableStreamDefaultController<Uint8Array> | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'GET') {
          getCount += 1;
          if (getCount === 1) {
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  firstController = controller;
                  controller.enqueue(encoder.encode('event: endpoint\ndata: /messages\n\n'));
                },
              }),
              { status: 200, headers: { 'content-type': 'text/event-stream' } },
            );
          }
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  encoder.encode('event: endpoint\ndata: https://evil.example/hijack\n\n'),
                );
                controller.close();
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          );
        }

        firstController?.enqueue(encoder.encode('id: evt-1\nretry: 10\n\n'));
        firstController?.close();
        return new Response(null, { status: 202 });
      }),
    );

    const transport = createMcpSseTransport(createServerConfig('sse'));
    const promise = transport.request(createMcpRequest('tools/list'), { timeoutMs: 1_000 });
    const assertion = expect(promise).rejects.toMatchObject({
      code: 'mcp_sse_endpoint_origin_mismatch',
      retryable: false,
    });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it('enforces one shared request deadline across SSE connect, endpoint, POST, and response read', async () => {
    vi.useFakeTimers();
    stubChrome();

    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'GET') {
          await new Promise((resolve) => setTimeout(resolve, 60));
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(encoder.encode('event: endpoint\ndata: /messages\n\n'));
              }, 60);
            },
          });
          return new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }

        await new Promise((resolve) => setTimeout(resolve, 60));
        return new Response(null, { status: 202 });
      }),
    );

    const transport = createMcpSseTransport(createServerConfig('sse'));
    const promise = transport.request(createMcpRequest('tools/list'), { timeoutMs: 200 });
    const assertion = expect(promise).rejects.toMatchObject({
      code: 'mcp_transport_timeout',
    });

    // Total budget is 200ms (60 connect + 60 endpoint + 60 POST = 180ms used, only 20ms left for response read).
    // Advancing 210ms must trigger timeout under the shared deadline (whereas 4 separate 200ms budgets would wait 380ms).
    await vi.advanceTimersByTimeAsync(210);
    await assertion;
  });

  it('marks SSE connect HTTP 400/401/403 non-retryable and does not retry', async () => {
    stubChrome();
    for (const status of [400, 401, 403]) {
      const fetchMock = vi.fn(async () => new Response('denied', { status }));
      vi.stubGlobal('fetch', fetchMock);
      const transport = createMcpSseTransport(createServerConfig('sse'));
      await expect(transport.request(createMcpRequest('tools/list'))).rejects.toMatchObject({
        code: 'mcp_sse_connect_failed',
        retryable: false,
        status,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});
