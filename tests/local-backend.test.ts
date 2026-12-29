import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  createLogger,
  registerProcessLifecycleHandlers,
  type LogEntry,
} from '../packages/local-backend/src/logger';
import { isMcpToolReadOnly, LocalMcpManager } from '../packages/local-backend/src/mcp-manager';
import { resolveAllowedCorsOrigin } from '../packages/local-backend/src/security';
import {
  startPreviewServer,
  type RunningPreviewServer,
} from '../packages/local-backend/src/preview-server';
import {
  isMainModuleUrl,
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

describe('structured logger, ring buffer, secret redaction, and crash handlers', () => {
  it('writes NDJSON to stdout/stderr, evicts oldest entries beyond ring buffer capacity, and tracks crashes separately', () => {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const logger = createLogger({
      maxEntries: 3,
      maxCrashRecords: 2,
      stdout: (line) => stdoutLines.push(line),
      stderr: (line) => stderrLines.push(line),
    });

    logger.debug('unit', 'msg-1');
    logger.info('unit', 'msg-2', { step: 2 }, 'req-2');
    logger.warn('unit', 'msg-3');
    logger.error('unit', 'msg-4', { status: 500 }, 'req-4');
    logger.fatal('unit', 'crash-1', { crashType: 'uncaughtException' });
    logger.fatal('unit', 'crash-2', { crashType: 'unhandledRejection' });
    logger.fatal('unit', 'crash-3', { crashType: 'uncaughtException' });

    // stdout gets debug/info/warn; stderr gets error/fatal
    expect(stdoutLines).toHaveLength(3);
    expect(stderrLines).toHaveLength(4);
    expect(stdoutLines[1]!.endsWith('\n')).toBe(true);

    const parsedInfo = JSON.parse(stdoutLines[1]!) as LogEntry;
    expect(parsedInfo.level).toBe('info');
    expect(parsedInfo.component).toBe('unit');
    expect(parsedInfo.message).toBe('msg-2');
    expect(parsedInfo.requestId).toBe('req-2');
    expect(parsedInfo.metadata).toEqual({ step: 2 });
    expect(Number.isNaN(Date.parse(parsedInfo.timestamp))).toBe(false);

    // Main ring buffer holds only the newest 3 entries
    const logs = logger.getLogs();
    expect(logs.map((e) => e.message)).toEqual(['crash-1', 'crash-2', 'crash-3']);

    // Separate crash buffer holds only the newest 2 fatal records
    const crashes = logger.getCrashes();
    expect(crashes.map((e) => e.message)).toEqual(['crash-2', 'crash-3']);

    const stats = logger.getStats();
    expect(stats).toEqual({
      bufferedLogs: 3,
      logCapacity: 3,
      recordedCrashes: 2,
      crashCapacity: 2,
    });
  });

  it('scrubs Bearer tokens, X-Preview-Token values, pairing tokens, and SENSITIVE_ENV_KEYS', () => {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const logger = createLogger({
      stdout: (line) => stdoutLines.push(line),
      stderr: (line) => stderrLines.push(line),
    });

    const prevGeminiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'AIzaSyFakeSecretGeminiKeyValue999';
    logger.registerSecret('pair-secret-token-xyz789');
    logger.registerSecret('preview-secret-token-abc123');

    try {
      const circular: Record<string, unknown> = { ok: true };
      circular.self = circular;

      const err = new Error(
        'Upstream failed with Authorization: Bearer super-secret-bearer-token and GEMINI_API_KEY=AIzaSyFakeSecretGeminiKeyValue999',
      );

      logger.error(
        'security-test',
        'Auth failed for Bearer leaked-bearer-123 X-Preview-Token: preview-secret-token-abc123 token=pair-secret-token-xyz789',
        {
          authorization: 'Bearer header-secret-token',
          'x-preview-token': 'preview-secret-token-abc123',
          GEMINI_API_KEY: 'AIzaSyFakeSecretGeminiKeyValue999',
          OPENAI_API_KEY: 'sk-fake-openai-secret',
          AISTUDIO_BACKEND_TOKEN: 'pair-secret-token-xyz789',
          nested: {
            pairingToken: 'pair-secret-token-xyz789',
            rawNote: 'leaked pair-secret-token-xyz789 and AIzaSyFakeSecretGeminiKeyValue999',
          },
          error: err,
          circular,
        },
        'req-redaction-1',
      );

      expect(stderrLines).toHaveLength(1);
      const rawLine = stderrLines[0]!;
      expect(rawLine).not.toContain('super-secret-bearer-token');
      expect(rawLine).not.toContain('leaked-bearer-123');
      expect(rawLine).not.toContain('header-secret-token');
      expect(rawLine).not.toContain('preview-secret-token-abc123');
      expect(rawLine).not.toContain('pair-secret-token-xyz789');
      expect(rawLine).not.toContain('AIzaSyFakeSecretGeminiKeyValue999');
      expect(rawLine).not.toContain('sk-fake-openai-secret');
      expect(rawLine).toContain('[REDACTED]');

      const buffered = logger.getLogs();
      expect(JSON.stringify(buffered)).not.toContain('pair-secret-token-xyz789');
      expect(JSON.stringify(buffered)).not.toContain('AIzaSyFakeSecretGeminiKeyValue999');
    } finally {
      if (prevGeminiKey === undefined) {
        delete process.env.GEMINI_API_KEY;
      } else {
        process.env.GEMINI_API_KEY = prevGeminiKey;
      }
    }
  });

  it('registers SIGINT, SIGTERM, uncaughtException, and unhandledRejection handlers with re-entry guard and forced timeout', async () => {
    const stderrLines: string[] = [];
    const logger = createLogger({
      stdout: () => {},
      stderr: (line) => stderrLines.push(line),
    });

    // Test uncaughtException + re-entrancy guard
    const fakeProcess = new EventEmitter();
    let shutdownCalls = 0;
    const exitCodes: number[] = [];

    const unregister = registerProcessLifecycleHandlers({
      component: 'test-server',
      logger,
      processTarget: fakeProcess,
      shutdownTimeoutMs: 500,
      shutdown: async () => {
        shutdownCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
      },
      exitFn: (code) => exitCodes.push(code),
    });

    expect(fakeProcess.listenerCount('SIGINT')).toBe(1);
    expect(fakeProcess.listenerCount('SIGTERM')).toBe(1);
    expect(fakeProcess.listenerCount('uncaughtException')).toBe(1);
    expect(fakeProcess.listenerCount('unhandledRejection')).toBe(1);

    fakeProcess.emit('uncaughtException', new Error('boom-crash'));
    // Second crash during shutdown must be ignored (no recursive loop)
    fakeProcess.emit('unhandledRejection', new Error('secondary-crash'));

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(shutdownCalls).toBe(1);
    expect(exitCodes).toEqual([1]);
    expect(logger.getCrashes()).toHaveLength(1);
    expect(logger.getCrashes()[0]!.level).toBe('fatal');
    expect(logger.getCrashes()[0]!.message).toBe('Uncaught exception');
    expect(stderrLines.length).toBeGreaterThanOrEqual(1);
    unregister();
    expect(fakeProcess.listenerCount('uncaughtException')).toBe(0);

    // Test forced exit after shutdown timeout
    const hangingProcess = new EventEmitter();
    const forcedExitCodes: number[] = [];
    const unregisterHanging = registerProcessLifecycleHandlers({
      component: 'test-server',
      logger,
      processTarget: hangingProcess,
      shutdownTimeoutMs: 60,
      shutdown: () => new Promise<void>(() => {}), // intentionally never resolves
      exitFn: (code) => forcedExitCodes.push(code),
    });

    hangingProcess.emit('unhandledRejection', new Error('hanging-rejection'));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(forcedExitCodes).toEqual([1]);
    unregisterHanging();
  });
});

describe('local backend & preview server observability, request IDs, error logging, and /api/diagnostics', () => {
  let workspaceDir: string;
  let backend: RunningLocalBackend;
  let preview: RunningPreviewServer;
  let backendUrl: string;
  let previewUrl: string;
  const backendToken = 'diag-backend-token-secret-9876';
  const previewToken = 'diag-preview-token-secret-5432';
  const backendStderr: string[] = [];
  const previewStderr: string[] = [];

  beforeAll(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-diag-test-'));
    const backendLogger = createLogger({
      maxEntries: 100,
      stdout: () => {},
      stderr: (line) => backendStderr.push(line),
    });
    const previewLogger = createLogger({
      maxEntries: 100,
      stdout: () => {},
      stderr: (line) => previewStderr.push(line),
    });

    backend = await startLocalBackendServer(
      {
        host: '127.0.0.1',
        port: 0,
        authToken: backendToken,
        authTokenGenerated: false,
        shellRoot: workspaceDir,
        mcpServersFile: join(workspaceDir, 'mcp-servers-backend.json'),
        allowedExtensionIds: new Set<string>(),
      },
      { logger: backendLogger },
    );
    const backendAddr = backend.server.address() as AddressInfo;
    backendUrl = `http://127.0.0.1:${backendAddr.port}`;

    preview = await startPreviewServer({
      cwd: workspaceDir,
      host: '127.0.0.1',
      port: 0,
      overrideConfig: {
        host: '127.0.0.1',
        authToken: previewToken,
        authTokenGenerated: false,
        shellRoot: workspaceDir,
        mcpServersFile: join(workspaceDir, 'mcp-servers-preview.json'),
        allowedExtensionIds: new Set<string>(),
      },
      logger: previewLogger,
    });
    previewUrl = `http://127.0.0.1:${preview.port}`;
  });

  afterAll(async () => {
    await backend.close();
    await preview.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('propagates or generates X-Request-Id and exposes it via CORS in both servers', async () => {
    // Generated request ID on /api/health
    const healthRes = await fetch(`${backendUrl}/api/health`, {
      headers: { Origin: 'https://aistudio.google.com' },
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('x-request-id')).toBeTruthy();
    expect(healthRes.headers.get('access-control-allow-headers')).toContain('X-Request-Id');
    expect(healthRes.headers.get('access-control-expose-headers')).toContain('X-Request-Id');

    // Propagated request ID on server.ts
    const customId = 'trace-req-backend-001';
    const statusRes = await fetch(`${backendUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${backendToken}`,
        'X-Request-Id': customId,
      },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get('x-request-id')).toBe(customId);

    // Propagated request ID and CORS headers on preview-server.ts
    const previewCustomId = 'trace-req-preview-001';
    const previewHealth = await fetch(`${previewUrl}/api/health`, {
      headers: {
        Origin: 'https://aistudio.google.com',
        'X-Request-Id': previewCustomId,
      },
    });
    expect(previewHealth.status).toBe(200);
    expect(previewHealth.headers.get('x-request-id')).toBe(previewCustomId);
    expect(previewHealth.headers.get('access-control-allow-headers')).toContain('X-Request-Id');
    expect(previewHealth.headers.get('access-control-expose-headers')).toContain('X-Request-Id');
  });

  it('rejects unauthenticated GET /api/diagnostics with HTTP 401 in both server.ts and preview-server.ts', async () => {
    const backendRes = await fetch(`${backendUrl}/api/diagnostics`);
    expect(backendRes.status).toBe(401);

    const previewRes = await fetch(`${previewUrl}/api/diagnostics`);
    expect(previewRes.status).toBe(401);
  });

  it('logs HTTP 500 errors and SSE stream errors with requestId and exposes them via GET /api/diagnostics', async () => {
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      // 1. Trigger HTTP 500 (invalid JSON body) in server.ts
      const errReqId = 'req-http-500-backend';
      const errRes = await fetch(`${backendUrl}/api/tools/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${backendToken}`,
          'Content-Type': 'application/json',
          'X-Request-Id': errReqId,
        },
        body: '{invalid-json',
      });
      expect(errRes.status).toBe(500);
      expect(errRes.headers.get('x-request-id')).toBe(errReqId);

      // 2. Trigger HTTP 500 in preview-server.ts
      const previewErrReqId = 'req-http-500-preview';
      const previewErrRes = await fetch(`${previewUrl}/api/tools/execute`, {
        method: 'POST',
        headers: {
          'X-Preview-Token': preview.previewSessionToken,
          'Content-Type': 'application/json',
          'X-Request-Id': previewErrReqId,
        },
        body: '{invalid-json',
      });
      expect(previewErrRes.status).toBe(500);
      expect(previewErrRes.headers.get('x-request-id')).toBe(previewErrReqId);

      // 3. Trigger SSE stream failure in server.ts with body.requestId propagation
      const sseReqId = 'req-sse-fail-001';
      const sseRes = await fetch(`${backendUrl}/api/chat/stream`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${backendToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requestId: sseReqId,
          messages: [{ role: 'user', content: 'hello' }],
        }),
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('x-request-id')).toBe(sseReqId);
      const sseBody = await sseRes.text();
      expect(sseBody).toContain('event: error');

      // Log a message containing sensitive tokens to ensure /api/diagnostics never leaks them
      backend.logger.info('diag-test', `Bearer ${backendToken} secret check`, {
        authorization: `Bearer ${backendToken}`,
      });

      // 4. Query GET /api/diagnostics on server.ts with level=error and limit
      const diagRes = await fetch(`${backendUrl}/api/diagnostics?level=error&limit=10`, {
        headers: { Authorization: `Bearer ${backendToken}` },
      });
      expect(diagRes.status).toBe(200);
      expect(diagRes.headers.get('cache-control')).toBe('no-store');
      const diagRaw = await diagRes.text();
      expect(diagRaw).not.toContain(backendToken);

      const diag = JSON.parse(diagRaw) as {
        ok: boolean;
        runtime: { uptimeSeconds: number; memoryUsage: Record<string, number> };
        streams: { activeCount: number };
        mcpServers: unknown[];
        logs: { entries: LogEntry[]; capacity: number };
        crashes: { records: LogEntry[] };
      };
      expect(diag.ok).toBe(true);
      expect(typeof diag.runtime.uptimeSeconds).toBe('number');
      expect(typeof diag.runtime.memoryUsage.rss).toBe('number');
      expect(diag.streams.activeCount).toBe(0);
      expect(Array.isArray(diag.mcpServers)).toBe(true);
      expect(diag.logs.entries.every((e) => e.level === 'error' || e.level === 'fatal')).toBe(true);

      const http500Entry = diag.logs.entries.find((e) => e.requestId === errReqId);
      expect(http500Entry).toBeDefined();
      expect(http500Entry!.metadata?.route).toBe('/api/tools/execute');

      const sseEntry = diag.logs.entries.find((e) => e.requestId === sseReqId);
      expect(sseEntry).toBeDefined();
      expect(sseEntry!.metadata?.route).toBe('/api/chat/stream');

      // 5. Query GET /api/diagnostics on preview-server.ts using X-Preview-Token
      const previewDiagRes = await fetch(
        `${previewUrl}/api/diagnostics?requestId=${previewErrReqId}`,
        {
          headers: { 'X-Preview-Token': preview.previewSessionToken },
        },
      );
      expect(previewDiagRes.status).toBe(200);
      expect(previewDiagRes.headers.get('cache-control')).toBe('no-store');
      const previewDiagRaw = await previewDiagRes.text();
      expect(previewDiagRaw).not.toContain(previewToken);
      expect(previewDiagRaw).not.toContain(preview.previewSessionToken);

      const previewDiag = JSON.parse(previewDiagRaw) as {
        ok: boolean;
        logs: { entries: LogEntry[] };
      };
      expect(previewDiag.ok).toBe(true);
      expect(previewDiag.logs.entries).toHaveLength(1);
      expect(previewDiag.logs.entries[0]!.requestId).toBe(previewErrReqId);
      expect(previewDiag.logs.entries[0]!.metadata?.route).toBe('/api/tools/execute');

      // Verify structured JSON was written to stderr for both servers
      expect(backendStderr.length).toBeGreaterThanOrEqual(2);
      expect(previewStderr.length).toBeGreaterThanOrEqual(1);
    } finally {
      if (prevGeminiKey !== undefined) {
        process.env.GEMINI_API_KEY = prevGeminiKey;
      }
    }
  });
});
