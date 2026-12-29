import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildHealthPayload,
  handleAuthenticatedApiRoute,
  MAX_BODY_BYTES,
  readJsonBody,
  sendJson,
} from '../packages/local-backend/src/api-routes';
import {
  isMcpToolReadOnly,
  LocalMcpManager,
  STDIO_STDERR_BUFFER_MAX_BYTES,
} from '../packages/local-backend/src/mcp-manager';
import { resolveAllowedCorsOrigin } from '../packages/local-backend/src/security';
import {
  isMainModuleUrl,
  registerProcessErrorHandlers,
  startLocalBackendServer,
  type RunningLocalBackend,
} from '../packages/local-backend/src/server';

describe('main module detection', () => {
  it('matches a Windows path containing spaces after URL encoding', () => {
    expect(
      isMainModuleUrl(
        'file:///C:/Program%20Files/My%20App/server.ts',
        'C:\\Program Files\\My App\\server.ts',
      ),
    ).toBe(true);
  });

  it('does not treat a different module as the entry point', () => {
    expect(isMainModuleUrl('file:///C:/app/server.ts', 'C:\\app\\other.ts')).toBe(false);
  });
});

describe('resolveAllowedCorsOrigin', () => {
  it('serializes chrome-extension and moz-extension origins from protocol and hostname', () => {
    const emptyAllowlist = new Set<string>();
    expect(resolveAllowedCorsOrigin('chrome-extension://abcdefghijklmnop', emptyAllowlist)).toBe(
      'chrome-extension://abcdefghijklmnop',
    );
    expect(
      resolveAllowedCorsOrigin(
        'moz-extension://12345678-1234-1234-1234-123456789abc',
        emptyAllowlist,
      ),
    ).toBe('moz-extension://12345678-1234-1234-1234-123456789abc');
  });

  it('enforces allowedExtensionIds when configured', () => {
    const allowlist = new Set(['allowedext123', '12345678-1234-1234-1234-123456789abc']);
    expect(resolveAllowedCorsOrigin('chrome-extension://allowedext123', allowlist)).toBe(
      'chrome-extension://allowedext123',
    );
    expect(
      resolveAllowedCorsOrigin('moz-extension://12345678-1234-1234-1234-123456789abc', allowlist),
    ).toBe('moz-extension://12345678-1234-1234-1234-123456789abc');
    expect(resolveAllowedCorsOrigin('chrome-extension://otherext456', allowlist)).toBeNull();
    expect(
      resolveAllowedCorsOrigin('moz-extension://99999999-9999-9999-9999-999999999999', allowlist),
    ).toBeNull();
  });

  it('rejects extension origins with empty hostnames or malformed URL components', () => {
    const emptyAllowlist = new Set<string>();
    const malformedOrigins = [
      'chrome-extension://',
      'moz-extension://',
      'chrome-extension:///path',
      'chrome-extension://abcdefghijklmnop:8080',
      'moz-extension://12345678-1234-1234-1234-123456789abc:8443',
      'chrome-extension://user@abcdefghijklmnop',
      'chrome-extension://user:pass@abcdefghijklmnop',
      'chrome-extension://abcdefghijklmnop/',
      'chrome-extension://abcdefghijklmnop/sidepanel.html',
      'moz-extension://12345678-1234-1234-1234-123456789abc/index.html',
      'chrome-extension://abcdefghijklmnop?foo=bar',
      'chrome-extension://abcdefghijklmnop?',
      'chrome-extension://abcdefghijklmnop#section',
      'chrome-extension://abcdefghijklmnop#',
    ];
    for (const origin of malformedOrigins) {
      expect(resolveAllowedCorsOrigin(origin, emptyAllowlist), origin).toBeNull();
    }
  });

  it('preserves existing origin rules for AI Studio, localhost, missing, and untrusted origins', () => {
    const emptyAllowlist = new Set<string>();
    expect(resolveAllowedCorsOrigin('https://aistudio.google.com', emptyAllowlist)).toBe(
      'https://aistudio.google.com',
    );
    expect(resolveAllowedCorsOrigin('http://127.0.0.1:4173', emptyAllowlist)).toBe(
      'http://127.0.0.1:4173',
    );
    expect(resolveAllowedCorsOrigin('http://localhost:3000', emptyAllowlist)).toBe(
      'http://localhost:3000',
    );
    expect(resolveAllowedCorsOrigin(undefined, emptyAllowlist)).toBeNull();
    expect(resolveAllowedCorsOrigin('https://evil.example.com', emptyAllowlist)).toBeNull();
  });
});

describe('AI Studio++ Local Node Backend', () => {
  let workspaceDir: string;
  let running: RunningLocalBackend;
  let baseUrl: string;
  const token = 'test-pairing-token-12345';

  beforeAll(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-backend-test-'));
    writeFileSync(join(workspaceDir, 'hello.txt'), 'Hello from AI Studio++ workspace\n', 'utf8');
    running = await startLocalBackendServer({
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      authTokenGenerated: false,
      shellRoot: workspaceDir,
      mcpServersFile: join(workspaceDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set<string>(),
    });
    const addr = running.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await running.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('reports health without exposing API key status when unauthenticated', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.authorized).toBe(false);
    expect(data.geminiApiKeyConfigured).toBeUndefined();
  });

  it('rejects untrusted CORS origins with HTTP 403', async () => {
    const res = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(res.status).toBe(403);
  });

  it('allows https://aistudio.google.com CORS origin and rejects unauthorized /api/status', async () => {
    const res = await fetch(`${baseUrl}/api/status`, {
      headers: { Origin: 'https://aistudio.google.com' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://aistudio.google.com');
  });

  it('echoes canonical chrome-extension and moz-extension CORS origins instead of null', async () => {
    const chromeOrigin = 'chrome-extension://abcdefghijklmnop';
    const chromeRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: chromeOrigin },
    });
    expect(chromeRes.status).toBe(200);
    expect(chromeRes.headers.get('access-control-allow-origin')).toBe(chromeOrigin);

    const mozOrigin = 'moz-extension://12345678-1234-1234-1234-123456789abc';
    const mozRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: mozOrigin },
    });
    expect(mozRes.status).toBe(200);
    expect(mozRes.headers.get('access-control-allow-origin')).toBe(mozOrigin);
  });

  it('rejects malformed extension CORS origins with HTTP 403', async () => {
    for (const origin of [
      'chrome-extension://',
      'chrome-extension://abcdefghijklmnop:8080',
      'chrome-extension://abcdefghijklmnop/path',
    ]) {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: origin },
      });
      expect(res.status, origin).toBe(403);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('enforces allowedExtensionIds on HTTP requests to the local backend', async () => {
    const allowlistedServer = await startLocalBackendServer({
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      authTokenGenerated: false,
      shellRoot: workspaceDir,
      mcpServersFile: join(workspaceDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set(['allowedext123']),
    });
    try {
      const addr = allowlistedServer.server.address() as AddressInfo;
      const allowlistedUrl = `http://127.0.0.1:${addr.port}`;

      const allowedRes = await fetch(`${allowlistedUrl}/api/health`, {
        headers: { Origin: 'chrome-extension://allowedext123' },
      });
      expect(allowedRes.status).toBe(200);
      expect(allowedRes.headers.get('access-control-allow-origin')).toBe(
        'chrome-extension://allowedext123',
      );

      const blockedRes = await fetch(`${allowlistedUrl}/api/health`, {
        headers: { Origin: 'chrome-extension://blockedext456' },
      });
      expect(blockedRes.status).toBe(403);
      expect(blockedRes.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await allowlistedServer.close();
    }
  });

  it('returns status and local workspace tools when paired with Bearer token', async () => {
    const res = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.defaultModel).toBe('gemini-helium');
    expect(data.toolCount).toBeGreaterThanOrEqual(4);
  });

  it('executes read-only local_workspace_list and local_workspace_read inside shellRoot', async () => {
    const listRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_workspace_list',
        arguments: { path: '.' },
        approved: false,
      }),
    });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as {
      ok: boolean;
      result: { ok: boolean; detail: string };
    };
    expect(listData.ok).toBe(true);
    expect(listData.result.ok).toBe(true);
    expect(listData.result.detail).toContain('hello.txt');

    const readRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_workspace_read',
        arguments: { path: 'hello.txt' },
        approved: false,
      }),
    });
    const readData = (await readRes.json()) as {
      ok: boolean;
      result: { ok: boolean; detail: string };
    };
    expect(readData.result.ok).toBe(true);
    expect(readData.result.detail).toContain('Hello from AI Studio++ workspace');
  });

  it('blocks path traversal outside shellRoot', async () => {
    const res = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_workspace_read',
        arguments: { path: '../../etc/passwd' },
        approved: true,
      }),
    });
    const data = (await res.json()) as { ok: boolean; result: { ok: boolean; detail: string } };
    expect(data.result.ok).toBe(false);
    expect(data.result.detail.toLowerCase()).toContain('escapes');
  });

  it('requires explicit approval for local_workspace_write and local_shell_exec', async () => {
    const writeRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_workspace_write',
        arguments: { path: 'note.txt', content: 'test' },
        approved: false,
      }),
    });
    const writeData = (await writeRes.json()) as {
      ok: boolean;
      result: { ok: boolean; detail: string };
    };
    expect(writeData.result.ok).toBe(false);
    expect(writeData.result.detail.toLowerCase()).toContain('approval');

    const execRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_shell_exec',
        arguments: { command: 'node', args: ['-v'] },
        approved: false,
      }),
    });
    const execData = (await execRes.json()) as {
      ok: boolean;
      result: { ok: boolean; detail: string };
    };
    expect(execData.result.ok).toBe(false);
    expect(execData.result.detail.toLowerCase()).toContain('approval');
  });

  it('runs local_shell_exec with shell:false when explicitly approved', async () => {
    const execRes = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'local_shell_exec',
        arguments: { command: process.execPath, args: ['-e', 'console.log("ok-local-exec")'] },
        approved: true,
      }),
    });
    const execData = (await execRes.json()) as {
      ok: boolean;
      result: { ok: boolean; detail: string };
    };
    expect(execData.result.ok).toBe(true);
    expect(execData.result.detail).toContain('ok-local-exec');
  });

  it('classifies MCP tools fail-closed for Strict Read-Only Mode', () => {
    expect(isMcpToolReadOnly({ name: 'list_issues' })).toBe(true);
    expect(isMcpToolReadOnly({ name: 'github_get_pull_request' })).toBe(true);
    expect(isMcpToolReadOnly({ name: 'searchDocs' })).toBe(true);
    expect(isMcpToolReadOnly({ name: 'create_issue' })).toBe(false);
    expect(isMcpToolReadOnly({ name: 'merge_pull_request' })).toBe(false);
    expect(isMcpToolReadOnly({ name: 'delete_worker' })).toBe(false);
    expect(isMcpToolReadOnly({ name: 'get_and_update_issue' })).toBe(false);
    expect(isMcpToolReadOnly({ name: 'opaque_custom_action' })).toBe(false);
    expect(
      isMcpToolReadOnly({
        name: 'custom_lookup',
        annotations: { readOnlyHint: true, destructiveHint: false },
      }),
    ).toBe(true);
    expect(
      isMcpToolReadOnly({
        name: 'list_items',
        annotations: { destructiveHint: true },
      }),
    ).toBe(false);
  });

  it('exposes GitHub, Sentry, Cloudflare, and Custom read-only MCP presets', async () => {
    const res = await fetch(`${baseUrl}/api/mcp/presets`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      presets: Array<{ id: string; readOnly: boolean }>;
    };
    expect(data.ok).toBe(true);
    const ids = data.presets.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'github-readonly',
        'sentry-readonly',
        'cloudflare-readonly',
        'custom-readonly',
      ]),
    );
    expect(data.presets.every((p) => p.readOnly === true)).toBe(true);
  });

  it('enforces Strict Read-Only Mode on HTTP MCP servers, redacts headers, and persists config', async () => {
    let observedAuth = '';
    const mockMcp = http.createServer(async (req, res) => {
      observedAuth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };

      const reply = (result: unknown) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
      };

      if (rpc.method === 'initialize') {
        reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} } });
        return;
      }
      if (rpc.method === 'tools/list') {
        reply({
          tools: [
            { name: 'list_issues', description: 'List repository issues' },
            { name: 'create_issue', description: 'Create a new issue' },
            { name: 'delete_branch', description: 'Delete a git branch' },
          ],
        });
        return;
      }
      if (rpc.method === 'tools/call') {
        reply({
          content: [{ type: 'text', text: `ran:${rpc.params?.name ?? ''}` }],
        });
        return;
      }
      reply({});
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const mcpAddr = mockMcp.address() as AddressInfo;
    const mcpUrl = `http://127.0.0.1:${mcpAddr.port}/mcp`;

    try {
      const addRes = await fetch(`${baseUrl}/api/mcp/servers`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'github',
          transport: 'http',
          url: mcpUrl,
          headers: { Authorization: 'Bearer ghp_super_secret_readonly_token' },
          readOnly: true,
        }),
      });
      expect(addRes.status).toBe(201);
      const addData = (await addRes.json()) as {
        ok: boolean;
        server: {
          id: string;
          connected: boolean;
          readOnly: boolean;
          toolCount: number;
          filteredWriteToolCount: number;
          hasHeaders: boolean;
          headers?: unknown;
        };
      };
      expect(addData.ok).toBe(true);
      expect(addData.server.connected).toBe(true);
      expect(addData.server.readOnly).toBe(true);
      expect(addData.server.toolCount).toBe(1);
      expect(addData.server.filteredWriteToolCount).toBe(2);
      expect(addData.server.hasHeaders).toBe(true);
      expect(addData.server.headers).toBeUndefined();
      expect(observedAuth).toBe('Bearer ghp_super_secret_readonly_token');

      // Persisted to mcpServersFile
      const persistedPath = join(workspaceDir, 'mcp-servers.json');
      expect(existsSync(persistedPath)).toBe(true);
      const persistedRaw = readFileSync(persistedPath, 'utf8');
      expect(persistedRaw).toContain('"readOnly": true');

      // Only the read-only tool is exposed and does not require approval
      const toolsRes = await fetch(`${baseUrl}/api/tools`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const toolsData = (await toolsRes.json()) as {
        ok: boolean;
        tools: Array<{ name: string; requiresApproval: boolean; risk: string }>;
      };
      const githubTools = toolsData.tools.filter((t) => t.name.startsWith('mcp_github_'));
      expect(githubTools.map((t) => t.name)).toEqual(['mcp_github_list_issues']);
      expect(githubTools[0]!.requiresApproval).toBe(false);
      expect(githubTools[0]!.risk).toBe('read');

      // Read-only tool runs automatically without approval
      const execReadRes = await fetch(`${baseUrl}/api/tools/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'mcp_github_list_issues',
          arguments: {},
          approved: false,
        }),
      });
      const execReadData = (await execReadRes.json()) as {
        ok: boolean;
        result: { ok: boolean; detail: string };
      };
      expect(execReadData.result.ok).toBe(true);
      expect(execReadData.result.detail).toContain('ran:list_issues');

      // Mutating tool cannot be invoked even if approved: true
      const execWriteRes = await fetch(`${baseUrl}/api/tools/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'mcp_github_create_issue',
          arguments: { title: 'nope' },
          approved: true,
        }),
      });
      const execWriteData = (await execWriteRes.json()) as { ok: boolean; result: { ok: boolean } };
      expect(execWriteData.result.ok).toBe(false);

      // Workspace snapshot for Google Drive sync MUST strip auth headers & env secrets
      const snapRes = await fetch(`${baseUrl}/api/sync/workspace-snapshot`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(snapRes.status).toBe(200);
      const snapData = (await snapRes.json()) as {
        ok: boolean;
        snapshot: {
          schemaVersion: number;
          mcpServers: Array<{ name: string; readOnly: boolean; headers?: unknown; env?: unknown }>;
        };
      };
      expect(snapData.ok).toBe(true);
      expect(snapData.snapshot.schemaVersion).toBe(1);
      const syncedGithub = snapData.snapshot.mcpServers.find((s) => s.name === 'github');
      expect(syncedGithub).toBeDefined();
      expect(syncedGithub!.readOnly).toBe(true);
      expect(syncedGithub!.headers).toBeUndefined();
      expect(syncedGithub!.env).toBeUndefined();
      expect(JSON.stringify(snapData.snapshot)).not.toContain('ghp_super_secret_readonly_token');

      // Cleanup server
      const delRes = await fetch(
        `${baseUrl}/api/mcp/servers/${encodeURIComponent(addData.server.id)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      expect(delRes.status).toBe(200);

      // Restore from snapshot re-registers safe Read-Only MCP config
      const restoreRes = await fetch(`${baseUrl}/api/sync/workspace-restore`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mcpServers: snapData.snapshot.mcpServers }),
      });
      expect(restoreRes.status).toBe(200);
      const restoreData = (await restoreRes.json()) as { ok: boolean; restoredCount: number };
      expect(restoreData.ok).toBe(true);
      expect(restoreData.restoredCount).toBe(1);

      // Final cleanup
      const delAfterRestore = await fetch(
        `${baseUrl}/api/mcp/servers/${encodeURIComponent(addData.server.id)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      expect(delAfterRestore.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
    }
  });
});

describe('shared local backend api-routes helpers and router', () => {
  function createMockResponse() {
    let statusCode = 0;
    let headers: Record<string, string | number> = {};
    let body = '';
    const res = {
      writeHead(code: number, hdrs: Record<string, string | number>) {
        statusCode = code;
        headers = hdrs;
        return this;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
        return this;
      },
    } as unknown as ServerResponse;

    return {
      res,
      getResult: () => ({
        statusCode,
        headers,
        body,
        json: body ? (JSON.parse(body) as Record<string, unknown>) : null,
      }),
    };
  }

  function createMockRequest(
    method: string,
    bodyChunks: Array<string | Buffer> = [],
  ): IncomingMessage {
    const stream = Readable.from(bodyChunks) as unknown as IncomingMessage;
    stream.method = method;
    return stream;
  }

  it('sendJson sets default JSON headers and merges optional extra headers such as Cache-Control', () => {
    const defaultMock = createMockResponse();
    sendJson(defaultMock.res, 200, { ok: true, value: 42 });
    const defaultResult = defaultMock.getResult();
    expect(defaultResult.statusCode).toBe(200);
    expect(defaultResult.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(defaultResult.headers['Content-Length']).toBe(Buffer.byteLength(defaultResult.body));
    expect(defaultResult.headers['Cache-Control']).toBeUndefined();
    expect(defaultResult.json).toEqual({ ok: true, value: 42 });

    const previewMock = createMockResponse();
    sendJson(previewMock.res, 201, { ok: true }, { 'Cache-Control': 'no-store' });
    const previewResult = previewMock.getResult();
    expect(previewResult.statusCode).toBe(201);
    expect(previewResult.headers['Cache-Control']).toBe('no-store');
    expect(previewResult.json).toEqual({ ok: true });
  });

  it('readJsonBody parses JSON objects, handles empty bodies, rejects non-objects, and enforces the 2MB limit', async () => {
    expect(await readJsonBody(createMockRequest('POST', ['{"hello":"world"}']))).toEqual({
      hello: 'world',
    });
    expect(await readJsonBody(createMockRequest('POST', ['   ']))).toEqual({});

    await expect(readJsonBody(createMockRequest('POST', ['[1, 2, 3]']))).rejects.toThrow(
      'Request body must be a JSON object.',
    );

    const oversized = Buffer.alloc(MAX_BODY_BYTES + 1, 'a');
    await expect(readJsonBody(createMockRequest('POST', [oversized]))).rejects.toThrow(
      'Request payload exceeds maximum allowed size (2MB).',
    );
  });

  it('buildHealthPayload hides geminiApiKeyConfigured when unauthorized and includes it when authorized', () => {
    const unauth = buildHealthPayload(false);
    expect(unauth.ok).toBe(true);
    expect(unauth.service).toBe('aistudio-plus-local-backend');
    expect(unauth.version).toBe('1.0.0');
    expect(unauth.authorized).toBe(false);
    expect(unauth.geminiApiKeyConfigured).toBeUndefined();

    const auth = buildHealthPayload(true);
    expect(auth.authorized).toBe(true);
    expect(typeof auth.geminiApiKeyConfigured).toBe('boolean');
  });

  it('handleAuthenticatedApiRoute dispatches shared routes with custom headers, aborts tracked streams, and returns false for unknown paths', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-api-routes-test-'));
    const mcpManager = new LocalMcpManager(tempDir);
    const activeStreams = new Map<string, AbortController>();
    const config = {
      host: '127.0.0.1' as const,
      port: 4321,
      authToken: 'token',
      authTokenGenerated: false,
      shellRoot: tempDir,
      mcpServersFile: join(tempDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set<string>(),
      geminiApiKeyConfigured: false,
    };

    try {
      // GET /api/status forwards jsonHeaders
      const statusMock = createMockResponse();
      const statusHandled = await handleAuthenticatedApiRoute(
        createMockRequest('GET'),
        statusMock.res,
        '/api/status',
        { config, mcpManager, activeStreams, jsonHeaders: { 'Cache-Control': 'no-store' } },
      );
      expect(statusHandled).toBe(true);
      const statusResult = statusMock.getResult();
      expect(statusResult.statusCode).toBe(200);
      expect(statusResult.headers['Cache-Control']).toBe('no-store');
      expect(statusResult.json?.ok).toBe(true);
      expect(statusResult.json?.defaultModel).toBe('gemini-helium');

      // POST /api/chat/abort aborts and removes controller from caller-owned activeStreams
      const controller = new AbortController();
      activeStreams.set('req-abort-test', controller);
      const abortMock = createMockResponse();
      const abortHandled = await handleAuthenticatedApiRoute(
        createMockRequest('POST', [JSON.stringify({ requestId: 'req-abort-test' })]),
        abortMock.res,
        '/api/chat/abort',
        { config, mcpManager, activeStreams },
      );
      expect(abortHandled).toBe(true);
      expect(controller.signal.aborted).toBe(true);
      expect(activeStreams.has('req-abort-test')).toBe(false);
      expect(abortMock.getResult().headers['Cache-Control']).toBeUndefined();

      // Unknown route returns false without writing a response
      const unknownMock = createMockResponse();
      const unknownHandled = await handleAuthenticatedApiRoute(
        createMockRequest('GET'),
        unknownMock.res,
        '/api/nonexistent',
        { config, mcpManager, activeStreams },
      );
      expect(unknownHandled).toBe(false);
      expect(unknownMock.getResult().statusCode).toBe(0);
    } finally {
      mcpManager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('LocalMcpManager stdio lifecycle hardening', () => {
  it('handles missing stdio MCP command (ENOENT) without crashing and records lastError', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-enoent-'));
    const manager = new LocalMcpManager(tempDir);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const status = await manager.addServer({
        id: 'missing-bin',
        name: 'missing-bin',
        transport: 'stdio',
        command: join(tempDir, 'definitely-does-not-exist-binary'),
        args: [],
        enabled: true,
        readOnly: true,
      });
      expect(status.connected).toBe(false);
      expect(status.lastError).toBeTruthy();
      expect(status.lastError).toMatch(/ENOENT|spawn/i);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      manager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('drains noisy stderr into a bounded buffer and includes exit code, signal, and stderr tail on unexpected exit', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-stderr-'));
    const scriptPath = join(tempDir, 'noisy-mcp.mjs');
    writeFileSync(
      scriptPath,
      [
        'import readline from "node:readline";',
        'const rl = readline.createInterface({ input: process.stdin });',
        'const chunk = "E".repeat(1024) + "\\n";',
        'for (let i = 0; i < 16; i++) process.stderr.write(`noise-${i}:${chunk}`);',
        'process.stderr.write("FINAL_STDERR_MARKER_42\\n");',
        'process.stdout.write("non-json-line-1\\n");',
        'process.stdout.write("non-json-line-2\\n");',
        'rl.on("line", (line) => {',
        '  const msg = JSON.parse(line);',
        '  if (msg.method === "initialize") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: {} } }) + "\\n");',
        '  } else if (msg.method === "tools/list") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "list_items", description: "List items" }] } }) + "\\n");',
        '  } else if (msg.method === "tools/call") {',
        '    process.stderr.write("CRASH_REASON_BEFORE_EXIT\\n");',
        '    setTimeout(() => process.exit(7), 20);',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const manager = new LocalMcpManager(tempDir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const status = await manager.addServer({
        id: 'noisy-server',
        name: 'noisy',
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        enabled: true,
        readOnly: true,
        requireApproval: false,
      });
      expect(status.connected).toBe(true);
      // Throttled warning should log the first non-JSON line and suppress the immediate second one.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('non-json-line-1');

      const execResult = await manager.executeTool('mcp_noisy_list_items', {}, { approved: true });
      expect(execResult.ok).toBe(false);
      expect(execResult.detail).toContain('code=7');
      expect(execResult.detail).toContain('signal=none');
      expect(execResult.detail).toContain('CRASH_REASON_BEFORE_EXIT');
      // Verify stderr tail is bounded to STDIO_STDERR_BUFFER_MAX_BYTES (+ framing prefix).
      expect(Buffer.byteLength(execResult.detail, 'utf8')).toBeLessThanOrEqual(
        STDIO_STDERR_BUFFER_MAX_BYTES + 512,
      );

      const afterStatus = manager.getServerStatus('noisy-server');
      expect(afterStatus?.connected).toBe(false);
      expect(afterStatus?.lastError).toContain('code=7');
      expect(afterStatus?.lastError).toContain('signal=none');
      expect(afterStatus?.lastError).toContain('CRASH_REASON_BEFORE_EXIT');
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      manager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('handles stdin EPIPE without crashing when child closes stdin or dies before write', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-epipe-'));
    const scriptPath = join(tempDir, 'epipe-mcp.mjs');
    writeFileSync(
      scriptPath,
      [
        'import readline from "node:readline";',
        'const rl = readline.createInterface({ input: process.stdin });',
        'rl.on("line", (line) => {',
        '  const msg = JSON.parse(line);',
        '  if (msg.method === "initialize") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: {} } }) + "\\n");',
        '  } else if (msg.method === "tools/list") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "list_epipe", description: "Trigger EPIPE" }] } }) + "\\n");',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const manager = new LocalMcpManager(tempDir);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const status = await manager.addServer({
        id: 'epipe-server',
        name: 'epipe',
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        enabled: true,
        readOnly: true,
        requireApproval: false,
      });
      expect(status.connected).toBe(true);

      // Force stdin error (EPIPE) directly on the live stdio session to verify no uncaught crash.
      const internalEntry = (
        manager as unknown as {
          servers: Map<
            string,
            { stdio?: { process: { stdin: EventEmitter & { destroy: () => void } } } }
          >;
        }
      ).servers.get('epipe-server');
      expect(internalEntry?.stdio).toBeDefined();
      const epipeError = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      internalEntry!.stdio!.process.stdin.emit('error', epipeError);

      const afterStatus = manager.getServerStatus('epipe-server');
      expect(afterStatus?.connected).toBe(false);
      expect(afterStatus?.lastError).toContain('EPIPE');
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      manager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Local backend fatal process error handlers', () => {
  it('logs structured diagnostics, runs graceful shutdown, and exits non-zero on uncaughtException and unhandledRejection', async () => {
    for (const eventName of ['uncaughtException', 'unhandledRejection'] as const) {
      const fakeProcess = new EventEmitter();
      const logs: Array<{ message: string; payload?: Record<string, unknown> }> = [];
      let closeCalls = 0;
      const exitCodes: number[] = [];

      const unregister = registerProcessErrorHandlers({
        targetProcess: fakeProcess as unknown as NodeJS.Process,
        log: (message, payload) => logs.push({ message, payload }),
        close: async () => {
          closeCalls += 1;
        },
        exit: (code) => {
          exitCodes.push(code);
        },
        shutdownTimeoutMs: 500,
      });

      const simulatedError = Object.assign(new Error(`boom-${eventName}`), { code: 'ERR_TEST' });
      fakeProcess.emit(eventName, simulatedError);

      await vi.waitFor(() => expect(exitCodes).toEqual([1]));
      expect(closeCalls).toBe(1);
      expect(logs).toHaveLength(1);
      expect(logs[0]?.message).toContain(eventName);
      expect(logs[0]?.payload).toMatchObject({
        event: eventName,
        message: `boom-${eventName}`,
        code: 'ERR_TEST',
      });

      unregister();
    }
  });
});
