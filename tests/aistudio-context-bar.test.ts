// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiStudioContextBar,
  MAX_TOOL_CARDS,
  type AiStudioBarCallbacks,
  type AiStudioBarState,
} from '../core/aistudio/context-bar';
import type { Skill, ToolCall, ToolResult } from '../core/types';

function createInitialState(overrides: Partial<AiStudioBarState> = {}): AiStudioBarState {
  return {
    theme: 'dark',
    memoryCount: 2,
    skills: [
      {
        name: 'alpha-review',
        description: 'Review TypeScript code',
        instructions: 'Check types and tests.',
        enabled: true,
      },
      {
        name: 'beta-docs',
        description: 'Write markdown documentation',
        instructions: 'Summarize API changes.',
        enabled: true,
      },
    ] as Skill[],
    activePreset: null,
    toolDescriptors: [],
    backendStatus: {
      ok: true,
      reachable: true,
      authorized: true,
      geminiApiKeyConfigured: true,
      mcpServers: [],
      toolCount: 0,
    },
    autoLoop: {
      enabled: false,
      status: 'idle',
      stepsUsed: 0,
      maxSteps: 6,
      lastSummary: '',
    },
    autoInjectEnabled: true,
    contextSynced: false,
    ...overrides,
  };
}

function createCallbacks(overrides: Partial<AiStudioBarCallbacks> = {}): AiStudioBarCallbacks {
  return {
    onInjectSystemContext: vi.fn(async () => ({ ok: true, message: 'Injected' })),
    onInsertSkill: vi.fn(async () => ({ ok: true, message: 'Inserted' })),
    onSaveQuickMemory: vi.fn(async () => ({ ok: true, message: 'Saved' })),
    onScanLatestToolCalls: vi.fn(() => []),
    onExecuteToolCall: vi.fn(async (call) => ({
      ok: true,
      name: call.name,
      summary: 'ok',
      detail: 'done',
    })),
    onInsertToolResult: vi.fn(() => ({ ok: true, message: 'Inserted' })),
    onApproveAndContinueAutoLoop: vi.fn(async () => true),
    onToggleAutoLoop: vi.fn(),
    onToggleAutoInject: vi.fn(),
    onResetAutoLoopSteps: vi.fn(),
    onRefreshBackend: vi.fn(async () => undefined),
    ...overrides,
  };
}

function getShadowRoot(): ShadowRoot {
  const host = document.getElementById('aistudio-pp-context-bar-host');
  expect(host).not.toBeNull();
  expect(host!.shadowRoot).not.toBeNull();
  return host!.shadowRoot!;
}

describe('AiStudioContextBar targeted DOM patching', () => {
  let bar: AiStudioContextBar | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    bar?.destroy();
    bar = null;
    vi.restoreAllMocks();
  });

  it('mounts <style> once and keeps the same <style> node across updates, toasts, and drawer switches', () => {
    bar = new AiStudioContextBar(createInitialState(), createCallbacks());
    bar.mount();

    const shadow = getShadowRoot();
    const initialStyle = shadow.querySelector('style');
    const initialShell = shadow.querySelector('.ais-shell');
    expect(initialStyle).not.toBeNull();
    expect(initialShell?.className).toBe('ais-shell ais-dark');

    bar.update({ theme: 'light' });
    expect(shadow.querySelectorAll('style')).toHaveLength(1);
    expect(shadow.querySelector('style')).toBe(initialStyle);
    expect(shadow.querySelector('.ais-shell')).toBe(initialShell);
    expect(initialShell?.className).toBe('ais-shell ais-light');

    bar.showToast('Saved!', 'success');
    expect(shadow.querySelector('style')).toBe(initialStyle);
    expect(shadow.querySelector('.ais-toast')?.textContent).toBe('Saved!');

    const skillsBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.textContent === 'Skills',
    );
    skillsBtn?.click();
    expect(shadow.querySelector('style')).toBe(initialStyle);

    const memoryBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.textContent === '+ Memory',
    );
    memoryBtn?.click();
    expect(shadow.querySelector('style')).toBe(initialStyle);

    bar.update({ memoryCount: 7 });
    expect(shadow.querySelector('style')).toBe(initialStyle);
    expect(shadow.querySelector('.ais-counts')?.textContent).toContain('7 Mem');
  });

  it('keeps skills search input focused and updates only .ais-list while typing', () => {
    bar = new AiStudioContextBar(createInitialState(), createCallbacks());
    bar.mount();

    const shadow = getShadowRoot();
    const skillsBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.textContent === 'Skills',
    );
    skillsBtn?.click();

    const searchInput = shadow.querySelector('input.ais-input') as HTMLInputElement;
    const header = shadow.querySelector('.ais-drawer-header');
    const barEl = shadow.querySelector('.ais-bar');
    const barBrand = shadow.querySelector('.ais-brand');
    expect(searchInput).not.toBeNull();
    expect(shadow.querySelectorAll('.ais-list-item')).toHaveLength(2);

    searchInput.focus();
    expect(shadow.activeElement).toBe(searchInput);

    searchInput.value = 'b';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(shadow.activeElement).toBe(searchInput);
    expect(shadow.querySelector('input.ais-input')).toBe(searchInput);
    expect(shadow.querySelector('.ais-drawer-header')).toBe(header);
    expect(shadow.querySelector('.ais-bar')).toBe(barEl);
    expect(shadow.querySelector('.ais-brand')).toBe(barBrand);

    searchInput.value = 'beta';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(shadow.activeElement).toBe(searchInput);
    const items = shadow.querySelectorAll('.ais-list-item');
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('/beta-docs');
  });

  it('preserves unsaved memory textarea and select choice across external update() calls', () => {
    bar = new AiStudioContextBar(createInitialState(), createCallbacks());
    bar.mount();

    const shadow = getShadowRoot();
    const memoryBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.textContent === '+ Memory',
    );
    memoryBtn?.click();

    const textarea = shadow.querySelector('textarea.ais-textarea') as HTMLTextAreaElement;
    const select = shadow.querySelector('select.ais-select') as HTMLSelectElement;
    expect(textarea).not.toBeNull();
    expect(select).not.toBeNull();

    textarea.focus();
    textarea.value = 'Prefer Vitest over Jest for all unit tests';
    select.value = 'feedback';

    bar.update({ memoryCount: 5, contextSynced: true, theme: 'light' });

    expect(shadow.querySelector('textarea.ais-textarea')).toBe(textarea);
    expect(shadow.querySelector('select.ais-select')).toBe(select);
    expect(textarea.value).toBe('Prefer Vitest over Jest for all unit tests');
    expect(select.value).toBe('feedback');
    expect(shadow.querySelector('.ais-counts')?.textContent).toContain('5 Mem');
  });

  it('caps toolCards at MAX_TOOL_CARDS while evicting oldest completed/error cards and preserving pending/running cards', async () => {
    let resolveRunning!: (value: ToolResult) => void;
    const onExecuteToolCall = vi.fn(
      () =>
        new Promise<ToolResult>((resolve) => {
          resolveRunning = resolve;
        }),
    );

    bar = new AiStudioContextBar(createInitialState(), createCallbacks({ onExecuteToolCall }));
    bar.mount();

    const shadow = getShadowRoot();

    // Queue 2 pending calls and start running the first one.
    const pendingCalls: ToolCall[] = [
      { id: 'run-1', name: 'tool_running', payload: { idx: 1 }, raw: '' },
      { id: 'pend-1', name: 'tool_pending', payload: { idx: 2 }, raw: '' },
    ];
    bar.queuePendingToolCalls(pendingCalls, true);

    const approveButtons = Array.from(
      shadow.querySelectorAll<HTMLButtonElement>('.ais-tool-card button'),
    ).filter((btn) => btn.textContent === 'Approve & Run');
    approveButtons[0]?.click();
    expect(shadow.querySelector('.ais-tool-status-running')?.textContent).toBe('Running...');

    // Record 35 completed/error tool calls (exceeds MAX_TOOL_CARDS = 30).
    for (let i = 1; i <= 35; i += 1) {
      bar.recordCompletedToolCall(
        { id: `done-${i}`, name: `completed_tool_${i}`, payload: { i }, raw: '' },
        {
          ok: i % 2 === 0,
          name: `completed_tool_${i}`,
          summary: `summary ${i}`,
          detail: `detail ${i}`,
        },
      );
    }

    const renderedCards = Array.from(shadow.querySelectorAll('.ais-tool-card'));
    expect(renderedCards).toHaveLength(MAX_TOOL_CARDS);

    const renderedNames = renderedCards.map(
      (card) => card.querySelector('.ais-tool-name')?.textContent ?? '',
    );
    // Running and pending cards must be preserved.
    expect(renderedNames).toContain('tool_running');
    expect(renderedNames).toContain('tool_pending');
    // Most recent completed cards must be kept, oldest completed cards evicted.
    expect(renderedNames).toContain('completed_tool_35');
    expect(renderedNames).not.toContain('completed_tool_1');
    expect(renderedNames).not.toContain('completed_tool_7');

    // Clean up pending promise.
    resolveRunning({ ok: true, name: 'tool_running', summary: 'ok', detail: 'ok' });
    await Promise.resolve();
  });
});
