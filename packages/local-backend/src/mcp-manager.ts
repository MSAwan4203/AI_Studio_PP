import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  MCP_DEFAULT_MAX_RETRY_ATTEMPTS,
  McpTransportError,
  computeRetryDelayMs,
  isAmbiguousRetryAllowed,
  isRetryableHttpStatus,
  isSessionExpiredHttpStatus,
  parseRetryAfterMs,
  readResponseTextWithLimit,
  sleepWithAbort,
  throwIfAborted,
} from '../../../core/mcp/transports/retry';
import { resolveConfinedPath, sanitizeChildEnv, validateHttpMcpUrl } from './security';
import type { LocalToolDefinition, LocalToolExecutionResult } from './shell-service';

export type LocalMcpTransportType = 'stdio' | 'http';

export interface LocalMcpServerConfig {
  id: string;
  name: string;
  transport: LocalMcpTransportType;
  enabled: boolean;
  readOnly: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  requireApproval?: boolean;
}

export interface LocalMcpServerStatus {
  id: string;
  name: string;
  transport: LocalMcpTransportType;
  enabled: boolean;
  readOnly: boolean;
  requireApproval: boolean;
  connected: boolean;
  toolCount: number;
  filteredWriteToolCount: number;
  hasHeaders: boolean;
  hasEnv: boolean;
  lastError: string | null;
  command?: string;
  url?: string;
}

export interface McpReadOnlyPreset {
  id: string;
  label: string;
  name: string;
  transport: LocalMcpTransportType;
  readOnly: true;
  requireApproval: false;
  command?: string;
  args?: string[];
  url?: string;
  headerPlaceholder?: string;
  envHint?: string;
  description: string;
}

export const MCP_READONLY_PRESETS: readonly McpReadOnlyPreset[] = [
  {
    id: 'github-readonly',
    label: 'GitHub (Read-Only)',
    name: 'github',
    transport: 'http',
    readOnly: true,
    requireApproval: false,
    url: 'https://api.githubcopilot.com/mcp/',
    headerPlaceholder: 'Authorization: Bearer ghp_your_readonly_token',
    description:
      'Inspect repos, PRs, issues, code search, and commits. All write/merge/push tools are blocked.',
  },
  {
    id: 'sentry-readonly',
    label: 'Sentry (Read-Only)',
    name: 'sentry',
    transport: 'http',
    readOnly: true,
    requireApproval: false,
    url: 'https://mcp.sentry.dev/mcp',
    headerPlaceholder: 'Authorization: Bearer sntrys_your_readonly_token',
    description:
      'Query Sentry issues, stack traces, events, and projects. All resolve/mutate tools are blocked.',
  },
  {
    id: 'cloudflare-readonly',
    label: 'Cloudflare (Read-Only)',
    name: 'cloudflare',
    transport: 'http',
    readOnly: true,
    requireApproval: false,
    url: 'https://docs.mcp.cloudflare.com/mcp',
    headerPlaceholder: 'Authorization: Bearer cf_readonly_token (optional for docs)',
    description:
      'Search Cloudflare docs or attach Cloudflare Observability / Workers MCP strictly read-only.',
  },
  {
    id: 'custom-readonly',
    label: 'Custom MCP (Read-Only)',
    name: 'custom-mcp',
    transport: 'http',
    readOnly: true,
    requireApproval: false,
    url: 'http://127.0.0.1:8080/mcp',
    headerPlaceholder: 'Authorization: Bearer your_token (optional)',
    description:
      'Connect any custom HTTP or stdio MCP server with automatic fail-closed read-only filtering.',
  },
];

const MUTATING_TOOL_VERBS = new Set([
  'create',
  'update',
  'delete',
  'remove',
  'destroy',
  'drop',
  'write',
  'edit',
  'patch',
  'put',
  'post',
  'push',
  'commit',
  'merge',
  'fork',
  'close',
  'reopen',
  'assign',
  'unassign',
  'add',
  'set',
  'enable',
  'disable',
  'deploy',
  'purge',
  'revoke',
  'rotate',
  'trigger',
  'resolve',
  'ignore',
  'mute',
  'exec',
  'execute',
  'run',
  'eval',
  'shell',
  'bash',
  'install',
  'uninstall',
  'upload',
  'publish',
  'send',
  'invite',
  'transfer',
  'archive',
  'unarchive',
  'rename',
  'move',
  'copy',
  'mkdir',
  'rm',
  'rmdir',
  'chmod',
  'chown',
  'kill',
  'restart',
  'stop',
  'start',
  'pause',
  'resume',
  'cancel',
  'rollback',
  'migrate',
  'seed',
  'reset',
  'clear',
  'flush',
  'sync',
  'import',
  'approve',
  'reject',
  'label',
  'comment',
  'reply',
  'submit',
  'review',
  'star',
  'unstar',
  'follow',
  'unfollow',
  'lock',
  'unlock',
  'modify',
  'mutate',
  'insert',
  'upsert',
  'append',
  'replace',
  'overwrite',
  'save',
  'apply',
  'dispatch',
  'rerun',
  'redeploy',
  'invalidate',
]);

const READ_ONLY_TOOL_VERBS = new Set([
  'get',
  'list',
  'read',
  'search',
  'find',
  'query',
  'fetch',
  'show',
  'describe',
  'inspect',
  'view',
  'check',
  'status',
  'health',
  'count',
  'stats',
  'metrics',
  'diff',
  'log',
  'logs',
  'trace',
  'traces',
  'events',
  'issues',
  'projects',
  'repos',
  'branches',
  'commits',
  'files',
  'tree',
  'blame',
  'info',
  'whoami',
  'me',
  'docs',
  'doc',
  'schema',
  'explain',
  'lookup',
  'ping',
  'version',
  'help',
  'browse',
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'glob',
  'stat',
  'download',
  'export',
  'preview',
  'summary',
  'summarize',
  'analyze',
  'audit',
  'report',
  'retrieve',
  'select',
  'scan',
  'resolve_id',
]);

function tokenizeToolName(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/**
 * Fail-closed read-only classifier for MCP tools.
 * Honors explicit MCP tool annotations first, then checks name tokens.
 */
export function isMcpToolReadOnly(tool: {
  name: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}): boolean {
  if (tool.annotations?.destructiveHint === true) return false;
  if (tool.annotations?.readOnlyHint === false) return false;

  const tokens = tokenizeToolName(tool.name);
  if (tokens.some((token) => MUTATING_TOOL_VERBS.has(token))) {
    return false;
  }

  if (tool.annotations?.readOnlyHint === true) return true;
  if (tokens.some((token) => READ_ONLY_TOOL_VERBS.has(token))) {
    return true;
  }

  // Fail closed when neither annotations nor tool name indicate read-only intent.
  return false;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface DiscoveredMcpTool {
  rawName: string;
  exposedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

interface StdioSession {
  process: ChildProcessWithoutNullStreams;
  buffer: string;
  bufferBytes: number;
  stderrChunks: Buffer[];
  stderrBytes: number;
  detached: boolean;
  closed: boolean;
  failed: boolean;
  killTimer?: ReturnType<typeof setTimeout>;
  nextId: number;
  pending: Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
}

interface ManagedServer {
  config: LocalMcpServerConfig;
  connected: boolean;
  lastError: string | null;
  tools: DiscoveredMcpTool[];
  filteredWriteToolCount: number;
  stdio?: StdioSession;
  httpSessionId?: string;
}

export interface LocalMcpManagerOptions {
  requestTimeoutMs?: number;
  shutdownGraceMs?: number;
  maxStdoutBufferBytes?: number;
  maxStderrBytes?: number;
}

export const MCP_REQUEST_TIMEOUT_MS = 20_000;
export const MCP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const STDIO_SHUTDOWN_GRACE_MS = 2_000;
const MAX_STDOUT_BUFFER_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;

export class LocalMcpManager {
  private readonly servers = new Map<string, ManagedServer>();
  private readonly shellRoot: string;
  private readonly requestTimeoutMs: number;
  private readonly shutdownGraceMs: number;
  private readonly maxStdoutBufferBytes: number;
  private readonly maxStderrBytes: number;
  private persistencePath: string | null = null;

  constructor(shellRoot: string, options?: LocalMcpManagerOptions) {
    this.shellRoot = shellRoot;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? MCP_REQUEST_TIMEOUT_MS;
    this.shutdownGraceMs = options?.shutdownGraceMs ?? STDIO_SHUTDOWN_GRACE_MS;
    this.maxStdoutBufferBytes = options?.maxStdoutBufferBytes ?? MAX_STDOUT_BUFFER_BYTES;
    this.maxStderrBytes = options?.maxStderrBytes ?? MAX_STDERR_BYTES;
  }

  async loadFromFile(filePath: string | null): Promise<void> {
    this.persistencePath = filePath;
    if (!filePath) return;
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { servers?: unknown }).servers)
          ? (parsed as { servers: unknown[] }).servers
          : [];
      for (const entry of list) {
        const normalized = normalizeMcpServerInput(entry);
        if (normalized) {
          this.servers.set(normalized.id, {
            config: normalized,
            connected: false,
            lastError: null,
            tools: [],
            filteredWriteToolCount: 0,
          });
          if (normalized.enabled) {
            await this.refreshServer(normalized.id).catch(() => undefined);
          }
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        console.warn(
          `[AI Studio++ Backend] Could not load MCP config file (${filePath}):`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  private async persistToFile(): Promise<void> {
    if (!this.persistencePath) return;
    try {
      const configs = [...this.servers.values()].map((entry) => entry.config);
      await fs.writeFile(
        this.persistencePath,
        `${JSON.stringify({ servers: configs }, null, 2)}\n`,
        'utf8',
      );
    } catch (error) {
      console.warn(
        `[AI Studio++ Backend] Could not persist MCP config file (${this.persistencePath}):`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  listServers(): LocalMcpServerStatus[] {
    return [...this.servers.values()].map((entry) => this.toServerStatus(entry));
  }

  /** Export non-secret MCP server definitions suitable for cloud backup (strips headers & env). */
  exportRedactedConfigs(): Array<Omit<LocalMcpServerConfig, 'headers' | 'env'>> {
    return [...this.servers.values()].map((entry) => {
      const { headers: _h, env: _e, ...safe } = entry.config;
      return {
        ...safe,
        args: Array.isArray(safe.args) ? [...safe.args] : undefined,
      };
    });
  }

  private toServerStatus(entry: ManagedServer): LocalMcpServerStatus {
    const requireApproval = entry.config.requireApproval !== false;
    return {
      id: entry.config.id,
      name: entry.config.name,
      transport: entry.config.transport,
      enabled: entry.config.enabled,
      readOnly: entry.config.readOnly,
      requireApproval,
      connected: entry.connected,
      toolCount: entry.tools.length,
      filteredWriteToolCount: entry.filteredWriteToolCount,
      hasHeaders: Boolean(entry.config.headers && Object.keys(entry.config.headers).length > 0),
      hasEnv: Boolean(entry.config.env && Object.keys(entry.config.env).length > 0),
      lastError: entry.lastError,
      command: entry.config.command,
      url: entry.config.url,
    };
  }

  getToolDefinitions(): LocalToolDefinition[] {
    const definitions: LocalToolDefinition[] = [];
    for (const entry of this.servers.values()) {
      if (!entry.config.enabled) continue;
      const isAutoReadOnly = entry.config.readOnly && entry.config.requireApproval === false;
      for (const tool of entry.tools) {
        if (
          entry.config.readOnly &&
          !isMcpToolReadOnly({
            name: tool.rawName,
            description: tool.description,
            annotations: tool.annotations,
          })
        ) {
          continue;
        }
        definitions.push({
          name: tool.exposedName,
          description: `[MCP${entry.config.readOnly ? ' Read-Only' : ''}: ${entry.config.name}] ${tool.description}`,
          provider: 'local-mcp',
          serverId: entry.config.id,
          risk: isAutoReadOnly ? 'read' : 'exec',
          requiresApproval: !isAutoReadOnly,
          parameters: normalizeToolParameters(tool.inputSchema),
        });
      }
    }
    return definitions;
  }

  async addServer(rawInput: unknown): Promise<LocalMcpServerStatus> {
    const config = normalizeMcpServerInput(rawInput);
    if (!config) {
      throw new Error(
        'Invalid MCP server configuration. Provide name, transport ("stdio" or "http"), and command or url.',
      );
    }
    if (config.transport === 'http' && config.url) {
      validateHttpMcpUrl(config.url);
    }
    if (this.servers.has(config.id)) {
      this.closeServerSession(this.servers.get(config.id)!);
    }
    const managed: ManagedServer = {
      config,
      connected: false,
      lastError: null,
      tools: [],
      filteredWriteToolCount: 0,
    };
    this.servers.set(config.id, managed);
    if (config.enabled) {
      await this.refreshServer(config.id).catch(() => undefined);
    }
    await this.persistToFile();
    return this.getServerStatus(config.id)!;
  }

  removeServer(id: string): boolean {
    const entry = this.servers.get(id);
    if (!entry) return false;
    this.closeServerSession(entry);
    this.servers.delete(id);
    void this.persistToFile();
    return true;
  }

  getServerStatus(id: string): LocalMcpServerStatus | null {
    const entry = this.servers.get(id);
    if (!entry) return null;
    return this.toServerStatus(entry);
  }

  async refreshServer(id: string): Promise<LocalMcpServerStatus> {
    const entry = this.servers.get(id);
    if (!entry) {
      throw new Error(`MCP server "${id}" was not found.`);
    }
    this.closeServerSession(entry);
    entry.lastError = null;
    entry.connected = false;
    entry.tools = [];
    entry.filteredWriteToolCount = 0;

    try {
      await this.rpcRequest(entry, 'initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'aistudio-plus-local-backend', version: '1.0.0' },
      });
      await this.rpcNotify(entry, 'notifications/initialized', {});
      const listResult = (await this.rpcRequest(entry, 'tools/list', {})) as {
        tools?: Array<{
          name?: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }>;
      };
      const rawTools = Array.isArray(listResult?.tools) ? listResult.tools : [];
      const prefix = sanitizeIdentifier(entry.config.name);
      const validTools = rawTools.filter(
        (
          item,
        ): item is {
          name: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        } => typeof item?.name === 'string' && item.name.length > 0,
      );

      let filteredWriteCount = 0;
      const acceptedTools: DiscoveredMcpTool[] = [];
      for (const item of validTools) {
        if (entry.config.readOnly && !isMcpToolReadOnly(item)) {
          filteredWriteCount += 1;
          continue;
        }
        acceptedTools.push({
          rawName: item.name,
          exposedName: `mcp_${prefix}_${sanitizeIdentifier(item.name)}`,
          description: typeof item.description === 'string' ? item.description : item.name,
          inputSchema:
            item.inputSchema && typeof item.inputSchema === 'object'
              ? item.inputSchema
              : { type: 'object', properties: {} },
          annotations: item.annotations,
        });
      }

      entry.tools = acceptedTools;
      entry.filteredWriteToolCount = filteredWriteCount;
      entry.connected = true;
    } catch (error) {
      entry.connected = false;
      entry.lastError = error instanceof Error ? error.message : String(error);
      this.closeServerSession(entry);
      throw error;
    }

    return this.getServerStatus(id)!;
  }

  async executeTool(
    exposedName: string,
    args: Record<string, unknown>,
    options: { approved: boolean },
  ): Promise<LocalToolExecutionResult> {
    const startedAt = Date.now();
    for (const entry of this.servers.values()) {
      if (!entry.config.enabled) continue;
      const found = entry.tools.find((tool) => tool.exposedName === exposedName);
      if (!found) continue;

      if (
        entry.config.readOnly &&
        !isMcpToolReadOnly({
          name: found.rawName,
          description: found.description,
          annotations: found.annotations,
        })
      ) {
        return {
          ok: false,
          name: exposedName,
          provider: 'local-mcp',
          summary: 'Blocked by Read-Only mode',
          detail: `MCP tool "${found.rawName}" on "${entry.config.name}" is blocked because this server is locked to Read-Only mode.`,
          durationMs: Date.now() - startedAt,
        };
      }

      const requiresApproval = !(entry.config.readOnly && entry.config.requireApproval === false);
      if (requiresApproval && !options.approved) {
        return {
          ok: false,
          name: exposedName,
          provider: 'local-mcp',
          summary: 'Approval required',
          detail: `MCP tool "${found.rawName}" on "${entry.config.name}" requires user approval.`,
          durationMs: Date.now() - startedAt,
        };
      }

      try {
        const isReadOnlyTool = isMcpToolReadOnly({
          name: found.rawName,
          description: found.description,
          annotations: found.annotations,
        });
        if (!entry.connected) {
          await this.refreshServer(entry.config.id);
        }
        const result = (await this.rpcRequest(
          entry,
          'tools/call',
          {
            name: found.rawName,
            arguments: args,
          },
          { retryOnAmbiguousFailure: isReadOnlyTool },
        )) as { content?: Array<{ type?: string; text?: string }>; isError?: boolean };

        const text = Array.isArray(result?.content)
          ? result.content
              .map((part) => (typeof part?.text === 'string' ? part.text : JSON.stringify(part)))
              .join('\n')
          : JSON.stringify(result ?? {});

        return {
          ok: !result?.isError,
          name: exposedName,
          provider: 'local-mcp',
          summary: result?.isError
            ? `MCP tool "${found.rawName}" returned an error`
            : `Executed MCP tool "${found.rawName}"`,
          detail: text,
          output: result,
          durationMs: Date.now() - startedAt,
        };
      } catch (error) {
        return {
          ok: false,
          name: exposedName,
          provider: 'local-mcp',
          summary: `MCP tool "${found.rawName}" failed`,
          detail: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt,
        };
      }
    }

    return {
      ok: false,
      name: exposedName,
      provider: 'local-mcp',
      summary: 'MCP tool not found',
      detail: `No connected MCP server exposes "${exposedName}".`,
      durationMs: Date.now() - startedAt,
    };
  }

  shutdownAll(): void {
    for (const entry of this.servers.values()) {
      this.closeServerSession(entry);
    }
  }

  private isStdioSessionAlive(session: StdioSession): boolean {
    const proc = session.process;
    return (
      !session.closed &&
      proc.exitCode === null &&
      proc.signalCode === null &&
      !proc.killed &&
      !proc.stdin.destroyed
    );
  }

  private appendStderr(session: StdioSession, chunk: Buffer | string): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    if (buf.byteLength === 0) return;
    if (this.maxStderrBytes <= 0) return;

    if (buf.byteLength >= this.maxStderrBytes) {
      const tail = Buffer.from(buf.subarray(buf.byteLength - this.maxStderrBytes));
      session.stderrChunks = [tail];
      session.stderrBytes = tail.byteLength;
      return;
    }

    session.stderrChunks.push(buf);
    session.stderrBytes += buf.byteLength;

    while (session.stderrBytes > this.maxStderrBytes && session.stderrChunks.length > 0) {
      const excess = session.stderrBytes - this.maxStderrBytes;
      const head = session.stderrChunks[0]!;
      if (head.byteLength <= excess) {
        session.stderrChunks.shift();
        session.stderrBytes -= head.byteLength;
      } else {
        session.stderrChunks[0] = head.subarray(excess);
        session.stderrBytes -= excess;
      }
    }
  }

  private getRecentStderr(session: StdioSession): string {
    if (session.stderrChunks.length === 0) return '';
    return Buffer.concat(session.stderrChunks).toString('utf8').trim();
  }

  private rejectPendingWaiters(session: StdioSession, error: Error): void {
    for (const waiter of session.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    session.pending.clear();
  }

  private handleStdioFailure(
    entry: ManagedServer,
    session: StdioSession,
    baseMessage: string,
    options?: { terminate?: boolean },
  ): void {
    const stderrTail = this.getRecentStderr(session);
    const fullMessage =
      stderrTail && !baseMessage.includes('Recent stderr:')
        ? `${baseMessage} Recent stderr: ${stderrTail}`
        : baseMessage;
    const isActiveSession = entry.stdio === session;
    session.failed = true;

    this.rejectPendingWaiters(session, new Error(fullMessage));

    if (isActiveSession) {
      entry.connected = false;
      entry.lastError = fullMessage;
      entry.stdio = undefined;
    }

    if (options?.terminate) {
      session.closed = true;
      this.terminateChildProcess(session);
    }
  }

  private handleStdoutOverflow(entry: ManagedServer, session: StdioSession): void {
    session.buffer = '';
    session.bufferBytes = 0;
    this.handleStdioFailure(
      entry,
      session,
      `MCP server "${entry.config.name}" stdout buffer exceeded maximum size (${this.maxStdoutBufferBytes} bytes).`,
      { terminate: true },
    );
  }

  private terminateChildProcess(session: StdioSession): void {
    const child = session.process;
    if (child.exitCode !== null || child.signalCode !== null) {
      if (session.killTimer) {
        clearTimeout(session.killTimer);
        session.killTimer = undefined;
      }
      return;
    }

    const sendSignal = (signal: NodeJS.Signals): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (session.detached && typeof child.pid === 'number' && child.pid > 0) {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        try {
          child.kill(signal);
        } catch {
          // Ignore kill error if process already exited.
        }
      }
    };

    try {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    } catch {
      // Ignore stdin close errors during shutdown.
    }

    sendSignal('SIGTERM');

    if (session.killTimer) {
      clearTimeout(session.killTimer);
    }
    const killTimer = setTimeout(() => {
      session.killTimer = undefined;
      sendSignal('SIGKILL');
    }, this.shutdownGraceMs);
    killTimer.unref();
    session.killTimer = killTimer;
  }

  private ensureStdioSession(entry: ManagedServer): StdioSession {
    if (entry.stdio) {
      if (this.isStdioSessionAlive(entry.stdio)) {
        return entry.stdio;
      }
      this.closeServerSession(entry);
    }
    if (!entry.config.command) {
      throw new Error(`MCP stdio server "${entry.config.name}" is missing a command.`);
    }
    const cwd = entry.config.cwd
      ? resolveConfinedPath(this.shellRoot, entry.config.cwd)
      : this.shellRoot;
    const detached = process.platform !== 'win32';
    const child = spawn(entry.config.command, entry.config.args ?? [], {
      cwd,
      detached,
      shell: false,
      env: sanitizeChildEnv(entry.config.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const session: StdioSession = {
      process: child,
      buffer: '',
      bufferBytes: 0,
      stderrChunks: [],
      stderrBytes: 0,
      detached,
      closed: false,
      failed: false,
      nextId: 1,
      pending: new Map(),
    };

    child.stderr.on('data', (chunk: Buffer | string) => {
      this.appendStderr(session, chunk);
    });
    child.stderr.on('error', () => {
      // Ignore stderr stream errors to prevent unhandled error events.
    });

    child.on('error', (error: Error) => {
      this.handleStdioFailure(
        entry,
        session,
        `MCP server "${entry.config.name}" process error: ${error.message}`,
        { terminate: true },
      );
    });

    child.stdin.on('error', (error: Error) => {
      if (session.closed) return;
      this.handleStdioFailure(
        entry,
        session,
        `MCP server "${entry.config.name}" stdin error: ${error.message}`,
        { terminate: true },
      );
    });

    child.stdout.on('error', (error: Error) => {
      if (session.closed) return;
      this.handleStdioFailure(
        entry,
        session,
        `MCP server "${entry.config.name}" stdout error: ${error.message}`,
        { terminate: true },
      );
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (session.closed) return;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      const firstNewlineInChunk = chunk.indexOf('\n');

      if (firstNewlineInChunk === -1) {
        if (session.bufferBytes + chunkBytes > this.maxStdoutBufferBytes) {
          this.handleStdoutOverflow(entry, session);
          return;
        }
        session.buffer += chunk;
        session.bufferBytes += chunkBytes;
        return;
      }

      const firstFrameBytes =
        session.bufferBytes + Buffer.byteLength(chunk.slice(0, firstNewlineInChunk), 'utf8');
      if (firstFrameBytes > this.maxStdoutBufferBytes) {
        this.handleStdoutOverflow(entry, session);
        return;
      }

      session.buffer += chunk;
      let newlineIdx = session.buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = session.buffer.slice(0, newlineIdx);
        if (Buffer.byteLength(rawLine, 'utf8') > this.maxStdoutBufferBytes) {
          this.handleStdoutOverflow(entry, session);
          return;
        }
        const line = rawLine.trim();
        session.buffer = session.buffer.slice(newlineIdx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as JsonRpcResponse;
            if (typeof msg.id === 'number' && session.pending.has(msg.id)) {
              const waiter = session.pending.get(msg.id)!;
              session.pending.delete(msg.id);
              clearTimeout(waiter.timer);
              if (msg.error) {
                waiter.reject(new Error(msg.error.message || 'MCP RPC error'));
              } else {
                waiter.resolve(msg.result);
              }
            }
          } catch {
            // Ignore non-JSON stdout noise from child process.
          }
        }
        newlineIdx = session.buffer.indexOf('\n');
      }

      session.bufferBytes = Buffer.byteLength(session.buffer, 'utf8');
      if (session.bufferBytes > this.maxStdoutBufferBytes) {
        this.handleStdoutOverflow(entry, session);
      }
    });

    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (session.killTimer) {
        clearTimeout(session.killTimer);
        session.killTimer = undefined;
      }

      const statusPart = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
      const stderrTail = this.getRecentStderr(session);
      const message = stderrTail
        ? `MCP server "${entry.config.name}" exited unexpectedly (${statusPart}). Recent stderr: ${stderrTail}`
        : `MCP server "${entry.config.name}" exited unexpectedly (${statusPart}).`;

      this.rejectPendingWaiters(session, new Error(message));

      if (entry.stdio === session) {
        entry.stdio = undefined;
        entry.connected = false;
        if (!session.failed && !session.closed) {
          entry.lastError = message;
        }
      }
    });

    entry.stdio = session;
    return session;
  }

  private async initializeHttpSession(
    entry: ManagedServer,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    entry.httpSessionId = undefined;
    await this.rpcRequest(
      entry,
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'aistudio-plus-local-backend', version: '1.0.0' },
      },
      {
        deadline,
        signal,
        allowSessionRecovery: false,
        retryOnAmbiguousFailure: true,
      },
    );
    await this.rpcNotify(entry, 'notifications/initialized', {}, { deadline, signal });
  }

  private async rpcRequest(
    entry: ManagedServer,
    method: string,
    params: Record<string, unknown>,
    options?: {
      deadline?: number;
      signal?: AbortSignal;
      retryOnAmbiguousFailure?: boolean;
      allowSessionRecovery?: boolean;
      maxResponseBytes?: number;
    },
  ): Promise<unknown> {
    if (entry.config.transport === 'stdio') {
      const session = this.ensureStdioSession(entry);
      const stdin = session.process.stdin;
      if (!stdin.writable || stdin.destroyed || stdin.writableEnded) {
        const message = `MCP server "${entry.config.name}" stdin is not writable.`;
        this.handleStdioFailure(entry, session, message, { terminate: true });
        throw new Error(message);
      }
      const id = session.nextId++;
      const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          session.pending.delete(id);
          reject(new Error(`MCP request "${method}" timed out.`));
        }, this.requestTimeoutMs);
        session.pending.set(id, { resolve, reject, timer });
        try {
          stdin.write(payload, 'utf8', (writeError) => {
            if (!writeError) return;
            const message = `Failed to write MCP request "${method}" to "${entry.config.name}": ${writeError.message}`;
            const waiter = session.pending.get(id);
            if (waiter) {
              session.pending.delete(id);
              clearTimeout(waiter.timer);
              waiter.reject(new Error(message));
            }
            this.handleStdioFailure(entry, session, message, { terminate: true });
          });
        } catch (syncError) {
          const errText = syncError instanceof Error ? syncError.message : String(syncError);
          const message = `Failed to write MCP request "${method}" to "${entry.config.name}": ${errText}`;
          const waiter = session.pending.get(id);
          if (waiter) {
            session.pending.delete(id);
            clearTimeout(waiter.timer);
            waiter.reject(new Error(message));
          }
          this.handleStdioFailure(entry, session, message, { terminate: true });
        }
      });
    }

    if (!entry.config.url) {
      throw new McpTransportError(
        'mcp_endpoint_missing',
        `MCP HTTP server "${entry.config.name}" is missing a URL.`,
        { retryable: false },
      );
    }
    const targetUrl = validateHttpMcpUrl(entry.config.url);
    const deadline = options?.deadline ?? Date.now() + this.requestTimeoutMs;
    const maxResponseBytes = options?.maxResponseBytes ?? MCP_MAX_RESPONSE_BYTES;
    const allowSessionRecovery = options?.allowSessionRecovery ?? true;
    const canRetryAmbiguous = isAmbiguousRetryAllowed(method, options?.retryOnAmbiguousFailure);

    let retryAttempt = 0;
    let sessionRecovered = false;

    while (true) {
      throwIfAborted(options?.signal);
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new McpTransportError(
          'mcp_transport_timeout',
          `MCP request "${method}" exceeded ${this.requestTimeoutMs} ms.`,
        );
      }

      const sentSessionId = entry.httpSessionId;
      const controller = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => controller.abort(options?.signal?.reason);
      if (options?.signal?.aborted) {
        onCallerAbort();
      } else {
        options?.signal?.addEventListener('abort', onCallerAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, remainingMs);

      let response: Response;
      try {
        response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(entry.config.headers ?? {}),
            ...(sentSessionId ? { 'Mcp-Session-Id': sentSessionId } : {}),
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: Date.now(),
            method,
            params,
          }),
          signal: controller.signal,
        });
      } catch (err) {
        if (options?.signal?.aborted) throwIfAborted(options.signal);
        if (timedOut) {
          throw new McpTransportError(
            'mcp_transport_timeout',
            `MCP request "${method}" exceeded ${this.requestTimeoutMs} ms.`,
          );
        }
        if (err instanceof TypeError) {
          throw new McpTransportError(
            'mcp_network_error',
            `Cannot reach MCP HTTP server "${entry.config.name}": ${err.message}`,
            { retryable: true },
          );
        }
        throw err;
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onCallerAbort);
      }

      if (!response.ok) {
        const status = response.status;
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        await response.body?.cancel().catch(() => undefined);

        if (isSessionExpiredHttpStatus(status) && sentSessionId && method !== 'initialize') {
          entry.httpSessionId = undefined;
          if (allowSessionRecovery && !sessionRecovered) {
            sessionRecovered = true;
            await this.initializeHttpSession(entry, deadline, options?.signal);
            continue;
          }
          throw new McpTransportError('mcp_http_error', `MCP HTTP server returned ${status}.`, {
            retryable: false,
            status,
          });
        }

        const retryable = isRetryableHttpStatus(status);
        const shouldRetry = status === 429 || (status >= 500 && canRetryAmbiguous);
        if (shouldRetry && retryAttempt < MCP_DEFAULT_MAX_RETRY_ATTEMPTS) {
          const delayMs = computeRetryDelayMs({
            attempt: retryAttempt,
            retryAfterMs,
            remainingMs: deadline - Date.now(),
          });
          if (delayMs !== null) {
            await sleepWithAbort(delayMs, options?.signal);
            retryAttempt += 1;
            continue;
          }
        }

        throw new McpTransportError('mcp_http_error', `MCP HTTP server returned ${status}.`, {
          retryable,
          status,
          retryAfterMs,
        });
      }
      const sessionId = response.headers.get('Mcp-Session-Id');
      if (sessionId) entry.httpSessionId = sessionId;

      const contentType = response.headers.get('content-type') ?? '';
      const rawText = await readResponseTextWithLimit(response, maxResponseBytes, undefined, {
        deadline,
        signal: options?.signal,
      });
      const payloadText = contentType.includes('text/event-stream')
        ? extractLastSseData(rawText)
        : rawText;
      const rpc = JSON.parse(payloadText) as JsonRpcResponse;
      if (rpc.error) {
        throw new Error(rpc.error.message || 'MCP HTTP RPC error.');
      }
      return rpc.result;
    }
  }

  private async rpcNotify(
    entry: ManagedServer,
    method: string,
    params: Record<string, unknown>,
    options?: {
      deadline?: number;
      signal?: AbortSignal;
      maxResponseBytes?: number;
    },
  ): Promise<void> {
    if (entry.config.transport === 'stdio') {
      const session = this.ensureStdioSession(entry);
      const stdin = session.process.stdin;
      if (!stdin.writable || stdin.destroyed || stdin.writableEnded) {
        const message = `MCP server "${entry.config.name}" stdin is not writable.`;
        this.handleStdioFailure(entry, session, message, { terminate: true });
        throw new Error(message);
      }
      const payload = `${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`;
      await new Promise<void>((resolve, reject) => {
        try {
          stdin.write(payload, 'utf8', (writeError) => {
            if (writeError) {
              const message = `Failed to write MCP notification "${method}" to "${entry.config.name}": ${writeError.message}`;
              this.handleStdioFailure(entry, session, message, { terminate: true });
              reject(new Error(message));
              return;
            }
            resolve();
          });
        } catch (syncError) {
          const errText = syncError instanceof Error ? syncError.message : String(syncError);
          const message = `Failed to write MCP notification "${method}" to "${entry.config.name}": ${errText}`;
          this.handleStdioFailure(entry, session, message, { terminate: true });
          reject(new Error(message));
        }
      });
      return;
    }
    if (!entry.config.url) return;
    const targetUrl = validateHttpMcpUrl(entry.config.url);
    const deadline = options?.deadline ?? Date.now() + this.requestTimeoutMs;
    const maxResponseBytes = options?.maxResponseBytes ?? MCP_MAX_RESPONSE_BYTES;

    let retryAttempt = 0;

    while (true) {
      throwIfAborted(options?.signal);
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new McpTransportError(
          'mcp_transport_timeout',
          `MCP notification "${method}" exceeded ${this.requestTimeoutMs} ms.`,
        );
      }

      const controller = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => controller.abort(options?.signal?.reason);
      if (options?.signal?.aborted) {
        onCallerAbort();
      } else {
        options?.signal?.addEventListener('abort', onCallerAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, remainingMs);

      let response: Response;
      try {
        response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(entry.config.headers ?? {}),
            ...(entry.httpSessionId ? { 'Mcp-Session-Id': entry.httpSessionId } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', method, params }),
          signal: controller.signal,
        });
      } catch (err) {
        if (options?.signal?.aborted) throwIfAborted(options.signal);
        if (timedOut) {
          throw new McpTransportError(
            'mcp_transport_timeout',
            `MCP notification "${method}" exceeded ${this.requestTimeoutMs} ms.`,
          );
        }
        if (err instanceof TypeError) {
          throw new McpTransportError(
            'mcp_network_error',
            `Cannot reach MCP HTTP server "${entry.config.name}": ${err.message}`,
            { retryable: true },
          );
        }
        throw err;
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onCallerAbort);
      }

      if (!response.ok) {
        const status = response.status;
        const retryable = isRetryableHttpStatus(status);
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        await response.body?.cancel().catch(() => undefined);

        if (retryable && retryAttempt < MCP_DEFAULT_MAX_RETRY_ATTEMPTS) {
          const delayMs = computeRetryDelayMs({
            attempt: retryAttempt,
            retryAfterMs,
            remainingMs: deadline - Date.now(),
          });
          if (delayMs !== null) {
            await sleepWithAbort(delayMs, options?.signal);
            retryAttempt += 1;
            continue;
          }
        }

        throw new McpTransportError('mcp_http_error', `MCP HTTP server returned ${status}.`, {
          retryable,
          status,
          retryAfterMs,
        });
      }

      try {
        await readResponseTextWithLimit(response, maxResponseBytes, undefined, {
          deadline,
          signal: options?.signal,
        });
      } finally {
        await response.body?.cancel().catch(() => undefined);
      }
      return;
    }
  }

  private closeServerSession(entry: ManagedServer): void {
    const session = entry.stdio;
    if (session) {
      session.closed = true;
      entry.stdio = undefined;
      this.rejectPendingWaiters(session, new Error('MCP server closed.'));
      this.terminateChildProcess(session);
    }
    entry.httpSessionId = undefined;
  }
}

function normalizeMcpServerInput(value: unknown): LocalMcpServerConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const transport = raw.transport === 'stdio' || raw.transport === 'http' ? raw.transport : null;
  if (!name || !transport) return null;
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : crypto.randomUUID();
  const enabled = raw.enabled !== false;
  const readOnly = raw.readOnly === true;
  const requireApproval =
    typeof raw.requireApproval === 'boolean' ? raw.requireApproval : !readOnly;

  if (transport === 'stdio') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : '';
    if (!command) return null;
    const args = Array.isArray(raw.args)
      ? raw.args.filter((item): item is string => typeof item === 'string')
      : [];
    const cwd =
      typeof raw.cwd === 'string' && raw.cwd.trim().length > 0 ? raw.cwd.trim() : undefined;
    const env = normalizeStringMap(raw.env);
    return { id, name, transport, enabled, readOnly, command, args, cwd, env, requireApproval };
  }

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) return null;
  const headers = normalizeStringMap(raw.headers);
  return { id, name, transport, enabled, readOnly, url, headers, requireApproval };
}

function normalizeStringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') result[k] = v;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function sanitizeIdentifier(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'tool'
  );
}

function normalizeToolParameters(
  schema: Record<string, unknown>,
): LocalToolDefinition['parameters'] {
  const properties: LocalToolDefinition['parameters']['properties'] = {};
  const rawProps =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  for (const [key, value] of Object.entries(rawProps)) {
    if (!value || typeof value !== 'object') continue;
    const prop = value as Record<string, unknown>;
    const type = typeof prop.type === 'string' ? prop.type : 'string';
    const description = typeof prop.description === 'string' ? prop.description : key;
    properties[key] = { type, description };
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    type: 'object',
    properties:
      Object.keys(properties).length > 0
        ? properties
        : { input: { type: 'string', description: 'Optional input argument.' } },
    ...(required && required.length > 0 ? { required } : {}),
  };
}

function extractLastSseData(raw: string): string {
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter((line) => line.length > 0 && line !== '[DONE]');
  if (dataLines.length === 0) {
    throw new Error('MCP SSE response did not contain a JSON-RPC payload.');
  }
  return dataLines[dataLines.length - 1]!;
}
