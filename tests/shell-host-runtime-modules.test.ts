import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { copyHostRuntime } from '../packages/shell-host/lib/installer.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import * as hostFiles from '../packages/shell-host/lib/host-files.mjs';

const { REQUIRED_HOST_RUNTIME_FILES, getMissingHostRuntimeFiles } = hostFiles;
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createNativeMessageChannel, NATIVE_EOF } from '../packages/shell-host/native/framing.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import * as hostLogger from '../packages/shell-host/native/logger.mjs';

const { createHostLogger, registerFatalErrorHandlers } = hostLogger;
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createToolRegistry } from '../packages/shell-host/native/router.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createNativeEnvelopeDispatcher } from '../packages/shell-host/native/runtime-dispatcher.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createSessionProvider } from '../packages/shell-host/native/session-provider.mjs';

const tempRoots: string[] = [];
const shellPackage = readJson(resolve('packages/shell-host/package.json'));

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Shell Host modular runtime ownership', () => {
  it('decodes fragmented and queued Native frames in order', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const logs: string[] = [];
    const channel = createNativeMessageChannel({
      input,
      output,
      logLine: (message: unknown) => logs.push(String(message)),
      onInvalidFrame: () => {
        throw new Error('unexpected invalid frame');
      },
    });
    const first = { sequence: 1, text: '分片' };
    const second = { sequence: 2, text: 'queued' };
    const firstFrame = createNativeFrame(first);
    const secondFrame = createNativeFrame(second);

    const firstRead = channel.readMessage();
    input.write(firstFrame.subarray(0, 2));
    input.write(firstFrame.subarray(2, 7));
    input.end(Buffer.concat([firstFrame.subarray(7), secondFrame]));

    await expect(firstRead).resolves.toEqual(first);
    await expect(channel.readMessage()).resolves.toEqual(second);
    await expect(channel.readMessage()).resolves.toBe(NATIVE_EOF);
    expect(logs).toEqual([]);
  });

  it('rejects duplicate, missing, and undeclared tool registrations', () => {
    const definitions = [{ name: 'one' }, { name: 'two' }];
    const handler = () => ({ content: [] });

    expect(() => createToolRegistry(definitions, [[{ name: 'one', handle: handler }]])).toThrow(
      'Shell tool handlers missing: two',
    );
    expect(() =>
      createToolRegistry(definitions, [
        [
          { name: 'one', handle: handler },
          { name: 'one', handle: handler },
          { name: 'two', handle: handler },
        ],
      ]),
    ).toThrow('Shell tool handler registered more than once: one');
    expect(() =>
      createToolRegistry(definitions, [
        [
          { name: 'one', handle: handler },
          { name: 'two', handle: handler },
          { name: 'future', handle: handler },
        ],
      ]),
    ).toThrow('Shell tool handler is not declared in the catalog: future');
  });

  it('copies the complete modular runtime and executes the installed entrypoint', async () => {
    const installDir = mkdtempSync(join(tmpdir(), 'deepseek-pp-shell-runtime-'));
    tempRoots.push(installDir);
    const hostPath = copyHostRuntime(resolve('packages/shell-host/native'), installDir);

    expect(getMissingHostRuntimeFiles(installDir)).toEqual([]);
    for (const moduleName of REQUIRED_HOST_RUNTIME_FILES) {
      expect(existsSync(join(installDir, moduleName)), moduleName).toBe(true);
    }

    await expect(
      callHost(hostPath, {
        protocol: 'deepseek-pp-mcp-native',
        version: 1,
        server: { id: 'installed-runtime' },
        message: {
          jsonrpc: '2.0',
          id: 'initialize',
          method: 'initialize',
          params: { protocolVersion: '2025-06-18' },
        },
      }),
    ).resolves.toMatchObject({
      jsonrpc: '2.0',
      id: 'initialize',
      result: { serverInfo: { name: 'deepseek-pp-shell', version: shellPackage.version } },
    });

    rmSync(join(installDir, 'router.mjs'));
    expect(getMissingHostRuntimeFiles(installDir)).toEqual(['router.mjs']);
  });

  it('reads package metadata from an installed npm package layout', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-pp-shell-npm-layout-'));
    tempRoots.push(tempRoot);
    const packDir = tempRoot;
    const installDir = join(tempRoot, 'installed');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const packOutput = execFileSync(npm, ['pack', '--json', '--pack-destination', packDir], {
      cwd: resolve('packages/shell-host'),
      encoding: 'utf8',
    });
    const [{ filename }] = JSON.parse(packOutput) as Array<{ filename: string }>;
    const tarball = resolve(packDir, filename);
    execFileSync(
      npm,
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=false',
        '--prefix',
        installDir,
        tarball,
      ],
      { stdio: 'pipe' },
    );

    const installedRoot = join(installDir, 'node_modules', shellPackage.name);
    const installedPackage = readJson(join(installedRoot, 'package.json'));
    const hostPath = join(installedRoot, 'native', 'shell-mcp-host.mjs');
    expect(existsSync(hostPath)).toBe(true);

    await expect(
      callHost(hostPath, {
        protocol: 'deepseek-pp-mcp-native',
        version: 1,
        server: { id: 'npm-layout' },
        message: {
          jsonrpc: '2.0',
          id: 'initialize',
          method: 'initialize',
          params: { protocolVersion: '2025-06-18' },
        },
      }),
    ).resolves.toMatchObject({
      jsonrpc: '2.0',
      id: 'initialize',
      result: { serverInfo: { name: 'deepseek-pp-shell', version: installedPackage.version } },
    });
  });

  it('preserves the explicit shell timeout result through the process provider', async () => {
    const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 5' : 'sleep 5';
    const response = await callHost(resolve('packages/shell-host/native/shell-mcp-host.mjs'), {
      protocol: 'deepseek-pp-mcp-native',
      version: 1,
      server: { id: 'timeout-runtime' },
      message: {
        jsonrpc: '2.0',
        id: 'timeout',
        method: 'tools/call',
        params: { name: 'shell_exec', arguments: { command, timeout_ms: 1_000 } },
      },
    });

    expect(response).toMatchObject({
      jsonrpc: '2.0',
      id: 'timeout',
      result: {
        isError: true,
        structuredContent: { ok: false, data: { exitCode: -1, timedOut: true } },
      },
    });
  });

  it('serves control requests while a long tool call remains in the tool FIFO', async () => {
    const command = process.platform === 'win32' ? 'Start-Sleep -Milliseconds 1200' : 'sleep 1.2';
    const responses = await callHostResponses(
      resolve('packages/shell-host/native/shell-mcp-host.mjs'),
      [
        {
          protocol: 'deepseek-pp-mcp-native',
          version: 1,
          server: { id: 'concurrent-runtime' },
          message: {
            jsonrpc: '2.0',
            id: 'slow',
            method: 'tools/call',
            params: { name: 'shell_exec', arguments: { command, timeout_ms: 3_000 } },
          },
        },
        {
          protocol: 'deepseek-pp-mcp-native',
          version: 1,
          server: { id: 'concurrent-runtime' },
          message: { jsonrpc: '2.0', id: 'tools', method: 'tools/list' },
        },
      ],
    );

    expect(responses.map((response) => response.id)).toEqual(['tools', 'slow']);
  });

  it('serves control requests while tool calls wait for host environment readiness', async () => {
    const environmentReady = deferred<void>();
    const handled: string[] = [];
    const responses: Array<{ id: string }> = [];
    const dispatcher = createNativeEnvelopeDispatcher({
      hostEnvironmentReady: environmentReady.promise,
      logger: { logLine: vi.fn() },
      router: {
        async handleEnvelope(envelope: { message: { id: string } }) {
          handled.push(envelope.message.id);
          return { id: envelope.message.id };
        },
      },
      channel: {
        async writeMessage(response: { id: string }) {
          responses.push(response);
        },
      },
    });

    dispatcher.scheduleEnvelope(createHostEnvelope('tool-1', 'tools/call'));
    dispatcher.scheduleEnvelope(createHostEnvelope('tool-2', 'tools/call'));
    dispatcher.scheduleEnvelope(createHostEnvelope('control', 'tools/list'));

    await vi.waitFor(() => expect(responses).toEqual([{ id: 'control' }]));
    expect(handled).toEqual(['control']);

    environmentReady.resolve();
    await dispatcher.settle();

    expect(handled).toEqual(['control', 'tool-1', 'tool-2']);
    expect(responses).toEqual([{ id: 'control' }, { id: 'tool-1' }, { id: 'tool-2' }]);
  });

  it('logs native input stream errors with error code before resolving NATIVE_EOF', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const logs: string[] = [];
    const channel = createNativeMessageChannel({
      input,
      output,
      logLine: (message: unknown) => logs.push(String(message)),
      onInvalidFrame: () => {
        throw new Error('unexpected invalid frame');
      },
    });

    const pendingRead = channel.readMessage();
    const streamError = Object.assign(new Error('broken native stdin pipe'), { code: 'EPIPE' });
    input.emit('error', streamError);

    await expect(pendingRead).resolves.toBe(NATIVE_EOF);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('code=EPIPE');
    expect(logs[0]).toContain('broken native stdin pipe');
  });

  it('handles async spawn ENOENT in beginShellSession and concurrent stdin EPIPE in runInSession without crashing', async () => {
    const logs: string[] = [];
    const provider = createSessionProvider({
      logLine: (message: unknown) => logs.push(String(message)),
    });
    const begin = provider.handlers.find(
      (h: { name: string }) => h.name === 'shell_session_begin',
    ).handle;
    const exec = provider.handlers.find(
      (h: { name: string }) => h.name === 'shell_session_exec',
    ).handle;

    try {
      // 1. Missing shell binary triggers async ENOENT error event.
      const badStart = await begin({
        shell: join(tmpdir(), 'nonexistent-shell-binary-dpp-test'),
      });
      expect(badStart.isError).toBe(true);
      expect(badStart.content[0].text).toMatch(/ENOENT|Failed to start persistent shell/i);
      expect(logs.some((line) => line.includes('child error') && line.includes('ENOENT'))).toBe(
        true,
      );

      // 2. Start a real persistent shell, kill it right before exec to force broken pipe / unwritable stdin.
      const goodStart = await begin({ cwd: tmpdir() });
      expect(goodStart.isError).toBeUndefined();
      const sessionId = goodStart.structuredContent.data.session_id as string;
      const pid = goodStart.structuredContent.data.pid as number;
      expect(typeof pid).toBe('number');

      // Kill the shell and immediately attempt a large write to trigger concurrent EPIPE or unwritable stdin.
      process.kill(pid, 'SIGKILL');
      const largePayload = `echo ${'x'.repeat(128 * 1024)}`;
      const execResult = await exec({
        session_id: sessionId,
        command: largePayload,
        timeout_ms: 2_000,
      });
      expect(execResult.isError).toBe(true);
      expect(execResult.content[0].text).toMatch(
        /Failed to write to session shell|exited|EPIPE|not writable|Session not found/i,
      );
    } finally {
      provider.shutdown();
    }
  });

  it('rotates DPP_LOG_FILE to <logFile>.1 when exceeding byte limit and recovers write-failure reporting', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'deepseek-pp-log-rotation-'));
    tempRoots.push(tempDir);
    const logFile = join(tempDir, 'host.log');
    const backupFile = `${logFile}.1`;

    let now = 1_000;
    const stderrChunks: string[] = [];
    const fakeStderr = {
      write(chunk: string) {
        stderrChunks.push(chunk);
        return true;
      },
    };

    const logger = createHostLogger(logFile, {
      maxBytes: 220,
      failureNoticeIntervalMs: 10_000,
      now: () => now,
      stderr: fakeStderr,
    });

    for (let i = 0; i < 6; i++) {
      logger.logLine(`rotation-entry-${i}-${'A'.repeat(40)}`);
    }

    expect(existsSync(logFile)).toBe(true);
    expect(existsSync(backupFile)).toBe(true);
    expect(readFileSync(logFile, 'utf8')).toContain('rotation-entry-5');
    expect(readFileSync(backupFile, 'utf8')).toContain('rotation-entry-');

    // Test recurring write-failure rate limiting and recovery reset:
    // Point logger at a path that is currently a directory (causes EISDIR on appendFileSync).
    const blockedPath = join(tempDir, 'blocked.log');
    mkdirSync(blockedPath);
    const failureStderr: string[] = [];
    const failingLogger = createHostLogger(blockedPath, {
      maxBytes: 1024,
      failureNoticeIntervalMs: 10_000,
      now: () => now,
      stderr: {
        write(chunk: string) {
          failureStderr.push(chunk);
          return true;
        },
      },
    });

    // Startup failure was reported once.
    const countFailureNotices = () =>
      failureStderr.filter((line) => line.includes('failed to')).length;
    expect(countFailureNotices()).toBe(1);

    // Within rate-limit window, additional failures are suppressed.
    now += 1_000;
    failingLogger.logLine('fail-while-suppressed-1');
    failingLogger.logLine('fail-while-suppressed-2');
    expect(countFailureNotices()).toBe(1);

    // After rate-limit window elapses, next failure is reported with suppressed count.
    now += 10_000;
    failingLogger.logLine('fail-after-window');
    expect(countFailureNotices()).toBe(2);
    expect(failureStderr.at(-1)).toContain('2 earlier write failure(s) suppressed');

    // Remove the blocking directory so writes recover, then re-block to prove suppression was reset.
    rmSync(blockedPath, { recursive: true, force: true });
    now += 100;
    failingLogger.logLine('recovered-write');
    expect(readFileSync(blockedPath, 'utf8')).toContain('recovered-write');

    // Re-block within the old window: because recovery reset suppression, the new failure reports immediately.
    rmSync(blockedPath, { force: true });
    mkdirSync(blockedPath);
    now += 100;
    failingLogger.logLine('fail-after-recovery');
    expect(countFailureNotices()).toBe(3);
  });

  it('registers fatal error handlers that log structured diagnostics, shut down, and exit non-zero', () => {
    for (const eventName of ['uncaughtException', 'unhandledRejection'] as const) {
      const fakeProcess = new EventEmitter();
      const logs: string[] = [];
      let shutdownCalls = 0;
      const exitCodes: number[] = [];

      const unregister = registerFatalErrorHandlers({
        logger: { logLine: (msg: string) => logs.push(msg) },
        shutdown: () => {
          shutdownCalls += 1;
        },
        targetProcess: fakeProcess,
        exit: (code: number) => exitCodes.push(code),
      });

      const err = Object.assign(new Error(`host-fatal-${eventName}`), { code: 'ERR_HOST_TEST' });
      fakeProcess.emit(eventName, err);

      expect(shutdownCalls).toBe(1);
      expect(exitCodes).toEqual([1]);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(eventName);
      expect(logs[0]).toContain(`host-fatal-${eventName}`);
      expect(logs[0]).toContain('ERR_HOST_TEST');

      unregister();
    }
  });

  it('logs and exits non-zero in the real shell-mcp-host.mjs entrypoint on uncaughtException', async () => {
    const hostPath = resolve('packages/shell-host/native/shell-mcp-host.mjs');
    const triggerModule =
      'data:text/javascript,setTimeout(() => { throw new Error("simulated-host-crash"); }, 50);';
    const result = await new Promise<{ code: number | null; stderr: string }>(
      (resolveRun, rejectRun) => {
        const child = spawn(process.execPath, ['--import', triggerModule, hostPath], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stderr = '';
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          rejectRun(new Error(`Timed out waiting for shell-mcp-host fatal exit. stderr=${stderr}`));
        }, 5_000);
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          rejectRun(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolveRun({ code, stderr });
        });
      },
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Fatal uncaughtException');
    expect(result.stderr).toContain('simulated-host-crash');
  });
});

function createHostEnvelope(id: string, method: string) {
  return {
    protocol: 'deepseek-pp-mcp-native',
    version: 1,
    server: { id: 'readiness-runtime' },
    message: { jsonrpc: '2.0', id, method },
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createNativeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function callHost(hostPath: string, envelope: unknown): Promise<any> {
  const child = spawn(process.execPath, [hostPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((resolveResponse, reject) => {
    let stdout = Buffer.alloc(0);
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Installed Shell Host timed out. stderr: ${stderr}`));
    }, 5_000);

    const finish = (callback: () => void) => {
      clearTimeout(timer);
      child.kill();
      callback();
    };
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(() => reject(error)));
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = Buffer.concat([stdout, chunk]);
      if (stdout.length < 4) return;
      const length = stdout.readUInt32LE(0);
      if (stdout.length < length + 4) return;
      finish(() => {
        try {
          resolveResponse(JSON.parse(stdout.subarray(4, length + 4).toString('utf8')));
        } catch (error) {
          reject(error);
        }
      });
    });
    child.stdin.end(createNativeFrame(envelope));
  });
}

function callHostResponses(hostPath: string, envelopes: unknown[]): Promise<any[]> {
  const child = spawn(process.execPath, [hostPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((resolveResponses, reject) => {
    let stdout = Buffer.alloc(0);
    const responses: any[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Timed out waiting for concurrent Shell Host responses.'));
    }, 5_000);
    const finish = (callback: () => void) => {
      clearTimeout(timer);
      child.kill();
      callback();
    };
    child.on('error', (error) => finish(() => reject(error)));
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = Buffer.concat([stdout, chunk]);
      while (stdout.length >= 4) {
        const length = stdout.readUInt32LE(0);
        if (stdout.length < length + 4) return;
        const body = stdout.subarray(4, length + 4).toString('utf8');
        stdout = stdout.subarray(length + 4);
        responses.push(JSON.parse(body));
        if (responses.length === envelopes.length) {
          finish(() => resolveResponses(responses));
          return;
        }
      }
    });
    child.stdin.end(Buffer.concat(envelopes.map(createNativeFrame)));
  });
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}
