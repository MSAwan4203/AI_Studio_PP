import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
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

export class McpValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpValidationError';
  }
}

export interface LocalMcpRestoreResult {
  restoredCount: number;
  removedCount: number;
  preservedSecretServerIds: string[];
  serversNeedingCredentials: string[];
  servers: LocalMcpServerStatus[];
}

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

export const MCP_REQUEST_TIMEOUT_MS = 20_000;
export const MCP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class LocalMcpManager {
  private readonly servers = new Map<string, ManagedServer>();
  private readonly shellRoot: string;
  private persistencePath: string | null = null;
  private mutationQueue: Promise<void> = Promise.resolve();
  private persistQueue: Promise<void> = Promise.resolve();

  constructor(shellRoot: string) {
    this.shellRoot = shellRoot;
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation, operation);
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private enqueuePersist(operation: () => Promise<void>): Promise<void> {
    const run = this.persistQueue.then(operation, operation);
    this.persistQueue = run.catch(() => undefined);
    return run;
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

  private persistToFile(): Promise<void> {
    const targetPath = this.persistencePath;
    if (!targetPath) return Promise.resolve();
    const configs = [...this.servers.values()].map((entry) => entry.config);
    const payload = `${JSON.stringify({ servers: configs }, null, 2)}\n`;
    return this.enqueuePersist(async () => {
      const dir = path.dirname(targetPath);
      const base = path.basename(targetPath);
      const tempPath = path.join(
        dir,
        `.${base}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`,
      );
      let handle: fs.FileHandle | null = null;
      try {
        handle = await fs.open(tempPath, 'w', 0o600);
        await handle.writeFile(payload, 'utf8');
        await handle.sync();
        await handle.close();
        handle = null;
        await fs.rename(tempPath, targetPath);
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => undefined);
        }
        await fs.unlink(tempPath).catch(() => undefined);
        throw error;
      }
    });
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
      throw new McpValidationError(
        'Invalid MCP server configuration. Provide name, transport ("stdio" or "http"), and command or url.',
      );
    }
    if (config.transport === 'http' && config.url) {
      try {
        validateHttpMcpUrl(config.url);
      } catch (error) {
        throw new McpValidationError(error instanceof Error ? error.message : String(error));
      }
    }

    await this.enqueueMutation(async () => {
      const previous = this.servers.get(config.id);
      const managed: ManagedServer = {
        config,
        connected: false,
        lastError: null,
        tools: [],
        filteredWriteToolCount: 0,
      };
      this.servers.set(config.id, managed);
      try {
        await this.persistToFile();
      } catch (error) {
        if (previous) {
          this.servers.set(config.id, previous);
        } else {
          this.servers.delete(config.id);
        }
        throw error;
      }
      if (previous) {
        this.closeServerSession(previous);
      }
    });

    if (config.enabled) {
      await this.refreshServer(config.id).catch(() => undefined);
    }
    return this.getServerStatus(config.id)!;
  }

  async removeServer(id: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const entry = this.servers.get(id);
      if (!entry) return false;
      this.servers.delete(id);
      try {
        await this.persistToFile();
      } catch (error) {
        this.servers.set(id, entry);
        throw error;
      }
      this.closeServerSession(entry);
      return true;
    });
  }

  async restoreRedactedServers(rawServers: unknown): Promise<LocalMcpRestoreResult> {
    if (!Array.isArray(rawServers)) {
      throw new McpValidationError('Snapshot must include an "mcpServers" array.');
    }
    if (rawServers.length > 50) {
      throw new McpValidationError('Snapshot cannot include more than 50 MCP servers.');
    }

    const validatedConfigs: LocalMcpServerConfig[] = [];
    const seenIds = new Set<string>();
    for (let index = 0; index < rawServers.length; index += 1) {
      const item = rawServers[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new McpValidationError(`Invalid MCP server entry at index ${index}.`);
      }
      const obj = item as Record<string, unknown>;
      // Never accept untrusted secret fields (headers/env) from cloud restore payloads.
      const redactedInput = {
        id: obj.id,
        name: obj.name,
        transport: obj.transport,
        enabled: obj.enabled !== false,
        readOnly: obj.readOnly !== false,
        requireApproval: obj.readOnly === false ? true : false,
        command: obj.command,
        args: obj.args,
        cwd: obj.cwd,
        url: obj.url,
      };
      const config = normalizeMcpServerInput(redactedInput);
      if (!config) {
        throw new McpValidationError(`Invalid MCP server configuration at index ${index}.`);
      }
      if (config.transport === 'http' && config.url) {
        try {
          validateHttpMcpUrl(config.url);
        } catch (error) {
          throw new McpValidationError(error instanceof Error ? error.message : String(error));
        }
      }
      if (seenIds.has(config.id)) {
        throw new McpValidationError(`Duplicate MCP server ID "${config.id}" in restore payload.`);
      }
      seenIds.add(config.id);
      validatedConfigs.push(config);
    }

    const {
      restoredCount,
      removedCount,
      preservedSecretServerIds,
      serversNeedingCredentials,
      enabledIds,
    } = await this.enqueueMutation(async () => {
      const previousEntries = new Map(this.servers);
      const nextEntries = new Map<string, ManagedServer>();
      const preservedIds: string[] = [];
      const needingCredentials: string[] = [];

      for (const incomingConfig of validatedConfigs) {
        const existing = previousEntries.get(incomingConfig.id);
        const mergedConfig: LocalMcpServerConfig = { ...incomingConfig };
        let preservedSecret = false;

        if (
          mergedConfig.transport === 'http' &&
          existing?.config.headers &&
          Object.keys(existing.config.headers).length > 0
        ) {
          mergedConfig.headers = { ...existing.config.headers };
          preservedSecret = true;
        } else if (
          mergedConfig.transport === 'stdio' &&
          existing?.config.env &&
          Object.keys(existing.config.env).length > 0
        ) {
          mergedConfig.env = { ...existing.config.env };
          preservedSecret = true;
        }

        if (preservedSecret) {
          preservedIds.push(mergedConfig.id);
        } else {
          needingCredentials.push(mergedConfig.name);
        }

        nextEntries.set(mergedConfig.id, {
          config: mergedConfig,
          connected: false,
          lastError: null,
          tools: [],
          filteredWriteToolCount: 0,
        });
      }

      let removed = 0;
      for (const id of previousEntries.keys()) {
        if (!nextEntries.has(id)) removed += 1;
      }

      this.servers.clear();
      for (const [id, entry] of nextEntries) {
        this.servers.set(id, entry);
      }

      try {
        await this.persistToFile();
      } catch (error) {
        this.servers.clear();
        for (const [id, entry] of previousEntries) {
          this.servers.set(id, entry);
        }
        throw error;
      }

      for (const entry of previousEntries.values()) {
        this.closeServerSession(entry);
      }

      const enabled = [...nextEntries.values()]
        .filter((entry) => entry.config.enabled)
        .map((entry) => entry.config.id);

      return {
        restoredCount: nextEntries.size,
        removedCount: removed,
        preservedSecretServerIds: preservedIds,
        serversNeedingCredentials: needingCredentials,
        enabledIds: enabled,
      };
    });

    for (const id of enabledIds) {
      await this.refreshServer(id).catch(() => undefined);
    }

    return {
      restoredCount,
      removedCount,
      preservedSecretServerIds,
      serversNeedingCredentials,
      servers: this.listServers(),
    };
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

  private ensureStdioSession(entry: ManagedServer): StdioSession {
    if (entry.stdio && !entry.stdio.process.killed) return entry.stdio;
    if (!entry.config.command) {
      throw new Error(`MCP stdio server "${entry.config.name}" is missing a command.`);
    }
    const cwd = entry.config.cwd
      ? resolveConfinedPath(this.shellRoot, entry.config.cwd)
      : this.shellRoot;
    const child = spawn(entry.config.command, entry.config.args ?? [], {
      cwd,
      shell: false,
      env: sanitizeChildEnv(entry.config.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const session: StdioSession = {
      process: child,
      buffer: '',
      nextId: 1,
      pending: new Map(),
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      session.buffer += chunk;
      let newlineIdx = session.buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = session.buffer.slice(0, newlineIdx).trim();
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
    });

    child.on('exit', () => {
      entry.connected = false;
      for (const waiter of session.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`MCP server "${entry.config.name}" exited unexpectedly.`));
      }
      session.pending.clear();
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
      const id = session.nextId++;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          session.pending.delete(id);
          reject(new Error(`MCP request "${method}" timed out.`));
        }, MCP_REQUEST_TIMEOUT_MS);
        session.pending.set(id, { resolve, reject, timer });
        session.process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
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
    const deadline = options?.deadline ?? Date.now() + MCP_REQUEST_TIMEOUT_MS;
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
          `MCP request "${method}" exceeded ${MCP_REQUEST_TIMEOUT_MS} ms.`,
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
            `MCP request "${method}" exceeded ${MCP_REQUEST_TIMEOUT_MS} ms.`,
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
      session.process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      return;
    }
    if (!entry.config.url) return;
    const targetUrl = validateHttpMcpUrl(entry.config.url);
    const deadline = options?.deadline ?? Date.now() + MCP_REQUEST_TIMEOUT_MS;
    const maxResponseBytes = options?.maxResponseBytes ?? MCP_MAX_RESPONSE_BYTES;

    let retryAttempt = 0;

    while (true) {
      throwIfAborted(options?.signal);
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new McpTransportError(
          'mcp_transport_timeout',
          `MCP notification "${method}" exceeded ${MCP_REQUEST_TIMEOUT_MS} ms.`,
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
            `MCP notification "${method}" exceeded ${MCP_REQUEST_TIMEOUT_MS} ms.`,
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
    if (entry.stdio) {
      for (const waiter of entry.stdio.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('MCP server closed.'));
      }
      entry.stdio.pending.clear();
      try {
        entry.stdio.process.kill('SIGTERM');
      } catch {
        // Ignore kill error if process already exited.
      }
      entry.stdio = undefined;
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
