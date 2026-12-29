// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function createChromeContentStub(
  storage: Map<string, unknown>,
  composedContext = '# User Memories\n- Secret memory',
) {
  const sendMessage = vi.fn(
    (message: { type?: string }, callback?: (response?: unknown) => void) => {
      let response: unknown = { ok: true };
      if (message.type === 'GET_MEMORIES')
        response = [{ id: 1, type: 'user', name: 'Note', content: 'Secret memory', tags: [] }];
      else if (message.type === 'GET_SKILLS') response = [];
      else if (message.type === 'GET_ACTIVE_PRESET') response = null;
      else if (message.type === 'GET_TOOL_DESCRIPTORS') response = [];
      else if (message.type === 'GET_LOCAL_BACKEND_STATUS') {
        response = {
          ok: true,
          reachable: true,
          authorized: true,
          geminiApiKeyConfigured: false,
          mcpServers: [],
          toolCount: 0,
        };
      } else if (message.type === 'COMPOSE_AISTUDIO_CONTEXT') {
        response = { ok: true, context: composedContext };
      }
      callback?.(response);
    },
  );

  return {
    runtime: {
      lastError: undefined,
      sendMessage,
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storage.get(key) })),
        set: vi.fn(async (value: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(value)) {
            storage.set(k, v);
          }
        }),
      },
    },
  };
}

let contentModule: typeof import('../entrypoints/content');

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('defineContentScript', (config: unknown) => config);
  document.body.innerHTML = `
    <ms-system-instructions>
      <textarea aria-label="System Instructions"></textarea>
    </ms-system-instructions>
    <ms-prompt-box>
      <textarea aria-label="Enter a prompt"></textarea>
      <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
    </ms-prompt-box>
  `;
  contentModule = await import('../entrypoints/content');
});

afterEach(() => {
  contentModule.stopAiStudioContent();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('content.ts strict opt-in consent gates', () => {
  it('defaults autoInjectEnabled, autoLoopEnabled, autoMemorySaveEnabled, and consentDecided to false', async () => {
    const storage = new Map<string, unknown>();
    vi.stubGlobal('chrome', createChromeContentStub(storage));

    expect(contentModule.DEFAULT_PAGE_AUTOMATION_PREFS).toEqual({
      autoInjectEnabled: false,
      autoLoopEnabled: false,
      autoMemorySaveEnabled: false,
      consentDecided: false,
    });

    const loaded = await contentModule.loadPageAutomationPrefs();
    expect(loaded).toEqual({
      autoInjectEnabled: false,
      autoLoopEnabled: false,
      autoMemorySaveEnabled: false,
      consentDecided: false,
    });
  });

  it('preserves explicit saved preferences for existing users after upgrade', async () => {
    const storage = new Map<string, unknown>();
    storage.set(contentModule.PAGE_AUTOMATION_STORAGE_KEY, {
      autoInjectEnabled: true,
      autoLoopEnabled: false,
    });
    vi.stubGlobal('chrome', createChromeContentStub(storage));

    const loaded = await contentModule.loadPageAutomationPrefs();
    expect(loaded).toEqual({
      autoInjectEnabled: true,
      autoLoopEnabled: false,
      autoMemorySaveEnabled: false,
      consentDecided: true,
    });
  });

  it('does not auto-inject or start Auto-Loop on a fresh profile and shows the Shadow DOM consent banner', async () => {
    const storage = new Map<string, unknown>();
    const chromeStub = createChromeContentStub(storage);
    vi.stubGlobal('chrome', chromeStub);

    await contentModule.startAiStudioContent();
    await vi.advanceTimersByTimeAsync(2_000);

    const sysTextarea = document.querySelector(
      'ms-system-instructions textarea',
    ) as HTMLTextAreaElement;
    expect(sysTextarea.value).toBe('');
    expect(chromeStub.runtime.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'COMPOSE_AISTUDIO_CONTEXT' }),
      expect.any(Function),
    );

    const host = document.getElementById('aistudio-pp-context-bar-host');
    expect(host).not.toBeNull();
    const shadow = host!.shadowRoot!;
    const banner = shadow.querySelector('.ais-consent-banner');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('aistudio.google.com');
    expect(shadow.textContent).toContain('Auto: Off');
  });

  it('persists user opt-in choices from the consent banner and activates only selected features', async () => {
    const storage = new Map<string, unknown>();
    const chromeStub = createChromeContentStub(storage);
    vi.stubGlobal('chrome', chromeStub);

    await contentModule.startAiStudioContent();

    const host = document.getElementById('aistudio-pp-context-bar-host')!;
    const shadow = host.shadowRoot!;
    const autoInjectCheckbox = shadow.querySelector(
      'input[data-consent-option="autoInjectEnabled"]',
    ) as HTMLInputElement;
    const autoLoopCheckbox = shadow.querySelector(
      'input[data-consent-option="autoLoopEnabled"]',
    ) as HTMLInputElement;
    const saveBtn = shadow.querySelector('button[data-consent-action="save"]') as HTMLButtonElement;

    expect(autoInjectCheckbox.checked).toBe(false);
    expect(autoLoopCheckbox.checked).toBe(false);

    autoInjectCheckbox.checked = true;
    autoInjectCheckbox.dispatchEvent(new Event('change'));
    saveBtn.click();

    await vi.advanceTimersByTimeAsync(500);

    expect(storage.get(contentModule.PAGE_AUTOMATION_STORAGE_KEY)).toEqual({
      autoInjectEnabled: true,
      autoLoopEnabled: false,
      autoMemorySaveEnabled: false,
      consentDecided: true,
    });
    expect(shadow.querySelector('.ais-consent-banner')).toBeNull();

    const sysTextarea = document.querySelector(
      'ms-system-instructions textarea',
    ) as HTMLTextAreaElement;
    expect(sysTextarea.value).toContain('Secret memory');
  });

  it('persists declined choices when the user clicks Keep All Off and does not show the banner again', async () => {
    const storage = new Map<string, unknown>();
    const chromeStub = createChromeContentStub(storage);
    vi.stubGlobal('chrome', chromeStub);

    await contentModule.startAiStudioContent();

    const host = document.getElementById('aistudio-pp-context-bar-host')!;
    const shadow = host.shadowRoot!;
    const declineBtn = shadow.querySelector(
      'button[data-consent-action="decline"]',
    ) as HTMLButtonElement;
    declineBtn.click();
    await vi.advanceTimersByTimeAsync(500);

    expect(storage.get(contentModule.PAGE_AUTOMATION_STORAGE_KEY)).toEqual({
      autoInjectEnabled: false,
      autoLoopEnabled: false,
      autoMemorySaveEnabled: false,
      consentDecided: true,
    });
    expect(shadow.querySelector('.ais-consent-banner')).toBeNull();

    const sysTextarea = document.querySelector(
      'ms-system-instructions textarea',
    ) as HTMLTextAreaElement;
    expect(sysTextarea.value).toBe('');

    // Restarting content script should not show the banner again
    contentModule.stopAiStudioContent();
    await contentModule.startAiStudioContent();
    const restartedHost = document.getElementById('aistudio-pp-context-bar-host')!;
    expect(restartedHost.shadowRoot!.querySelector('.ais-consent-banner')).toBeNull();
  });
});
