import { ignoreBestEffortError } from '../../diagnostics/error-reporting';
import { getExtensionVersion } from '../../version';
import { MCP_PROTOCOL_VERSION, MCP_SUPPORTED_PROTOCOL_VERSIONS } from '../constants';
import { buildMcpRequestHeaders } from '../store';
import type {
  McpJsonRpcNotification,
  McpJsonRpcRequest,
  McpJsonRpcResponse,
  McpProtocolTransport,
  McpServerConfig,
} from '../types';
import {
  MCP_DEFAULT_MAX_RETRY_ATTEMPTS,
  McpTransportError,
  computeRetryDelayMs,
  ensureMcpServerOriginPermission,
  fetchWithTimeout,
  getMcpEndpointUrl,
  isAmbiguousRetryAllowed,
  isRetryableHttpStatus,
  isSessionExpiredHttpStatus,
  parseRetryAfterMs,
  readJsonRpcResponse,
  sleepWithAbort,
  throwIfAborted,
} from './common';

interface McpHttpTransportState {
  protocolVersion?: string;
  sessionId?: string;
  pendingSessionId?: string;
  lastInitializeParams?: Record<string, unknown>;
}

export function createMcpHttpTransport(server: McpServerConfig): McpProtocolTransport {
  return createHttpTransport(server, { session: false });
}

export function createMcpStreamableHttpTransport(server: McpServerConfig): McpProtocolTransport {
  return createHttpTransport(server, { session: true });
}

function createHttpTransport(
  server: McpServerConfig,
  transportOptions: { session: boolean },
): McpProtocolTransport {
  const state: McpHttpTransportState = {};
  return {
    request(request, options) {
      return sendHttpMessage(server, request, {
        timeoutMs: options?.timeoutMs,
        maxResponseBytes: options?.maxResponseBytes,
        signal: options?.signal,
        retryOnAmbiguousFailure: options?.retryOnAmbiguousFailure,
        session: state,
        streamableSession: transportOptions.session,
      });
    },
    async notify(notification, options) {
      await sendHttpNotification(server, notification, {
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
        retryOnAmbiguousFailure: options?.retryOnAmbiguousFailure,
        session: state,
        streamableSession: transportOptions.session,
      });
    },
    commitInitialization(result) {
      state.protocolVersion = result.protocolVersion;
      if (transportOptions.session) state.sessionId = state.pendingSessionId;
      state.pendingSessionId = undefined;
    },
  };
}

async function sendHttpMessage<TParams extends Record<string, unknown> | undefined, TResult>(
  server: McpServerConfig,
  message: McpJsonRpcRequest<TParams>,
  options: {
    timeoutMs?: number;
    deadline?: number;
    maxResponseBytes?: number;
    session?: McpHttpTransportState;
    streamableSession?: boolean;
    signal?: AbortSignal;
    retryOnAmbiguousFailure?: boolean;
    allowSessionRecovery?: boolean;
  } = {},
): Promise<McpJsonRpcResponse<TResult>> {
  const timeoutMs = options.timeoutMs ?? server.timeouts.requestMs;
  const maxResponseBytes = options.maxResponseBytes ?? server.limits.maxResultBytes;
  const deadline = options.deadline ?? Date.now() + timeoutMs;
  const streamableSession = options.streamableSession ?? false;
  const allowSessionRecovery = options.allowSessionRecovery ?? true;
  const canRetryAmbiguous = isAmbiguousRetryAllowed(
    message.method,
    options.retryOnAmbiguousFailure,
  );

  await ensureMcpServerOriginPermission(server);
  const url = getMcpEndpointUrl(server);

  if (message.method === 'initialize' && options.session && message.params) {
    options.session.lastInitializeParams = message.params;
  }

  let retryAttempt = 0;
  let sessionRecovered = false;

  while (true) {
    throwIfAborted(options.signal);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new McpTransportError('mcp_transport_timeout', `MCP request exceeded ${timeoutMs} ms.`);
    }

    const sentSessionId = streamableSession ? options.session?.sessionId : undefined;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'omit',
        headers: createRequestHeaders(server, options.session, streamableSession),
        body: JSON.stringify(message),
        signal: options.signal,
      },
      remainingMs,
    );

    if (!response.ok) {
      const status = response.status;
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      await response.body?.cancel().catch((error) => {
        ignoreBestEffortError('mcp-http', 'sendHttpMessage:cancelErrorResponseBody', error);
      });

      if (isSessionExpiredHttpStatus(status) && sentSessionId && message.method !== 'initialize') {
        clearHttpSessionState(options.session);
        if (allowSessionRecovery && !sessionRecovered && options.session) {
          sessionRecovered = true;
          await reinitializeHttpSession(
            server,
            options.session,
            streamableSession,
            deadline,
            maxResponseBytes,
            options.signal,
          );
          continue;
        }
        throw new McpTransportError('mcp_http_error', `MCP server returned HTTP ${status}.`, {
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
          await sleepWithAbort(delayMs, options.signal);
          retryAttempt += 1;
          continue;
        }
      }

      throw new McpTransportError('mcp_http_error', `MCP server returned HTTP ${status}.`, {
        retryable,
        status,
        retryAfterMs,
      });
    }

    const rpcResponse = await readJsonRpcResponse<TResult>(response, message, {
      maxBytes: maxResponseBytes,
      deadline,
      signal: options.signal,
    });
    capturePendingStreamableSession(
      options.session,
      response,
      message,
      rpcResponse,
      streamableSession,
    );
    return rpcResponse;
  }
}

async function sendHttpNotification(
  server: McpServerConfig,
  notification: McpJsonRpcNotification,
  options: {
    timeoutMs?: number;
    deadline?: number;
    session?: McpHttpTransportState;
    streamableSession?: boolean;
    signal?: AbortSignal;
    retryOnAmbiguousFailure?: boolean;
    allowSessionRecovery?: boolean;
  } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? server.timeouts.requestMs;
  const deadline = options.deadline ?? Date.now() + timeoutMs;
  const streamableSession = options.streamableSession ?? false;
  const allowSessionRecovery = options.allowSessionRecovery ?? true;
  const canRetryAmbiguous = isAmbiguousRetryAllowed(
    notification.method,
    options.retryOnAmbiguousFailure,
  );

  await ensureMcpServerOriginPermission(server);
  const url = getMcpEndpointUrl(server);

  let retryAttempt = 0;
  let sessionRecovered = false;

  while (true) {
    throwIfAborted(options.signal);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new McpTransportError('mcp_transport_timeout', `MCP request exceeded ${timeoutMs} ms.`);
    }

    const sentSessionId = streamableSession ? options.session?.sessionId : undefined;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'omit',
        headers: createRequestHeaders(server, options.session, streamableSession),
        body: JSON.stringify(notification),
        signal: options.signal,
      },
      remainingMs,
    );

    try {
      if (response.ok) return;

      const status = response.status;
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));

      if (
        isSessionExpiredHttpStatus(status) &&
        sentSessionId &&
        notification.method !== 'notifications/initialized'
      ) {
        clearHttpSessionState(options.session);
        if (allowSessionRecovery && !sessionRecovered && options.session) {
          sessionRecovered = true;
          await response.body?.cancel().catch((error) => {
            ignoreBestEffortError('mcp-http', 'sendNotification:cancelExpiredResponseBody', error);
          });
          await reinitializeHttpSession(
            server,
            options.session,
            streamableSession,
            deadline,
            server.limits.maxResultBytes,
            options.signal,
          );
          continue;
        }
        throw new McpTransportError('mcp_http_error', `MCP server returned HTTP ${status}.`, {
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
          await response.body?.cancel().catch((error) => {
            ignoreBestEffortError('mcp-http', 'sendNotification:cancelRetryResponseBody', error);
          });
          await sleepWithAbort(delayMs, options.signal);
          retryAttempt += 1;
          continue;
        }
      }

      throw new McpTransportError('mcp_http_error', `MCP server returned HTTP ${status}.`, {
        retryable,
        status,
        retryAfterMs,
      });
    } finally {
      await response.body?.cancel().catch((error) => {
        ignoreBestEffortError('mcp-http', 'sendNotification:cancelResponseBody', error);
      });
    }
  }
}

async function reinitializeHttpSession(
  server: McpServerConfig,
  session: McpHttpTransportState,
  streamableSession: boolean,
  deadline: number,
  maxResponseBytes: number,
  signal?: AbortSignal,
): Promise<void> {
  const initParams = session.lastInitializeParams ?? {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: {
      name: 'DeepSeek++',
      version: getExtensionVersion(),
    },
  };
  const initResponse = await sendHttpMessage<Record<string, unknown>, Record<string, unknown>>(
    server,
    {
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method: 'initialize',
      params: initParams,
    },
    {
      deadline,
      maxResponseBytes,
      session,
      streamableSession,
      signal,
      allowSessionRecovery: false,
      retryOnAmbiguousFailure: true,
    },
  );
  if (initResponse.error) {
    session.pendingSessionId = undefined;
    throw new McpTransportError(
      'mcp_session_reinit_failed',
      initResponse.error.message || 'MCP session re-initialization failed.',
      { retryable: false },
    );
  }
  const rawResult =
    initResponse.result && typeof initResponse.result === 'object'
      ? (initResponse.result as Record<string, unknown>)
      : {};
  const protocolVersion = Object.hasOwn(rawResult, 'protocolVersion')
    ? rawResult.protocolVersion
    : MCP_PROTOCOL_VERSION;
  if (
    typeof protocolVersion !== 'string' ||
    !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(
      protocolVersion as (typeof MCP_SUPPORTED_PROTOCOL_VERSIONS)[number],
    )
  ) {
    session.pendingSessionId = undefined;
    throw new McpTransportError(
      'mcp_protocol_version_unsupported',
      'Unsupported MCP protocol version.',
      { retryable: false },
    );
  }

  session.protocolVersion = protocolVersion;
  if (streamableSession) session.sessionId = session.pendingSessionId;
  session.pendingSessionId = undefined;

  await sendHttpNotification(
    server,
    {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    },
    {
      deadline,
      session,
      streamableSession,
      signal,
      allowSessionRecovery: false,
      retryOnAmbiguousFailure: true,
    },
  );
}

function clearHttpSessionState(session: McpHttpTransportState | undefined): void {
  if (!session) return;
  session.sessionId = undefined;
  session.pendingSessionId = undefined;
  session.protocolVersion = undefined;
}

function createRequestHeaders(
  server: McpServerConfig,
  session: McpHttpTransportState | undefined,
  includeStreamableSession: boolean,
): Record<string, string> {
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    ...buildMcpRequestHeaders(server),
  };

  return {
    ...headers,
    ...(session?.protocolVersion ? { 'MCP-Protocol-Version': session.protocolVersion } : {}),
    ...(includeStreamableSession && session?.sessionId
      ? { 'Mcp-Session-Id': session.sessionId }
      : {}),
  };
}

function capturePendingStreamableSession<TResult>(
  session: McpHttpTransportState | undefined,
  response: Response,
  message: McpJsonRpcRequest<any>,
  rpcResponse: McpJsonRpcResponse<TResult>,
  streamableSession: boolean,
): void {
  if (!session || !streamableSession || message.method !== 'initialize' || rpcResponse.error)
    return;
  session.pendingSessionId = response.headers.get('Mcp-Session-Id') || undefined;
}
