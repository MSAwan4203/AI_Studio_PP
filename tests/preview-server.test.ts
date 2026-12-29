import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  isLoopbackHost,
  startPreviewServer,
  type RunningPreviewServer,
} from '../packages/local-backend/src/preview-server';

describe('isLoopbackHost', () => {
  it('recognizes IPv4, localhost, and IPv6 loopback hosts', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost(' 127.0.0.1 ')).toBe(true);
  });

  it('rejects wildcard and non-loopback hosts', () => {
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('::')).toBe(false);
    expect(isLoopbackHost('192.168.1.10')).toBe(false);
    expect(isLoopbackHost('example.com')).toBe(false);
    expect(isLoopbackHost('')).toBe(false);
  });
});

describe('AI Studio++ Preview Server (Workspace Console)', () => {
  const activeServers: RunningPreviewServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (activeServers.length > 0) {
      const srv = activeServers.pop()!;
      await srv.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createWorkspaceDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'aistudio-pp-preview-test-'));
    tempDirs.push(dir);
    return dir;
  }

  it('defaults to 127.0.0.1 binding, prints pairing token on startup, embeds PREVIEW_TOKEN on loopback, and reports host accurately', async () => {
    const workspaceDir = createWorkspaceDir();
    const token = 'preview-loopback-token-abc123';
    const prevHost = process.env.HOST;
    const prevPort = process.env.PORT;
    delete process.env.HOST;
    delete process.env.PORT;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const running = await startPreviewServer({
        cwd: workspaceDir,
        port: 0,
        overrideConfig: {
          authToken: token,
          authTokenGenerated: false,
          shellRoot: workspaceDir,
          mcpServersFile: join(workspaceDir, 'mcp-servers.json'),
          allowedExtensionIds: new Set<string>(),
        },
      });
      activeServers.push(running);

      const addr = running.server.address() as AddressInfo;
      expect(running.host).toBe('127.0.0.1');
      expect(addr.address).toBe('127.0.0.1');
      expect(running.port).toBe(addr.port);
      expect(running.previewSessionToken).toBeTruthy();

      const loggedText = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(loggedText).toContain(`http://127.0.0.1:${addr.port}`);
      expect(loggedText).toContain(`Pairing token:  ${token}`);
      expect(loggedText).toContain(workspaceDir);
      expect(warnSpy).not.toHaveBeenCalled();

      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Unauthenticated /health and /api/health hide API key status
      for (const healthPath of ['/health', '/api/health']) {
        const healthRes = await fetch(`${baseUrl}${healthPath}`);
        expect(healthRes.status).toBe(200);
        const healthData = (await healthRes.json()) as Record<string, unknown>;
        expect(healthData.ok).toBe(true);
        expect(healthData.authorized).toBe(false);
        expect(healthData.geminiApiKeyConfigured).toBeUndefined();
      }

      // Loopback GET / embeds PREVIEW_TOKEN and active server URL in setup guide
      const htmlRes = await fetch(`${baseUrl}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('cache-control')).toBe('no-store');
      const html = await htmlRes.text();
      expect(html).toContain(
        `const PREVIEW_TOKEN = ${JSON.stringify(running.previewSessionToken)};`,
      );
      expect(html).toContain(`http://127.0.0.1:${addr.port}`);

      // Same-origin X-Preview-Token authorizes GET /api/status on loopback
      const statusRes = await fetch(`${baseUrl}/api/status`, {
        headers: {
          'X-Preview-Token': running.previewSessionToken!,
        },
      });
      expect(statusRes.status).toBe(200);
      const statusData = (await statusRes.json()) as Record<string, unknown>;
      expect(statusData.ok).toBe(true);
      expect(statusData.host).toBe('127.0.0.1');
      expect(statusData.port).toBe(addr.port);
      expect(statusData.defaultModel).toBe('gemini-helium');

      // Preview-specific routes require auth and succeed with Bearer token
      const unauthManifest = await fetch(`${baseUrl}/api/manifest`);
      expect(unauthManifest.status).toBe(401);

      const manifestRes = await fetch(`${baseUrl}/api/manifest`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(manifestRes.status).toBe(200);
      const manifestData = (await manifestRes.json()) as Record<string, unknown>;
      expect(manifestData.ok).toBe(true);
      expect(manifestData.manifest).toBeNull();

      const gdriveRes = await fetch(`${baseUrl}/api/gdrive/config`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(gdriveRes.status).toBe(200);
      const gdriveData = (await gdriveRes.json()) as Record<string, unknown>;
      expect(gdriveData.ok).toBe(true);
      expect(gdriveData.configured).toBe(false);
      expect(gdriveData.scope).toBe('https://www.googleapis.com/auth/drive.appdata');
    } finally {
      if (prevHost !== undefined) process.env.HOST = prevHost;
      else delete process.env.HOST;
      if (prevPort !== undefined) process.env.PORT = prevPort;
      else delete process.env.PORT;
    }
  });

  it('omits PREVIEW_TOKEN, warns on startup, rejects X-Preview-Token, and reports host 0.0.0.0 on non-loopback HOST', async () => {
    const workspaceDir = createWorkspaceDir();
    const token = 'preview-nonloopback-token-xyz789';
    const prevHost = process.env.HOST;
    process.env.HOST = '0.0.0.0';

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const running = await startPreviewServer({
        cwd: workspaceDir,
        port: 0,
        overrideConfig: {
          authToken: token,
          authTokenGenerated: false,
          shellRoot: workspaceDir,
          mcpServersFile: join(workspaceDir, 'mcp-servers.json'),
          allowedExtensionIds: new Set<string>(),
        },
      });
      activeServers.push(running);

      expect(running.host).toBe('0.0.0.0');
      expect(running.previewSessionToken).toBeNull();

      const loggedText = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(loggedText).toContain(`http://0.0.0.0:${running.port}`);
      expect(loggedText).toContain(`Pairing token:  ${token}`);

      const warnedText = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnedText).toContain('0.0.0.0');
      expect(warnedText).toContain('PREVIEW_TOKEN');

      const baseUrl = `http://127.0.0.1:${running.port}`;

      // GET / HTML must not embed a preview token
      const htmlRes = await fetch(`${baseUrl}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('const PREVIEW_TOKEN = null;');
      expect(html).not.toContain(token);

      // X-Preview-Token must be rejected on non-loopback binding
      const rejectedRes = await fetch(`${baseUrl}/api/status`, {
        headers: { 'X-Preview-Token': 'anything' },
      });
      expect(rejectedRes.status).toBe(401);

      // Authorization: Bearer succeeds and reports actual bound host "0.0.0.0"
      const statusRes = await fetch(`${baseUrl}/api/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(statusRes.status).toBe(200);
      const statusData = (await statusRes.json()) as Record<string, unknown>;
      expect(statusData.ok).toBe(true);
      expect(statusData.host).toBe('0.0.0.0');
      expect(statusData.port).toBe(running.port);
    } finally {
      if (prevHost !== undefined) process.env.HOST = prevHost;
      else delete process.env.HOST;
    }
  });
});
