// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_STUDIO_CONTEXT_MARKER } from '../core/aistudio/dom-adapter';

interface ContentScriptDefinition {
  matches: string[];
  runAt?: string;
  main: () => Promise<void> | void;
}

describe('AI Studio content script auto context injection', () => {
  const originalDefineContentScript = (globalThis as Record<string, unknown>).defineContentScript;
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  let loadedContentScript: ContentScriptDefinition | null = null;
  let composedContextText = '';

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    document.documentElement.className = '';
    document.body.className = '';
    document.body.innerHTML = '';
    composedContextText =
      '# Active Skills\n## /ship\nShip safely\n\n# Local, MCP & Agent Tools Available\n- memory_save [auto]';

    const sendMessageMock = vi.fn(
      (message: Record<string, unknown>, callback?: (response?: unknown) => void) => {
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
          callback?.({ ok: true, context: composedContextText });
          return;
        }
        callback?.({ ok: true });
      },
    );

    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        lastError: undefined,
        sendMessage: sendMessageMock,
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      storage: {
        local: {
          get: vi.fn(async () => ({
            aistudio_pp_page_automation: {
              autoInjectEnabled: true,
              autoLoopEnabled: false,
            },
          })),
          set: vi.fn(async () => undefined),
        },
      },
    };

    (globalThis as Record<string, unknown>).defineContentScript = (def: ContentScriptDefinition) =>
      def;
    const mod = await import('../entrypoints/content');
    loadedContentScript = mod.default as unknown as ContentScriptDefinition;
  });

  afterEach(() => {
    vi.useRealTimers();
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
    document.body.innerHTML = '';
  });

  it('auto-opens collapsed System Instructions and resists DOM mutation debounce starvation', async () => {
    document.body.innerHTML = `
      <ms-system-instructions>
        <button type="button" aria-label="System instructions">System instructions</button>
      </ms-system-instructions>
      <ms-prompt-box>
        <textarea aria-label="Type something"></textarea>
      </ms-prompt-box>
    `;

    let systemTextarea: HTMLTextAreaElement | null = null;
    const toggle = document.querySelector('ms-system-instructions button') as HTMLButtonElement;
    toggle.addEventListener('click', () => {
      const panel = document.createElement('ms-system-instructions-panel');
      panel.innerHTML = '<textarea aria-label="System instructions"></textarea>';
      document.body.appendChild(panel);
      systemTextarea = panel.querySelector('textarea');
    });

    await loadedContentScript!.main();

    // Simulate continuous Angular DOM mutations every 100ms — should NOT starve auto-inject
    for (let i = 0; i < 4; i += 1) {
      const tick = document.createElement('span');
      tick.textContent = `tick-${i}`;
      document.body.appendChild(tick);
      await vi.advanceTimersByTimeAsync(100);
    }

    expect(systemTextarea).not.toBeNull();
    expect(systemTextarea!.value).toContain(AI_STUDIO_CONTEXT_MARKER);
    expect(systemTextarea!.value).toContain('## /ship');
  });

  it('falls back to prepending System Context on Run submit when System Instructions is unavailable', async () => {
    document.body.innerHTML = `
      <ms-prompt-box>
        <textarea aria-label="Type something"></textarea>
        <ms-run-button><button type="button" aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;

    await loadedContentScript!.main();
    await vi.advanceTimersByTimeAsync(400);

    const promptTextarea = document.querySelector('ms-prompt-box textarea') as HTMLTextAreaElement;
    promptTextarea.value = 'Run /ship on this repo';

    const runBtn = document.querySelector('ms-run-button button') as HTMLButtonElement;
    let seenPromptAtBubblePhase = '';
    runBtn.addEventListener('click', () => {
      seenPromptAtBubblePhase = promptTextarea.value;
    });

    runBtn.click();

    expect(seenPromptAtBubblePhase).toContain('[System Context]');
    expect(seenPromptAtBubblePhase).toContain('## /ship');
    expect(seenPromptAtBubblePhase).toContain('Run /ship on this repo');
  });
});
