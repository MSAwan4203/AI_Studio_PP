import {
  computeRetryDelayMs,
  isRetryableHttpStatus,
  isSessionExpiredHttpStatus,
  MCP_DEFAULT_MAX_RETRY_ATTEMPTS,
  McpTransportError,
  parseRetryAfterMs,
  sleepWithAbort,
  throwIfAborted,
} from './retry';

export interface McpHttpLoopOptions<TResult> {
  deadline: number;
  signal?: AbortSignal;
  canRetryAmbiguous: boolean;
  maxRetryAttempts?: number;
  allowSessionRecovery?: boolean;
  getSessionId?: () => string | undefined;
  clearSession?: () => void;
  reinitializeSession?: () => Promise<void>;
  formatTimeoutMessage: () => string;
  formatHttpErrorMessage: (status: number) => string;
  sendRequest: (context: { remainingMs: number; sessionId?: string }) => Promise<Response>;
  onResponse: (response: Response) => Promise<TResult>;
}

export async function executeMcpHttpLoop<TResult>(
  options: McpHttpLoopOptions<TResult>,
): Promise<TResult> {
  const maxRetryAttempts = options.maxRetryAttempts ?? MCP_DEFAULT_MAX_RETRY_ATTEMPTS;
  const allowSessionRecovery = options.allowSessionRecovery ?? true;
  let retryAttempt = 0;
  let sessionRecovered = false;

  while (true) {
    throwIfAborted(options.signal);
    const remainingMs = options.deadline - Date.now();
    if (remainingMs <= 0) {
      throw new McpTransportError('mcp_transport_timeout', options.formatTimeoutMessage());
    }

    const sentSessionId = options.getSessionId?.();
    const response = await options.sendRequest({ remainingMs, sessionId: sentSessionId });

    if (!response.ok) {
      const status = response.status;
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      await response.body?.cancel().catch(() => undefined);

      if (isSessionExpiredHttpStatus(status) && sentSessionId && options.clearSession) {
        options.clearSession();
        if (allowSessionRecovery && !sessionRecovered && options.reinitializeSession) {
          sessionRecovered = true;
          await options.reinitializeSession();
          continue;
        }
        throw new McpTransportError('mcp_http_error', options.formatHttpErrorMessage(status), {
          retryable: false,
          status,
        });
      }

      const retryable = isRetryableHttpStatus(status);
      const shouldRetry = status === 429 || (status >= 500 && options.canRetryAmbiguous);
      if (shouldRetry && retryAttempt < maxRetryAttempts) {
        const delayMs = computeRetryDelayMs({
          attempt: retryAttempt,
          retryAfterMs,
          remainingMs: options.deadline - Date.now(),
        });
        if (delayMs !== null) {
          await sleepWithAbort(delayMs, options.signal);
          retryAttempt += 1;
          continue;
        }
      }

      throw new McpTransportError('mcp_http_error', options.formatHttpErrorMessage(status), {
        retryable,
        status,
        retryAfterMs,
      });
    }

    return options.onResponse(response);
  }
}
