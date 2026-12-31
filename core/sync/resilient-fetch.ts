/**
 * Resilient fetch helper for cloud-sync network requests.
 *
 * Every sync fetch call is wrapped with a per-request AbortSignal timeout so a
 * hung socket or open OAuth popup cannot wedge the coordinator queue
 * indefinitely. Transient HTTP 429 and HTTP 503 responses, plus network reset
 * failures, are retried with bounded exponential backoff and jitter, honoring
 * the Retry-After header when present. Permanent errors (400, 401, 403, 404)
 * and caller aborts are never retried.
 */

export interface ResilientFetchOptions {
  /** Caller-owned abort signal, combined with the internal timeout signal. */
  signal?: AbortSignal;
  /** Per-attempt request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Maximum number of retry attempts for transient failures. Default 3. */
  maxRetries?: number;
  /** Base delay for exponential backoff in milliseconds. Default 1000. */
  baseDelayMs?: number;
  /** Maximum backoff delay in milliseconds. Default 30000. */
  maxDelayMs?: number;
  /** HTTP status codes that trigger a retry. Default {429, 503}. */
  retryableStatuses?: Set<number>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_RETRYABLE_STATUSES = new Set([429, 503]);

/**
 * Fetch with a bounded timeout and transient-error retries.
 *
 * Throws a DOMException named 'AbortError' when the per-attempt timeout fires
 * or the caller signal aborts. Never retries aborts or non-retryable statuses.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  options: ResilientFetchOptions = {},
): Promise<Response> {
  const {
    signal: callerSignal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
    retryableStatuses = DEFAULT_RETRYABLE_STATUSES,
  } = options;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let removeCallerListener: (() => void) | undefined;
    if (callerSignal && !callerSignal.aborted) {
      const onAbort = () => controller.abort();
      callerSignal.addEventListener('abort', onAbort, { once: true });
      removeCallerListener = () => callerSignal.removeEventListener('abort', onAbort);
    }

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (removeCallerListener) removeCallerListener();
    };

    try {
      const res = await fetch(input, { ...init, signal: controller.signal });
      cleanup();

      if (retryableStatuses.has(res.status)) {
        lastError = new Error(`HTTP ${res.status}`);
        if (attempt === maxRetries) throw lastError;
        const retryAfterMs = parseRetryAfter(res.headers.get('Retry-After'));
        const delay = Math.min(
          Math.max(retryAfterMs ?? 0, backoffDelay(attempt, baseDelayMs, maxDelayMs)),
          maxDelayMs,
        );
        await sleep(delay);
        continue;
      }
      return res;
    } catch (error) {
      cleanup();
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      if (error instanceof TypeError) {
        // Network reset / DNS / connection refused: transient, retryable.
        lastError = error;
        if (attempt === maxRetries) throw error;
        await sleep(Math.min(backoffDelay(attempt, baseDelayMs, maxDelayMs), maxDelayMs));
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error('Fetch failed after retries');
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number.parseInt(value, 10);
  if (Number.isFinite(seconds)) return seconds * 1000;
  return null;
}

function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = baseDelayMs * 2 ** attempt;
  const jitter = Math.floor(Math.random() * exponential * 0.2);
  return Math.min(exponential + jitter, maxDelayMs);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
