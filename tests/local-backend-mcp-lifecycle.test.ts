// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalMcpManager } from '../packages/local-backend/src/mcp-manager';

function writeMockServerScript(dir: string, filename: string, code: string): string {
  const scriptPath = join(dir, filename);
  writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code !== 'ESRCH';
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return predicate();
}

describe('LocalMcpManager stdio and HTTP session lifecycle hardening', () => {
  let workspaceDir: string;
  let managers: LocalMcpManager[] = [];

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-mcp-lifecycle-'));
    managers = [];
  });

  afterEach(() => {
    for (const manager of managers) {
      manager.shutdownAll();
    }
    managers = [];
    rmSync(workspaceDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function createManager(
    options?: ConstructorParameters<typeof LocalMcpManager>[1],
  ): LocalMcpManager {
    const manager = new LocalMcpManager(workspaceDir, options);
    managers.push(manager);
    return manager;
  }

  it('drains >128 KiB of stderr continuously without deadlocking and captures recent stderr on crash', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'chatty-stderr-server.mjs',
      `
import readline from 'node:readline';

// Write 128 KiB of stderr noise on startup (exceeds the 64 KiB OS pipe buffer).
process.stderr.write('S'.repeat(128 * 1024) + '\\n');

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stderr.write('I'.repeat(32 * 1024) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stderr.write('L'.repeat(32 * 1024) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          { name: 'get_ping', description: 'Return pong' },
          { name: 'get_crash', description: 'Crash with stderr marker' },
        ],
      },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    if (req.params?.name === 'get_crash') {
      process.stderr.write('FATAL_DIAGNOSTIC_MARKER_42\\n');
      process.exit(7);
    }
    process.stderr.write('C'.repeat(32 * 1024) + '\\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: 'pong-after-chatty-stderr' }] },
    }) + '\\n');
  }
});
`,
    );

    const manager = createManager();
    const status = await manager.addServer({
      id: 'chatty-stdio',
      name: 'chatty',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      readOnly: true,
      requireApproval: false,
    });

    expect(status.connected).toBe(true);
    expect(status.toolCount).toBe(2);
    expect(status.lastError).toBeNull();

    const pingResult = await manager.executeTool('mcp_chatty_get_ping', {}, { approved: true });
    expect(pingResult.ok).toBe(true);
    expect(pingResult.detail).toContain('pong-after-chatty-stderr');

    // Trigger a crash and verify recent stderr tail is surfaced in error detail and lastError.
    const crashResult = await manager.executeTool('mcp_chatty_get_crash', {}, { approved: true });
    expect(crashResult.ok).toBe(false);
    expect(crashResult.detail).toContain('FATAL_DIAGNOSTIC_MARKER_42');

    const afterCrash = manager.getServerStatus('chatty-stdio');
    expect(afterCrash?.connected).toBe(false);
    expect(afterCrash?.lastError).toContain('FATAL_DIAGNOSTIC_MARKER_42');
    expect((afterCrash?.lastError ?? '').length).toBeLessThan(20 * 1024);
  });

  it('captures ENOENT errors cleanly when configuring a nonexistent stdio binary without crashing Node.js', async () => {
    const manager = createManager();
    const status = await manager.addServer({
      id: 'missing-bin',
      name: 'missing',
      transport: 'stdio',
      command: join(workspaceDir, 'definitely-nonexistent-mcp-binary-xyz'),
      args: [],
      enabled: false,
    });
    expect(status.connected).toBe(false);

    await expect(manager.refreshServer('missing-bin')).rejects.toThrow(/ENOENT/i);

    const afterFailure = manager.getServerStatus('missing-bin');
    expect(afterFailure?.connected).toBe(false);
    expect(afterFailure?.lastError).toMatch(/ENOENT/i);
  });

  it('spawns a fresh stdio process when the previous child exited cleanly between calls', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'exit-after-call-server.mjs',
      `
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { tools: [{ name: 'get_pid', description: 'Return current pid and exit cleanly' }] },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: String(process.pid) }] },
    }) + '\\n', () => {
      process.exit(0);
    });
  }
});
`,
    );

    const manager = createManager();
    const status = await manager.addServer({
      id: 'ephemeral-stdio',
      name: 'ephemeral',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      readOnly: true,
      requireApproval: false,
    });
    expect(status.connected).toBe(true);

    const firstCall = await manager.executeTool('mcp_ephemeral_get_pid', {}, { approved: true });
    expect(firstCall.ok).toBe(true);
    const firstPid = Number(firstCall.detail.trim());
    expect(Number.isInteger(firstPid) && firstPid > 0).toBe(true);

    // Wait for first process to exit cleanly.
    const exited = await waitForCondition(() => !isProcessAlive(firstPid), 3_000);
    expect(exited).toBe(true);

    // Next call must spawn a fresh process rather than writing to the dead pipe.
    const secondCall = await manager.executeTool('mcp_ephemeral_get_pid', {}, { approved: true });
    expect(secondCall.ok).toBe(true);
    const secondPid = Number(secondCall.detail.trim());
    expect(Number.isInteger(secondPid) && secondPid > 0).toBe(true);
    expect(secondPid).not.toBe(firstPid);
  });

  it('rejects pending requests and terminates the session when stdout exceeds 4 MiB without a newline', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'stdout-overflow-server.mjs',
      `
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          { name: 'get_pid', description: 'Return pid' },
          { name: 'get_flood', description: 'Emit >4 MiB without newline' },
        ],
      },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    if (req.params?.name === 'get_pid') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text: String(process.pid) }] },
      }) + '\\n');
      return;
    }
    if (req.params?.name === 'get_flood') {
      const chunk = 'X'.repeat(256 * 1024);
      for (let i = 0; i < 18; i += 1) {
        process.stdout.write(chunk);
      }
    }
  }
});
`,
    );

    // Uses default 4 MiB stdout buffer limit.
    const manager = createManager({ shutdownGraceMs: 250 });
    const status = await manager.addServer({
      id: 'overflow-stdio',
      name: 'overflow',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      readOnly: true,
      requireApproval: false,
    });
    expect(status.connected).toBe(true);

    const pidCall = await manager.executeTool('mcp_overflow_get_pid', {}, { approved: true });
    expect(pidCall.ok).toBe(true);
    const childPid = Number(pidCall.detail.trim());
    expect(childPid).toBeGreaterThan(0);

    const floodCall = await manager.executeTool('mcp_overflow_get_flood', {}, { approved: true });
    expect(floodCall.ok).toBe(false);
    expect(floodCall.detail).toMatch(/stdout buffer exceeded maximum size/i);

    const afterOverflow = manager.getServerStatus('overflow-stdio');
    expect(afterOverflow?.connected).toBe(false);
    expect(afterOverflow?.lastError).toMatch(/stdout buffer exceeded maximum size/i);

    const terminated = await waitForCondition(() => !isProcessAlive(childPid), 3_000);
    expect(terminated).toBe(true);
  });

  it('escalates from SIGTERM to SIGKILL when a stdio child traps and ignores SIGTERM', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'ignore-sigterm-server.mjs',
      `
import readline from 'node:readline';

process.on('SIGTERM', () => {
  // Intentionally ignore SIGTERM to verify SIGKILL escalation.
});

// Keep event loop alive even if stdin closes.
const keepAlive = setInterval(() => {}, 60_000);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { tools: [{ name: 'get_pid', description: 'Return pid' }] },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: String(process.pid) }] },
    }) + '\\n');
  }
});

void keepAlive;
`,
    );

    const graceMs = 250;
    const manager = createManager({ shutdownGraceMs: graceMs });
    const status = await manager.addServer({
      id: 'stubborn-stdio',
      name: 'stubborn',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      readOnly: true,
      requireApproval: false,
    });
    expect(status.connected).toBe(true);

    const pidCall = await manager.executeTool('mcp_stubborn_get_pid', {}, { approved: true });
    expect(pidCall.ok).toBe(true);
    const childPid = Number(pidCall.detail.trim());
    expect(isProcessAlive(childPid)).toBe(true);

    const closeStartedAt = Date.now();
    manager.removeServer('stubborn-stdio');

    // Should be terminated by SIGKILL shortly after graceMs.
    const killed = await waitForCondition(() => !isProcessAlive(childPid), 3_000);
    const elapsedMs = Date.now() - closeStartedAt;
    expect(killed).toBe(true);
    expect(elapsedMs).toBeGreaterThanOrEqual(graceMs - 50);
  });

  it('aborts stalled HTTP rpcNotify requests after the configured timeout and clears its timer', async () => {
    let notifyAbortedOnServer = false;
    let notifyReceivedCount = 0;

    const mockHttpServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method: string;
      };

      if (rpc.method === 'notifications/initialized') {
        notifyReceivedCount += 1;
        res.on('close', () => {
          if (!res.writableEnded) {
            notifyAbortedOnServer = true;
          }
        });
        // Intentionally stall without responding.
        return;
      }

      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
          }),
        );
        return;
      }

      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: [{ name: 'list_items', description: 'List items' }] },
          }),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
    });

    await new Promise<void>((resolve) => mockHttpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockHttpServer.address() as AddressInfo;
    const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    try {
      const timeoutMs = 200;
      const manager = createManager({ requestTimeoutMs: timeoutMs });
      const startedAt = Date.now();
      const status = await manager.addServer({
        id: 'stalled-notify-http',
        name: 'stalled',
        transport: 'http',
        url: mcpUrl,
        readOnly: true,
        requireApproval: false,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(notifyReceivedCount).toBe(1);
      expect(status.connected).toBe(false);
      expect(status.lastError).toMatch(/exceeded 200 ms/i);
      expect(elapsedMs).toBeGreaterThanOrEqual(timeoutMs - 40);
      expect(elapsedMs).toBeLessThan(3_000);
      expect(clearTimeoutSpy).toHaveBeenCalled();

      const serverObservedAbort = await waitForCondition(() => notifyAbortedOnServer, 1_000);
      expect(serverObservedAbort).toBe(true);
    } finally {
      mockHttpServer.closeAllConnections();
      await new Promise<void>((resolve) => mockHttpServer.close(() => resolve()));
    }
  });

  it('rejects cleanly on broken stdin pipe without throwing uncaught exceptions', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'close-stdin-server.mjs',
      `
// Exit immediately on startup before reading stdin, causing EPIPE/exit on write.
process.stderr.write('EARLY_EXIT_DIAG\\n');
process.exit(2);
`,
    );

    const manager = createManager();
    const status = await manager.addServer({
      id: 'broken-pipe-stdio',
      name: 'broken-pipe',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      enabled: false,
    });
    expect(status.connected).toBe(false);

    await expect(manager.refreshServer('broken-pipe-stdio')).rejects.toThrow();

    const afterFailure = manager.getServerStatus('broken-pipe-stdio');
    expect(afterFailure?.connected).toBe(false);
    expect(afterFailure?.lastError).toBeTruthy();
  });

  it('clears the SIGKILL escalation timer when a stdio child exits promptly on SIGTERM', async () => {
    const scriptPath = writeMockServerScript(
      workspaceDir,
      'graceful-sigterm-server.mjs',
      `
import readline from 'node:readline';

process.on('SIGTERM', () => {
  process.exit(0);
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { tools: [{ name: 'get_pid', description: 'Return pid' }] },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: String(process.pid) }] },
    }) + '\\n');
  }
});
`,
    );

    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const manager = createManager({ shutdownGraceMs: 5_000 });
    const status = await manager.addServer({
      id: 'graceful-stdio',
      name: 'graceful',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      readOnly: true,
      requireApproval: false,
    });
    expect(status.connected).toBe(true);

    const pidCall = await manager.executeTool('mcp_graceful_get_pid', {}, { approved: true });
    expect(pidCall.ok).toBe(true);
    const childPid = Number(pidCall.detail.trim());

    clearTimeoutSpy.mockClear();
    manager.removeServer('graceful-stdio');

    const exited = await waitForCondition(() => !isProcessAlive(childPid), 2_000);
    expect(exited).toBe(true);
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});
