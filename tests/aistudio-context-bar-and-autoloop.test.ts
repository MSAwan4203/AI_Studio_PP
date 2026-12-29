// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiStudioContextBar,
  type AiStudioBarCallbacks,
  type AiStudioBarState,
} from '../core/aistudio/context-bar';
import { AiStudioPageAutoLoop, parseAiStudioToolCalls } from '../core/aistudio/page-auto-loop';
import type { Skill, ToolCall, ToolDescriptor, ToolResult } from '../core/types';

function makeSkill(name: string, description: string): Skill {
  return {
    name,
    description,
    instructions: `Instructions for ${name}`,
    source: 'custom',
    memoryEnabled: true,
    enabled: true,
  };
}

function makeHighRiskDescriptor(name: string): ToolDescriptor {
  return {
    id: `local-backend:${name}`,
    name,
    invocationName: name,
    title: name,
    provider: {
      kind: 'local',
      id: 'local-backend',
      displayName: 'Local Backend',
      transport: 'http',
    },
    description: `${name} (Approval required)`,
    inputSchema: { type: 'object', properties: {} },
    execution: { enabled: true, mode: 'auto', risk: 'high', maxResultBytes: 4096 },
  };
}

function makeInitialState(overrides: Partial<AiStudioBarState> = {}): AiStudioBarState {
  return {
    theme: 'dark',
    memoryCount: 2,
    skills: [
      makeSkill('sentry-triage', 'Triage Sentry production errors'),
      makeSkill('pr-review', 'Review pull requests for security issues'),
      makeSkill('sql-optimize', 'Optimize PostgreSQL queries'),
    ],
    activePreset: null,
    toolDescriptors: [
      makeHighRiskDescriptor('local_shell_exec'),
      makeHighRiskDescriptor('local_workspace_write'),
    ],
    backendStatus: {
      ok: true,
      reachable: true,
      authorized: true,
      geminiApiKeyConfigured: false,
      mcpServers: [],
      toolCount: 2,
    },
    autoLoop: {
      enabled: true,
      status: 'watching',
      stepsUsed: 0,
      maxSteps: 8,
      lastSummary: 'Watching AI Studio replies for tool calls',
    },
    autoInjectEnabled: true,
    contextSynced: true,
    ...overrides,
  };
}

function makeCallbacks(overrides: Partial<AiStudioBarCallbacks> = {}): AiStudioBarCallbacks {
  return {
    onInjectSystemContext: vi.fn(async () => ({ ok: true, message: 'Injected' })),
    onInsertSkill: vi.fn(async (skill) => ({ ok: true, message: `Inserted ${skill.name}` })),
    onSaveQuickMemory: vi.fn(async () => ({ ok: true, message: 'Saved' })),
    onScanLatestToolCalls: vi.fn(() => []),
    onExecuteToolCall: vi.fn(
      async (call): Promise<ToolResult> => ({
        ok: true,
        name: call.name,
        summary: `Executed ${call.name}`,
        detail: `output:${call.name}`,
      }),
    ),
    onInsertToolResult: vi.fn(() => ({ ok: true, message: 'Inserted result' })),
    onApproveAndContinueAutoLoop: vi.fn(async () => false),
    onDismissToolCall: vi.fn(async () => false),
    onToggleAutoLoop: vi.fn(),
    onToggleAutoInject: vi.fn(),
    onResetAutoLoopSteps: vi.fn(),
    onRefreshBackend: vi.fn(async () => undefined),
    ...overrides,
  };
}

function getShadowRoot(): ShadowRoot {
  const host = document.getElementById('aistudio-pp-context-bar-host');
  if (!host?.shadowRoot) {
    throw new Error('Context bar shadow root not mounted');
  }
  return host.shadowRoot;
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button'));
  const found = buttons.find((btn) => btn.textContent?.trim() === text);
  if (!found) {
    throw new Error(
      `Button "${text}" not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`,
    );
  }
  return found;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('AiStudioContextBar Shadow DOM targeted updates', () => {
  let bar: AiStudioContextBar | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    bar?.destroy();
    bar = null;
    vi.useRealTimers();
  });

  it('mounts style and shell once and retains Skills search input node and focus across keystrokes', () => {
    bar = new AiStudioContextBar(makeInitialState(), makeCallbacks());
    bar.mount();

    const shadow = getShadowRoot();
    const initialStyle = shadow.querySelector('style');
    const initialShell = shadow.querySelector('.ais-shell');
    expect(initialStyle).not.toBeNull();
    expect(initialShell).not.toBeNull();

    findButton(shadow, 'Skills').click();

    const inputBefore = shadow.querySelector<HTMLInputElement>('.ais-input');
    expect(inputBefore).not.toBeNull();
    inputBefore!.focus();
    expect(shadow.activeElement).toBe(inputBefore);

    // Type consecutive characters into the Skills filter
    for (const nextValue of ['s', 'se', 'sen']) {
      inputBefore!.value = nextValue;
      inputBefore!.setSelectionRange(nextValue.length, nextValue.length);
      inputBefore!.dispatchEvent(new Event('input', { bubbles: true }));

      const inputAfter = shadow.querySelector<HTMLInputElement>('.ais-input');
      expect(inputAfter).toBe(inputBefore);
      expect(shadow.activeElement).toBe(inputBefore);
      expect(inputAfter!.selectionStart).toBe(nextValue.length);
    }

    const items = Array.from(shadow.querySelectorAll('.ais-list-item .ais-item-title')).map(
      (el) => el.textContent,
    );
    expect(items).toEqual(['/sentry-triage']);

    // Style and shell were never replaced
    expect(shadow.querySelector('style')).toBe(initialStyle);
    expect(shadow.querySelector('.ais-shell')).toBe(initialShell);
  });

  it('patches only bar, theme, or toast regions without destroying open Skills or Memory drawers', () => {
    vi.useFakeTimers();
    bar = new AiStudioContextBar(makeInitialState(), makeCallbacks());
    bar.mount();
    const shadow = getShadowRoot();

    // Open Skills drawer and focus search input
    findButton(shadow, 'Skills').click();
    const skillsInput = shadow.querySelector<HTMLInputElement>('.ais-input')!;
    skillsInput.focus();
    skillsInput.value = 'pr';
    skillsInput.dispatchEvent(new Event('input', { bubbles: true }));

    // External theme change, backend check, memory count update, and toast lifecycle
    bar.update({ theme: 'light' });
    expect(shadow.querySelector('.ais-shell')!.className).toContain('ais-light');
    bar.update({ memoryCount: 5 });
    bar.update({
      backendStatus: {
        ok: true,
        reachable: true,
        authorized: true,
        geminiApiKeyConfigured: true,
        mcpServers: [],
        toolCount: 2,
      },
    });
    bar.showToast('Checked local backend status', 'info');
    expect(shadow.querySelector('.ais-toast')?.textContent).toBe('Checked local backend status');

    vi.advanceTimersByTime(4000);
    expect(shadow.querySelector('.ais-toast')).toBeNull();

    // Skills input remained the exact same DOM node with focus intact
    expect(shadow.querySelector('.ais-input')).toBe(skillsInput);
    expect(shadow.activeElement).toBe(skillsInput);
    expect(shadow.querySelector('.ais-counts')?.textContent).toContain('5 Mem');
    expect(shadow.querySelector('.ais-status-link')?.textContent).toBe('Backend Ready');

    // Switch to Memory drawer and type draft text
    findButton(shadow, '+ Memory').click();
    const textarea = shadow.querySelector<HTMLTextAreaElement>('.ais-textarea')!;
    textarea.focus();
    textarea.value = 'Draft memory note';

    // External updates must not destroy the Memory drawer or clear draft text
    bar.update({ theme: 'dark', memoryCount: 6 });
    bar.showToast('Background update', 'info');
    vi.advanceTimersByTime(4000);

    expect(shadow.querySelector('.ais-textarea')).toBe(textarea);
    expect(textarea.value).toBe('Draft memory note');
    expect(shadow.activeElement).toBe(textarea);
  });

  it('preserves manual single-card actions (Insert into AI Studio & Copy Output) when Auto-Loop is off', async () => {
    const callbacks = makeCallbacks();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    bar = new AiStudioContextBar(
      makeInitialState({
        autoLoop: {
          enabled: false,
          status: 'idle',
          stepsUsed: 0,
          maxSteps: 8,
          lastSummary: 'Auto-Loop off',
        },
      }),
      callbacks,
    );
    bar.mount();

    const call: ToolCall = {
      id: 'call_manual_1',
      name: 'local_shell_exec',
      payload: { command: 'ls' },
      raw: '<tool_call name="local_shell_exec">{"command":"ls"}</tool_call>',
    };
    bar.queuePendingToolCalls([call], true);

    const shadow = getShadowRoot();
    findButton(shadow, 'Approve & Run').click();
    await flushMicrotasks();

    expect(callbacks.onExecuteToolCall).toHaveBeenCalledTimes(1);
    expect(callbacks.onApproveAndContinueAutoLoop).not.toHaveBeenCalled();

    findButton(shadow, 'Insert into AI Studio').click();
    expect(callbacks.onInsertToolResult).toHaveBeenCalledTimes(1);

    findButton(shadow, 'Copy Output').click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenCalledWith('output:local_shell_exec');
  });
});

describe('AiStudioPageAutoLoop turn-scoped approval batching and dismissal', () => {
  let bar: AiStudioContextBar | null = null;
  let loop: AiStudioPageAutoLoop | null = null;

  function setupPage(modelHtml: string) {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">${modelHtml}</ms-chat-turn>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;
    const runClicked = vi.fn();
    document.querySelector('ms-run-button button')!.addEventListener('click', runClicked);
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    return { runClicked, textarea };
  }

  function createIntegratedHarness(descriptors: ToolDescriptor[]) {
    const executeToolCall = vi.fn(
      async (call: ToolCall): Promise<ToolResult> => ({
        ok: true,
        name: call.name,
        summary: `Executed ${call.name}`,
        detail: `result:${call.name}`,
      }),
    );

    loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => descriptors,
        parseToolCalls: (text) => parseAiStudioToolCalls(text, descriptors),
        executeToolCall,
        onPendingApproval: (calls) => {
          bar?.queuePendingToolCalls(calls, true);
        },
        onToolCompleted: (call, result) => {
          bar?.recordCompletedToolCall(call, result);
        },
        onStateChange: (autoLoop) => {
          bar?.update({ autoLoop });
        },
        onNotify: (message, tone) => {
          bar?.showToast(message, tone);
        },
      },
      { root: document, settleMs: 10 },
    );

    bar = new AiStudioContextBar(
      makeInitialState({
        toolDescriptors: descriptors,
        autoLoop: loop.getState(),
      }),
      makeCallbacks({
        onExecuteToolCall: (call) => executeToolCall(call),
        onApproveAndContinueAutoLoop: (call, result) =>
          loop!.recordApprovedToolResult(call, result),
        onDismissToolCall: (call) => loop!.dismissPendingToolCall(call),
        onResetAutoLoopSteps: () => loop!.resetSteps(),
      }),
    );
    bar.mount();
    loop.setEnabled(true);

    return { executeToolCall };
  }

  afterEach(() => {
    loop?.destroy();
    loop = null;
    bar?.destroy();
    bar = null;
  });

  it('clears Approval needed back to Loop X/Y when dismissing the sole pending tool card', async () => {
    const descriptors = [makeHighRiskDescriptor('local_shell_exec')];
    const { runClicked, textarea } = setupPage(
      '<div>&lt;tool_call name="local_shell_exec"&gt;{"command":"rm -rf /tmp/test"}&lt;/tool_call&gt;</div>',
    );
    createIntegratedHarness(descriptors);

    await loop!.runScanNow();
    const shadow = getShadowRoot();

    expect(loop!.getState().status).toBe('awaiting-approval');
    expect(shadow.querySelector('.ais-loop-status')?.textContent).toBe('Approval needed');
    expect(findButton(shadow, 'Tools (1)')).toBeTruthy();

    findButton(shadow, 'Dismiss').click();
    await flushMicrotasks();

    expect(loop!.getState().status).toBe('watching');
    expect(shadow.querySelector('.ais-loop-status')?.textContent).toBe('Loop 0/8');
    expect(findButton(shadow, 'Tools')).toBeTruthy();
    expect(shadow.querySelectorAll('.ais-tool-card')).toHaveLength(0);
    expect(runClicked).not.toHaveBeenCalled();
    expect(textarea.value).toBe('');
  });

  it('waits until both calls in a two-call turn are approved, then submits one combined payload and increments stepsUsed by 1', async () => {
    const descriptors = [
      makeHighRiskDescriptor('local_shell_exec'),
      makeHighRiskDescriptor('local_workspace_write'),
    ];
    const { runClicked, textarea } = setupPage(
      '<div>' +
        '&lt;tool_call name="local_shell_exec"&gt;{"command":"echo one"}&lt;/tool_call&gt;' +
        '&lt;tool_call name="local_workspace_write"&gt;{"path":"a.txt","content":"hi"}&lt;/tool_call&gt;' +
        '</div>',
    );
    const { executeToolCall } = createIntegratedHarness(descriptors);

    await loop!.runScanNow();
    const shadow = getShadowRoot();

    expect(loop!.getState().status).toBe('awaiting-approval');
    expect(shadow.querySelectorAll('.ais-tool-card')).toHaveLength(2);
    expect(findButton(shadow, 'Tools (2)')).toBeTruthy();

    // Approve first card: executes tool but does NOT submit yet
    const approveButtonsBefore = Array.from(shadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Approve & Send Back',
    );
    expect(approveButtonsBefore).toHaveLength(2);
    approveButtonsBefore[0]!.click();
    await flushMicrotasks();

    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(runClicked).not.toHaveBeenCalled();
    expect(textarea.value).toBe('');
    expect(loop!.getState().status).toBe('awaiting-approval');
    expect(loop!.getState().stepsUsed).toBe(0);
    expect(findButton(shadow, 'Tools (1)')).toBeTruthy();

    // Approve second card: executes tool and submits ONE combined payload
    const approveButtonsRemaining = Array.from(shadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Approve & Send Back',
    );
    expect(approveButtonsRemaining).toHaveLength(1);
    approveButtonsRemaining[0]!.click();
    await flushMicrotasks();

    expect(executeToolCall).toHaveBeenCalledTimes(2);
    expect(runClicked).toHaveBeenCalledTimes(1);
    expect(textarea.value).toContain('<tool_result name="local_shell_exec" status="ok">');
    expect(textarea.value).toContain('result:local_shell_exec');
    expect(textarea.value).toContain('<tool_result name="local_workspace_write" status="ok">');
    expect(textarea.value).toContain('result:local_workspace_write');
    expect(loop!.getState().stepsUsed).toBe(1);
    expect(loop!.getState().status).toBe('watching');
    expect(shadow.querySelector('.ais-loop-status')?.textContent).toBe('Loop 1/8');
  });

  it('submits only approved results when one card is approved and the remaining card is dismissed', async () => {
    const descriptors = [
      makeHighRiskDescriptor('local_shell_exec'),
      makeHighRiskDescriptor('local_workspace_write'),
    ];
    const { runClicked, textarea } = setupPage(
      '<div>' +
        '&lt;tool_call name="local_shell_exec"&gt;{"command":"echo safe"}&lt;/tool_call&gt;' +
        '&lt;tool_call name="local_workspace_write"&gt;{"path":"risky.txt","content":"no"}&lt;/tool_call&gt;' +
        '</div>',
    );
    createIntegratedHarness(descriptors);

    await loop!.runScanNow();
    const shadow = getShadowRoot();

    // Approve first card
    const approveButtons = Array.from(shadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Approve & Send Back',
    );
    approveButtons[0]!.click();
    await flushMicrotasks();

    expect(runClicked).not.toHaveBeenCalled();
    expect(loop!.getState().status).toBe('awaiting-approval');

    // Dismiss second card -> submits the buffered approved result for the first card
    findButton(shadow, 'Dismiss').click();
    await flushMicrotasks();

    expect(runClicked).toHaveBeenCalledTimes(1);
    expect(textarea.value).toContain('<tool_result name="local_shell_exec" status="ok">');
    expect(textarea.value).not.toContain('local_workspace_write');
    expect(loop!.getState().stepsUsed).toBe(1);
    expect(loop!.getState().status).toBe('watching');
  });

  it('clears stale pending approval batches on resetSteps()', async () => {
    const descriptors = [
      makeHighRiskDescriptor('local_shell_exec'),
      makeHighRiskDescriptor('local_workspace_write'),
    ];
    const { runClicked, textarea } = setupPage(
      '<div>' +
        '&lt;tool_call name="local_shell_exec"&gt;{"command":"echo one"}&lt;/tool_call&gt;' +
        '&lt;tool_call name="local_workspace_write"&gt;{"path":"a.txt","content":"hi"}&lt;/tool_call&gt;' +
        '</div>',
    );
    createIntegratedHarness(descriptors);

    await loop!.runScanNow();
    const shadow = getShadowRoot();

    // Approve first card so approvedTurnResults is non-empty
    const approveButtons = Array.from(shadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Approve & Send Back',
    );
    approveButtons[0]!.click();
    await flushMicrotasks();
    expect(loop!.getState().status).toBe('awaiting-approval');

    // Simulate SPA navigation / resetSteps()
    bar!.clearPendingToolCards();
    loop!.resetSteps();
    await flushMicrotasks();

    expect(loop!.getState().status).toBe('watching');
    expect(loop!.getState().stepsUsed).toBe(0);
    expect(runClicked).not.toHaveBeenCalled();
    expect(textarea.value).toBe('');
  });

  it('does not submit any prompt when all calls in a two-call turn are dismissed', async () => {
    const descriptors = [
      makeHighRiskDescriptor('local_shell_exec'),
      makeHighRiskDescriptor('local_workspace_write'),
    ];
    const { runClicked, textarea } = setupPage(
      '<div>' +
        '&lt;tool_call name="local_shell_exec"&gt;{"command":"rm -rf /"}&lt;/tool_call&gt;' +
        '&lt;tool_call name="local_workspace_write"&gt;{"path":"bad.txt","content":"x"}&lt;/tool_call&gt;' +
        '</div>',
    );
    createIntegratedHarness(descriptors);

    await loop!.runScanNow();
    const shadow = getShadowRoot();
    expect(loop!.getState().status).toBe('awaiting-approval');

    // Dismiss first card -> still awaiting approval for the second
    findButton(shadow, 'Dismiss').click();
    await flushMicrotasks();
    expect(loop!.getState().status).toBe('awaiting-approval');
    expect(findButton(shadow, 'Tools (1)')).toBeTruthy();

    // Dismiss second card -> returns to watching without submitting
    findButton(shadow, 'Dismiss').click();
    await flushMicrotasks();
    expect(loop!.getState().status).toBe('watching');
    expect(shadow.querySelector('.ais-loop-status')?.textContent).toBe('Loop 0/8');
    expect(runClicked).not.toHaveBeenCalled();
    expect(textarea.value).toBe('');
    expect(loop!.getState().stepsUsed).toBe(0);
  });
});
