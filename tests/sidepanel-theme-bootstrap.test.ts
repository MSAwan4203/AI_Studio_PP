import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function stubChromeRuntime(options: {
  sendMessage?: (message: unknown) => Promise<unknown>;
  addListener?: (listener: (message: unknown) => void) => void;
}) {
  const sendMessage = vi.fn(options.sendMessage ?? (async () => null));
  const addListener = vi.fn(options.addListener ?? (() => undefined));
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: {
        addListener,
      },
    },
  });
  return { sendMessage, addListener };
}

describe('sidepanel theme bootstrap', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('color-scheme');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
    const { sendMessage, addListener } = stubChromeRuntime({
      sendMessage: async (): Promise<DeepSeekTheme | null> => 'dark',
    });

    applyStoredTheme();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ type: 'GET_DEEPSEEK_THEME' });
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('rejects stale initial theme responses after a newer THEME_UPDATED event arrives', async () => {
    const initial = createDeferred<DeepSeekTheme | null>();
    let messageListener: ((message: unknown) => void) | undefined;

    stubChromeRuntime({
      sendMessage: () => initial.promise,
      addListener: (listener) => {
        messageListener = listener;
      },
    });

    applyStoredTheme();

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
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    stubChromeRuntime({
      sendMessage: () => Promise.reject(new Error('runtime disconnected')),
    });

    applyStoredTheme();
    await flushMicrotasks();

    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to load DeepSeek theme',
      expect.objectContaining({ message: 'runtime disconnected' }),
    );
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    errorSpy.mockClear();
    const staleFailure = createDeferred<DeepSeekTheme | null>();
    let listener: ((message: unknown) => void) | undefined;

    stubChromeRuntime({
      sendMessage: () => staleFailure.promise,
      addListener: (cb) => {
        listener = cb;
      },
    });

    applyStoredTheme();

    listener?.({ type: 'THEME_UPDATED', theme: 'dark' });
    staleFailure.reject(new Error('stale error'));
    await flushMicrotasks();

    expect(errorSpy).not.toHaveBeenCalled();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('ignores malformed or unrelated runtime messages and skips bootstrap when runtime transport is absent', () => {
    vi.stubGlobal('chrome', undefined);
    expect(() => applyStoredTheme()).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    let listener: ((message: unknown) => void) | undefined;
    stubChromeRuntime({
      sendMessage: () => new Promise(() => undefined),
      addListener: (cb) => {
        listener = cb;
      },
    });

    applyStoredTheme();

    listener?.({ type: 'THEME_UPDATED', theme: 'system' });
    listener?.({ type: 'OTHER_EVENT', theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    listener?.({ type: 'THEME_UPDATED', theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
