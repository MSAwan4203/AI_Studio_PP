import {
  isTrustedSandboxMessageEvent,
  normalizeSandboxBoundaryRequest,
  normalizeSandboxExecutionResult,
  parseSandboxEnvelope,
  readSandboxRequestId,
  SANDBOX_FRAME_TARGET_ORIGIN,
  SANDBOX_MESSAGE_TYPES,
  SANDBOX_OPAQUE_EVENT_ORIGIN,
  SANDBOX_OFFSCREEN_PORT,
  type SandboxExecutionResult,
  type SandboxRunRequest,
} from '../../core/sandbox';
import {
  BACKGROUND_RUNTIME_PATHNAMES,
  createExtensionRuntimeMessageContext,
} from '../../core/messaging/runtime-boundary';

const FRAME_READY_TIMEOUT_MS = 5_000;

export interface SandboxOffscreenHostOptions {
  frameReadyTimeoutMs?: number;
  sandboxFrameUrl?: string;
  pyodideBaseUrl?: string;
  runtime?: Pick<typeof chrome.runtime, 'id' | 'getURL' | 'onConnect'>;
  doc?: Document;
  win?: Window;
}

export interface SandboxOffscreenHost {
  ensureSandboxFrame: () => Promise<HTMLIFrameElement>;
  runSandboxInFrame: (payload: unknown) => Promise<SandboxExecutionResult>;
  dispose: () => void;
}

export function createSandboxOffscreenHost(
  options: SandboxOffscreenHostOptions = {},
): SandboxOffscreenHost {
  const runtime = options.runtime ?? chrome.runtime;
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const sandboxFrameUrl = options.sandboxFrameUrl ?? runtime.getURL('sandbox-runner.html');
  const pyodideBaseUrl = options.pyodideBaseUrl ?? runtime.getURL('pyodide/');
  const frameReadyTimeoutMs = options.frameReadyTimeoutMs ?? FRAME_READY_TIMEOUT_MS;

  let activeFrame: HTMLIFrameElement | null = null;
  let framePromise: Promise<HTMLIFrameElement> | null = null;
  const pendingRuns = new Map<
    string,
    {
      resolve: (result: SandboxExecutionResult) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();

  const resetSandboxFrame = (targetFrame?: HTMLIFrameElement | null): void => {
    if (targetFrame) {
      if (targetFrame.isConnected) {
        targetFrame.remove();
      }
      if (activeFrame === targetFrame) {
        activeFrame = null;
        framePromise = null;
      }
      return;
    }

    const existing =
      activeFrame ?? doc.querySelector<HTMLIFrameElement>('iframe[data-dpp-sandbox-frame="true"]');
    existing?.remove();
    activeFrame = null;
    framePromise = null;
  };

  const handleConnect = (port: chrome.runtime.Port): void => {
    if (port.name !== SANDBOX_OFFSCREEN_PORT) return;
    try {
      createExtensionRuntimeMessageContext(port.sender ?? {}, {
        runtimeId: runtime.id,
        extensionOrigin: runtime.getURL('/'),
        allowedPathnames: BACKGROUND_RUNTIME_PATHNAMES,
      });
    } catch {
      port.disconnect();
      return;
    }

    let disconnected = false;
    const safePostMessage = (message: unknown): void => {
      if (disconnected) return;
      try {
        port.postMessage(message);
      } catch {
        disconnected = true;
      }
    };

    port.onDisconnect.addListener(() => {
      disconnected = true;
    });

    port.onMessage.addListener((message: unknown) => {
      if (disconnected) return;
      const envelope = parseSandboxEnvelope(message, SANDBOX_MESSAGE_TYPES.offscreenRun);
      if (!envelope) {
        const requestId = readSandboxRequestId(message, SANDBOX_MESSAGE_TYPES.offscreenRun);
        if (requestId) {
          safePostMessage({
            type: SANDBOX_MESSAGE_TYPES.offscreenResult,
            requestId,
            result: createFailure('Invalid sandbox request.', 'sandbox_request_invalid'),
          });
        }
        return;
      }

      runSandboxInFrame(envelope.payload)
        .then((result) =>
          safePostMessage({
            type: SANDBOX_MESSAGE_TYPES.offscreenResult,
            requestId: envelope.requestId,
            result,
          }),
        )
        .catch((error) => {
          safePostMessage({
            type: SANDBOX_MESSAGE_TYPES.offscreenResult,
            requestId: envelope.requestId,
            result: createFailure(error instanceof Error ? error.message : String(error)),
          });
        });
    });
  };

  const handleMessage = (event: MessageEvent): void => {
    const frame =
      activeFrame ?? doc.querySelector<HTMLIFrameElement>('iframe[data-dpp-sandbox-frame="true"]');
    if (
      !frame ||
      !frame.isConnected ||
      !isTrustedSandboxMessageEvent(
        event.source,
        frame.contentWindow,
        event.origin,
        SANDBOX_OPAQUE_EVENT_ORIGIN,
      )
    )
      return;

    const envelope = parseSandboxEnvelope(event.data, SANDBOX_MESSAGE_TYPES.frameResult);
    if (!envelope) {
      const requestId = readSandboxRequestId(event.data, SANDBOX_MESSAGE_TYPES.frameResult);
      const pending = requestId ? pendingRuns.get(requestId) : undefined;
      if (!requestId || !pending) return;
      pendingRuns.delete(requestId);
      clearTimeout(pending.timeout);
      pending.resolve(createFailure('Invalid sandbox frame result.', 'sandbox_invalid_result'));
      return;
    }

    const pending = pendingRuns.get(envelope.requestId);
    if (!pending) return;
    pendingRuns.delete(envelope.requestId);
    clearTimeout(pending.timeout);
    pending.resolve(normalizeSandboxExecutionResult(envelope.result));
  };

  runtime.onConnect.addListener(handleConnect);
  win.addEventListener('message', handleMessage);

  async function runSandboxInFrame(payload: unknown): Promise<SandboxExecutionResult> {
    const request = validateRequest(payload);
    const frame = await ensureSandboxFrame();
    const contentWindow = frame.isConnected ? frame.contentWindow : null;
    if (!contentWindow) {
      resetSandboxFrame(frame);
      return createFailure('Sandbox frame is unavailable.');
    }

    const requestId = crypto.randomUUID();
    const timeoutMs = Math.max(1_000, request.timeoutMs + 1_000);

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pendingRuns.delete(requestId);
        resetSandboxFrame(frame);
        resolve(createFailure('Sandbox frame timed out.', 'sandbox_frame_timeout', timeoutMs));
      }, timeoutMs);

      pendingRuns.set(requestId, { resolve, timeout });
      try {
        contentWindow.postMessage(
          {
            type: SANDBOX_MESSAGE_TYPES.frameRun,
            requestId,
            payload: {
              ...request,
              pyodideBaseUrl,
            },
          },
          SANDBOX_FRAME_TARGET_ORIGIN,
        );
      } catch (error) {
        pendingRuns.delete(requestId);
        clearTimeout(timeout);
        resetSandboxFrame(frame);
        resolve(createFailure(error instanceof Error ? error.message : String(error)));
      }
    });
  }

  async function ensureSandboxFrame(): Promise<HTMLIFrameElement> {
    const currentPromise = framePromise;
    if (currentPromise) {
      try {
        const cachedFrame = await currentPromise;
        if (cachedFrame.isConnected && cachedFrame.contentWindow) {
          activeFrame = cachedFrame;
          return cachedFrame;
        }
        if (framePromise === currentPromise) {
          resetSandboxFrame(cachedFrame);
        } else if (framePromise) {
          return ensureSandboxFrame();
        }
      } catch {
        if (framePromise === currentPromise) {
          framePromise = null;
          activeFrame = null;
        } else if (framePromise) {
          return ensureSandboxFrame();
        }
      }
    }

    const existing = doc.querySelector<HTMLIFrameElement>('iframe[data-dpp-sandbox-frame="true"]');
    if (existing?.isConnected && existing.contentWindow) {
      activeFrame = existing;
      framePromise = Promise.resolve(existing);
      return existing;
    }
    if (existing) {
      existing.remove();
    }

    const pending = new Promise<HTMLIFrameElement>((resolve, reject) => {
      const frame = doc.createElement('iframe');
      frame.dataset.dppSandboxFrame = 'true';
      frame.src = sandboxFrameUrl;
      frame.style.display = 'none';

      let settled = false;
      const failLoad = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        frame.remove();
        if (framePromise === pending) {
          framePromise = null;
        }
        if (activeFrame === frame) {
          activeFrame = null;
        }
        reject(new Error('Sandbox frame failed to load.'));
      };

      const timeout = setTimeout(failLoad, frameReadyTimeoutMs);

      frame.addEventListener(
        'load',
        () => {
          if (settled) return;
          if (!frame.isConnected || !frame.contentWindow) {
            failLoad();
            return;
          }
          settled = true;
          clearTimeout(timeout);
          activeFrame = frame;
          resolve(frame);
        },
        { once: true },
      );

      frame.addEventListener('error', failLoad, { once: true });

      doc.body.appendChild(frame);
    });

    framePromise = pending;
    return pending;
  }

  const dispose = (): void => {
    runtime.onConnect.removeListener?.(handleConnect);
    win.removeEventListener('message', handleMessage);
    for (const [, pending] of pendingRuns) {
      clearTimeout(pending.timeout);
    }
    pendingRuns.clear();
    resetSandboxFrame();
  };

  return {
    ensureSandboxFrame,
    runSandboxInFrame,
    dispose,
  };
}

if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  typeof chrome !== 'undefined' &&
  Boolean(chrome.runtime?.onConnect)
) {
  createSandboxOffscreenHost();
}

function validateRequest(payload: unknown): SandboxRunRequest {
  return normalizeSandboxBoundaryRequest(payload, {
    invalidLanguage: 'Only JavaScript, TypeScript, Python, and HTML use the browser sandbox.',
    invalidCode: 'Sandbox code must be a non-empty string.',
  });
}

function createFailure(
  message: string,
  code = 'sandbox_offscreen_error',
  durationMs = 0,
): SandboxExecutionResult {
  return {
    ok: false,
    stdout: '',
    stderr: message,
    durationMs,
    truncated: false,
    error: code,
  };
}
