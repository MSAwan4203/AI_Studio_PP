import { diagnosticLogBuffer, type DiagnosticLogLevel } from '../diagnostics/log-buffer';
import type { LocalBackendClientConfig } from './config';

export const LOCAL_BACKEND_CONTROL_TIMEOUT_MS = 10_000;
export const LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS = 60_000;

const MAX_ERROR_SNIPPET_LENGTH = 200;
const DIAGNOSTIC_SOURCE = 'local-backend-client';

export interface LocalBackendHealthResponse {
  ok: boolean;
  reachable: boolean;
  authorized: boolean;
  geminiApiKeyConfigured: boolean;
  service?: string;
  version?: string;
  error?: string;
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

interface ParsedResponseBody {
  json: Record<string, unknown> | null;
  textSnippet: string;
}

function sanitizeSnippet(text: string): string {
  const compact = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length > MAX_ERROR_SNIPPET_LENGTH
    ? `${compact.slice(0, MAX_ERROR_SNIPPET_LENGTH)}...`
    : compact;
}

function composeRequestSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; timeoutSignal: AbortSignal } {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) {
    return { signal: timeoutSignal, timeoutSignal };
  }
  if (typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any([callerSignal, timeoutSignal]),
      timeoutSignal,
    };
  }
  const controller = new AbortController();
  const forwardAbort = (source: AbortSignal) => {
    if (!controller.signal.aborted) {
      controller.abort(source.reason);
    }
  };
  if (callerSignal.aborted) {
    forwardAbort(callerSignal);
  } else if (timeoutSignal.aborted) {
    forwardAbort(timeoutSignal);
  } else {
    callerSignal.addEventListener('abort', () => forwardAbort(callerSignal), { once: true });
    timeoutSignal.addEventListener('abort', () => forwardAbort(timeoutSignal), { once: true });
  }
  return { signal: controller.signal, timeoutSignal };
}

function isTimeoutAbort(error: unknown, timeoutSignal?: AbortSignal): boolean {
  if (timeoutSignal?.aborted) return true;
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  return (
    typeof DOMException !== 'undefined' &&
    error instanceof DOMException &&
    error.name === 'TimeoutError'
  );
}

function recordClientDiagnostic(
  level: DiagnosticLogLevel,
  message: string,
  details?: string,
): void {
  diagnosticLogBuffer.record({
    level,
    source: DIAGNOSTIC_SOURCE,
    message,
    ...(details ? { details: sanitizeSnippet(details) } : {}),
  });
}

async function readResponseBodySafely(response: Response): Promise<ParsedResponseBody> {
  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    return { json: null, textSnippet: '' };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { json: null, textSnippet: '' };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        json: parsed as Record<string, unknown>,
        textSnippet: sanitizeSnippet(trimmed),
      };
    }
    return {
      json: null,
      textSnippet: sanitizeSnippet(trimmed),
    };
  } catch {
    return {
      json: null,
      textSnippet: sanitizeSnippet(trimmed),
    };
  }
}

function formatHttpErrorMessage(
  fallbackPrefix: string,
  status: number,
  parsed: ParsedResponseBody,
): string {
  const jsonError = typeof parsed.json?.error === 'string' ? parsed.json.error.trim() : '';
  if (jsonError) {
    return sanitizeSnippet(jsonError);
  }
  if (parsed.textSnippet) {
    return `${fallbackPrefix} (HTTP ${status}): ${parsed.textSnippet}`;
  }
  return `${fallbackPrefix} (HTTP ${status}).`;
}

function handleFetchError(
  endpoint: string,
  error: unknown,
  timeoutMs: number,
  timeoutSignal?: AbortSignal,
  callerSignal?: AbortSignal,
  level: DiagnosticLogLevel = 'error',
): Error {
  if (isTimeoutAbort(error, timeoutSignal)) {
    const message = `Local backend request to ${endpoint} timed out after ${timeoutMs}ms.`;
    recordClientDiagnostic(level, `${endpoint} timed out`, `timeoutMs=${timeoutMs}`);
    return new Error(message);
  }
  if (callerSignal?.aborted) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const detail = sanitizeSnippet(error instanceof Error ? error.message : String(error));
  recordClientDiagnostic(level, `${endpoint} request failed`, detail || 'network error');
  return error instanceof Error ? error : new Error(detail || 'Unable to reach local backend.');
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
  const endpoint = 'GET /api/health';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  try {
    const response = await fetch(`${config.baseUrl}/api/health`, {
      method: 'GET',
      headers: config.pairingToken ? { Authorization: `Bearer ${config.pairingToken}` } : undefined,
      signal: requestSignal,
    });
    const parsed = await readResponseBodySafely(response);
    if (!response.ok) {
      const errorMessage = formatHttpErrorMessage(
        'Local backend health check failed',
        response.status,
        parsed,
      );
      recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        error: errorMessage,
      };
    }
    if (!parsed.json) {
      const errorMessage = `Local backend health check returned invalid JSON (HTTP ${response.status})${parsed.textSnippet ? `: ${parsed.textSnippet}` : '.'}`;
      recordClientDiagnostic('error', `${endpoint} invalid JSON`, errorMessage);
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        error: errorMessage,
      };
    }
    const data = parsed.json;
    return {
      ok: data.ok === true,
      reachable: true,
      authorized: data.authorized === true,
      geminiApiKeyConfigured: data.geminiApiKeyConfigured === true,
      service: typeof data.service === 'string' ? data.service : undefined,
      version: typeof data.version === 'string' ? data.version : undefined,
    };
  } catch (error) {
    const handled = handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
    return {
      ok: false,
      reachable: false,
      authorized: false,
      geminiApiKeyConfigured: false,
      error: handled.message || 'Unable to reach local backend.',
    };
  }
}

export async function fetchLocalBackendStatus(
  config: LocalBackendClientConfig,
  signal?: AbortSignal,
): Promise<LocalBackendStatusResponse> {
  const endpoint = 'GET /api/status';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  try {
    const response = await fetch(`${config.baseUrl}/api/status`, {
      method: 'GET',
      headers: authHeaders(config),
      signal: requestSignal,
    });
    const parsed = await readResponseBodySafely(response);
    if (response.status === 401) {
      recordClientDiagnostic(
        'warn',
        `${endpoint} unauthorized (HTTP 401)`,
        'Pairing token mismatch',
      );
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
        error: 'Pairing token mismatch. Copy the token printed by the local backend.',
      };
    }
    if (!response.ok) {
      const errorMessage = formatHttpErrorMessage(
        'Local backend status request failed',
        response.status,
        parsed,
      );
      recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
        error: errorMessage,
      };
    }
    if (!parsed.json) {
      const errorMessage = `Local backend status returned invalid JSON (HTTP ${response.status})${parsed.textSnippet ? `: ${parsed.textSnippet}` : '.'}`;
      recordClientDiagnostic('error', `${endpoint} invalid JSON`, errorMessage);
      return {
        ok: false,
        reachable: true,
        authorized: false,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
        error: errorMessage,
      };
    }
    const data = parsed.json;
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
    const handled = handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
    return {
      ok: false,
      reachable: false,
      authorized: false,
      geminiApiKeyConfigured: false,
      mcpServers: [],
      toolCount: 0,
      error: handled.message || 'Local backend is offline.',
    };
  }
}

export async function listLocalBackendTools(
  config: LocalBackendClientConfig,
  signal?: AbortSignal,
): Promise<LocalBackendToolDefinition[]> {
  if (!config.pairingToken) return [];
  const endpoint = 'GET /api/tools';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  try {
    const response = await fetch(`${config.baseUrl}/api/tools`, {
      method: 'GET',
      headers: authHeaders(config),
      signal: requestSignal,
    });
    const parsed = await readResponseBodySafely(response);
    if (!response.ok) {
      const errorMessage = formatHttpErrorMessage(
        'Failed to list local backend tools',
        response.status,
        parsed,
      );
      recordClientDiagnostic('warn', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
      return [];
    }
    if (!parsed.json) {
      recordClientDiagnostic(
        'warn',
        `${endpoint} invalid JSON (HTTP ${response.status})`,
        parsed.textSnippet || 'non-object JSON body',
      );
      return [];
    }
    return Array.isArray(parsed.json.tools)
      ? (parsed.json.tools as LocalBackendToolDefinition[])
      : [];
  } catch (error) {
    handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
      'warn',
    );
    return [];
  }
}

export async function executeLocalBackendTool(
  config: LocalBackendClientConfig,
  payload: { name: string; arguments: Record<string, unknown>; approved: boolean },
  signal?: AbortSignal,
): Promise<LocalBackendToolResultEvent> {
  const endpoint = 'POST /api/tools/execute';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS,
    signal,
  );
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: authHeaders(config),
      body: JSON.stringify(payload),
      signal: requestSignal,
    });
  } catch (error) {
    throw handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_TOOL_EXECUTE_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
  }
  const parsed = await readResponseBodySafely(response);
  const data = parsed.json as {
    ok?: boolean;
    result?: LocalBackendToolResultEvent;
    error?: string;
  } | null;
  if (!response.ok || !data?.result) {
    const errorMessage = formatHttpErrorMessage(
      'Local backend tool request failed',
      response.status,
      parsed,
    );
    recordClientDiagnostic(
      'error',
      `${endpoint} failed: ${payload.name} (HTTP ${response.status})`,
      errorMessage,
    );
    throw new Error(errorMessage);
  }
  return data.result;
}

export async function addLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  server: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<LocalBackendMcpServerStatus> {
  const endpoint = 'POST /api/mcp/servers';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/mcp/servers`, {
      method: 'POST',
      headers: authHeaders(config),
      body: JSON.stringify(server),
      signal: requestSignal,
    });
  } catch (error) {
    throw handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
  }
  const parsed = await readResponseBodySafely(response);
  const data = parsed.json as {
    ok?: boolean;
    server?: LocalBackendMcpServerStatus;
    error?: string;
  } | null;
  if (!response.ok || !data?.server) {
    const errorMessage = formatHttpErrorMessage(
      'Failed to add MCP server',
      response.status,
      parsed,
    );
    recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
    throw new Error(errorMessage);
  }
  return data.server;
}

export async function removeLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  const endpoint = 'DELETE /api/mcp/servers/:id';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(config),
      signal: requestSignal,
    });
  } catch (error) {
    throw handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
  }
  const parsed = await readResponseBodySafely(response);
  if (!response.ok) {
    const errorMessage = formatHttpErrorMessage(
      'Failed to remove MCP server',
      response.status,
      parsed,
    );
    recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
    throw new Error(errorMessage);
  }
}

export async function refreshLocalBackendMcpServer(
  config: LocalBackendClientConfig,
  id: string,
  signal?: AbortSignal,
): Promise<LocalBackendMcpServerStatus> {
  const endpoint = 'POST /api/mcp/servers/:id/refresh';
  const { signal: requestSignal, timeoutSignal } = composeRequestSignal(
    LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
    signal,
  );
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/mcp/servers/${encodeURIComponent(id)}/refresh`, {
      method: 'POST',
      headers: authHeaders(config),
      signal: requestSignal,
    });
  } catch (error) {
    throw handleFetchError(
      endpoint,
      error,
      LOCAL_BACKEND_CONTROL_TIMEOUT_MS,
      timeoutSignal,
      signal,
    );
  }
  const parsed = await readResponseBodySafely(response);
  const data = parsed.json as {
    ok?: boolean;
    server?: LocalBackendMcpServerStatus;
    error?: string;
  } | null;
  if (!response.ok || !data?.server) {
    const errorMessage = formatHttpErrorMessage(
      'Failed to refresh MCP server',
      response.status,
      parsed,
    );
    recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
    throw new Error(errorMessage);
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
  const endpoint = 'POST /api/chat/stream';
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: authHeaders(config),
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (!signal?.aborted) {
      const detail = sanitizeSnippet(error instanceof Error ? error.message : String(error));
      recordClientDiagnostic('error', `${endpoint} request failed`, detail || 'network error');
    }
    throw error;
  }

  if (!response.ok || !response.body) {
    const parsed = await readResponseBodySafely(response);
    const jsonError = typeof parsed.json?.error === 'string' ? parsed.json.error.trim() : '';
    const errorMessage = jsonError
      ? sanitizeSnippet(jsonError)
      : parsed.textSnippet
        ? `Local backend chat failed (HTTP ${response.status}): ${parsed.textSnippet}`
        : `Local backend chat failed with HTTP ${response.status}. Check that the local server is running and paired.`;
    recordClientDiagnostic('error', `${endpoint} failed (HTTP ${response.status})`, errorMessage);
    throw new Error(errorMessage);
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
          const streamError =
            typeof data.error === 'string' ? data.error : 'Local backend stream failed.';
          recordClientDiagnostic('error', `${endpoint} stream error`, streamError);
          throw new Error(streamError);
        } else if (event === 'done') {
          if (typeof data.model === 'string') model = data.model;
          if (Array.isArray(data.pendingApprovals)) {
            pendingApprovals = data.pendingApprovals as LocalBackendPendingApproval[];
          }
        }
      }
    }
  } catch (error) {
    if (!signal?.aborted) {
      const detail = sanitizeSnippet(error instanceof Error ? error.message : String(error));
      const alreadyRecorded =
        detail.length > 0 &&
        diagnosticLogBuffer.snapshot().slice(-1)[0]?.message === `${endpoint} stream error`;
      if (!alreadyRecorded) {
        recordClientDiagnostic(
          'error',
          `${endpoint} stream read failed`,
          detail || 'stream read error',
        );
      }
    }
    throw error;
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
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const payloadType =
        parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
      recordClientDiagnostic(
        'warn',
        `SSE frame ignored: non-object payload (event=${event})`,
        `type=${payloadType}`,
      );
      return null;
    }
    return { event, data: parsed as Record<string, unknown> };
  } catch (error) {
    recordClientDiagnostic(
      'warn',
      `SSE frame ignored: malformed JSON (event=${event})`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}
