import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { isMcpToolReadOnly } from '../packages/local-backend/src/mcp-manager';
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
    expect(
      isMainModuleUrl(
        'file:///C:/app/server.ts',
        'C:\\app\\other.ts',
      ),
    ).toBe(false);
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
    const data = await res.json() as Record<string, unknown>;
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

  it('returns status and local workspace tools when paired with Bearer token', async () => {
    const res = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = await res.json() as Record<string, unknown>;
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
    const listData = await listRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    const readData = await readRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    const data = await res.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    const writeData = await writeRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    const execData = await execRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    const execData = await execRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
    expect(isMcpToolReadOnly({
      name: 'custom_lookup',
      annotations: { readOnlyHint: true, destructiveHint: false },
    })).toBe(true);
    expect(isMcpToolReadOnly({
      name: 'list_items',
      annotations: { destructiveHint: true },
    })).toBe(false);
  });

  it('exposes GitHub, Sentry, Cloudflare, and Custom read-only MCP presets', async () => {
    const res = await fetch(`${baseUrl}/api/mcp/presets`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const data = await res.json() as { ok: boolean; presets: Array<{ id: string; readOnly: boolean }> };
    expect(data.ok).toBe(true);
    const ids = data.presets.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([
      'github-readonly',
      'sentry-readonly',
      'cloudflare-readonly',
      'custom-readonly',
    ]));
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
      const addData = await addRes.json() as {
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
      const toolsData = await toolsRes.json() as {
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
      const execReadData = await execReadRes.json() as { ok: boolean; result: { ok: boolean; detail: string } };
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
      const execWriteData = await execWriteRes.json() as { ok: boolean; result: { ok: boolean } };
      expect(execWriteData.result.ok).toBe(false);

      // Workspace snapshot for Google Drive sync MUST strip auth headers & env secrets
      const snapRes = await fetch(`${baseUrl}/api/sync/workspace-snapshot`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(snapRes.status).toBe(200);
      const snapData = await snapRes.json() as {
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
      const delRes = await fetch(`${baseUrl}/api/mcp/servers/${encodeURIComponent(addData.server.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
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
      const restoreData = await restoreRes.json() as { ok: boolean; restoredCount: number };
      expect(restoreData.ok).toBe(true);
      expect(restoreData.restoredCount).toBe(1);

      // Final cleanup
      const delAfterRestore = await fetch(`${baseUrl}/api/mcp/servers/${encodeURIComponent(addData.server.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(delAfterRestore.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
    }
  });
});

