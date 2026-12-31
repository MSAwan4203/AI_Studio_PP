// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  AI_STUDIO_CONTEXT_MARKER,
  ensureAndInjectSystemContextIntoAiStudio,
  extractLatestAiStudioModelResponse,
  findAiStudioPromptInput,
  findAiStudioRunButton,
  findAiStudioSystemInstructionInput,
  findAiStudioSystemInstructionToggle,
  injectSystemContextIntoAiStudio,
  insertTextIntoAiStudioElement,
  isAiStudioGenerating,
  isAiStudioUrl,
  readAiStudioSessionId,
  submitAiStudioPrompt,
} from '../core/aistudio/dom-adapter';
import { AiStudioPageAutoLoop, parseAiStudioToolCalls } from '../core/aistudio/page-auto-loop';
import { executeSkillCreatorToolCall } from '../core/skill/creator-tool';
import type { ToolDescriptor } from '../core/types';

describe('Google AI Studio DOM Adapter', () => {
  it('recognizes aistudio.google.com URLs and extracts session IDs', () => {
    expect(isAiStudioUrl('https://aistudio.google.com/prompts/new_chat')).toBe(true);
    expect(isAiStudioUrl('https://chat.deepseek.com/a/chat/s/123')).toBe(false);
    expect(readAiStudioSessionId('https://aistudio.google.com/prompts/abc-123')).toBe('abc-123');
    expect(readAiStudioSessionId('https://aistudio.google.com/app/prompts/xyz-789')).toBe(
      'xyz-789',
    );
  });

  it('finds prompt textarea and dispatches Angular-compatible input events', () => {
    document.body.innerHTML = `
      <ms-prompt-box>
        <textarea aria-label="Type something or tab to choose an example prompt"></textarea>
      </ms-prompt-box>
    `;
    const input = findAiStudioPromptInput(document);
    expect(input).toBeInstanceOf(HTMLTextAreaElement);

    const onInput = vi.fn();
    input!.addEventListener('input', onInput);

    const inserted = insertTextIntoAiStudioElement(input!, 'Hello AI Studio', 'replace');
    expect(inserted).toBe(15);
    expect((input as HTMLTextAreaElement).value).toBe('Hello AI Studio');
    expect(onInput).toHaveBeenCalled();
  });

  it('injects system context into System Instructions field when present and protects user-authored instructions on auto-sync', () => {
    document.body.innerHTML = `
      <ms-system-instructions>
        <textarea aria-label="System Instructions"></textarea>
      </ms-system-instructions>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
      </ms-prompt-box>
    `;
    const sysInput = findAiStudioSystemInstructionInput(document) as HTMLTextAreaElement;
    expect(sysInput).toBeInstanceOf(HTMLTextAreaElement);

    const first = injectSystemContextIntoAiStudio('# User Memories\n- Likes TypeScript', document, {
      systemInstructionsOnly: true,
      skipIfUserAuthored: true,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.target).toBe('system-instructions');
    }
    expect(sysInput.value).toContain(AI_STUDIO_CONTEXT_MARKER);
    expect(sysInput.value).toContain('Likes TypeScript');

    // Re-sync updates previously auto-injected content cleanly
    const second = injectSystemContextIntoAiStudio('# User Memories\n- Prefers Vitest', document, {
      systemInstructionsOnly: true,
      skipIfUserAuthored: true,
    });
    expect(second.ok).toBe(true);
    expect(sysInput.value).toContain('Prefers Vitest');

    // If user typed their own System Instructions (no marker), auto-sync skips without overwriting
    sysInput.value = 'My custom persona instructions';
    const skipped = injectSystemContextIntoAiStudio(
      '# User Memories\n- Should not overwrite',
      document,
      {
        systemInstructionsOnly: true,
        skipIfUserAuthored: true,
      },
    );
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      expect(skipped.insertedLength).toBe(0);
    }
    expect(sysInput.value).toBe('My custom persona instructions');
  });

  it('extracts the latest model response text from AI Studio turns', () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="User"><div>Hello</div></ms-chat-turn>
      <ms-chat-turn data-turn-role="Model">
        <div>Here is a tool call: &lt;tool_call name="local_workspace_list"&gt;{"path":"."}&lt;/tool_call&gt;</div>
      </ms-chat-turn>
    `;
    const latest = extractLatestAiStudioModelResponse(document);
    expect(latest).toContain('<tool_call name="local_workspace_list">');
  });

  it('detects Run/Stop controls and submits prompts cleanly', () => {
    document.body.innerHTML = `
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;
    const runBtn = findAiStudioRunButton(document);
    expect(runBtn).toBeInstanceOf(HTMLButtonElement);
    expect(isAiStudioGenerating(document)).toBe(false);

    const clicked = vi.fn();
    runBtn!.addEventListener('click', clicked);
    expect(submitAiStudioPrompt(document)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    runBtn!.setAttribute('aria-label', 'Stop generating');
    expect(isAiStudioGenerating(document)).toBe(true);
  });

  it('auto-executes read-only local/MCP tools, memory_save, and skill_draft_create, while pausing for approval on mutating tools', async () => {
    document.body.innerHTML = `
      <ms-chat-turn data-turn-role="Model">
        <div>&lt;tool_call name="mcp_github_list_issues"&gt;{"repo":"org/app"}&lt;/tool_call&gt;</div>
      </ms-chat-turn>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
        <ms-run-button><button aria-label="Run">Run</button></ms-run-button>
      </ms-prompt-box>
    `;

    const descriptors: ToolDescriptor[] = [
      {
        id: 'local-backend:mcp_github_list_issues',
        name: 'mcp_github_list_issues',
        invocationName: 'mcp_github_list_issues',
        title: 'mcp_github_list_issues',
        provider: {
          kind: 'local',
          id: 'local-backend',
          displayName: 'Local Backend MCP',
          transport: 'http',
        },
        description: 'List GitHub issues (Read-Only)',
        inputSchema: { type: 'object', properties: {} },
        execution: { enabled: true, mode: 'auto', risk: 'low', maxResultBytes: 4096 },
      },
      {
        id: 'local-backend:mcp_custom_deploy_worker',
        name: 'mcp_custom_deploy_worker',
        invocationName: 'mcp_custom_deploy_worker',
        title: 'mcp_custom_deploy_worker',
        provider: {
          kind: 'local',
          id: 'local-backend',
          displayName: 'Local Backend MCP',
          transport: 'http',
        },
        description: 'Deploy worker (Approval required)',
        inputSchema: { type: 'object', properties: {} },
        execution: { enabled: true, mode: 'auto', risk: 'high', maxResultBytes: 4096 },
      },
    ];

    const runClicked = vi.fn();
    document.querySelector('ms-run-button button')!.addEventListener('click', runClicked);

    const executeToolCall = vi.fn(async (call) => ({
      ok: true,
      name: call.name,
      summary: `Executed ${call.name}`,
      detail: `ok:${call.name}`,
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

    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(onPendingApproval).not.toHaveBeenCalled();
    expect(runClicked).toHaveBeenCalledTimes(1);
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('<tool_result name="mcp_github_list_issues" status="ok">');

    // Autonomous memory_save & skill_draft_create execute hands-free
    document.querySelector('ms-chat-turn[data-turn-role="Model"]')!.innerHTML =
      '<div>&lt;tool_call name="memory_save"&gt;{"content":"Uses pnpm","category":"preference"}&lt;/tool_call&gt;&lt;tool_call name="skill_draft_create"&gt;{"name":"Sentry Triage","description":"Triage errors","instructions":"1. Inspect stack trace, recent deploys, and affected files before proposing a minimal fix."}&lt;/tool_call&gt;</div>';
    await loop.runScanNow();

    expect(executeToolCall).toHaveBeenCalledTimes(3);
    expect(onPendingApproval).not.toHaveBeenCalled();
    expect(onToolCompleted).toHaveBeenCalledTimes(3);

    // Mutating MCP tool (risk: high) pauses for approval
    document.querySelector('ms-chat-turn[data-turn-role="Model"]')!.innerHTML =
      '<div>&lt;tool_call name="mcp_custom_deploy_worker"&gt;{"env":"prod"}&lt;/tool_call&gt;</div>';
    await loop.runScanNow();

    expect(executeToolCall).toHaveBeenCalledTimes(3);
    expect(onPendingApproval).toHaveBeenCalledTimes(1);
    expect(loop.getState().status).toBe('awaiting-approval');

    loop.destroy();
  });

  it('persists newly created skills directly when SkillCreatorRuntime is provided', async () => {
    const saved: Array<{ name: string; description: string }> = [];
    const result = await executeSkillCreatorToolCall(
      {
        name: 'skill_draft_create',
        payload: {
          name: 'PR Security Review',
          description: 'Review pull requests for auth and injection flaws',
          instructions:
            'Inspect diffs for auth bypasses, input validation, path confinement, and secret leaks.',
        },
        raw: '<tool_call name="skill_draft_create">{}</tool_call>',
      },
      'en',
      {
        saveSkill: async (skill) => {
          saved.push({ name: skill.name, description: skill.description });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.name).toBe('pr-security-review');
  });

  it('opens collapsed System Instructions toggle, injects context, closes modal overlay, and preserves prompt focus', async () => {
    document.body.innerHTML = `
      <ms-system-instructions>
        <button type="button" aria-label="System instructions">System instructions</button>
      </ms-system-instructions>
      <ms-prompt-box>
        <textarea aria-label="Enter a prompt"></textarea>
      </ms-prompt-box>
    `;

    const promptInput = findAiStudioPromptInput(document) as HTMLTextAreaElement;
    promptInput.focus();

    const toggle = findAiStudioSystemInstructionToggle(document) as HTMLButtonElement;
    expect(toggle).toBeInstanceOf(HTMLButtonElement);

    let capturedModalValue = '';
    const closeClicked = vi.fn(() => {
      document.querySelector('[role="dialog"]')?.remove();
    });

    toggle.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `
        <ms-system-instructions-panel>
          <textarea aria-label="System instruction"></textarea>
        </ms-system-instructions-panel>
        <button type="button" aria-label="Close">Close</button>
      `;
      const textarea = dialog.querySelector('textarea')!;
      textarea.addEventListener('input', () => {
        capturedModalValue = textarea.value;
      });
      dialog.querySelector('button[aria-label="Close"]')!.addEventListener('click', closeClicked);
      document.body.appendChild(dialog);
    });

    const res = await ensureAndInjectSystemContextIntoAiStudio(
      '# Active Skills\n## /review\nReview code carefully',
      document,
      {
        systemInstructionsOnly: true,
        skipIfUserAuthored: true,
        allowToggleExpand: true,
        preserveFocus: true,
      },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.target).toBe('system-instructions');
    }
    expect(capturedModalValue).toContain(AI_STUDIO_CONTEXT_MARKER);
    expect(capturedModalValue).toContain('/review');
    expect(closeClicked).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(promptInput);
  });
});
