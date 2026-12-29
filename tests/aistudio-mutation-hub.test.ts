// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_STUDIO_CONTEXT_MARKER,
  extractLatestAiStudioModelResponse,
} from '../core/aistudio/dom-adapter';
import {
  createAiStudioMutationHub,
  mutationsAddMatchingElement,
  mutationsAffectSelector,
} from '../core/aistudio/mutation-hub';
import { AiStudioPageAutoLoop, parseAiStudioToolCalls } from '../core/aistudio/page-auto-loop';
import { initSkillPopup, stopSkillPopup } from '../core/ui/skill-popup';

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe('AI Studio MutationHub & Performance Consolidation', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.querySelector('#dpp-skill-popup-css')?.remove();
  });

  afterEach(() => {
    stopSkillPopup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('dispatches mutation batches only to matching subscribers and drops counts to zero on stop', async () => {
    const hub = createAiStudioMutationHub({ document });
    const matchA = vi.fn((mutations: readonly MutationRecord[]) =>
      mutationsAddMatchingElement(mutations, 'ms-system-instructions'),
    );
    const handleA = vi.fn();
    const matchB = vi.fn((mutations: readonly MutationRecord[]) =>
      mutationsAffectSelector(mutations, 'ms-chat-turn'),
    );
    const handleB = vi.fn();

    hub.subscribe({ matches: matchA, handle: handleA });
    hub.subscribe({ matches: matchB, handle: handleB });
    hub.start();

    expect(hub.snapshot().active).toBe(true);
    expect(hub.snapshot().subscribers).toBe(2);

    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    turn.textContent = 'Streaming token...';
    document.body.appendChild(turn);

    await flushMicrotasks();

    expect(handleA).not.toHaveBeenCalled();
    expect(handleB).toHaveBeenCalledTimes(1);
    expect(hub.snapshot().deliveries).toBeGreaterThanOrEqual(1);

    hub.stop();
    expect(hub.snapshot().active).toBe(false);
    expect(hub.snapshot().subscribers).toBe(0);
    expect(hub.snapshot().urlListeners).toBe(0);
  });

  it('extractLatestAiStudioModelResponse reads textContent without invoking innerText layout getter', () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">
        <div>Model output without layout reflow</div>
      </ms-chat-turn>
    `;
    const turn = document.querySelector<HTMLElement>('ms-chat-turn[data-turn-role="Model"]')!;
    const innerTextGetter = vi.fn(() => 'should not be read');
    Object.defineProperty(turn, 'innerText', {
      configurable: true,
      get: innerTextGetter,
    });

    const text = extractLatestAiStudioModelResponse(document);
    expect(text).toBe('Model output without layout reflow');
    expect(innerTextGetter).not.toHaveBeenCalled();
  });

  it('AiStudioPageAutoLoop caches last scanned response text to skip parseToolCalls on unchanged turns', async () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">
        <div>Plain assistant reply with no tool calls</div>
      </ms-chat-turn>
    `;

    const parseToolCalls = vi.fn((text: string) => parseAiStudioToolCalls(text, []));
    const loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => [],
        parseToolCalls,
        executeToolCall: vi.fn(async (call) => ({
          ok: true,
          name: call.name,
          summary: 'ok',
          detail: 'ok',
        })),
        onPendingApproval: vi.fn(),
        onToolCompleted: vi.fn(),
        onStateChange: vi.fn(),
        onNotify: vi.fn(),
      },
      { root: document, settleMs: 10 },
    );

    loop.setEnabled(true);
    await loop.runScanNow();
    await loop.runScanNow();
    await loop.runScanNow();

    expect(parseToolCalls).toHaveBeenCalledTimes(1);

    // Updating the turn text triggers a new parse
    document.querySelector('ms-chat-turn[data-turn-role="Model"]')!.textContent =
      'Updated reply text';
    await loop.runScanNow();
    expect(parseToolCalls).toHaveBeenCalledTimes(2);

    loop.destroy();
  });

  it('AiStudioPageAutoLoop bounds processedSignatures at maxProcessedSignatures and clears on route change and destroy', async () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model"></ms-chat-turn>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;

    const turn = document.querySelector<HTMLElement>('ms-chat-turn[data-turn-role="Model"]')!;
    const loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => [],
        parseToolCalls: (text) => parseAiStudioToolCalls(text, []),
        executeToolCall: vi.fn(async (call) => ({
          ok: true,
          name: call.name,
          summary: 'ok',
          detail: 'ok',
        })),
        onPendingApproval: vi.fn(),
        onToolCompleted: vi.fn(),
        onStateChange: vi.fn(),
        onNotify: vi.fn(),
      },
      { root: document, settleMs: 10, maxSteps: 20, maxProcessedSignatures: 4 },
    );

    loop.setEnabled(true);
    for (let i = 0; i < 8; i += 1) {
      turn.textContent = `<tool_call name="local_workspace_list">{"path":"dir_${i}"}</tool_call>`;
      await loop.runScanNow();
    }

    expect(loop.getProcessedSignatureCount()).toBe(4);

    loop.resetForRouteChange();
    expect(loop.getProcessedSignatureCount()).toBe(0);

    turn.textContent = '<tool_call name="local_workspace_list">{"path":"after_route"}</tool_call>';
    await loop.runScanNow();
    expect(loop.getProcessedSignatureCount()).toBe(1);

    loop.destroy();
    expect(loop.getProcessedSignatureCount()).toBe(0);
  });

  it('skill-popup re-attaches via shared MutationHub on SPA textarea replacement without creating its own MutationObserver', async () => {
    document.body.innerHTML =
      '<ms-prompt-box><textarea aria-label="Enter a prompt"></textarea></ms-prompt-box>';

    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
    const hub = createAiStudioMutationHub({ document });
    hub.start();
    expect(observeSpy).toHaveBeenCalledTimes(1);

    initSkillPopup([{ name: 'review', description: 'Review changes' }], {}, { mutationHub: hub });
    // No second MutationObserver created by skill-popup
    expect(observeSpy).toHaveBeenCalledTimes(1);

    // Replace prompt box as happens on SPA navigation
    document.body.innerHTML =
      '<ms-prompt-box><textarea aria-label="Enter a prompt"></textarea></ms-prompt-box>';
    await flushMicrotasks();

    const newTextarea = document.querySelector<HTMLTextAreaElement>('ms-prompt-box textarea')!;
    newTextarea.value = '/';
    newTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('.dpp-skill-popup')).not.toBeNull();

    stopSkillPopup();
    hub.stop();
  });

  it('consolidates content.ts observers into one subtree MutationObserver, pauses auto-inject IPC on closed panel, resumes on panel open or URL change, and cleans up on stop', async () => {
    vi.useFakeTimers();

    // Stub WXT defineContentScript global before importing entrypoints/content.ts
    (globalThis as Record<string, unknown>).defineContentScript = (config: unknown) => config;

    const runtimeListeners: Array<
      (msg: Record<string, unknown>, sender: unknown, sendResponse: (r?: unknown) => void) => void
    > = [];
    const composeCalls: Array<Record<string, unknown>> = [];

    const chromeMock = {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
      },
      runtime: {
        lastError: null,
        onMessage: {
          addListener: vi.fn((fn) => runtimeListeners.push(fn)),
          removeListener: vi.fn((fn) => {
            const idx = runtimeListeners.indexOf(fn);
            if (idx >= 0) runtimeListeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          (msg: Record<string, unknown>, callback?: (response: unknown) => void) => {
            if (msg.type === 'COMPOSE_AISTUDIO_CONTEXT') {
              composeCalls.push(msg);
              callback?.({ ok: true, context: '# Memories\n- Prefers concise answers' });
              return;
            }
            if (
              msg.type === 'GET_MEMORIES' ||
              msg.type === 'GET_SKILLS' ||
              msg.type === 'GET_TOOL_DESCRIPTORS'
            ) {
              callback?.([]);
              return;
            }
            if (msg.type === 'GET_ACTIVE_PRESET') {
              callback?.(null);
              return;
            }
            if (msg.type === 'GET_LOCAL_BACKEND_STATUS') {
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
      },
    };
    (globalThis as Record<string, unknown>).chrome = chromeMock;

    window.history.replaceState({}, '', '/prompts/chat-1');
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model"><div class="turn-body">Initial reply</div></ms-chat-turn>
      <ms-prompt-box><textarea aria-label="Enter a prompt"></textarea></ms-prompt-box>
    `;

    const observeCalls: Array<{ target: Node; options?: MutationObserverInit }> = [];
    const origObserve = MutationObserver.prototype.observe;
    vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (
      this: MutationObserver,
      target: Node,
      options?: MutationObserverInit,
    ) {
      observeCalls.push({ target, options });
      return origObserve.call(this, target, options);
    });

    const contentModule = await import('../entrypoints/content');
    await contentModule.startAiStudioContent();

    const hub = contentModule.getActiveAiStudioMutationHub();
    expect(hub).not.toBeNull();
    expect(hub!.snapshot().active).toBe(true);
    // Subscribers: auto-loop, skill-popup, auto-inject
    expect(hub!.snapshot().subscribers).toBe(3);

    // Only ONE subtree MutationObserver across auto-inject, auto-loop, and skill-popup
    const subtreeObservers = observeCalls.filter((call) => call.options?.subtree === true);
    expect(subtreeObservers).toHaveLength(1);
    expect(subtreeObservers[0]!.target).toBe(document.body);

    // Initial auto-inject + 2 backoff retries (500ms, 1000ms, 2500ms) while System Instructions is closed
    await vi.advanceTimersByTimeAsync(500);
    expect(composeCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(composeCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(composeCalls).toHaveLength(3);

    // Now paused: streaming mutations inside chat turns must NOT trigger COMPOSE_AISTUDIO_CONTEXT
    const turnBody = document.querySelector('.turn-body')!;
    for (let i = 0; i < 5; i += 1) {
      turnBody.textContent = `Streaming chunk ${i}`;
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(composeCalls).toHaveLength(3);

    // Opening System Instructions resumes auto-inject and marks contextSynced true
    const sysPanel = document.createElement('ms-system-instructions');
    const sysTextarea = document.createElement('textarea');
    sysTextarea.setAttribute('aria-label', 'System Instructions');
    sysPanel.appendChild(sysTextarea);
    document.body.appendChild(sysPanel);

    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(250);

    expect(composeCalls).toHaveLength(4);
    expect(sysTextarea.value).toContain(AI_STUDIO_CONTEXT_MARKER);
    expect(sysTextarea.value).toContain('Prefers concise answers');

    // Navigating to a new chat URL resets contextSynced and resumes auto-inject
    window.history.pushState({}, '', '/prompts/chat-2');
    const routeMarker = document.createElement('div');
    document.body.appendChild(routeMarker);

    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(750);

    expect(composeCalls).toHaveLength(5);

    // Stopping content script disconnects shared observer and drops subscriber count to 0
    contentModule.stopAiStudioContent();
    expect(hub!.snapshot().active).toBe(false);
    expect(hub!.snapshot().subscribers).toBe(0);
    expect(hub!.snapshot().urlListeners).toBe(0);
    expect(contentModule.getActiveAiStudioMutationHub()).toBeNull();
  });
});
