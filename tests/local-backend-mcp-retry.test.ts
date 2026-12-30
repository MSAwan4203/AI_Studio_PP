import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalMcpManager,
  MCP_MAX_RESPONSE_BYTES,
  MCP_REQUEST_TIMEOUT_MS,
} from '../packages/local-backend/src/mcp-manager';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-retry-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('LocalMcpManager HTTP retry, session recovery, timeout, and byte limits', () => {
  it('retries HTTP 429 with Retry-After and succeeds on subsequent HTTP 200', async () => {
    vi.useFakeTimers();
    let callCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'Mcp-Session-Id': 'local-session-1',
              },
            },
          );
        }
        if (body.method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        if (body.method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  {
                    name: 'get_status',
                    description: 'Read status',
                    inputSchema: { type: 'object', properties: {} },
                    annotations: { readOnlyHint: true },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }

        callCount += 1;
        if (callCount === 1) {
          return new Response('rate limited', {
            status: 429,
            headers: { 'retry-after': '0.05' },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'local 429 recovered' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const manager = new LocalMcpManager(createTempDir());
    await manager.addServer({
      id: 'srv',
      name: 'srv',
      transport: 'http',
      enabled: true,
      readOnly: true,
      requireApproval: false,
      url: 'http://127.0.0.1:48123/mcp',
    });

    const execPromise = manager.executeTool('mcp_srv_get_status', {}, { approved: true });
    await vi.advanceTimersByTimeAsync(100);
    const result = await execPromise;

    expect(result.ok).toBe(true);
    expect(result.detail).toContain('local 429 recovered');
    expect(callCount).toBe(2);
    manager.shutdownAll();
  });

  it('never retries HTTP 400, 401, or 403', async () => {
    for (const status of [400, 401, 403]) {
      let toolCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          if (body.method === 'initialize') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }
          if (body.method === 'tools/list') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  tools: [
                    {
                      name: 'get_status',
                      description: 'Read status',
                      inputSchema: { type: 'object', properties: {} },
                      annotations: { readOnlyHint: true },
                    },
                  ],
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          toolCalls += 1;
          return new Response('denied', { status });
        }),
      );

      const manager = new LocalMcpManager(createTempDir());
      await manager.addServer({
        id: 'srv',
        name: 'srv',
        transport: 'http',
        enabled: true,
        readOnly: true,
        requireApproval: false,
        url: 'http://127.0.0.1:48123/mcp',
      });

      const result = await manager.executeTool('mcp_srv_get_status', {}, { approved: true });
      expect(result.ok).toBe(false);
      expect(result.detail).toContain(String(status));
      expect(toolCalls).toBe(1);
      manager.shutdownAll();
    }
  });

  it.each([404, 410])(
    'clears stale session on HTTP %i, re-initializes once, and succeeds on retried tools/call',
    async (expiredStatus) => {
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
                result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'Mcp-Session-Id': `local-sess-${initCount}`,
                },
              },
            );
          }
          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }
          if (body.method === 'tools/list') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  tools: [
                    {
                      name: 'delete_item',
                      description: 'Delete item',
                      inputSchema: { type: 'object', properties: {} },
                    },
                  ],
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          toolCallCount += 1;
          if (toolCallCount === 1) {
            return new Response('expired', { status: expiredStatus });
          }
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { content: [{ type: 'text', text: 'reinitialized ok' }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }),
      );

      const manager = new LocalMcpManager(createTempDir());
      await manager.addServer({
        id: 'srv',
        name: 'srv',
        transport: 'http',
        enabled: true,
        readOnly: false,
        requireApproval: false,
        url: 'http://127.0.0.1:48123/mcp',
      });

      const result = await manager.executeTool('mcp_srv_delete_item', {}, { approved: true });
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('reinitialized ok');
      expect(observed).toEqual([
        { method: 'initialize', sessionId: null },
        { method: 'notifications/initialized', sessionId: 'local-sess-1' },
        { method: 'tools/list', sessionId: 'local-sess-1' },
        { method: 'tools/call', sessionId: 'local-sess-1' },
        { method: 'initialize', sessionId: null },
        { method: 'notifications/initialized', sessionId: 'local-sess-2' },
        { method: 'tools/call', sessionId: 'local-sess-2' },
      ]);
      manager.shutdownAll();
    },
  );

  it.each([404, 410])(
    'stops recovery after a second consecutive HTTP %i without looping',
    async (expiredStatus) => {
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
                result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'Mcp-Session-Id': `local-sess-${initCount}`,
                },
              },
            );
          }
          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }
          if (body.method === 'tools/list') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  tools: [
                    {
                      name: 'get_status',
                      description: 'Read status',
                      inputSchema: { type: 'object', properties: {} },
                      annotations: { readOnlyHint: true },
                    },
                  ],
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response('still expired', { status: expiredStatus });
        }),
      );

      const manager = new LocalMcpManager(createTempDir());
      await manager.addServer({
        id: 'srv',
        name: 'srv',
        transport: 'http',
        enabled: true,
        readOnly: true,
        requireApproval: false,
        url: 'http://127.0.0.1:48123/mcp',
      });

      const result = await manager.executeTool('mcp_srv_get_status', {}, { approved: true });
      expect(result.ok).toBe(false);
      expect(result.detail).toContain(String(expiredStatus));
      expect(observed).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call',
        'initialize',
        'notifications/initialized',
        'tools/call',
      ]);
      manager.shutdownAll();
    },
  );

  it('aborts LocalMcpManager.rpcNotify when server hangs past MCP_REQUEST_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    let notifySignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (body.method === 'notifications/initialized') {
          notifySignal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            notifySignal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const manager = new LocalMcpManager(createTempDir());
    await manager.addServer({
      id: 'hanging',
      name: 'hanging',
      transport: 'http',
      enabled: false,
      readOnly: true,
      requireApproval: false,
      url: 'http://127.0.0.1:48123/mcp',
    });

    const refreshPromise = manager.refreshServer('hanging');
    const rejection = expect(refreshPromise).rejects.toMatchObject({
      code: 'mcp_transport_timeout',
    });

    await vi.advanceTimersByTimeAsync(MCP_REQUEST_TIMEOUT_MS + 50);
    await rejection;
    expect(notifySignal?.aborted).toBe(true);
    manager.shutdownAll();
  });

  it('enforces response byte limit in LocalMcpManager.rpcRequest', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (body.method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        const hugeText = 'x'.repeat(MCP_MAX_RESPONSE_BYTES + 1024);
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [], hugeText } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const manager = new LocalMcpManager(createTempDir());
    await manager.addServer({
      id: 'oversize',
      name: 'oversize',
      transport: 'http',
      enabled: false,
      readOnly: true,
      requireApproval: false,
      url: 'http://127.0.0.1:48123/mcp',
    });

    await expect(manager.refreshServer('oversize')).rejects.toMatchObject({
      code: 'mcp_response_too_large',
      retryable: false,
    });
    manager.shutdownAll();
  });

  it('does not retry mutating tools/call on ambiguous HTTP 500 or socket drop errors', async () => {
    const setupServer = async (toolCallResponder: () => Promise<Response>) => {
      let toolCallAttempts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          if (body.method === 'initialize') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (body.method === 'notifications/initialized') {
            return new Response(null, { status: 202 });
          }
          if (body.method === 'tools/list') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  tools: [
                    {
                      name: 'delete_item',
                      description: 'Delete an item',
                      inputSchema: { type: 'object', properties: {} },
                    },
                  ],
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          toolCallAttempts += 1;
          return toolCallResponder();
        }),
      );

      const manager = new LocalMcpManager(createTempDir());
      await manager.addServer({
        id: 'srv',
        name: 'srv',
        transport: 'http',
        enabled: true,
        readOnly: false,
        requireApproval: false,
        url: 'http://127.0.0.1:48123/mcp',
      });
      const result = await manager.executeTool('mcp_srv_delete_item', {}, { approved: true });
      manager.shutdownAll();
      return { result, toolCallAttempts };
    };

    const http500 = await setupServer(async () => new Response('server error', { status: 500 }));
    expect(http500.result.ok).toBe(false);
    expect(http500.toolCallAttempts).toBe(1);

    const socketDrop = await setupServer(async () => {
      throw new TypeError('socket hang up');
    });
    expect(socketDrop.result.ok).toBe(false);
    expect(socketDrop.toolCallAttempts).toBe(1);
  });

  it('parses multi-line SSE JSON-RPC responses and skips server notifications via shared parser', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (body.method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        if (body.method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  {
                    name: 'get_status',
                    description: 'Read status',
                    inputSchema: { type: 'object', properties: {} },
                    annotations: { readOnlyHint: true },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }

        const ssePayload = [
          'event: message',
          'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
          '',
          'event: message',
          'data: {',
          `data:   "jsonrpc": "2.0",`,
          `data:   "id": ${JSON.stringify(body.id)},`,
          'data:   "result": { "content": [{ "type": "text", "text": "multiline sse ok" }] }',
          'data: }',
          '',
          '',
        ].join('\n');

        return new Response(ssePayload, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );

    const manager = new LocalMcpManager(createTempDir());
    await manager.addServer({
      id: 'sse-srv',
      name: 'sse-srv',
      transport: 'http',
      enabled: true,
      readOnly: true,
      requireApproval: false,
      url: 'http://127.0.0.1:48123/mcp',
    });

    const result = await manager.executeTool('mcp_sse_srv_get_status', {}, { approved: true });
    expect(result.ok).toBe(true);
    expect(result.detail).toContain('multiline sse ok');
    manager.shutdownAll();
  });
});
