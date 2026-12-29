import type {
  McpJsonRpcError,
  McpJsonRpcRequest,
  McpJsonRpcResponse,
  McpServerConfig,
} from '../types';
import { createAbortScope } from '../../network/abort';
import {
  McpTransportError,
  assertWithinByteLimit,
  isRetryableHttpStatus,
  parseRetryAfterMs,
  readChunkWithDeadline,
  readResponseTextWithLimit,
} from './retry';

export {
  MCP_DEFAULT_BASE_BACKOFF_MS,
  MCP_DEFAULT_MAX_BACKOFF_MS,
  MCP_DEFAULT_MAX_RETRY_ATTEMPTS,
  McpTransportError,
  assertWithinByteLimit,
  computeRetryDelayMs,
  isAmbiguousRetryAllowed,
  isRetryableHttpStatus,
  isSessionExpiredHttpStatus,
  parseRetryAfterMs,
  readChunkWithDeadline,
  readResponseTextWithLimit,
  sleepWithAbort,
  throwIfAborted,
} from './retry';

export function getMcpEndpointUrl(server: McpServerConfig): URL {
  const url = server.transport.url;
  if (!url) {
    throw new McpTransportError('mcp_endpoint_missing', 'MCP server URL is missing.', {
      retryable: false,
    });
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported protocol');
    }
    return parsed;
  } catch {
    throw new McpTransportError('mcp_endpoint_invalid', `Invalid MCP server URL: ${url}`, {
      retryable: false,
    });
  }
}

export function getMcpOriginPattern(server: McpServerConfig): string {
  const url = getMcpEndpointUrl(server);
  return `${url.protocol}//${url.host}/*`;
}

export async function hasMcpServerOriginPermission(server: McpServerConfig): Promise<boolean> {
  const origin = getMcpOriginPattern(server);
  if (!chrome.permissions?.contains) {
    throw new McpTransportError(
      'mcp_origin_permission_check_unavailable',
      `Host permission cannot be verified for ${origin}.`,
      { retryable: false },
    );
  }
  try {
    return await chrome.permissions.contains({ origins: [origin] });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new McpTransportError(
      'mcp_origin_permission_check_failed',
      `Host permission could not be verified for ${origin}: ${message}`,
    );
  }
}

export async function ensureMcpServerOriginPermission(server: McpServerConfig): Promise<void> {
  const granted = await hasMcpServerOriginPermission(server);
  if (!granted) {
    throw new McpTransportError(
      'mcp_origin_permission_denied',
      `Host permission was not granted for ${getMcpOriginPattern(server)}.`,
      { retryable: false },
    );
  }
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const callerSignal = init.signal;
  if (callerSignal?.aborted) throwSignalReason(callerSignal);
  const abortScope = createAbortScope(callerSignal, timeoutMs);
  let responseReturned = false;
  try {
    const response = await fetch(input, {
      ...init,
      signal: abortScope.signal,
    });
    abortScope.clearDeadline();
    responseReturned = true;
    if (!callerSignal) {
      abortScope.cleanup();
      return response;
    }
    return wrapResponseBodyWithCleanup(response, abortScope.cleanup);
  } catch (err) {
    if (callerSignal?.aborted) throwSignalReason(callerSignal);
    if (abortScope.timedOut()) {
      throw new McpTransportError('mcp_transport_timeout', `MCP request exceeded ${timeoutMs} ms.`);
    }
    if (err instanceof TypeError) {
      const endpoint =
        typeof input === 'string' || input instanceof URL ? String(input) : 'configured endpoint';
      throw new McpTransportError(
        'mcp_network_error',
        `Cannot reach MCP server at ${endpoint}. Start the local provider, verify the URL, then retry.`,
      );
    }
    throw err;
  } finally {
    if (!responseReturned) abortScope.cleanup();
  }
}

function wrapResponseBodyWithCleanup(response: Response, cleanup: () => void): Response {
  if (!response.body) {
    cleanup();
    return response;
  }

  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          cleanup();
          controller.close();
          return;
        }
        controller.enqueue(chunk.value);
      } catch (error) {
        cleanup();
        controller.error(error);
      }
    },
    async cancel(reason) {
      cleanup();
      await reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function throwSignalReason(signal: AbortSignal): never {
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException('MCP request was aborted.', 'AbortError');
}

export async function readJsonRpcResponse<TResult>(
  response: Response,
  expectedRequest?: McpJsonRpcRequest<any>,
  options: { maxBytes?: number; timeoutMs?: number; deadline?: number; signal?: AbortSignal } = {},
): Promise<McpJsonRpcResponse<TResult>> {
  if (!response.ok) {
    throw new McpTransportError('mcp_http_error', `MCP server returned HTTP ${response.status}.`, {
      retryable: isRetryableHttpStatus(response.status),
      status: response.status,
      retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
    });
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    return readSseJsonRpcResponse(response, expectedRequest, options);
  }

  const raw = await readResponseTextWithLimit(response, options.maxBytes, options.timeoutMs, {
    deadline: options.deadline,
    signal: options.signal,
  });
  if (!raw.trim()) {
    throw invalidMcpResponse('MCP response body was empty.');
  }
  try {
    return normalizeJsonRpcResponse(JSON.parse(raw), expectedRequest);
  } catch (error) {
    if (error instanceof McpTransportError) throw error;
    throw invalidMcpResponse('MCP response body was not valid JSON.');
  }
}

export async function readSseJsonRpcResponse<TResult>(
  response: Response,
  expectedRequest?: McpJsonRpcRequest<any>,
  options: { maxBytes?: number; timeoutMs?: number; deadline?: number; signal?: AbortSignal } = {},
): Promise<McpJsonRpcResponse<TResult>> {
  if (!response.body) {
    throw new McpTransportError('mcp_sse_empty_body', 'MCP SSE response did not include a body.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  // The connect fetch cleared its deadline once headers arrived; enforce a
  // deadline so a server that never emits the matching event cannot hang
  // the request forever (M17).
  const deadline = options.deadline ?? Date.now() + (options.timeoutMs ?? 30_000);
  let buffer = '';
  let totalBytes = 0;

  while (true) {
    const { done, value } = await readChunkWithDeadline(reader, deadline, options.signal);
    if (done) break;
    totalBytes = assertWithinByteLimit(totalBytes, value.byteLength, options.maxBytes, reader);
    buffer += decoder.decode(value, { stream: true });
    const events = drainSseEvents(buffer);
    buffer = events.remainder;
    for (const event of events.events) {
      if (!event.data) continue;
      const response = parseJsonRpcSseMessage<TResult>(event.data, expectedRequest);
      if (response) return response;
    }
  }

  throw new McpTransportError(
    'mcp_sse_response_missing',
    'MCP SSE stream ended without a matching response.',
  );
}

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

export function drainSseEvents(buffer: string): { events: SseEvent[]; remainder: string } {
  const events: SseEvent[] = [];
  const boundaryPattern = /(?:\r\n|\r(?!\n)|\n)(?:\r\n|\r(?!\n)|\n)/g;
  let blockStart = 0;

  for (
    let boundary = boundaryPattern.exec(buffer);
    boundary !== null;
    boundary = boundaryPattern.exec(buffer)
  ) {
    const event = parseSseEvent(buffer.slice(blockStart, boundary.index));
    if (event) events.push(event);
    blockStart = boundary.index + boundary[0].length;
  }

  return { events, remainder: buffer.slice(blockStart) };
}

export function normalizeJsonRpcResponse<TResult>(
  raw: unknown,
  expectedRequest?: McpJsonRpcRequest<any>,
): McpJsonRpcResponse<TResult> {
  if (!isPlainRecord(raw)) {
    throw invalidMcpResponse('MCP response was not a plain JSON object.');
  }
  if (raw.jsonrpc !== '2.0') {
    throw invalidMcpResponse('MCP response jsonrpc must be exactly "2.0".');
  }
  if (!isMcpResponseId(raw.id)) {
    throw invalidMcpResponse('MCP response id must be a string, finite number, or null.');
  }
  if (expectedRequest && raw.id !== expectedRequest.id) {
    throw invalidMcpResponse('MCP response id did not match the active request.');
  }

  const hasResult = Object.hasOwn(raw, 'result');
  const hasError = Object.hasOwn(raw, 'error');
  if (hasResult === hasError) {
    throw invalidMcpResponse('MCP response must contain exactly one of result or error.');
  }
  if (hasResult) {
    return {
      jsonrpc: '2.0',
      id: raw.id,
      result: raw.result as TResult,
    };
  }
  if (!isMcpJsonRpcError(raw.error)) {
    throw invalidMcpResponse(
      'MCP response error must contain an integer numeric code and string message.',
    );
  }
  return {
    jsonrpc: '2.0',
    id: raw.id,
    error: raw.error,
  };
}

export function parseJsonRpcSseMessage<TResult>(
  data: string,
  expectedRequest?: McpJsonRpcRequest<any>,
): McpJsonRpcResponse<TResult> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw invalidMcpResponse('MCP SSE event data was not valid JSON.');
  }

  if (!isPlainRecord(parsed)) {
    throw invalidMcpResponse('MCP SSE message was not a plain JSON object.');
  }

  if (Object.hasOwn(parsed, 'method')) {
    assertJsonRpcServerMessage(parsed);
    return null;
  }

  return normalizeJsonRpcResponse<TResult>(parsed, expectedRequest);
}

function invalidMcpResponse(message: string): McpTransportError {
  return new McpTransportError('mcp_response_invalid', message, { retryable: false });
}

function isMcpResponseId(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isMcpJsonRpcError(value: unknown): value is McpJsonRpcError {
  return (
    isPlainRecord(value) &&
    typeof value.code === 'number' &&
    Number.isInteger(value.code) &&
    typeof value.message === 'string'
  );
}

function assertJsonRpcServerMessage(raw: Record<string, unknown>): void {
  if (raw.jsonrpc !== '2.0') {
    throw invalidMcpResponse('MCP server message jsonrpc must be exactly "2.0".');
  }
  if (typeof raw.method !== 'string') {
    throw invalidMcpResponse('MCP server message method must be a string.');
  }
  if (Object.hasOwn(raw, 'result') || Object.hasOwn(raw, 'error')) {
    throw invalidMcpResponse('MCP server request or notification cannot contain result or error.');
  }
  if (Object.hasOwn(raw, 'id') && !isMcpResponseId(raw.id)) {
    throw invalidMcpResponse('MCP server request id must be a string, finite number, or null.');
  }
  if (Object.hasOwn(raw, 'params') && !isStructuredJsonRpcParams(raw.params)) {
    throw invalidMcpResponse('MCP server message params must be an object or array.');
  }
}

function isStructuredJsonRpcParams(value: unknown): boolean {
  return Array.isArray(value) || isPlainRecord(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function parseSseEvent(block: string): SseEvent | null {
  const lines = block.split(/\r\n|\r|\n/);
  let event = 'message';
  let id: string | undefined;
  let retry: number | undefined;
  const data: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).trim());
    } else if (line.startsWith('id:')) {
      const value = line.slice(3).trim();
      if (!value.includes('\0')) id = value;
    } else if (line.startsWith('retry:')) {
      const rawRetry = line.slice(6).trim();
      if (/^\d+$/.test(rawRetry)) {
        const parsed = Number.parseInt(rawRetry, 10);
        if (Number.isSafeInteger(parsed)) retry = parsed;
      }
    }
  }
  if (data.length === 0 && id === undefined && retry === undefined) return null;
  return {
    event,
    data: data.join('\n'),
    ...(id !== undefined ? { id } : {}),
    ...(retry !== undefined ? { retry } : {}),
  };
}
