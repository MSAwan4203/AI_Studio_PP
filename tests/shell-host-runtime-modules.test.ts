import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
import { TOOL_DEFINITIONS } from '../packages/shell-host/native/contracts.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createFileToolHandlers } from '../packages/shell-host/native/file-provider.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createNativeMessageChannel, NATIVE_EOF } from '../packages/shell-host/native/framing.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { formatErrorForLog } from '../packages/shell-host/native/logger.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createPickerToolHandlers } from '../packages/shell-host/native/picker-provider.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import * as processProvider from '../packages/shell-host/native/process-provider.mjs';

const { createProcessToolHandlers, detectPythonStatus, readDirectoryEntries } = processProvider;
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createNativeRouter, createToolRegistry } from '../packages/shell-host/native/router.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createNativeEnvelopeDispatcher } from '../packages/shell-host/native/runtime-dispatcher.mjs';
// @ts-ignore - Shell Host runtime modules are executable .mjs files.
import { createSkillToolHandlers } from '../packages/shell-host/native/skill-provider.mjs';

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

  it('formats Error stack traces, non-Error values, and truncates oversized error logs', () => {
    const withStack = new Error('boom');
    expect(formatErrorForLog(withStack)).toContain('Error: boom');
    expect(formatErrorForLog(withStack)).toContain('shell-host-runtime-modules.test.ts');

    const withoutStack = new Error('no stack here');
    withoutStack.stack = '';
    expect(formatErrorForLog(withoutStack)).toBe('no stack here');

    expect(formatErrorForLog('plain string failure')).toBe('plain string failure');
    expect(formatErrorForLog(null)).toBe('null');
    expect(
      formatErrorForLog({
        toString() {
          throw new Error('bad toString');
        },
      }),
    ).toBe('[unserializable error]');

    const longText = formatErrorForLog('x'.repeat(500), 100);
    expect(longText.length).toBeLessThan(130);
    expect(longText.endsWith('... [truncated]')).toBe(true);
  });

  it('logs full stack traces in dispatcher while returning concise JSON-RPC -32603 errors', async () => {
    const logs: string[] = [];
    const responses: any[] = [];
    const boom = new Error('router exploded');
    const dispatcher = createNativeEnvelopeDispatcher({
      hostEnvironmentReady: Promise.resolve(),
      logger: { logLine: (line: string) => logs.push(line) },
      router: {
        async handleEnvelope() {
          throw boom;
        },
      },
      channel: {
        async writeMessage(response: unknown) {
          responses.push(response);
        },
      },
    });

    dispatcher.scheduleEnvelope(createHostEnvelope('err-1', 'tools/call'));
    await dispatcher.settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('Error: Error: router exploded');
    expect(logs[0]).toContain('shell-host-runtime-modules.test.ts');
    expect(responses).toEqual([
      {
        jsonrpc: '2.0',
        id: 'err-1',
        error: { code: -32603, message: 'router exploded' },
      },
    ]);
  });

  it('logs a summary line in router when any tool handler returns isError: true without leaking arguments', async () => {
    const logs: string[] = [];
    const fileHandlers = createFileToolHandlers({ logLine: (line: string) => logs.push(line) });
    const fileMap = new Map(fileHandlers.map((entry: any) => [entry.name, entry.handle]));
    const router = createNativeRouter({
      toolDefinitions: TOOL_DEFINITIONS,
      toolHandlerGroups: [
        TOOL_DEFINITIONS.map((def: any) => ({
          name: def.name,
          handle: fileMap.get(def.name) ?? (() => ({ content: [{ type: 'text', text: 'ok' }] })),
        })),
      ],
      logger: { hasFile: false, logLine: (line: string) => logs.push(line) },
      serverVersion: shellPackage.version,
    });

    const missingPath = join(tmpdir(), 'definitely-missing-file-for-router-log-test.txt');
    const readResponse = await router.handleEnvelope({
      protocol: 'deepseek-pp-mcp-native',
      version: 1,
      server: { id: 'router-error-log' },
      message: {
        jsonrpc: '2.0',
        id: 'read-1',
        method: 'tools/call',
        params: {
          name: 'local_file_read',
          arguments: { path: missingPath, secretToken: 'SUPER_SECRET_ARG' },
        },
      },
    });
    expect(readResponse.result?.isError).toBe(true);

    const statResponse = await router.handleEnvelope({
      protocol: 'deepseek-pp-mcp-native',
      version: 1,
      server: { id: 'router-error-log' },
      message: {
        jsonrpc: '2.0',
        id: 'stat-1',
        method: 'tools/call',
        params: {
          name: 'local_file_stat',
          arguments: { path: '' },
        },
      },
    });
    expect(statResponse.result?.isError).toBe(true);

    expect(
      logs.some(
        (line) =>
          line.includes('tools/call ERROR name=local_file_read') &&
          line.includes('Local file is not readable'),
      ),
    ).toBe(true);
    expect(
      logs.some(
        (line) =>
          line.includes('tools/call ERROR name=local_file_stat') &&
          line.includes('path is required'),
      ),
    ).toBe(true);
    expect(logs.join('\n')).not.toContain('SUPER_SECRET_ARG');
  });

  it('defaults logLine to a no-op and logs provider exceptions when wired', async () => {
    expect(() => createProcessToolHandlers()).not.toThrow();
    expect(() => createSkillToolHandlers()).not.toThrow();
    expect(() => createPickerToolHandlers()).not.toThrow();

    const skillLogs: string[] = [];
    const skillHandler = createSkillToolHandlers({
      logLine: (line: string) => skillLogs.push(line),
    })[0].handle;
    const missingSkillRoot = join(tmpdir(), 'missing-skill-root-for-log-test');
    const skillResult = skillHandler({ rootPath: missingSkillRoot });
    expect(skillResult.isError).toBe(true);
    expect(
      skillLogs.some(
        (line) =>
          line.includes('local_skill_preview ERROR:') && line.includes('not a readable directory'),
      ),
    ).toBe(true);

    const processLogs: string[] = [];
    const shellExec = createProcessToolHandlers({
      logLine: (line: string) => processLogs.push(line),
    }).find((entry: any) => entry.name === 'shell_exec').handle;
    const shellResult = await shellExec({
      command: 'echo hi',
      cwd: join(tmpdir(), 'nonexistent-cwd-for-shell-exec-log-test'),
    });
    expect(shellResult.isError).toBe(true);
    expect(
      processLogs.some(
        (line) => line.includes('shell_exec ERROR:') && line.includes('Failed to spawn command'),
      ),
    ).toBe(true);
  });

  it('skips ENOENT/ENOTDIR in readDirectoryEntries and logs non-ENOENT errors such as EACCES', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-pp-readdir-log-'));
    tempRoots.push(tempRoot);
    const missingDir = join(tempRoot, 'does-not-exist');
    const regularFile = join(tempRoot, 'not-a-dir.txt');
    writeFileSync(regularFile, 'hello', 'utf8');

    const silentLogs: string[] = [];
    expect(readDirectoryEntries(missingDir, (line: string) => silentLogs.push(line))).toEqual([]);
    expect(readDirectoryEntries(regularFile, (line: string) => silentLogs.push(line))).toEqual([]);
    expect(silentLogs).toEqual([]);

    if (
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      process.getuid() !== 0
    ) {
      const restrictedDir = join(tempRoot, 'restricted');
      mkdirSync(restrictedDir);
      chmodSync(restrictedDir, 0o000);
      try {
        const errorLogs: string[] = [];
        expect(readDirectoryEntries(restrictedDir, (line: string) => errorLogs.push(line))).toEqual(
          [],
        );
        expect(
          errorLogs.some(
            (line) => line.includes('python_discovery readdir failed') && line.includes('EACCES'),
          ),
        ).toBe(true);
      } finally {
        chmodSync(restrictedDir, 0o700);
      }
    }
  });

  it('skips routine ENOENT Python probes and logs unexpected version and JSON probe failures', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-pp-python-discovery-'));
    tempRoots.push(tempRoot);
    const previousEnv = process.env.DEEPSEEK_PP_PYTHON;

    try {
      // 1. Missing binary (ENOENT) should not log a version probe error for that candidate.
      const missingBin = join(tempRoot, 'missing-python-bin');
      process.env.DEEPSEEK_PP_PYTHON = missingBin;
      const enoentLogs: string[] = [];
      await detectPythonStatus((line: string) => enoentLogs.push(line));
      expect(enoentLogs.some((line) => line.includes(missingBin))).toBe(false);

      // 2. Non-executable file (EACCES on POSIX) should log version probe failure with candidate label.
      if (
        process.platform !== 'win32' &&
        typeof process.getuid === 'function' &&
        process.getuid() !== 0
      ) {
        const nonExecBin = join(tempRoot, 'non-exec-python');
        writeFileSync(nonExecBin, '#!/bin/sh\necho Python 3.12.0\n', { mode: 0o644 });
        process.env.DEEPSEEK_PP_PYTHON = nonExecBin;
        const accessLogs: string[] = [];
        await detectPythonStatus((line: string) => accessLogs.push(line));
        expect(
          accessLogs.some(
            (line) =>
              line.includes('python_discovery version probe failed') &&
              line.includes(nonExecBin) &&
              line.includes('EACCES'),
          ),
        ).toBe(true);
      }

      // 3. Executable returning valid --version but invalid JSON on probe should log JSON probe failure.
      if (process.platform !== 'win32') {
        const badJsonBin = join(tempRoot, 'bad-json-python.sh');
        writeFileSync(
          badJsonBin,
          '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "Python 3.12.1"\n  exit 0\nfi\necho "not-valid-json"\n',
          { mode: 0o755 },
        );
        process.env.DEEPSEEK_PP_PYTHON = badJsonBin;
        const probeLogs: string[] = [];
        await detectPythonStatus((line: string) => probeLogs.push(line));
        expect(
          probeLogs.some(
            (line) => line.includes('python_discovery probe failed') && line.includes(badJsonBin),
          ),
        ).toBe(true);
      }
    } finally {
      if (previousEnv === undefined) delete process.env.DEEPSEEK_PP_PYTHON;
      else process.env.DEEPSEEK_PP_PYTHON = previousEnv;
    }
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
