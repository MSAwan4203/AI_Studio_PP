import { createAbortScope } from '../../network/abort';
import type { McpServerConfig } from '../types';
import { McpTransportError } from './retry';

export type { SseEvent } from './response';

export {
  drainSseEvents,
  normalizeJsonRpcResponse,
  parseJsonRpcSseMessage,
  parseSseEvent,
  readJsonRpcResponse,
  readSseJsonRpcResponse,
} from './response';
export {
  assertWithinByteLimit,
  computeRetryDelayMs,
  isAmbiguousRetryAllowed,
  isRetryableHttpStatus,
  isSessionExpiredHttpStatus,
  MCP_DEFAULT_BASE_BACKOFF_MS,
  MCP_DEFAULT_MAX_BACKOFF_MS,
  MCP_DEFAULT_MAX_RETRY_ATTEMPTS,
  McpTransportError,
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
