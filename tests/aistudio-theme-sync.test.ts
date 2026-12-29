// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface RegisteredContentScript {
  main: () => Promise<void> | void;
}

describe('AI Studio content script startThemeSync', () => {
  const sentMessages: Array<Record<string, unknown>> = [];
  const runtimeListeners: Array<(...args: unknown[]) => unknown> = [];

  beforeEach(() => {
    vi.resetModules();
    sentMessages.length = 0;
    runtimeListeners.length = 0;
    document.documentElement.className = 'dark-theme';
    document.documentElement.removeAttribute('style');
    document.body.className = '';
    document.body.removeAttribute('style');
    document.body.innerHTML = '';

    (
      globalThis as unknown as {
        defineContentScript?: (def: RegisteredContentScript) => RegisteredContentScript;
      }
    ).defineContentScript = (def) => def;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async () => ({
            aistudio_pp_page_automation: {
              autoInjectEnabled: false,
              autoLoopEnabled: false,
            },
          })),
          set: vi.fn(async () => undefined),
        },
      },
      runtime: {
        lastError: undefined,
        sendMessage: vi.fn(
          (message: Record<string, unknown>, callback?: (res?: unknown) => void) => {
            sentMessages.push(message);
            if (
              message.type === 'GET_MEMORIES' ||
              message.type === 'GET_SKILLS' ||
              message.type === 'GET_TOOL_DESCRIPTORS'
            ) {
              callback?.([]);
              return;
            }
            if (message.type === 'GET_ACTIVE_PRESET') {
              callback?.(null);
              return;
            }
            if (message.type === 'GET_LOCAL_BACKEND_STATUS') {
              callback?.({
                ok: true,
                reachable: true,
                authorized: true,
                geminiApiKeyConfigured: true,
                mcpServers: [],
                toolCount: 0,
              });
              return;
            }
            callback?.({ ok: true });
          },
        ),
        onMessage: {
          addListener: vi.fn((listener: (...args: unknown[]) => unknown) => {
            runtimeListeners.push(listener);
          }),
          removeListener: vi.fn(),
        },
      },
    };
  });

  afterEach(() => {
    document.getElementById('aistudio-pp-context-bar-host')?.remove();
    vi.restoreAllMocks();
  });

  it('emits SET_DEEPSEEK_THEME with { theme } payload once on mount and deduplicates unchanged mutations', async () => {
    const { AiStudioContextBar } = await import('../core/aistudio/context-bar');
    const updateSpy = vi.spyOn(AiStudioContextBar.prototype, 'update');

    const mod = await import('../entrypoints/content');
    const script = mod.default as unknown as RegisteredContentScript;
    await script.main();

    const getThemeMessages = () => sentMessages.filter((msg) => msg.type === 'SET_DEEPSEEK_THEME');
    const getThemeBarUpdates = () => updateSpy.mock.calls.filter(([patch]) => 'theme' in patch);

    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);
    expect(getThemeBarUpdates()).toEqual([[{ theme: 'dark' }]]);

    // Trigger duplicate class/style mutations that keep the same detected theme ('dark').
    document.documentElement.setAttribute('style', '--custom-prop: 1');
    document.body.setAttribute('style', 'opacity: 1');
    document.documentElement.classList.add('unrelated-class');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(getThemeMessages()).toHaveLength(1);
    expect(getThemeBarUpdates()).toHaveLength(1);

    // Switch page theme from dark to light.
    document.documentElement.className = 'light-theme';
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'light' } },
    ]);
    expect(getThemeBarUpdates()).toEqual([[{ theme: 'dark' }], [{ theme: 'light' }]]);

    // Duplicate mutation while still light produces zero new updates.
    document.body.setAttribute('style', 'margin: 0');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(getThemeMessages()).toHaveLength(2);
    expect(getThemeBarUpdates()).toHaveLength(2);
  });
});
