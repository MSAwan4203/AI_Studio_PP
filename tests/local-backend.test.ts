import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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
import { isMcpToolReadOnly, LocalMcpManager } from '../packages/local-backend/src/mcp-manager';
import { resolveAllowedCorsOrigin } from '../packages/local-backend/src/security';
import {
  isMainModuleUrl,
  startLocalBackendServer,
  type RunningLocalBackend,
} from '../packages/local-backend/src/server';
import { renderDashboardHtml } from '../packages/local-backend/src/preview-server';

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

describe('Workspace Console Google Drive client', () => {
  interface ConsoleDomWindow {
    fetch: typeof fetch;
    document: Document;
    eval: (code: string) => unknown;
    close: () => void;
  }
  interface ConsoleDomInstance {
    window: ConsoleDomWindow;
  }
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
    JSDOM: new (
      html: string,
      options: {
        url: string;
        runScripts: 'dangerously';
        beforeParse: (window: ConsoleDomWindow) => void;
      },
    ) => ConsoleDomInstance;
  };

  function jsonRes(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function mountConsoleDom(mockFetch: typeof fetch): Promise<ConsoleDomInstance> {
    const html = renderDashboardHtml('preview-test-token');
    const dom = new JSDOM(html, {
      url: 'http://127.0.0.1:3000/',
      runScripts: 'dangerously',
      beforeParse(window: ConsoleDomWindow) {
        window.fetch = mockFetch;
      },
    });
    // Allow initial loadAll() promises to settle.
    await new Promise((resolve) => setTimeout(resolve, 10));
    dom.window.eval(`
      cachedDriveAccessToken = 'test-drive-token';
      gdriveUser = { displayName: 'Test User', email: 'test@example.com' };
      updateGdriveUiState();
    `);
    return dom;
  }

  function handleLocalApiFallback(url: string): Response | null {
    if (url.endsWith('/api/status')) {
      return jsonRes({
        ok: true,
        defaultModel: 'gemini-helium',
        toolCount: 0,
        mcpCount: 0,
        geminiApiKeyConfigured: false,
      });
    }
    if (url.endsWith('/api/tools')) return jsonRes({ ok: true, tools: [] });
    if (url.endsWith('/api/mcp/servers')) return jsonRes({ ok: true, servers: [] });
    if (url.endsWith('/api/mcp/presets')) return jsonRes({ ok: true, presets: [] });
    if (url.endsWith('/api/manifest')) return jsonRes({ ok: true, manifest: null });
    if (url.endsWith('/api/sync/workspace-snapshot')) {
      return jsonRes({ ok: true, snapshot: { version: 1, mcpServers: [] } });
    }
    return null;
  }

  it('paginates Drive listing, sorts deterministically across pages, and stops on repeated nextPageToken', async () => {
    const driveListUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      const local = handleLocalApiFallback(url);
      if (local) return local;
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        driveListUrls.push(url);
        const pageToken = new URL(url).searchParams.get('pageToken');
        if (!pageToken) {
          return jsonRes({
            nextPageToken: 'page-2',
            files: [
              {
                id: 'old-file',
                name: 'aistudio-pp-workspace-sync.json',
                createdTime: '2026-07-13T09:00:00.000Z',
                modifiedTime: '2026-07-13T09:00:00.000Z',
                size: '100',
              },
              {
                id: 'tie-b',
                name: 'aistudio-pp-workspace-sync.json',
                createdTime: '2026-07-13T10:00:00.000Z',
                modifiedTime: '2026-07-13T11:00:00.000Z',
                size: '200',
              },
            ],
          });
        }
        return jsonRes({
          nextPageToken: 'page-2',
          files: [
            {
              id: 'unrelated',
              name: 'something-else.json',
              createdTime: '2026-07-14T00:00:00.000Z',
              modifiedTime: '2026-07-14T00:00:00.000Z',
              size: '999',
            },
            {
              id: 'tie-a',
              name: 'aistudio-pp-workspace-sync.json',
              createdTime: '2026-07-13T10:00:00.000Z',
              modifiedTime: '2026-07-13T11:00:00.000Z',
              size: '250',
            },
          ],
        });
      }
      return new Response('unexpected', { status: 500 });
    });

    const dom = await mountConsoleDom(mockFetch);
    try {
      await dom.window.eval('refreshGdriveBackupMeta()');
      expect(driveListUrls).toHaveLength(2);
      const firstParams = new URL(driveListUrls[0]).searchParams;
      expect(firstParams.get('fields')).toBe(
        'nextPageToken,files(id,name,createdTime,modifiedTime,size)',
      );
      expect(firstParams.get('orderBy')).toBe('modifiedTime desc,createdTime desc');
      expect(firstParams.get('pageSize')).toBe('100');
      expect(new URL(driveListUrls[1]).searchParams.get('pageToken')).toBe('page-2');

      const state = dom.window.eval(
        '({ canonicalId: gdriveRemoteFile && gdriveRemoteFile.id, dupIds: gdriveDuplicateFiles.map((f) => f.id) })',
      ) as {
        canonicalId: string | null;
        dupIds: string[];
      };
      expect(state.canonicalId).toBe('tie-a');
      expect(state.dupIds).toEqual(['tie-b', 'old-file']);
    } finally {
      dom.window.close();
    }
  });

  it('uploadWorkspaceSnapshotToDrive patches the canonical file and best-effort deletes stale duplicates', async () => {
    const actions: string[] = [];
    let listPhase = 0;
    const mockFetch = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const local = handleLocalApiFallback(url);
        if (local) return local;
        if (
          url.startsWith('https://www.googleapis.com/drive/v3/files?') &&
          init?.method === 'GET'
        ) {
          listPhase += 1;
          if (listPhase === 1) {
            return jsonRes({
              files: [
                {
                  id: 'dup-404',
                  name: 'aistudio-pp-workspace-sync.json',
                  createdTime: '2026-07-13T08:00:00.000Z',
                  modifiedTime: '2026-07-13T08:00:00.000Z',
                  size: '50',
                },
                {
                  id: 'canonical-backup',
                  name: 'aistudio-pp-workspace-sync.json',
                  createdTime: '2026-07-13T10:00:00.000Z',
                  modifiedTime: '2026-07-13T10:00:00.000Z',
                  size: '150',
                },
                {
                  id: 'dup-500',
                  name: 'aistudio-pp-workspace-sync.json',
                  createdTime: '2026-07-13T09:00:00.000Z',
                  modifiedTime: '2026-07-13T09:00:00.000Z',
                  size: '75',
                },
              ],
            });
          }
          return jsonRes({
            files: [
              {
                id: 'canonical-backup',
                name: 'aistudio-pp-workspace-sync.json',
                createdTime: '2026-07-13T10:00:00.000Z',
                modifiedTime: '2026-07-13T12:00:00.000Z',
                size: '160',
              },
            ],
          });
        }
        if (
          url.includes('/upload/drive/v3/files/canonical-backup?uploadType=media') &&
          init?.method === 'PATCH'
        ) {
          actions.push('PATCH:canonical-backup');
          return jsonRes({ id: 'canonical-backup' });
        }
        if (url.endsWith('/drive/v3/files/dup-500') && init?.method === 'DELETE') {
          actions.push('DELETE:dup-500');
          return new Response('transient failure', { status: 500 });
        }
        if (url.endsWith('/drive/v3/files/dup-404') && init?.method === 'DELETE') {
          actions.push('DELETE:dup-404');
          return new Response('not found', { status: 404 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );

    const dom = await mountConsoleDom(mockFetch);
    try {
      await dom.window.eval('uploadWorkspaceSnapshotToDrive(false)');
      expect(actions).toEqual(['PATCH:canonical-backup', 'DELETE:dup-500', 'DELETE:dup-404']);
      const state = dom.window.eval(
        '({ canonicalId: gdriveRemoteFile && gdriveRemoteFile.id, dupCount: gdriveDuplicateFiles.length })',
      ) as {
        canonicalId: string | null;
        dupCount: number;
      };
      expect(state.canonicalId).toBe('canonical-backup');
      expect(state.dupCount).toBe(0);
    } finally {
      dom.window.close();
    }
  });

  it('delete button removes both the canonical backup and every duplicate copy across pages', async () => {
    const deletedIds: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const local = handleLocalApiFallback(url);
        if (local) return local;
        if (
          url.startsWith('https://www.googleapis.com/drive/v3/files?') &&
          init?.method === 'GET'
        ) {
          const pageToken = new URL(url).searchParams.get('pageToken');
          if (!pageToken) {
            return jsonRes({
              nextPageToken: 'p2',
              files: [
                {
                  id: 'canonical-backup',
                  name: 'aistudio-pp-workspace-sync.json',
                  createdTime: '2026-07-13T10:00:00.000Z',
                  modifiedTime: '2026-07-13T10:00:00.000Z',
                  size: '150',
                },
              ],
            });
          }
          return jsonRes({
            files: [
              {
                id: 'dup-backup-1',
                name: 'aistudio-pp-workspace-sync.json',
                createdTime: '2026-07-13T09:00:00.000Z',
                modifiedTime: '2026-07-13T09:00:00.000Z',
                size: '100',
              },
              {
                id: 'dup-backup-2',
                name: 'aistudio-pp-workspace-sync.json',
                createdTime: '2026-07-13T08:00:00.000Z',
                modifiedTime: '2026-07-13T08:00:00.000Z',
                size: '90',
              },
            ],
          });
        }
        if (
          url.startsWith('https://www.googleapis.com/drive/v3/files/') &&
          init?.method === 'DELETE'
        ) {
          const id = decodeURIComponent(url.split('/').pop() ?? '');
          deletedIds.push(id);
          return new Response(null, { status: id === 'dup-backup-2' ? 404 : 204 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );

    const dom = await mountConsoleDom(mockFetch);
    try {
      await dom.window.eval('refreshGdriveBackupMeta()');
      const deleteBtn = dom.window.document.getElementById(
        'gdrive-delete-btn',
      ) as HTMLButtonElement;
      const confirmOkBtn = dom.window.document.getElementById(
        'confirm-modal-ok',
      ) as HTMLButtonElement;
      deleteBtn.click();
      confirmOkBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(deletedIds).toEqual(['canonical-backup', 'dup-backup-1', 'dup-backup-2']);
      const state = dom.window.eval(
        '({ remote: gdriveRemoteFile, dups: gdriveDuplicateFiles.length })',
      ) as {
        remote: unknown;
        dups: number;
      };
      expect(state.remote).toBeNull();
      expect(state.dups).toBe(0);
    } finally {
      dom.window.close();
    }
  });
});
