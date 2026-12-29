export const DEFAULT_MEMORY_ACCESS_DEBOUNCE_MS = 1000;

export interface MemoryAccessTrackerOptions {
  touchMemories(ids: number[]): Promise<void>;
  onError(error: unknown): void;
  debounceMs?: number;
}

export interface MemoryAccessTracker {
  record(ids: readonly number[]): void;
  flush(): Promise<void>;
  dispose(): void;
}

/**
 * Debounces and deduplicates memory access tracking so rapid prompt turns
 * coalesce into batched IndexedDB writes without blocking prompt submission.
 */
export function createMemoryAccessTracker(
  options: MemoryAccessTrackerOptions,
): MemoryAccessTracker {
  const debounceMs = options.debounceMs ?? DEFAULT_MEMORY_ACCESS_DEBOUNCE_MS;
  const pendingIds = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushPromise: Promise<void> | null = null;
  let disposed = false;

  const scheduleFlush = () => {
    if (disposed || pendingIds.size === 0) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, debounceMs);
  };

  const runFlush = async () => {
    while (pendingIds.size > 0 && !disposed) {
      const batch = Array.from(pendingIds);
      pendingIds.clear();
      try {
        await options.touchMemories(batch);
      } catch (error) {
        options.onError(error);
      }
    }
  };

  const flush = async (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (flushPromise) {
      await flushPromise;
      if (pendingIds.size === 0 || disposed) return;
    }
    if (pendingIds.size === 0 || disposed) return;
    flushPromise = runFlush().finally(() => {
      flushPromise = null;
    });
    await flushPromise;
  };

  return {
    record(ids: readonly number[]) {
      if (disposed || ids.length === 0) return;
      let added = false;
      for (const id of ids) {
        if (Number.isSafeInteger(id) && id > 0) {
          pendingIds.add(id);
          added = true;
        }
      }
      if (added) scheduleFlush();
    },
    flush,
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingIds.clear();
    },
  };
}
