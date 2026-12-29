import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeepSeekTheme } from '../core/types';
import { applyStoredTheme, applyTheme } from '../entrypoints/sidepanel/theme-bootstrap';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('sidepanel theme bootstrap', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('color-scheme');
  });

  it('applies light and dark themes and clears attributes for null or undefined', () => {
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    applyTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');

    applyTheme(null);
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(document.documentElement.style.colorScheme).toBe('');
  });

  it('fetches initial stored theme and applies it to documentElement', async () => {
    const requestTheme = vi.fn(async (): Promise<DeepSeekTheme | null> => 'dark');
    const addMessageListener = vi.fn();

    applyStoredTheme({
      hasRuntimeTransport: () => true,
      requestTheme,
      addMessageListener,
      onError: vi.fn(),
    });
    await flushMicrotasks();

    expect(requestTheme).toHaveBeenCalledTimes(1);
    expect(addMessageListener).toHaveBeenCalledTimes(1);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('rejects stale initial theme responses after a newer THEME_UPDATED event arrives', async () => {
    const initial = createDeferred<DeepSeekTheme | null>();
    let messageListener: ((message: unknown) => void) | undefined;

    applyStoredTheme({
      hasRuntimeTransport: () => true,
      requestTheme: () => initial.promise,
      addMessageListener: (listener) => {
        messageListener = listener;
      },
      onError: vi.fn(),
    });

    messageListener?.({ type: 'THEME_UPDATED', theme: 'light' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    // Resolve stale initial response with 'dark' — generation fence must ignore it.
    initial.resolve('dark');
    await flushMicrotasks();

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('falls back to clearing theme on current request error, but ignores stale errors after THEME_UPDATED', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const onError = vi.fn();
    const failure = new Error('runtime disconnected');

    applyStoredTheme({
      hasRuntimeTransport: () => true,
      requestTheme: () => Promise.reject(failure),
      addMessageListener: vi.fn(),
      onError,
    });
    await flushMicrotasks();

    expect(onError).toHaveBeenCalledWith(failure);
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    const staleFailure = createDeferred<DeepSeekTheme | null>();
    const staleOnError = vi.fn();
    let listener: ((message: unknown) => void) | undefined;

    applyStoredTheme({
      hasRuntimeTransport: () => true,
      requestTheme: () => staleFailure.promise,
      addMessageListener: (cb) => {
        listener = cb;
      },
      onError: staleOnError,
    });

    listener?.({ type: 'THEME_UPDATED', theme: 'dark' });
    staleFailure.reject(new Error('stale error'));
    await flushMicrotasks();

    expect(staleOnError).not.toHaveBeenCalled();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('ignores malformed or unrelated runtime messages and skips bootstrap when runtime transport is absent', () => {
    const requestTheme = vi.fn(async () => 'dark' as const);
    const addMessageListener = vi.fn();

    applyStoredTheme({
      hasRuntimeTransport: () => false,
      requestTheme,
      addMessageListener,
    });
    expect(requestTheme).not.toHaveBeenCalled();
    expect(addMessageListener).not.toHaveBeenCalled();

    let listener: ((message: unknown) => void) | undefined;
    applyStoredTheme({
      hasRuntimeTransport: () => true,
      requestTheme: () => new Promise(() => undefined),
      addMessageListener: (cb) => {
        listener = cb;
      },
    });

    listener?.({ type: 'THEME_UPDATED', theme: 'system' });
    listener?.({ type: 'OTHER_EVENT', theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    listener?.({ type: 'THEME_UPDATED', theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
