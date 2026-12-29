import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { runGeminiInteractionStream } from '../packages/local-backend/src/gemini-service';
import { isMcpToolReadOnly, LocalMcpManager } from '../packages/local-backend/src/mcp-manager';
import { resolveAllowedCorsOrigin } from '../packages/local-backend/src/security';
import {
  isMainModuleUrl,
  startLocalBackendServer,
  type RunningLocalBackend,
} from '../packages/local-backend/src/server';
import { executeLocalShellTool } from '../packages/local-backend/src/shell-service';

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

describe('disconnect handling, AbortSignal propagation, and clean shutdown', () => {
  it('does not spawn a child process when local_shell_exec receives an already-aborted signal', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-shell-abort-'));
    try {
      const markerPath = join(tempDir, 'should-not-exist.txt');
      const controller = new AbortController();
      controller.abort();

      const result = await executeLocalShellTool(
        tempDir,
        'local_shell_exec',
        {
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'ran')`],
        },
        { approved: true, signal: controller.signal },
      );

      expect(result.ok).toBe(false);
      expect(result.summary).toBe('Command cancelled');
      expect(existsSync(markerPath)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('forwards context.signal to ai.interactions.create and closes the async iterator on abort', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-gemini-abort-'));
    const mcpManager = new LocalMcpManager(tempDir);
    const controller = new AbortController();
    const emitted: Array<{ event: string; data: Record<string, unknown> }> = [];
    let observedSignal: AbortSignal | undefined;
    let iteratorReturnCalled = false;

    const mockAiClient = {
      interactions: {
        create: async (_params: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
          observedSignal = options?.signal;
          let yieldedFirst = false;
          return {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  if (!yieldedFirst) {
                    yieldedFirst = true;
                    return {
                      done: false,
                      value: {
                        event_type: 'step.delta',
                        delta: { type: 'text', text: 'partial-' },
                      },
                    };
                  }
                  return new Promise<IteratorResult<Record<string, unknown>>>(() => {
                    // Intentionally pending until aborted
                  });
                },
                async return() {
                  iteratorReturnCalled = true;
                  return { done: true, value: undefined };
                },
              };
            },
          };
        },
      },
    };

    try {
      const runPromise = runGeminiInteractionStream(
        {
          messages: [{ role: 'user', content: 'hello' }],
          enableLocalTools: false,
        },
        {
          shellRoot: tempDir,
          mcpManager,
          emitter: {
            emit(event, data) {
              emitted.push({ event, data });
              if (event === 'text') {
                controller.abort();
              }
            },
          },
          signal: controller.signal,
          aiClient: mockAiClient as unknown as Parameters<
            typeof runGeminiInteractionStream
          >[1]['aiClient'],
        },
      );

      await runPromise;

      expect(observedSignal).toBe(controller.signal);
      expect(iteratorReturnCalled).toBe(true);
      expect(emitted).toEqual([{ event: 'text', data: { text: 'partial-' } }]);
    } finally {
      mcpManager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('aborts in-flight HTTP MCP tool execution immediately when signal aborts', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-http-abort-'));
    const mcpManager = new LocalMcpManager(tempDir);
    let resolveToolCallStarted!: () => void;
    const toolCallStarted = new Promise<void>((resolve) => {
      resolveToolCallStarted = resolve;
    });
    let resolveUpstreamClosed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveUpstreamClosed = resolve;
    });

    const mockMcp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
      };
      const reply = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      };
      if (rpc.method === 'initialize') {
        reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} } });
        return;
      }
      if (rpc.method === 'tools/list') {
        reply({ tools: [{ name: 'get_slow_report', description: 'Slow read' }] });
        return;
      }
      if (rpc.method === 'tools/call') {
        res.on('close', () => {
          if (!res.writableEnded) {
            resolveUpstreamClosed();
          }
        });
        resolveToolCallStarted();
        return;
      }
      reply({});
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const mcpAddr = mockMcp.address() as AddressInfo;

    try {
      await mcpManager.addServer({
        name: 'httpcancel',
        transport: 'http',
        url: `http://127.0.0.1:${mcpAddr.port}/mcp`,
        readOnly: true,
        requireApproval: false,
      });

      const controller = new AbortController();
      const startedAt = Date.now();
      const execPromise = mcpManager.executeTool(
        'mcp_httpcancel_get_slow_report',
        {},
        { approved: true, signal: controller.signal },
      );

      await toolCallStarted;
      controller.abort();

      const result = await execPromise;
      await upstreamClosed;

      expect(result.ok).toBe(false);
      expect(result.summary).toContain('cancelled');
      expect(Date.now() - startedAt).toBeLessThan(3_000);
    } finally {
      mcpManager.shutdownAll();
      mockMcp.closeAllConnections();
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('aborts in-flight stdio MCP tool execution and sends notifications/cancelled', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-stdio-abort-'));
    const mcpManager = new LocalMcpManager(tempDir);
    const startedFile = join(tempDir, 'started.txt');
    const cancelledFile = join(tempDir, 'cancelled.json');

    const stdioScript = `
      const fs = require('node:fs');
      let buf = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        buf += chunk;
        let idx = buf.indexOf('\\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            if (msg.method === 'initialize') {
              process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } }) + '\\n');
            } else if (msg.method === 'tools/list') {
              process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'get_slow_stdio', description: 'Slow stdio read' }] } }) + '\\n');
            } else if (msg.method === 'tools/call') {
              fs.writeFileSync(${JSON.stringify(startedFile)}, String(msg.id));
            } else if (msg.method === 'notifications/cancelled') {
              fs.writeFileSync(${JSON.stringify(cancelledFile)}, JSON.stringify(msg));
            }
          }
          idx = buf.indexOf('\\n');
        }
      });
    `;

    try {
      await mcpManager.addServer({
        name: 'stdiocancel',
        transport: 'stdio',
        command: process.execPath,
        args: ['-e', stdioScript],
        readOnly: true,
        requireApproval: false,
      });

      const controller = new AbortController();
      const startedAt = Date.now();
      const execPromise = mcpManager.executeTool(
        'mcp_stdiocancel_get_slow_stdio',
        {},
        { approved: true, signal: controller.signal },
      );

      // Wait for stdio server to receive tools/call
      const deadline = Date.now() + 3_000;
      while (!existsSync(startedFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(existsSync(startedFile)).toBe(true);
      const expectedRequestId = Number(readFileSync(startedFile, 'utf8'));

      controller.abort();
      const result = await execPromise;
      expect(result.ok).toBe(false);
      expect(result.summary).toContain('cancelled');
      expect(Date.now() - startedAt).toBeLessThan(3_000);

      const cancelDeadline = Date.now() + 3_000;
      while (!existsSync(cancelledFile) && Date.now() < cancelDeadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(existsSync(cancelledFile)).toBe(true);
      const cancelledPayload = JSON.parse(readFileSync(cancelledFile, 'utf8')) as {
        method: string;
        params: { requestId: number };
      };
      expect(cancelledPayload.method).toBe('notifications/cancelled');
      expect(cancelledPayload.params.requestId).toBe(expectedRequestId);
    } finally {
      mcpManager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('aborts /api/tools/execute immediately when the HTTP client disconnects after POST body consumption', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-exec-disconnect-'));
    let resolveToolStarted!: () => void;
    const toolStarted = new Promise<void>((resolve) => {
      resolveToolStarted = resolve;
    });
    let resolveUpstreamAborted!: () => void;
    const upstreamAborted = new Promise<void>((resolve) => {
      resolveUpstreamAborted = resolve;
    });

    const mockMcp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
      };
      const reply = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      };
      if (rpc.method === 'initialize') {
        reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} } });
        return;
      }
      if (rpc.method === 'tools/list') {
        reply({ tools: [{ name: 'get_hanging_tool', description: 'Hangs until aborted' }] });
        return;
      }
      if (rpc.method === 'tools/call') {
        res.on('close', () => {
          if (!res.writableEnded) resolveUpstreamAborted();
        });
        resolveToolStarted();
        return;
      }
      reply({});
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const mcpAddr = mockMcp.address() as AddressInfo;
    const token = 'disconnect-exec-token';
    const running = await startLocalBackendServer({
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      authTokenGenerated: false,
      shellRoot: tempDir,
      mcpServersFile: join(tempDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set<string>(),
    });
    const addr = running.server.address() as AddressInfo;

    try {
      await running.mcpManager.addServer({
        name: 'disconnecttest',
        transport: 'http',
        url: `http://127.0.0.1:${mcpAddr.port}/mcp`,
        readOnly: true,
        requireApproval: false,
      });

      const clientController = new AbortController();
      const fetchPromise = fetch(`http://127.0.0.1:${addr.port}/api/tools/execute`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'mcp_disconnecttest_get_hanging_tool',
          arguments: {},
          approved: true,
        }),
        signal: clientController.signal,
      }).catch(() => undefined);

      await toolStarted;
      clientController.abort();
      await upstreamAborted;
      await fetchPromise;
    } finally {
      await running.close();
      mockMcp.closeAllConnections();
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('aborts /api/chat/stream on client disconnect, isolates activeStreams per server, and preserves newer duplicate requestId controllers', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-stream-disconnect-'));
    const prevApiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-dummy-key-for-disconnect-test';

    let toolCallCount = 0;
    const toolStartedResolvers: Array<() => void> = [];
    const mockMcp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
      };
      const reply = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      };
      if (rpc.method === 'initialize') {
        reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} } });
        return;
      }
      if (rpc.method === 'tools/list') {
        reply({ tools: [{ name: 'get_slow_stream_tool', description: 'Slow stream tool' }] });
        return;
      }
      if (rpc.method === 'tools/call') {
        toolCallCount += 1;
        const resolver = toolStartedResolvers.shift();
        resolver?.();
        return;
      }
      reply({});
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const mcpAddr = mockMcp.address() as AddressInfo;

    const activeStreamsA = new Map<string, AbortController>();
    const activeStreamsB = new Map<string, AbortController>();
    const mcpManagerA = new LocalMcpManager(tempDir);
    const mcpManagerB = new LocalMcpManager(tempDir);

    await mcpManagerA.addServer({
      name: 'streamtest',
      transport: 'http',
      url: `http://127.0.0.1:${mcpAddr.port}/mcp`,
      readOnly: true,
      requireApproval: false,
    });
    await mcpManagerB.addServer({
      name: 'streamtest',
      transport: 'http',
      url: `http://127.0.0.1:${mcpAddr.port}/mcp`,
      readOnly: true,
      requireApproval: false,
    });

    const makeServer = (
      mcpManager: LocalMcpManager,
      activeStreams: Map<string, AbortController>,
    ) => {
      const config = {
        host: '127.0.0.1' as const,
        port: 0,
        authToken: 'tok',
        authTokenGenerated: false,
        shellRoot: tempDir,
        mcpServersFile: join(tempDir, 'mcp.json'),
        allowedExtensionIds: new Set<string>(),
        geminiApiKeyConfigured: true,
      };
      return http.createServer((req, res) => {
        const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        void handleAuthenticatedApiRoute(req, res, pathname, { config, mcpManager, activeStreams });
      });
    };

    const serverA = makeServer(mcpManagerA, activeStreamsA);
    const serverB = makeServer(mcpManagerB, activeStreamsB);
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()));
    const portA = (serverA.address() as AddressInfo).port;
    const portB = (serverB.address() as AddressInfo).port;

    const streamBody = (requestId: string) =>
      JSON.stringify({
        requestId,
        messages: [{ role: 'user', content: 'run slow tool' }],
        approvedCalls: [
          { callId: 'c1', name: 'mcp_streamtest_get_slow_stream_tool', arguments: {} },
        ],
      });

    try {
      // 1. Client disconnect on /api/chat/stream aborts controller after POST body consumption
      const started1 = new Promise<void>((resolve) => {
        toolStartedResolvers.push(resolve);
      });
      const clientAbort1 = new AbortController();
      const req1 = fetch(`http://127.0.0.1:${portA}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: streamBody('disconnect-req-1'),
        signal: clientAbort1.signal,
      }).catch(() => undefined);

      await started1;
      const controller1 = activeStreamsA.get('disconnect-req-1');
      expect(controller1).toBeDefined();
      expect(controller1!.signal.aborted).toBe(false);

      clientAbort1.abort();
      await req1;
      const deadline1 = Date.now() + 2_000;
      while (!controller1!.signal.aborted && Date.now() < deadline1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(controller1!.signal.aborted).toBe(true);
      expect(activeStreamsA.has('disconnect-req-1')).toBe(false);

      // 2. Concurrent server instances do not share activeStreams
      const startedA = new Promise<void>((resolve) => {
        toolStartedResolvers.push(resolve);
      });
      const startedB = new Promise<void>((resolve) => {
        toolStartedResolvers.push(resolve);
      });
      const clientA = new AbortController();
      const clientB = new AbortController();
      const reqA = fetch(`http://127.0.0.1:${portA}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: streamBody('shared-id'),
        signal: clientA.signal,
      }).catch(() => undefined);
      const reqB = fetch(`http://127.0.0.1:${portB}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: streamBody('shared-id'),
        signal: clientB.signal,
      }).catch(() => undefined);

      await Promise.all([startedA, startedB]);
      const ctrlA = activeStreamsA.get('shared-id');
      const ctrlB = activeStreamsB.get('shared-id');
      expect(ctrlA).toBeDefined();
      expect(ctrlB).toBeDefined();
      expect(ctrlA).not.toBe(ctrlB);

      // Abort only on serverB
      await fetch(`http://127.0.0.1:${portB}/api/chat/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'shared-id' }),
      });
      expect(ctrlB!.signal.aborted).toBe(true);
      expect(ctrlA!.signal.aborted).toBe(false);

      // 3. Reusing a requestId on serverA aborts older controller and keeps newer controller registered
      const startedDup = new Promise<void>((resolve) => {
        toolStartedResolvers.push(resolve);
      });
      const clientDup = new AbortController();
      const reqDup = fetch(`http://127.0.0.1:${portA}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: streamBody('shared-id'),
        signal: clientDup.signal,
      }).catch(() => undefined);

      await startedDup;
      const ctrlDup = activeStreamsA.get('shared-id');
      expect(ctrlA!.signal.aborted).toBe(true);
      expect(ctrlDup).toBeDefined();
      expect(ctrlDup).not.toBe(ctrlA);
      expect(ctrlDup!.signal.aborted).toBe(false);

      // Allow older request A's finally block to settle and verify it did not delete ctrlDup
      clientA.abort();
      await reqA;
      await new Promise((r) => setTimeout(r, 50));
      expect(activeStreamsA.get('shared-id')).toBe(ctrlDup);

      clientB.abort();
      clientDup.abort();
      await Promise.all([reqB, reqDup]);
      expect(toolCallCount).toBe(4);
    } finally {
      if (prevApiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevApiKey;
      mcpManagerA.shutdownAll();
      mcpManagerB.shutdownAll();
      serverA.closeAllConnections();
      serverB.closeAllConnections();
      mockMcp.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => serverA.close(() => resolve())),
        new Promise<void>((resolve) => serverB.close(() => resolve())),
        new Promise<void>((resolve) => mockMcp.close(() => resolve())),
      ]);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves running.close() promptly while keep-alive and active SSE connections are open', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-shutdown-test-'));
    const prevApiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-dummy-key-for-shutdown-test';
    const token = 'shutdown-test-token';

    let resolveSseToolStarted!: () => void;
    const sseToolStarted = new Promise<void>((resolve) => {
      resolveSseToolStarted = resolve;
    });

    const mockMcp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
      };
      const reply = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      };
      if (rpc.method === 'initialize') {
        reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} } });
        return;
      }
      if (rpc.method === 'tools/list') {
        reply({ tools: [{ name: 'get_blocking_sse', description: 'Blocks SSE' }] });
        return;
      }
      if (rpc.method === 'tools/call') {
        resolveSseToolStarted();
        return;
      }
      reply({});
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const mcpAddr = mockMcp.address() as AddressInfo;

    const running = await startLocalBackendServer({
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      authTokenGenerated: false,
      shellRoot: tempDir,
      mcpServersFile: join(tempDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set<string>(),
    });
    const addr = running.server.address() as AddressInfo;
    const keepAliveAgent = new http.Agent({ keepAlive: true });

    try {
      await running.mcpManager.addServer({
        name: 'shutdowntest',
        transport: 'http',
        url: `http://127.0.0.1:${mcpAddr.port}/mcp`,
        readOnly: true,
        requireApproval: false,
      });

      // 1. Open an idle HTTP keep-alive socket
      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: addr.port,
            path: '/api/health',
            method: 'GET',
            agent: keepAliveAgent,
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve());
          },
        );
        req.on('error', reject);
        req.end();
      });

      // 2. Open an active SSE stream
      const sseReq = http.request({
        host: '127.0.0.1',
        port: addr.port,
        path: '/api/chat/stream',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      sseReq.on('error', () => undefined);
      sseReq.write(
        JSON.stringify({
          requestId: 'sse-open-during-shutdown',
          messages: [{ role: 'user', content: 'hold open' }],
          approvedCalls: [
            { callId: 'c1', name: 'mcp_shutdowntest_get_blocking_sse', arguments: {} },
          ],
        }),
      );
      sseReq.end();

      await sseToolStarted;

      // 3. Verify running.close() resolves promptly instead of hanging on open sockets
      const closeStart = Date.now();
      await Promise.race([
        running.close(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('running.close() hung')), 3_000),
        ),
      ]);
      expect(Date.now() - closeStart).toBeLessThan(2_000);
      sseReq.destroy();
    } finally {
      if (prevApiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevApiKey;
      keepAliveAgent.destroy();
      mockMcp.closeAllConnections();
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
