import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveConfinedPath, sanitizeChildEnv } from './security';

export type LocalToolRisk = 'read' | 'write' | 'exec';

export interface LocalToolDefinition {
  name: string;
  description: string;
  provider: 'local-shell' | 'local-mcp';
  serverId?: string;
  risk: LocalToolRisk;
  requiresApproval: boolean;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; items?: { type: string } }>;
    required?: string[];
  };
}

export interface LocalToolExecutionResult {
  ok: boolean;
  name: string;
  provider: 'local-shell' | 'local-mcp';
  summary: string;
  detail: string;
  output?: unknown;
  truncated?: boolean;
  durationMs: number;
}

const MAX_READ_BYTES = 64 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const MAX_EXEC_TIMEOUT_MS = 120_000;
const FORCE_KILL_DELAY_MS = 3_000;

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function signalProcessTree(child: ChildProcess, sig: NodeJS.Signals): void {
  if (process.platform !== 'win32' && typeof child.pid === 'number') {
    try {
      process.kill(-child.pid, sig);
      return;
    } catch (error) {
      if (isErrnoException(error) && error.code === 'ESRCH') {
        return;
      }
    }
  }
  try {
    child.kill(sig);
  } catch (error) {
    if (!isErrnoException(error) || error.code !== 'ESRCH') {
      throw error;
    }
  }
}

function terminateProcessTree(child: ChildProcess): ReturnType<typeof setTimeout> {
  signalProcessTree(child, 'SIGTERM');
  const forceKillTimer = setTimeout(() => {
    signalProcessTree(child, 'SIGKILL');
  }, FORCE_KILL_DELAY_MS);
  forceKillTimer.unref();
  return forceKillTimer;
}

export const LOCAL_SHELL_TOOLS: readonly LocalToolDefinition[] = [
  {
    name: 'local_workspace_list',
    description: 'List files and subdirectories inside the configured local workspace directory.',
    provider: 'local-shell',
    risk: 'read',
    requiresApproval: false,
    parameters: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Relative path inside the workspace root (defaults to ".").',
        },
      },
    },
  },
  {
    name: 'local_workspace_read',
    description: 'Read a UTF-8 text file from inside the configured local workspace directory.',
    provider: 'local-shell',
    risk: 'read',
    requiresApproval: false,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative file path inside the workspace root.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'local_workspace_write',
    description:
      'Write UTF-8 text content to a file inside the configured local workspace directory (requires approval).',
    provider: 'local-shell',
    risk: 'write',
    requiresApproval: true,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative file path inside the workspace root.',
        },
        content: {
          type: 'string',
          description: 'UTF-8 content to write to the file.',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'local_shell_exec',
    description:
      'Run a local command without shell interpolation inside the configured workspace directory (requires approval).',
    provider: 'local-shell',
    risk: 'exec',
    requiresApproval: true,
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Executable name to run (for example: git, node, npm, ls, rg, python3).',
        },
        args: {
          type: 'array',
          description: 'Array of command-line arguments passed directly to the executable.',
          items: { type: 'string' },
        },
        cwd: {
          type: 'string',
          description: 'Optional relative working directory inside the workspace root.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional execution timeout in milliseconds (default 30000, max 120000).',
        },
      },
      required: ['command'],
    },
  },
];

export function getLocalShellTool(name: string): LocalToolDefinition | undefined {
  return LOCAL_SHELL_TOOLS.find((tool) => tool.name === name);
}

export async function executeLocalShellTool(
  shellRoot: string,
  name: string,
  rawArgs: Record<string, unknown>,
  options: { approved: boolean; signal?: AbortSignal },
): Promise<LocalToolExecutionResult> {
  const startedAt = Date.now();
  const tool = getLocalShellTool(name);
  if (!tool) {
    return {
      ok: false,
      name,
      provider: 'local-shell',
      summary: `Unknown local tool: ${name}`,
      detail: `Tool "${name}" is not registered on the local backend.`,
      durationMs: Date.now() - startedAt,
    };
  }

  if (tool.requiresApproval && !options.approved) {
    return {
      ok: false,
      name,
      provider: 'local-shell',
      summary: 'Approval required',
      detail: `Tool "${name}" requires explicit user approval before running.`,
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    switch (name) {
      case 'local_workspace_list':
        return await runWorkspaceList(shellRoot, rawArgs, startedAt);
      case 'local_workspace_read':
        return await runWorkspaceRead(shellRoot, rawArgs, startedAt);
      case 'local_workspace_write':
        return await runWorkspaceWrite(shellRoot, rawArgs, startedAt);
      case 'local_shell_exec':
        return await runShellExec(shellRoot, rawArgs, startedAt, options.signal);
      default:
        return {
          ok: false,
          name,
          provider: 'local-shell',
          summary: 'Unsupported tool',
          detail: `No handler found for "${name}".`,
          durationMs: Date.now() - startedAt,
        };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      name,
      provider: 'local-shell',
      summary: 'Execution failed',
      detail: message,
      durationMs: Date.now() - startedAt,
    };
  }
}

async function runWorkspaceList(
  shellRoot: string,
  rawArgs: Record<string, unknown>,
  startedAt: number,
): Promise<LocalToolExecutionResult> {
  const dirArg = typeof rawArgs.dir === 'string' ? rawArgs.dir : '.';
  const resolved = resolveConfinedPath(shellRoot, dirArg);
  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const items = entries.slice(0, 200).map((entry) => ({
    name: entry.name,
    kind: entry.isDirectory() ? 'directory' : 'file',
  }));
  const truncated = entries.length > 200;
  return {
    ok: true,
    name: 'local_workspace_list',
    provider: 'local-shell',
    summary: `Listed ${items.length} entries in ${path.relative(shellRoot, resolved) || '.'}`,
    detail: items
      .map((item) => `${item.kind === 'directory' ? '[dir] ' : ''}${item.name}`)
      .join('\n'),
    output: { dir: path.relative(shellRoot, resolved) || '.', items, truncated },
    truncated,
    durationMs: Date.now() - startedAt,
  };
}

async function runWorkspaceRead(
  shellRoot: string,
  rawArgs: Record<string, unknown>,
  startedAt: number,
): Promise<LocalToolExecutionResult> {
  const pathArg = typeof rawArgs.path === 'string' ? rawArgs.path : '';
  if (!pathArg.trim()) {
    throw new Error('The "path" parameter is required.');
  }
  const resolved = resolveConfinedPath(shellRoot, pathArg);
  const handle = await fs.open(resolved, 'r');
  try {
    const stats = await handle.stat();
    const maxBufferBytes = MAX_READ_BYTES + 1;
    const buffer = Buffer.allocUnsafe(maxBufferBytes);
    let bytesReadTotal = 0;
    while (bytesReadTotal < maxBufferBytes) {
      const { bytesRead } = await handle.read(
        buffer,
        bytesReadTotal,
        maxBufferBytes - bytesReadTotal,
        null,
      );
      if (bytesRead === 0) break;
      bytesReadTotal += bytesRead;
    }
    const truncated = bytesReadTotal > MAX_READ_BYTES;
    const content = buffer
      .subarray(0, truncated ? MAX_READ_BYTES : bytesReadTotal)
      .toString('utf8');
    const totalBytes = Math.max(stats.size, bytesReadTotal);
    const relativePath = path.relative(shellRoot, resolved);
    return {
      ok: true,
      name: 'local_workspace_read',
      provider: 'local-shell',
      summary: `Read ${relativePath} (${totalBytes} bytes)`,
      detail: content,
      output: { path: relativePath, content, bytes: totalBytes, truncated },
      truncated,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await handle.close();
  }
}

async function runWorkspaceWrite(
  shellRoot: string,
  rawArgs: Record<string, unknown>,
  startedAt: number,
): Promise<LocalToolExecutionResult> {
  const pathArg = typeof rawArgs.path === 'string' ? rawArgs.path : '';
  const content = typeof rawArgs.content === 'string' ? rawArgs.content : null;
  if (!pathArg.trim() || content === null) {
    throw new Error('Both "path" and string "content" parameters are required.');
  }
  const resolved = resolveConfinedPath(shellRoot, pathArg);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf8');
  const byteLength = Buffer.byteLength(content, 'utf8');
  return {
    ok: true,
    name: 'local_workspace_write',
    provider: 'local-shell',
    summary: `Wrote ${byteLength} bytes to ${path.relative(shellRoot, resolved)}`,
    detail: `Saved ${path.relative(shellRoot, resolved)} (${byteLength} bytes).`,
    output: { path: path.relative(shellRoot, resolved), bytes: byteLength },
    durationMs: Date.now() - startedAt,
  };
}

async function runShellExec(
  shellRoot: string,
  rawArgs: Record<string, unknown>,
  startedAt: number,
  signal?: AbortSignal,
): Promise<LocalToolExecutionResult> {
  const command = typeof rawArgs.command === 'string' ? rawArgs.command.trim() : '';
  if (!command || /[\r\n\0]/.test(command)) {
    throw new Error('A valid executable name is required in "command".');
  }

  const args = Array.isArray(rawArgs.args)
    ? rawArgs.args.filter((item): item is string => typeof item === 'string')
    : [];

  const cwdArg = typeof rawArgs.cwd === 'string' ? rawArgs.cwd : '.';
  const cwd = resolveConfinedPath(shellRoot, cwdArg);

  const requestedTimeout =
    typeof rawArgs.timeoutMs === 'number' && Number.isFinite(rawArgs.timeoutMs)
      ? Math.floor(rawArgs.timeoutMs)
      : DEFAULT_EXEC_TIMEOUT_MS;
  const timeoutMs = Math.max(1_000, Math.min(MAX_EXEC_TIMEOUT_MS, requestedTimeout));

  if (signal?.aborted) {
    return {
      ok: false,
      name: 'local_shell_exec',
      provider: 'local-shell',
      summary: 'Command cancelled',
      detail: '(exit code unknown)',
      output: {
        command,
        args,
        cwd: path.relative(shellRoot, cwd) || '.',
        exitCode: null,
        stdout: '',
        stderr: '',
        truncated: false,
      },
      truncated: false,
      durationMs: Date.now() - startedAt,
    };
  }

  return new Promise<LocalToolExecutionResult>((resolve) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      detached: process.platform !== 'win32',
      env: sanitizeChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let truncated = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const clearForceKillTimer = () => {
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
    };

    const requestTermination = () => {
      if (forceKillTimer) return;
      forceKillTimer = terminateProcessTree(child);
    };

    const finish = (ok: boolean, summary: string, exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const detailParts: string[] = [];
      if (stdout.trim()) detailParts.push(stdout.trim());
      if (stderr.trim()) detailParts.push(`[stderr]\n${stderr.trim()}`);
      resolve({
        ok,
        name: 'local_shell_exec',
        provider: 'local-shell',
        summary,
        detail: detailParts.join('\n\n') || `(exit code ${exitCode ?? 'unknown'})`,
        output: {
          command,
          args,
          cwd: path.relative(shellRoot, cwd) || '.',
          exitCode,
          stdout,
          stderr,
          truncated,
        },
        truncated,
        durationMs: Date.now() - startedAt,
      });
    };

    const appendChunk = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      if (totalBytes >= MAX_EXEC_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_EXEC_OUTPUT_BYTES - totalBytes;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      if (chunk.byteLength > remaining) truncated = true;
      totalBytes += slice.byteLength;
      const text = slice.toString('utf8');
      if (target === 'stdout') stdout += text;
      else stderr += text;
    };

    const onAbort = () => {
      requestTermination();
      finish(false, 'Command cancelled', null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      requestTermination();
      finish(false, `Command timed out after ${timeoutMs}ms`, null);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => appendChunk('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => appendChunk('stderr', chunk));
    child.on('error', (error) => {
      clearForceKillTimer();
      finish(false, `Failed to start "${command}": ${error.message}`, null);
    });
    child.on('close', (code) => {
      clearForceKillTimer();
      finish(
        code === 0,
        code === 0
          ? `Executed "${command}" (exit 0)`
          : `"${command}" exited with code ${code ?? 'unknown'}`,
        code,
      );
    });
  });
}
