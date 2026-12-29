import type { LocalBackendClientConfig } from './config';

export type LocalBackendClientErrorCode =
  | 'http_error'
  | 'unreachable'
  | 'pairing_token_mismatch'
  | 'offline'
  | 'tool_request_failed'
  | 'mcp_add_failed'
  | 'mcp_remove_failed'
  | 'mcp_refresh_failed'
  | 'chat_failed'
  | 'stream_failed';

export class LocalBackendClientError extends Error {
  readonly code: LocalBackendClientErrorCode;
  readonly status?: number;
  readonly fromServer: boolean;

  constructor(
    code: LocalBackendClientErrorCode,
    message: string,
    options?: { status?: number; fromServer?: boolean },
  ) {
    super(message);
    this.name = 'LocalBackendClientError';
    this.code = code;
    this.status = options?.status;
    this.fromServer = options?.fromServer === true;
  }
}

export interface LocalBackendHealthResponse {
  ok: boolean;
  reachable: boolean;
  authorized: boolean;
  geminiApiKeyConfigured: boolean;
  service?: string;
  version?: string;
  error?: string;
  errorCode?: LocalBackendClientErrorCode;
  errorStatus?: number;
}

export interface LocalBackendMcpServerStatus {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  readOnly?: boolean;
  requireApproval?: boolean;
  connected: boolean;
  toolCount: number;
  filteredWriteToolCount?: number;
  hasHeaders?: boolean;
  hasEnv?: boolean;
  lastError: string | null;
  command?: string;
  url?: string;
}

export interface LocalBackendToolDefinition {
  name: string;
  description: string;
  provider: 'local-shell' | 'local-mcp';
  serverId?: string;
  risk: 'read' | 'write' | 'exec';
  requiresApproval: boolean;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; items?: { type: string } }>;
    required?: string[];
  };
}

export interface LocalBackendStatusResponse {
  ok: boolean;
  reachable: boolean;
  authorized: boolean;
  geminiApiKeyConfigured: boolean;
  shellRoot?: string;
  defaultModel?: string;
  models?: string[];
  mcpServers: LocalBackendMcpServerStatus[];
  toolCount: number;
  error?: string;
  errorCode?: LocalBackendClientErrorCode;
  errorStatus?: number;
}

export interface LocalBackendPendingApproval {
  callId: string;
  name: string;
  provider: 'local-shell' | 'local-mcp';
  arguments: Record<string, unknown>;
  risk: 'read' | 'write' | 'exec';
}

export interface LocalBackendToolResultEvent {
  callId: string;
  ok: boolean;
  name: string;
  provider: 'local-shell' | 'local-mcp';
  summary: string;
  detail: string;
  output?: unknown;
  truncated?: boolean;
  durationMs: number;
}

export interface LocalBackendChatStreamCallbacks {
  onReady?(requestId: string): void;
  onTextChunk?(delta: string, fullText: string): void;
  onReasoningChunk?(delta: string, fullReasoning: string): void;
  onToolCall?(call: {
    callId: string;
    name: string;
    provider: string;
    arguments: Record<string, unknown>;
    risk: string;
  }): void;
  onToolApprovalRequired?(approval: LocalBackendPendingApproval): void;
  onToolResult?(result: LocalBackendToolResultEvent): void;
}

export interface LocalBackendChatStreamResult {
  fullText: string;
  fullReasoning: string;
  model: string;
  pendingApprovals: LocalBackendPendingApproval[];
}

function authHeaders(config: LocalBackendClientConfig): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(config.pairingToken ? { Authorization: `Bearer ${config.pairingToken}` } : {}),
  };
}

export async function checkLocalBackendHealth(
  config: LocalBackendClientConfig,
  signal?: AbortSignal,
): Promise<LocalBackendHealthResponse> {
  try {
    const response = await fetch(`${config.baseUrl}/api/health`, {
      method: 'GET',
      headers: config.pairingToken ? { Authorization: `Bearer ${config.pairingToken}` } : undefined,
      signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        error: `Local backend returned HTTP ${response.status}.`,
        errorCode: 'http_error',
        errorStatus: response.status,
      };
    }
    const data = (await response.json()) as Record<string, unknown>;
    return {
      ok: data.ok === true,
      reachable: true,
      authorized: data.authorized === true,
      geminiApiKeyConfigured: data.geminiApiKeyConfigured === true,
      service: typeof data.service === 'string' ? data.service : undefined,
      version: typeof data.version === 'string' ? data.version : undefined,
    };
  } catch (error) {
    return {
      ok: false,
      reachable: false,
      authorized: false,
      geminiApiKeyConfigured: false,
      error: error instanceof Error ? error.message : 'Unable to reach local backend.',
      errorCode: 'unreachable',
    };
  }
}

export async function fetchLocalBackendStatus(
  config: LocalBackendClientConfig,
  signal?: AbortSignal,
): Promise<LocalBackendStatusResponse> {
  try {
    const response = await fetch(`${config.baseUrl}/api/status`, {
      method: 'GET',
      headers: authHeaders(config),
      signal,
    });
    if (response.status === 401) {
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
        error: 'Pairing token mismatch. Copy the token printed by the local backend.',
        errorCode: 'pairing_token_mismatch',
        errorStatus: 401,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
        error: `Local backend returned HTTP ${response.status}.`,
        errorCode: 'http_error',
        errorStatus: response.status,
      };
    }
    const data = (await response.json()) as Record<string, unknown>;
    return {
      ok: data.ok === true,
      reachable: true,
      authorized: true,
      geminiApiKeyConfigured: data.geminiApiKeyConfigured === true,
      shellRoot: typeof data.shellRoot === 'string' ? data.shellRoot : undefined,
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel : undefined,
      models: Array.isArray(data.models) ? (data.models as string[]) : undefined,
      mcpServers: Array.isArray(data.mcpServers)
        ? (data.mcpServers as LocalBackendMcpServerStatus[])
        : [],
      toolCount: typeof data.toolCount === 'number' ? data.toolCount : 0,
    };
  } catch (error) {
    return {
      ok: false,
      reachable: false,
      authorized: false,
      geminiApiKeyConfigured: false,
      mcpServers: [],
      toolCount: 0,
      error: error instanceof Error ? error.message : 'Local backend is offline.',
      errorCode: 'offline',
    };
  }
}

export async function listLocalBackendTools(
  config: LocalBackendClientConfig,
  signal?: AbortSignal,
): Promise<LocalBackendToolDefinition[]> {
  if (!config.pairingToken) return [];
  try {
    const response = await fetch(`${config.baseUrl}/api/tools`, {
      method: 'GET',
      headers: authHeaders(config),
      signal,
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { tools?: LocalBackendToolDefinition[] };
    return Array.isArray(data.tools) ? data.tools : [];
  } catch {
    return [];
  }
}

export async function executeLocalBackendTool(
  config: LocalBackendClientConfig,
  payload: { name: string; arguments: Record<string, unknown>; approved: boolean },
  signal?: AbortSignal,
): Promise<LocalBackendToolResultEvent> {
  const response = await fetch(`${config.baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(payload),
    signal,
  });
  const data = (await response.json()) as {
    ok?: boolean;
    result?: LocalBackendToolResultEvent;
    error?: string;
  };
  if (!response.ok || !data.result) {
    const fromServer = typeof data.error === 'string' && data.error.length > 0;
    throw new LocalBackendClientError(
      'tool_request_failed',
      fromServer ? data.error! : `Local backend tool request failed (HTTP ${response.status}).`,
      { status: response.status, fromServer },
    );
  }
  return data.result;
}

export async function addLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  server: Record<string, unknown>,
): Promise<LocalBackendMcpServerStatus> {
  const response = await fetch(`${config.baseUrl}/api/mcp/servers`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(server),
  });
  const data = (await response.json()) as {
    ok?: boolean;
    server?: LocalBackendMcpServerStatus;
    error?: string;
  };
  if (!response.ok || !data.server) {
    const fromServer = typeof data.error === 'string' && data.error.length > 0;
    throw new LocalBackendClientError(
      'mcp_add_failed',
      fromServer ? data.error! : `Failed to add MCP server (HTTP ${response.status}).`,
      { status: response.status, fromServer },
    );
  }
  return data.server;
}

export async function removeLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  id: string,
): Promise<void> {
  const response = await fetch(`${config.baseUrl}/api/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(config),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    const fromServer = typeof data.error === 'string' && data.error.length > 0;
    throw new LocalBackendClientError(
      'mcp_remove_failed',
      fromServer ? data.error! : `Failed to remove MCP server (HTTP ${response.status}).`,
      { status: response.status, fromServer },
    );
  }
}

export async function refreshLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  id: string,
): Promise<LocalBackendMcpServerStatus> {
  const response = await fetch(
    `${config.baseUrl}/api/mcp/servers/${encodeURIComponent(id)}/refresh`,
    {
      method: 'POST',
      headers: authHeaders(config),
    },
  );
  const data = (await response.json()) as {
    ok?: boolean;
    server?: LocalBackendMcpServerStatus;
    error?: string;
  };
  if (!response.ok || !data.server) {
    const fromServer = typeof data.error === 'string' && data.error.length > 0;
    throw new LocalBackendClientError(
      'mcp_refresh_failed',
      fromServer ? data.error! : `Failed to refresh MCP server (HTTP ${response.status}).`,
      { status: response.status, fromServer },
    );
  }
  return data.server;
}

export async function streamLocalBackendChat(
  config: LocalBackendClientConfig,
  payload: {
    requestId: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    systemInstruction?: string;
    model?: string;
    thinkingLevel?: string;
    enableLocalTools?: boolean;
    approvedCalls?: Array<{ callId: string; name: string; arguments: Record<string, unknown> }>;
  },
  callbacks: LocalBackendChatStreamCallbacks,
  signal: AbortSignal,
): Promise<LocalBackendChatStreamResult> {
  const response = await fetch(`${config.baseUrl}/api/chat/stream`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const errPayload = (await response.json().catch(() => ({}))) as { error?: string };
    const fromServer = typeof errPayload.error === 'string' && errPayload.error.length > 0;
    throw new LocalBackendClientError(
      'chat_failed',
      fromServer
        ? errPayload.error!
        : `Local backend chat failed with HTTP ${response.status}. Check that the local server is running and paired.`,
      { status: response.status, fromServer },
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let fullReasoning = '';
  let model = payload.model || config.model;
  let pendingApprovals: LocalBackendPendingApproval[] = [];

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');

        const parsed = parseSseBlock(block);
        if (!parsed) continue;
        const { event, data } = parsed;

        if (event === 'ready' && typeof data.requestId === 'string') {
          callbacks.onReady?.(data.requestId);
        } else if (event === 'text' && typeof data.text === 'string') {
          fullText += data.text;
          callbacks.onTextChunk?.(data.text, fullText);
        } else if (event === 'reasoning' && typeof data.text === 'string') {
          fullReasoning += data.text;
          callbacks.onReasoningChunk?.(data.text, fullReasoning);
        } else if (event === 'tool_call') {
          callbacks.onToolCall?.({
            callId: String(data.callId ?? ''),
            name: String(data.name ?? ''),
            provider: String(data.provider ?? 'local-shell'),
            arguments:
              data.arguments && typeof data.arguments === 'object'
                ? (data.arguments as Record<string, unknown>)
                : {},
            risk: String(data.risk ?? 'read'),
          });
        } else if (event === 'tool_approval_required') {
          const approval = data as unknown as LocalBackendPendingApproval;
          pendingApprovals = [...pendingApprovals, approval];
          callbacks.onToolApprovalRequired?.(approval);
        } else if (event === 'tool_result') {
          callbacks.onToolResult?.(data as unknown as LocalBackendToolResultEvent);
        } else if (event === 'error') {
          const fromServer = typeof data.error === 'string' && data.error.length > 0;
          throw new LocalBackendClientError(
            'stream_failed',
            fromServer ? (data.error as string) : 'Local backend stream failed.',
            { fromServer },
          );
        } else if (event === 'done') {
          if (typeof data.model === 'string') model = data.model;
          if (Array.isArray(data.pendingApprovals)) {
            pendingApprovals = data.pendingApprovals as LocalBackendPendingApproval[];
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { fullText, fullReasoning, model, pendingApprovals };
}

function parseSseBlock(block: string): { event: string; data: Record<string, unknown> } | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim());
    }
  }
  if (dataLines.length === 0) return null;
  try {
    const parsed = JSON.parse(dataLines.join('\n')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return { event, data: parsed as Record<string, unknown> };
  } catch {
    return null;
  }
}
