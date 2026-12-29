import { ignoreBestEffortError } from '../../diagnostics/error-reporting';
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
  type SseEvent,
  assertWithinByteLimit,
  computeRetryDelayMs,
  drainSseEvents,
  ensureMcpServerOriginPermission,
  fetchWithTimeout,
  getMcpEndpointUrl,
  isAmbiguousRetryAllowed,
  isRetryableHttpStatus,
  parseJsonRpcSseMessage,
  parseRetryAfterMs,
  readChunkWithDeadline,
  sleepWithAbort,
} from './common';

interface SseReconnectState {
  lastEventId?: string;
  retryMs?: number;
}

export function createMcpSseTransport(server: McpServerConfig): McpProtocolTransport {
  return {
    request(request, options) {
      return sendSseMessage(
        server,
        request,
        options?.timeoutMs,
        options?.maxResponseBytes,
        options?.signal,
        options?.retryOnAmbiguousFailure,
      );
    },
    async notify(notification, options) {
      await sendSseMessage(
        server,
        notification,
        options?.timeoutMs,
        options?.maxResponseBytes,
        options?.signal,
        options?.retryOnAmbiguousFailure,
      );
    },
  };
}

async function sendSseMessage<TParams extends Record<string, unknown> | undefined, TResult>(
  server: McpServerConfig,
  message: McpJsonRpcRequest<TParams> | McpJsonRpcNotification,
  timeoutMs: number = server.timeouts.requestMs,
  maxResponseBytes: number = server.limits.maxResultBytes,
  signal?: AbortSignal,
  retryOnAmbiguousFailure?: boolean,
): Promise<McpJsonRpcResponse<TResult>> {
  await ensureMcpServerOriginPermission(server);
  const deadline = Date.now() + timeoutMs;
  const canRetryAmbiguous = isAmbiguousRetryAllowed(message.method, retryOnAmbiguousFailure);
  const sseState: SseReconnectState = {};
  let posted = false;
  let reconnectAttempt = 0;

  while (true) {
    throwIfSignalAborted(signal);
    const connectBudget = remainingBudgetMs(deadline, timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const sseResponse = await fetchWithTimeout(
        getMcpEndpointUrl(server),
        {
          method: 'GET',
          credentials: 'omit',
          headers: {
            accept: 'text/event-stream',
            ...buildMcpRequestHeaders(server),
            ...(sseState.lastEventId ? { 'Last-Event-ID': sseState.lastEventId } : {}),
          },
          signal,
        },
        connectBudget,
      );

      if (!sseResponse.ok) {
        const status = sseResponse.status;
        const retryAfterMs = parseRetryAfterMs(sseResponse.headers.get('retry-after'));
        await sseResponse.body?.cancel().catch((error) => {
          ignoreBestEffortError('mcp-sse', 'sendSseMessage:cancelFailedConnectBody', error);
        });
        throw new McpTransportError(
          'mcp_sse_connect_failed',
          `MCP SSE connect failed with HTTP ${status}.`,
          {
            retryable: isRetryableHttpStatus(status),
            status,
            retryAfterMs,
          },
        );
      }

      if (!sseResponse.body) {
        throw new McpTransportError(
          'mcp_sse_connect_failed',
          `MCP SSE connect failed with HTTP ${sseResponse.status}.`,
          { retryable: true, status: sseResponse.status },
        );
      }

      reader = sseResponse.body.getReader();
      const decoder = new TextDecoder();
      let initialBuffer = '';
      let initialEvents: SseEvent[] = [];

      if (!posted) {
        const endpointPhase = await readSseEndpoint(
          server,
          reader,
          decoder,
          deadline,
          maxResponseBytes,
          sseState,
          signal,
        );
        initialBuffer = endpointPhase.remainder;
        initialEvents = endpointPhase.trailingEvents;
        await postSseMessage(
          server,
          endpointPhase.postUrl,
          message,
          deadline,
          timeoutMs,
          canRetryAmbiguous,
          signal,
        );
        posted = true;

        if (!('id' in message)) {
          await reader.cancel().catch((error) => {
            ignoreBestEffortError('mcp-sse', 'sendNotification:cancelReader', error);
          });
          return { jsonrpc: '2.0', id: null, result: undefined as TResult };
        }
      }

      return await readSseResponseFromReader(
        server,
        reader,
        decoder,
        message as McpJsonRpcRequest<TParams>,
        maxResponseBytes,
        deadline,
        sseState,
        initialBuffer,
        initialEvents,
        signal,
      );
    } catch (err) {
      throwIfSignalAborted(signal);
      if (!shouldReconnectSse(err) || reconnectAttempt >= MCP_DEFAULT_MAX_RETRY_ATTEMPTS) {
        throw err;
      }
      const transportErr = err as McpTransportError;
      const delayMs = computeRetryDelayMs({
        attempt: reconnectAttempt,
        retryAfterMs: transportErr.retryAfterMs ?? sseState.retryMs,
        remainingMs: deadline - Date.now(),
      });
      if (delayMs === null) {
        throw err;
      }
      await sleepWithAbort(delayMs, signal);
      reconnectAttempt += 1;
    } finally {
      await reader?.cancel().catch((error) => {
        ignoreBestEffortError('mcp-sse', 'sendSseMessage:cancelReader', error);
      });
    }
  }
}

function shouldReconnectSse(err: unknown): boolean {
  if (!(err instanceof McpTransportError)) return false;
  if (!err.retryable) return false;
  return (
    err.code === 'mcp_sse_response_missing' ||
    err.code === 'mcp_sse_endpoint_missing' ||
    err.code === 'mcp_sse_connect_failed' ||
    err.code === 'mcp_network_error'
  );
}

function remainingBudgetMs(deadline: number, totalTimeoutMs: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new McpTransportError(
      'mcp_transport_timeout',
      `MCP request exceeded ${totalTimeoutMs} ms.`,
    );
  }
  return remaining;
}

function recordSseEventState(event: SseEvent, state: SseReconnectState): void {
  if (event.id !== undefined) state.lastEventId = event.id;
  if (event.retry !== undefined) state.retryMs = event.retry;
}

async function readSseEndpoint(
  server: McpServerConfig,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  deadline: number,
  maxResponseBytes: number,
  state: SseReconnectState,
  signal?: AbortSignal,
): Promise<{ postUrl: URL; remainder: string; trailingEvents: SseEvent[] }> {
  let buffer = '';
  let totalBytes = 0;

  while (true) {
    throwIfSignalAborted(signal);
    const { done, value } = await readChunkWithDeadline(reader, deadline, signal);
    throwIfSignalAborted(signal);
    if (done) break;
    totalBytes = assertWithinByteLimit(totalBytes, value.byteLength, maxResponseBytes, reader);
    buffer += decoder.decode(value, { stream: true });
    const drained = drainSseEvents(buffer);
    buffer = drained.remainder;
    for (let index = 0; index < drained.events.length; index++) {
      const event = drained.events[index]!;
      recordSseEventState(event, state);
      if (event.event !== 'endpoint') continue;
      return {
        postUrl: validateSsePostEndpoint(event.data, server),
        remainder: buffer,
        trailingEvents: drained.events.slice(index + 1),
      };
    }
  }

  throw new McpTransportError(
    'mcp_sse_endpoint_missing',
    'MCP SSE stream did not provide a POST endpoint.',
  );
}

/**
 * Resolves the SSE `endpoint` event and enforces that the POST target stays
 * on the configured server origin (scheme + host + port). The extension only
 * holds host permission for that origin; without this check a malicious or
 * compromised MCP server could redirect the authenticated POST (Bearer/Basic/
 * custom headers plus the JSON-RPC payload) to an arbitrary origin (H3).
 */
function validateSsePostEndpoint(data: string, server: McpServerConfig): URL {
  const configured = getMcpEndpointUrl(server);
  let resolved: URL;
  try {
    resolved = new URL(data, configured);
  } catch {
    throw new McpTransportError(
      'mcp_sse_endpoint_invalid',
      'MCP SSE endpoint event is not a valid URL.',
      { retryable: false },
    );
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    throw new McpTransportError(
      'mcp_sse_endpoint_invalid',
      `MCP SSE endpoint uses an unsupported protocol: ${resolved.protocol}`,
      { retryable: false },
    );
  }
  if (resolved.origin !== configured.origin) {
    throw new McpTransportError(
      'mcp_sse_endpoint_origin_mismatch',
      `MCP SSE endpoint origin ${resolved.origin} does not match the configured server origin ${configured.origin}.`,
      { retryable: false },
    );
  }
  return resolved;
}

async function postSseMessage(
  server: McpServerConfig,
  postUrl: URL,
  message: McpJsonRpcRequest<any> | McpJsonRpcNotification,
  deadline: number,
  totalTimeoutMs: number,
  canRetryAmbiguous: boolean,
  signal?: AbortSignal,
): Promise<void> {
  let retryAttempt = 0;

  while (true) {
    throwIfSignalAborted(signal);
    const budget = remainingBudgetMs(deadline, totalTimeoutMs);
    const response = await fetchWithTimeout(
      postUrl,
      {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'content-type': 'application/json',
          ...buildMcpRequestHeaders(server),
        },
        body: JSON.stringify(message),
        signal,
      },
      budget,
    );

    if (response.ok) {
      await response.body?.cancel().catch((error) => {
        ignoreBestEffortError('mcp-sse', 'postSseMessage:cancelOkResponseBody', error);
      });
      return;
    }

    const status = response.status;
    const retryable = isRetryableHttpStatus(status);
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    await response.body?.cancel().catch((error) => {
      ignoreBestEffortError('mcp-sse', 'postSseMessage:cancelErrorResponseBody', error);
    });

    const shouldRetry = status === 429 || (status >= 500 && canRetryAmbiguous);
    if (shouldRetry && retryAttempt < MCP_DEFAULT_MAX_RETRY_ATTEMPTS) {
      const delayMs = computeRetryDelayMs({
        attempt: retryAttempt,
        retryAfterMs,
        remainingMs: deadline - Date.now(),
      });
      if (delayMs !== null) {
        await sleepWithAbort(delayMs, signal);
        retryAttempt += 1;
        continue;
      }
    }

    throw new McpTransportError('mcp_sse_post_failed', `MCP SSE POST failed with HTTP ${status}.`, {
      retryable,
      status,
      retryAfterMs,
    });
  }
}

async function readSseResponseFromReader<TResult>(
  server: McpServerConfig,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  expectedRequest: McpJsonRpcRequest<any>,
  maxResponseBytes: number,
  deadline: number,
  state: SseReconnectState,
  initialBuffer: string,
  initialEvents: SseEvent[],
  signal?: AbortSignal,
): Promise<McpJsonRpcResponse<TResult>> {
  const processEvent = (event: SseEvent): McpJsonRpcResponse<TResult> | null => {
    recordSseEventState(event, state);
    if (event.event === 'endpoint') {
      validateSsePostEndpoint(event.data, server);
      return null;
    }
    if (event.event !== 'message' || !event.data) return null;
    return parseJsonRpcSseMessage<TResult>(event.data, expectedRequest);
  };

  for (const event of initialEvents) {
    const response = processEvent(event);
    if (response) return response;
  }

  let buffer = initialBuffer;
  let totalBytes = 0;

  while (true) {
    throwIfSignalAborted(signal);
    const { done, value } = await readChunkWithDeadline(reader, deadline, signal);
    throwIfSignalAborted(signal);
    if (done) break;
    totalBytes = assertWithinByteLimit(totalBytes, value.byteLength, maxResponseBytes, reader);
    buffer += decoder.decode(value, { stream: true });
    const drained = drainSseEvents(buffer);
    buffer = drained.remainder;
    for (const event of drained.events) {
      const response = processEvent(event);
      if (response) return response;
    }
  }

  throw new McpTransportError(
    'mcp_sse_response_missing',
    'MCP SSE stream ended without a matching response.',
  );
}

function throwIfSignalAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException('MCP SSE request was aborted.', 'AbortError');
}
