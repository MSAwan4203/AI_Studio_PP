// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERSISTENCE_RUNTIME_PAYLOAD_DECODERS } from '../core/messaging/persistence-runtime-request-codec';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import type { DeepSeekTheme } from '../core/types';
import {
  createLocalPreferenceRuntimeHandlers,
  type LocalPreferenceRuntimeHandlerDependencies,
} from '../entrypoints/background/local-preference-handlers';

interface ContentScriptDefinition {
  matches: string[];
  runAt?: string;
  main: () => Promise<void> | void;
}

const contentScriptContext: RuntimeMessageContext = {
  runtimeId: 'extension-id',
  surface: 'deepseek_content',
  senderUrl: 'https://aistudio.google.com/prompts/new_chat',
  senderOrigin: 'https://aistudio.google.com',
  tabId: 42,
  documentSessionId: 'doc-session-1',
};

function createLocalPreferenceDependencies(
  initialTheme: DeepSeekTheme | null = null,
): LocalPreferenceRuntimeHandlerDependencies {
  let persistedTheme: DeepSeekTheme | null = initialTheme;
  return {
    getDeepSeekTheme: vi.fn(async () => persistedTheme),
    saveDeepSeekTheme: vi.fn(async (theme: DeepSeekTheme) => {
      persistedTheme = theme;
    }),
    broadcastThemeUpdate: vi.fn(async () => undefined),
    getModelType: vi.fn(async () => 'expert' as const),
    setModelType: vi.fn(async () => undefined),
    broadcastStateUpdate: vi.fn(async () => undefined),
    getBackgroundConfig: vi.fn(async () => null),
    saveBackgroundConfig: vi.fn(async () => undefined),
    clearBackgroundConfig: vi.fn(async () => undefined),
    broadcastBackgroundUpdate: vi.fn(async () => undefined),
    getPetConfig: vi.fn(async () => ({
      enabled: false,
      position: 'bottom-right' as const,
      size: 64,
      opacity: 1,
      motion: true,
    })),
    savePetConfig: vi.fn(async () => undefined),
    clearPetConfig: vi.fn(async () => undefined),
    broadcastPetUpdate: vi.fn(async () => undefined),
    getMcpRequestTimeoutMs: vi.fn(async () => 60_000),
    saveMcpRequestTimeoutMs: vi.fn(async () => undefined),
    clearMcpRequestTimeoutMs: vi.fn(async () => undefined),
    broadcastMcpRequestTimeoutUpdate: vi.fn(async () => undefined),
  };
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('AI Studio content script theme sync', () => {
  const originalDefineContentScript = (globalThis as Record<string, unknown>).defineContentScript;
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  const NativeMutationObserver = globalThis.MutationObserver;
  let activeObservers: MutationObserver[] = [];
  let sendMessageMock: ReturnType<typeof vi.fn>;
  let runtimeLastError: { message: string } | undefined;
  let themeResponder: (message: Record<string, unknown>) => Promise<unknown> | unknown;
  let loadedContentScript: ContentScriptDefinition | null = null;
  let LoadedContextBar: typeof import('../core/aistudio/context-bar').AiStudioContextBar | null =
    null;

  beforeEach(async () => {
    vi.resetModules();
    activeObservers = [];
    globalThis.MutationObserver = class TrackedMutationObserver extends NativeMutationObserver {
      constructor(callback: MutationCallback) {
        super(callback);
        activeObservers.push(this);
      }
    };
    document.documentElement.className = '';
    document.documentElement.removeAttribute('style');
    document.body.className = '';
    document.body.removeAttribute('style');
    document.body.innerHTML = '';
    runtimeLastError = undefined;
    themeResponder = () => ({ ok: true });

    sendMessageMock = vi.fn(
      (message: Record<string, unknown>, callback?: (response?: unknown) => void) => {
        if (message.type === 'SET_DEEPSEEK_THEME') {
          Promise.resolve(themeResponder(message)).then((response) => {
            callback?.(response);
          });
          return;
        }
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
            reachable: false,
            authorized: false,
            geminiApiKeyConfigured: false,
            mcpServers: [],
            toolCount: 0,
          });
          return;
        }
        if (message.type === 'COMPOSE_AISTUDIO_CONTEXT') {
          callback?.({ ok: false });
          return;
        }
        callback?.({ ok: true });
      },
    );

    const runtimeMock = {
      get lastError() {
        return runtimeLastError;
      },
      sendMessage: sendMessageMock,
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    };

    (globalThis as Record<string, unknown>).chrome = {
      runtime: runtimeMock,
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
    };

    (globalThis as Record<string, unknown>).defineContentScript = (def: ContentScriptDefinition) =>
      def;
    const contextBarMod = await import('../core/aistudio/context-bar');
    LoadedContextBar = contextBarMod.AiStudioContextBar;
    const mod = await import('../entrypoints/content');
    loadedContentScript = mod.default as unknown as ContentScriptDefinition;
  });

  afterEach(() => {
    for (const observer of activeObservers) {
      observer.disconnect();
    }
    activeObservers = [];
    globalThis.MutationObserver = NativeMutationObserver;
    vi.restoreAllMocks();
    if (originalDefineContentScript === undefined) {
      delete (globalThis as Record<string, unknown>).defineContentScript;
    } else {
      (globalThis as Record<string, unknown>).defineContentScript = originalDefineContentScript;
    }
    if (originalChrome === undefined) {
      delete (globalThis as Record<string, unknown>).chrome;
    } else {
      (globalThis as Record<string, unknown>).chrome = originalChrome;
    }
    document.documentElement.className = '';
    document.body.className = '';
    document.body.innerHTML = '';
  });

  function getThemeMessages(): Array<Record<string, unknown>> {
    return sendMessageMock.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .filter((msg) => msg?.type === 'SET_DEEPSEEK_THEME');
  }

  it('sends wrapped { theme } payloads for dark and light that pass the persistence decoder and handler', async () => {
    const dependencies = createLocalPreferenceDependencies(null);
    const handlers = createLocalPreferenceRuntimeHandlers(dependencies);
    const themeHandler = handlers.find((candidate) => candidate.type === 'SET_DEEPSEEK_THEME');
    expect(themeHandler).toBeDefined();

    themeResponder = async (message) => {
      const decoded = PERSISTENCE_RUNTIME_PAYLOAD_DECODERS.SET_DEEPSEEK_THEME(message.payload);
      expect(decoded).toEqual(message.payload);
      return themeHandler!.handle(
        message as { type: string; payload?: unknown },
        contentScriptContext,
      );
    };

    document.documentElement.className = 'dark-theme';
    await loadedContentScript!.main();
    await flushAsyncWork();

    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);
    expect(dependencies.saveDeepSeekTheme).toHaveBeenCalledWith('dark');
    expect(dependencies.broadcastThemeUpdate).toHaveBeenCalledWith('dark', 42);

    document.documentElement.className = 'light-theme';
    await flushAsyncWork();

    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'light' } },
    ]);
    expect(dependencies.saveDeepSeekTheme).toHaveBeenCalledWith('light');
    expect(dependencies.broadcastThemeUpdate).toHaveBeenCalledWith('light', 42);
  });

  it('skips redundant SET_DEEPSEEK_THEME messages on unchanged theme mutations', async () => {
    const updateSpy = vi.spyOn(LoadedContextBar!.prototype, 'update');
    document.documentElement.className = 'dark-theme';
    await loadedContentScript!.main();
    await flushAsyncWork();

    expect(getThemeMessages()).toHaveLength(1);
    updateSpy.mockClear();

    // Unrelated class and style mutations keeping the same detected theme
    document.documentElement.className = 'dark-theme app-hydrated';
    document.body.setAttribute('style', 'margin: 0px;');
    await flushAsyncWork();

    expect(getThemeMessages()).toHaveLength(1);
    expect(updateSpy).toHaveBeenCalledWith({ theme: 'dark' });
  });

  it('retries theme sync after a failed response or runtime transport error', async () => {
    let attempt = 0;
    themeResponder = () => {
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, error: 'invalid_theme' };
      }
      if (attempt === 2) {
        runtimeLastError = {
          message: 'Could not establish connection. Receiving end does not exist.',
        };
        return undefined;
      }
      runtimeLastError = undefined;
      return { ok: true };
    };

    document.documentElement.className = 'dark-theme';
    await loadedContentScript!.main();
    await flushAsyncWork();

    // First attempt returned { ok: false } -> must retry on next mutation
    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);

    document.documentElement.className = 'dark-theme retry-1';
    await flushAsyncWork();
    runtimeLastError = undefined;

    // Second attempt rejected via chrome.runtime.lastError -> must retry again
    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);

    document.documentElement.className = 'dark-theme retry-2';
    await flushAsyncWork();

    // Third attempt succeeded -> fourth unchanged mutation is deduplicated
    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);

    document.documentElement.className = 'dark-theme after-success';
    await flushAsyncWork();
    expect(getThemeMessages()).toHaveLength(3);
  });

  it('resets synced theme state on stopAiStudioContent when re-mounting', async () => {
    document.documentElement.className = 'dark-theme';
    await loadedContentScript!.main();
    await flushAsyncWork();
    expect(getThemeMessages()).toHaveLength(1);

    // Re-running main() calls stopAiStudioContent() before startAiStudioContent()
    await loadedContentScript!.main();
    await flushAsyncWork();
    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
    ]);

    // Ensure old observer was disconnected: a single theme change triggers only one message
    document.documentElement.className = 'light-theme';
    await flushAsyncWork();
    expect(getThemeMessages()).toEqual([
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'dark' } },
      { type: 'SET_DEEPSEEK_THEME', payload: { theme: 'light' } },
    ]);
  });
});
