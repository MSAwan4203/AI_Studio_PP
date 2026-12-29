export const DEFAULT_SANDBOX_OFFSCREEN_IDLE_TIMEOUT_MS = 45_000;

export interface SandboxOffscreenDocumentPort {
  hasDocument: () => Promise<boolean>;
  createDocument: () => Promise<void>;
  closeDocument?: () => Promise<void>;
}

export interface SandboxOffscreenLifecycleOptions {
  idleTimeoutMs?: number;
  onCloseError?: (error: unknown) => void;
}

export interface SandboxOffscreenLifecycle {
  beginRun: () => () => void;
  ensureDocument: () => Promise<void>;
  markUnhealthy: () => void;
  getActiveRunCount: () => number;
  dispose: () => void;
}

export function createSandboxOffscreenLifecycle(
  port: SandboxOffscreenDocumentPort,
  options: SandboxOffscreenLifecycleOptions = {},
): SandboxOffscreenLifecycle {
  const idleTimeoutMs = Math.max(
    1,
    Math.floor(options.idleTimeoutMs ?? DEFAULT_SANDBOX_OFFSCREEN_IDLE_TIMEOUT_MS),
  );

  let activeRuns = 0;
  let needsTeardown = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingCreate: Promise<void> | null = null;
  let pendingClose: Promise<void> | null = null;

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const closeDocumentIfIdle = (forced: boolean): Promise<void> => {
    clearIdleTimer();
    if (activeRuns > 0) return Promise.resolve();
    if (pendingClose) return pendingClose;

    needsTeardown = false;
    if (!port.closeDocument) return Promise.resolve();

    const closeFn = port.closeDocument;
    const closeTask = (async () => {
      try {
        if (pendingCreate) {
          try {
            await pendingCreate;
          } catch {
            // Creation failed; still check whether a document exists before closing.
          }
        }
        if (!forced && activeRuns > 0) return;
        const exists = await port.hasDocument();
        if (!exists) return;
        if (!forced && activeRuns > 0) return;
        await closeFn();
      } catch (error) {
        options.onCloseError?.(error);
      }
    })().finally(() => {
      if (pendingClose === closeTask) {
        pendingClose = null;
      }
    });

    pendingClose = closeTask;
    return closeTask;
  };

  const scheduleIdleClose = (): void => {
    clearIdleTimer();
    if (activeRuns > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void closeDocumentIfIdle(false);
    }, idleTimeoutMs);
  };

  const beginRun = (): (() => void) => {
    activeRuns += 1;
    clearIdleTimer();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeRuns = Math.max(0, activeRuns - 1);
      if (activeRuns === 0) {
        if (needsTeardown) {
          void closeDocumentIfIdle(true);
        } else {
          scheduleIdleClose();
        }
      }
    };
  };

  const ensureDocument = async (): Promise<void> => {
    while (pendingClose) {
      await pendingClose;
    }

    if (!pendingCreate) {
      const createTask = (async () => {
        if (await port.hasDocument()) return;
        await port.createDocument();
      })().finally(() => {
        if (pendingCreate === createTask) {
          pendingCreate = null;
        }
      });
      pendingCreate = createTask;
    }

    await pendingCreate;
  };

  const markUnhealthy = (): void => {
    needsTeardown = true;
    if (activeRuns === 0) {
      void closeDocumentIfIdle(true);
    }
  };

  const getActiveRunCount = (): number => activeRuns;

  const dispose = (): void => {
    clearIdleTimer();
  };

  return {
    beginRun,
    ensureDocument,
    markUnhealthy,
    getActiveRunCount,
    dispose,
  };
}
