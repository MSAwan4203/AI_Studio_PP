import { ignoreBestEffortError } from '../../diagnostics/error-reporting';

export const MCP_DEFAULT_MAX_RETRY_ATTEMPTS = 2;
export const MCP_DEFAULT_BASE_BACKOFF_MS = 200;
export const MCP_DEFAULT_MAX_BACKOFF_MS = 5_000;

export class McpTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    code: string,
    message: string,
    options?: { retryable?: boolean; status?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'McpTransportError';
    this.code = code;
    this.retryable = options?.retryable ?? true;
    if (options?.status !== undefined) this.status = options.status;
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function isSessionExpiredHttpStatus(status: number): boolean {
  return status === 404 || status === 410;
}

export function isAmbiguousRetryAllowed(method: string, explicitAllow?: boolean): boolean {
  if (typeof explicitAllow === 'boolean') return explicitAllow;
  return method !== 'tools/call';
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }
    return undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return undefined;
}

export function computeRetryDelayMs(options: {
  attempt: number;
  retryAfterMs?: number;
  remainingMs: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
}): number | null {
  const {
    attempt,
    retryAfterMs,
    remainingMs,
    baseDelayMs = MCP_DEFAULT_BASE_BACKOFF_MS,
    maxDelayMs = MCP_DEFAULT_MAX_BACKOFF_MS,
    random = Math.random,
  } = options;

  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;

  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    const bounded = Math.min(Math.max(0, Math.ceil(retryAfterMs)), maxDelayMs);
    if (bounded >= remainingMs) return null;
    return bounded;
  }

  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt));
  const clampedRandom = Math.min(1, Math.max(0, random()));
  const jittered = Math.round(exp * (0.5 + 0.5 * clampedRandom));
  const maxAllowed = Math.max(0, remainingMs - 1);
  return Math.min(jittered, maxAllowed);
}

export function throwIfAborted(
  signal?: AbortSignal,
  fallbackMessage = 'MCP request was aborted.',
): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException(fallbackMessage, 'AbortError');
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (ms <= 0) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      try {
        throwIfAborted(signal);
      } catch (err) {
        reject(err);
      }
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Reads one body chunk with a hard phase deadline. Racing the read against
 * the remaining budget (and optional caller abort signal) cancels the reader
 * and surfaces a transport timeout or abort instead of hanging forever.
 */
export async function readChunkWithDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadline: number,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  throwIfAborted(signal);
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    await reader.cancel().catch((error) => {
      ignoreBestEffortError('mcp-transport', 'readChunkWithDeadline:cancelExpiredReader', error);
    });
    throw new McpTransportError(
      'mcp_transport_timeout',
      'MCP response timed out while reading the body.',
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new McpTransportError(
          'mcp_transport_timeout',
          'MCP response timed out while reading the body.',
        ),
      );
      void reader.cancel().catch((error) => {
        ignoreBestEffortError('mcp-transport', 'readChunkWithDeadline:cancelTimedOutReader', error);
      });
    }, remaining);

    if (signal) {
      onAbort = () => {
        try {
          throwIfAborted(signal);
        } catch (err) {
          reject(err);
        }
        void reader.cancel().catch((error) => {
          ignoreBestEffortError(
            'mcp-transport',
            'readChunkWithDeadline:cancelAbortedReader',
            error,
          );
        });
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([reader.read(), guard]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export function assertWithinByteLimit(
  currentBytes: number,
  nextBytes: number,
  maxBytes: number | undefined,
  reader?: ReadableStreamDefaultReader<Uint8Array>,
): number {
  const total = currentBytes + nextBytes;
  if (maxBytes && total > maxBytes) {
    void reader?.cancel().catch((error) => {
      ignoreBestEffortError('mcp-transport', 'assertWithinByteLimit:cancelOversizedReader', error);
    });
    throw new McpTransportError(
      'mcp_response_too_large',
      `MCP response exceeded ${maxBytes} bytes before parsing completed.`,
      { retryable: false },
    );
  }
  return total;
}

export async function readResponseTextWithLimit(
  response: Response,
  maxBytes?: number,
  timeoutMs?: number,
  options?: { deadline?: number; signal?: AbortSignal },
): Promise<string> {
  if (!response.body) {
    const raw = await response.text();
    if (maxBytes) {
      const byteLength = new TextEncoder().encode(raw).byteLength;
      assertWithinByteLimit(0, byteLength, maxBytes);
    }
    return raw;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const deadline = options?.deadline ?? Date.now() + (timeoutMs ?? 30_000);
  let totalBytes = 0;
  let raw = '';

  while (true) {
    const { done, value } = await readChunkWithDeadline(reader, deadline, options?.signal);
    if (done) break;
    totalBytes = assertWithinByteLimit(totalBytes, value.byteLength, maxBytes, reader);
    raw += decoder.decode(value, { stream: true });
  }

  raw += decoder.decode();
  return raw;
}
