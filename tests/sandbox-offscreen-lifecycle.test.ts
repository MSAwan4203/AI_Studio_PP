import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSandboxOffscreenLifecycle,
  DEFAULT_SANDBOX_OFFSCREEN_IDLE_TIMEOUT_MS,
  SANDBOX_MESSAGE_TYPES,
  SANDBOX_OFFSCREEN_PORT,
} from '../core/sandbox';
import { createSandboxOffscreenHost } from '../entrypoints/sandbox-offscreen/main';

vi.mock('../core/sandbox/python-worker?worker&inline', () => ({
  default: class MockPythonWorker {},
}));

import { runWorkerSandbox } from '../core/sandbox/worker-runner';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('createSandboxOffscreenLifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses a bounded default idle timeout between 30s and 60s', () => {
    expect(DEFAULT_SANDBOX_OFFSCREEN_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(DEFAULT_SANDBOX_OFFSCREEN_IDLE_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('reuses the warm document for back-to-back runs and closes once after the idle timeout', async () => {
    let documentOpen = false;
    const hasDocument = vi.fn(async () => documentOpen);
    const createDocument = vi.fn(async () => {
      documentOpen = true;
    });
    const closeDocument = vi.fn(async () => {
      documentOpen = false;
    });

    const lifecycle = createSandboxOffscreenLifecycle(
      { hasDocument, createDocument, closeDocument },
      { idleTimeoutMs: 30_000 },
    );

    const release1 = lifecycle.beginRun();
    expect(lifecycle.getActiveRunCount()).toBe(1);
    await lifecycle.ensureDocument();
    expect(createDocument).toHaveBeenCalledTimes(1);
    release1();
    expect(lifecycle.getActiveRunCount()).toBe(0);

    // Second run arrives before idle timeout expires -> cancels timer and reuses warm document.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(closeDocument).not.toHaveBeenCalled();

    const release2 = lifecycle.beginRun();
    await lifecycle.ensureDocument();
    expect(createDocument).toHaveBeenCalledTimes(1);
    release2();
    // Idempotent release guard
    release2();
    expect(lifecycle.getActiveRunCount()).toBe(0);

    // Original timer would have fired at +10s; new timer should wait full 30s.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(closeDocument).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(closeDocument).toHaveBeenCalledTimes(1);
    expect(documentOpen).toBe(false);

    lifecycle.dispose();
  });

  it('skips closeDocument on idle expiry if Chrome already closed the document', async () => {
    const hasDocument = vi.fn(async () => false);
    const createDocument = vi.fn(async () => {});
    const closeDocument = vi.fn(async () => {});

    const lifecycle = createSandboxOffscreenLifecycle(
      { hasDocument, createDocument, closeDocument },
      { idleTimeoutMs: 1_000 },
    );

    const release = lifecycle.beginRun();
    await lifecycle.ensureDocument();
    release();

    await vi.advanceTimersByTimeAsync(1_000);
    await flushMicrotasks();
    expect(closeDocument).not.toHaveBeenCalled();

    lifecycle.dispose();
  });

  it('serializes concurrent createDocument calls and waits for in-flight closeDocument before recreating', async () => {
    let documentOpen = false;
    const events: string[] = [];
    const firstCreate = createDeferred<void>();
    const pendingClose = createDeferred<void>();
    let createCalls = 0;

    const lifecycle = createSandboxOffscreenLifecycle(
      {
        hasDocument: vi.fn(async () => documentOpen),
        createDocument: vi.fn(async () => {
          createCalls += 1;
          events.push(`create-start-${createCalls}`);
          if (createCalls === 1) {
            await firstCreate.promise;
          }
          documentOpen = true;
          events.push(`create-end-${createCalls}`);
        }),
        closeDocument: vi.fn(async () => {
          events.push('close-start');
          await pendingClose.promise;
          documentOpen = false;
          events.push('close-end');
        }),
      },
      { idleTimeoutMs: 1_000 },
    );

    // Two concurrent runs share a single createDocument call.
    const releaseA = lifecycle.beginRun();
    const releaseB = lifecycle.beginRun();
    const ensureA = lifecycle.ensureDocument();
    const ensureB = lifecycle.ensureDocument();
    await flushMicrotasks();
    expect(events).toEqual(['create-start-1']);

    firstCreate.resolve();
    await Promise.all([ensureA, ensureB]);
    expect(events).toEqual(['create-start-1', 'create-end-1']);

    releaseA();
    releaseB();

    // Trigger idle close and leave closeDocument in flight.
    await vi.advanceTimersByTimeAsync(1_000);
    await flushMicrotasks();
    expect(events).toEqual(['create-start-1', 'create-end-1', 'close-start']);

    // New concurrent run arrives while closeDocument is still pending.
    const releaseC = lifecycle.beginRun();
    const ensureC = lifecycle.ensureDocument();
    await flushMicrotasks();
    // Must not start createDocument #2 before closeDocument finishes.
    expect(events).toEqual(['create-start-1', 'create-end-1', 'close-start']);

    pendingClose.resolve();
    await ensureC;
    expect(events).toEqual([
      'create-start-1',
      'create-end-1',
      'close-start',
      'close-end',
      'create-start-2',
      'create-end-2',
    ]);

    releaseC();
    lifecycle.dispose();
  });

  it('defers unhealthy teardown while another run is active, closes immediately when idle, and recreates on next run', async () => {
    let documentOpen = false;
    const createDocument = vi.fn(async () => {
      documentOpen = true;
    });
    const closeDocument = vi.fn(async () => {
      documentOpen = false;
    });

    const lifecycle = createSandboxOffscreenLifecycle(
      {
        hasDocument: vi.fn(async () => documentOpen),
        createDocument,
        closeDocument,
      },
      { idleTimeoutMs: 60_000 },
    );

    const release1 = lifecycle.beginRun();
    const release2 = lifecycle.beginRun();
    await Promise.all([lifecycle.ensureDocument(), lifecycle.ensureDocument()]);
    expect(createDocument).toHaveBeenCalledTimes(1);

    // Run 1 settles with sandbox_offscreen_timeout / sandbox_offscreen_disconnected.
    lifecycle.markUnhealthy();
    release1();
    await flushMicrotasks();
    // Run 2 is still in flight -> must not close yet.
    expect(closeDocument).not.toHaveBeenCalled();

    // Run 2 finishes -> closes immediately without waiting for idle timeout.
    release2();
    await flushMicrotasks();
    expect(closeDocument).toHaveBeenCalledTimes(1);
    expect(documentOpen).toBe(false);

    // Next run creates a fresh document.
    const release3 = lifecycle.beginRun();
    await lifecycle.ensureDocument();
    expect(createDocument).toHaveBeenCalledTimes(2);
    release3();

    lifecycle.dispose();
  });

  it('handles closeDocument rejections and missing closeDocument API safely', async () => {
    const onCloseError = vi.fn();
    const lifecycleWithRejection = createSandboxOffscreenLifecycle(
      {
        hasDocument: vi.fn(async () => true),
        createDocument: vi.fn(async () => {}),
        closeDocument: vi.fn(async () => {
          throw new Error('No current offscreen document.');
        }),
      },
      { idleTimeoutMs: 500, onCloseError },
    );

    const release1 = lifecycleWithRejection.beginRun();
    lifecycleWithRejection.markUnhealthy();
    release1();
    await flushMicrotasks();
    expect(onCloseError).toHaveBeenCalledTimes(1);
    lifecycleWithRejection.dispose();

    const lifecycleWithoutClose = createSandboxOffscreenLifecycle(
      {
        hasDocument: vi.fn(async () => true),
        createDocument: vi.fn(async () => {}),
      },
      { idleTimeoutMs: 500 },
    );
    const release2 = lifecycleWithoutClose.beginRun();
    release2();
    await vi.advanceTimersByTimeAsync(500);
    await flushMicrotasks();
    lifecycleWithoutClose.dispose();
  });
});

describe('sandbox-offscreen host port disconnect and iframe recycling', () => {
  const EXTENSION_ID = 'test-extension-id';
  const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
  let host: ReturnType<typeof createSandboxOffscreenHost> | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    host?.dispose();
    host = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  function createMockRuntime() {
    const connectListeners = new Set<(port: chrome.runtime.Port) => void>();
    return {
      runtime: {
        id: EXTENSION_ID,
        getURL: (path: string) => `${EXTENSION_ORIGIN}/${path.replace(/^\/+/, '')}`,
        onConnect: {
          addListener: (listener: (port: chrome.runtime.Port) => void) => {
            connectListeners.add(listener);
          },
          removeListener: (listener: (port: chrome.runtime.Port) => void) => {
            connectListeners.delete(listener);
          },
        } as unknown as typeof chrome.runtime.onConnect,
      },
      emitConnect(port: chrome.runtime.Port) {
        for (const listener of connectListeners) {
          listener(port);
        }
      },
    };
  }

  function createMockPort() {
    const messageListeners = new Set<(message: unknown) => void>();
    const disconnectListeners = new Set<() => void>();
    let disconnected = false;
    const postMessage = vi.fn((_message: unknown) => {
      if (disconnected) {
        throw new Error('Attempting to use a disconnected port object');
      }
    });
    const disconnect = vi.fn(() => {
      if (disconnected) return;
      disconnected = true;
      for (const listener of disconnectListeners) {
        listener();
      }
    });

    const port = {
      name: SANDBOX_OFFSCREEN_PORT,
      sender: {
        id: EXTENSION_ID,
        url: `${EXTENSION_ORIGIN}/background.js`,
      },
      postMessage,
      disconnect,
      onMessage: {
        addListener: (listener: (message: unknown) => void) => {
          messageListeners.add(listener);
        },
      },
      onDisconnect: {
        addListener: (listener: () => void) => {
          disconnectListeners.add(listener);
        },
      },
    } as unknown as chrome.runtime.Port;

    return {
      port,
      postMessage,
      emitMessage(message: unknown) {
        for (const listener of messageListeners) {
          listener(message);
        }
      },
      emitDisconnect() {
        disconnected = true;
        for (const listener of disconnectListeners) {
          listener();
        }
      },
    };
  }

  function attachFakeContentWindow(frame: HTMLIFrameElement) {
    const posted: Array<{ message: unknown; targetOrigin: string }> = [];
    const fakeWindow = {
      postMessage: vi.fn((message: unknown, targetOrigin: string) => {
        posted.push({ message, targetOrigin });
      }),
    } as unknown as Window;
    Object.defineProperty(frame, 'contentWindow', {
      configurable: true,
      value: fakeWindow,
    });
    return { fakeWindow, posted };
  }

  it('ignores late writes when a runtime port disconnects during an async run', async () => {
    const { runtime, emitConnect } = createMockRuntime();
    host = createSandboxOffscreenHost({ runtime, frameReadyTimeoutMs: 1_000 });

    const mockPort = createMockPort();
    emitConnect(mockPort.port);

    mockPort.emitMessage({
      type: SANDBOX_MESSAGE_TYPES.offscreenRun,
      requestId: 'req-disconnect-1',
      payload: {
        language: 'javascript',
        code: 'return 1 + 1;',
        timeoutMs: 1_000,
      },
    });

    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(frame).not.toBeNull();
    const { fakeWindow, posted } = attachFakeContentWindow(frame!);
    frame!.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    expect(posted).toHaveLength(1);
    const frameRequestId = (posted[0].message as { requestId: string }).requestId;

    // Disconnect the port before the sandbox frame finishes.
    mockPort.emitDisconnect();

    // Frame finishes and posts its result back to the offscreen host.
    window.dispatchEvent(
      new MessageEvent('message', {
        source: fakeWindow,
        origin: 'null',
        data: {
          type: SANDBOX_MESSAGE_TYPES.frameResult,
          requestId: frameRequestId,
          result: {
            ok: true,
            stdout: '',
            stderr: '',
            result: '2',
            durationMs: 5,
            truncated: false,
          },
        },
      }),
    );
    await flushMicrotasks();

    expect(mockPort.postMessage).not.toHaveBeenCalled();
  });

  it('recycles the iframe after a sandbox_frame_timeout and creates a fresh iframe on the next run', async () => {
    const { runtime } = createMockRuntime();
    host = createSandboxOffscreenHost({ runtime, frameReadyTimeoutMs: 1_000 });

    const run1 = host.runSandboxInFrame({
      language: 'javascript',
      code: 'while (true) {}',
      timeoutMs: 1_000,
    });

    const firstFrame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(firstFrame).not.toBeNull();
    attachFakeContentWindow(firstFrame!);
    firstFrame!.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    // Advance past run timeout (timeoutMs + 1000 = 2000ms).
    await vi.advanceTimersByTimeAsync(2_000);
    const result1 = await run1;
    expect(result1.ok).toBe(false);
    expect(result1.error).toBe('sandbox_frame_timeout');
    expect(firstFrame!.isConnected).toBe(false);
    expect(document.querySelector('iframe[data-dpp-sandbox-frame="true"]')).toBeNull();

    // Next run creates a brand-new iframe and succeeds.
    const run2 = host.runSandboxInFrame({
      language: 'javascript',
      code: 'return 42;',
      timeoutMs: 1_000,
    });
    const secondFrame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(secondFrame).not.toBeNull();
    expect(secondFrame).not.toBe(firstFrame);
    const { fakeWindow, posted } = attachFakeContentWindow(secondFrame!);
    secondFrame!.dispatchEvent(new Event('load'));
    await flushMicrotasks();

    const frameRequestId = (posted[0].message as { requestId: string }).requestId;
    window.dispatchEvent(
      new MessageEvent('message', {
        source: fakeWindow,
        origin: 'null',
        data: {
          type: SANDBOX_MESSAGE_TYPES.frameResult,
          requestId: frameRequestId,
          result: {
            ok: true,
            stdout: '',
            stderr: '',
            result: '42',
            durationMs: 3,
            truncated: false,
          },
        },
      }),
    );

    const result2 = await run2;
    expect(result2.ok).toBe(true);
    expect(result2.result).toBe('42');
  });

  it('recreates the iframe when the cached iframe becomes detached or fails to load', async () => {
    const { runtime } = createMockRuntime();
    host = createSandboxOffscreenHost({ runtime, frameReadyTimeoutMs: 1_000 });

    // First attempt fails with error event -> removes iframe and resets framePromise.
    const failedLoad = host.ensureSandboxFrame();
    const brokenFrame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(brokenFrame).not.toBeNull();
    brokenFrame!.dispatchEvent(new Event('error'));
    await expect(failedLoad).rejects.toThrow('Sandbox frame failed to load.');
    expect(brokenFrame!.isConnected).toBe(false);

    // Second attempt loads successfully.
    const loadedPromise = host.ensureSandboxFrame();
    const healthyFrame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(healthyFrame).not.toBeNull();
    attachFakeContentWindow(healthyFrame!);
    healthyFrame!.dispatchEvent(new Event('load'));
    expect(await loadedPromise).toBe(healthyFrame);

    // Detach the cached iframe -> next ensureSandboxFrame creates a fresh iframe.
    healthyFrame!.remove();
    expect(healthyFrame!.isConnected).toBe(false);

    const replacementPromise = host.ensureSandboxFrame();
    await flushMicrotasks();
    const replacementFrame = document.querySelector<HTMLIFrameElement>(
      'iframe[data-dpp-sandbox-frame="true"]',
    );
    expect(replacementFrame).not.toBeNull();
    expect(replacementFrame).not.toBe(healthyFrame);
    attachFakeContentWindow(replacementFrame!);
    replacementFrame!.dispatchEvent(new Event('load'));
    expect(await replacementPromise).toBe(replacementFrame);
  });
});

describe('runWorkerSandbox TypeScript transpile failure cleanup', () => {
  const originalWorker = globalThis.Worker;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    globalThis.Worker = originalWorker;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('returns a structured failure for invalid TypeScript without allocating a Blob URL, Worker, or timer', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-worker');
    const revokeObjectURL = vi.fn();
    const workerConstructed = vi.fn();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    globalThis.Worker = class MockWorker {
      constructor(url: string | URL) {
        workerConstructed(url);
      }
      terminate() {}
      postMessage() {}
    } as unknown as typeof Worker;

    const result = await runWorkerSandbox({
      language: 'typescript',
      code: 'const x: number = ;',
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('sandbox_exception');
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(workerConstructed).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });

  it('transpiles valid TypeScript before posting to the worker and cleans up on completion', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-ts-worker');
    const revokeObjectURL = vi.fn();
    const terminated = vi.fn();
    const postedPayloads: unknown[] = [];

    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    globalThis.Worker = class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = terminated;
      postMessage(payload: unknown) {
        postedPayloads.push(payload);
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              ok: true,
              stdout: '',
              stderr: '',
              result: '42',
              truncated: false,
            },
          } as MessageEvent);
        });
      }
    } as unknown as typeof Worker;

    const result = await runWorkerSandbox({
      language: 'typescript',
      code: 'const answer: number = 42; return answer;',
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(true);
    expect(result.result).toBe('42');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-ts-worker');
    expect(terminated).toHaveBeenCalledTimes(1);
    expect((postedPayloads[0] as { code: string }).code).not.toContain(': number');
  });
});
