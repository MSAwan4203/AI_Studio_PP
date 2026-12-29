// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  AiStudioPageAutoLoop,
  isToolReadOnlyForAutoLoop,
  parseAiStudioToolCalls,
} from '../core/aistudio/page-auto-loop';
import type { ToolCall, ToolDescriptor } from '../core/types';

function createMemorySaveDescriptor(): ToolDescriptor {
  return {
    id: 'local:memory:memory_save',
    name: 'memory_save',
    invocationName: 'memory_save',
    title: 'Save Memory',
    provider: {
      kind: 'local',
      id: 'memory',
      displayName: 'Memory',
      transport: 'in_process',
    },
    description: 'Save a long-term memory',
    inputSchema: { type: 'object', properties: {} },
    execution: { enabled: true, mode: 'auto', risk: 'low' },
  };
}

describe('page-auto-loop consent gates', () => {
  it('treats memory_save as requiring approval by default even when descriptor risk is low', () => {
    const call: ToolCall = {
      id: 'call_1',
      name: 'memory_save',
      invocationName: 'memory_save',
      payload: { type: 'user', name: 'Editor', content: 'Uses Neovim', tags: ['editor'] },
      raw: '<tool_call name="memory_save">{}</tool_call>',
    };
    const descriptors = [createMemorySaveDescriptor()];

    expect(isToolReadOnlyForAutoLoop(call, descriptors)).toBe(false);
    expect(isToolReadOnlyForAutoLoop(call, descriptors, { allowAutoMemorySave: false })).toBe(
      false,
    );
    expect(isToolReadOnlyForAutoLoop(call, descriptors, { allowAutoMemorySave: true })).toBe(true);
  });

  it('pauses memory_save for approval via onPendingApproval when auto-save opt-in is off', async () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">
        <div>&lt;tool_call name="memory_save"&gt;{"type":"user","name":"Package Manager","content":"Uses pnpm","tags":["tooling"]}&lt;/tool_call&gt;</div>
      </ms-chat-turn>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;

    const descriptors = [createMemorySaveDescriptor()];
    const executeToolCall = vi.fn(async (call: ToolCall) => ({
      ok: true,
      name: call.name,
      summary: 'Saved',
      detail: 'Saved',
    }));
    const onPendingApproval = vi.fn();
    const onToolCompleted = vi.fn();

    const loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => descriptors,
        parseToolCalls: (text) => parseAiStudioToolCalls(text, descriptors),
        executeToolCall,
        onPendingApproval,
        onToolCompleted,
        onStateChange: vi.fn(),
        onNotify: vi.fn(),
      },
      { root: document, settleMs: 10 },
    );

    loop.setEnabled(true);
    await loop.runScanNow();

    expect(executeToolCall).not.toHaveBeenCalled();
    expect(onToolCompleted).not.toHaveBeenCalled();
    expect(onPendingApproval).toHaveBeenCalledTimes(1);
    expect(onPendingApproval).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'memory_save' }),
    ]);
    expect(loop.getState().status).toBe('awaiting-approval');

    loop.destroy();
  });

  it('auto-executes memory_save only when autoMemorySaveEnabled opt-in is enabled', async () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">
        <div>&lt;tool_call name="memory_save"&gt;{"type":"user","name":"Language","content":"Prefers TypeScript","tags":["lang"]}&lt;/tool_call&gt;</div>
      </ms-chat-turn>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;

    const descriptors = [createMemorySaveDescriptor()];
    const executeToolCall = vi.fn(async (call: ToolCall) => ({
      ok: true,
      name: call.name,
      summary: 'Saved memory',
      detail: 'Prefers TypeScript',
    }));
    const onPendingApproval = vi.fn();
    const onToolCompleted = vi.fn();

    const loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => descriptors,
        parseToolCalls: (text) => parseAiStudioToolCalls(text, descriptors),
        executeToolCall,
        onPendingApproval,
        onToolCompleted,
        onStateChange: vi.fn(),
        onNotify: vi.fn(),
      },
      { root: document, settleMs: 10, autoMemorySaveEnabled: true },
    );

    loop.setEnabled(true);
    await loop.runScanNow();

    expect(onPendingApproval).not.toHaveBeenCalled();
    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(onToolCompleted).toHaveBeenCalledTimes(1);

    loop.destroy();
  });
});
