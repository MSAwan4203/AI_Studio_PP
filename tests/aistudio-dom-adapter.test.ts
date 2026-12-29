// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  AI_STUDIO_CONTEXT_MARKER,
  extractLatestAiStudioModelResponse,
  findAiStudioPromptInput,
  findAiStudioRunButton,
  findAiStudioSystemInstructionInput,
  injectSystemContextIntoAiStudio,
  insertTextIntoAiStudioElement,
  isAiStudioGenerating,
  isAiStudioUrl,
  readAiStudioSessionId,
  submitAiStudioPrompt,
} from '../core/aistudio/dom-adapter';
import {
  AiStudioContextBar,
  type AiStudioBarCallbacks,
  type AiStudioBarState,
} from '../core/aistudio/context-bar';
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

  it('locates prompt, system instructions, run, and stop controls in Simplified Chinese AI Studio DOM fixtures without custom wrappers', () => {
    document.body.innerHTML = `
      <aside>
        <textarea id="search-box" aria-label="搜索历史记录"></textarea>
        <textarea id="sys-zh" aria-label="系统指令"></textarea>
      </aside>
      <main>
        <textarea id="prompt-zh" placeholder="请输入提示词"></textarea>
        <button id="send-zh" aria-label="发送">发送</button>
      </main>
    `;

    const sysInput = findAiStudioSystemInstructionInput(document);
    expect(sysInput?.id).toBe('sys-zh');

    const promptInput = findAiStudioPromptInput(document);
    expect(promptInput?.id).toBe('prompt-zh');

    const runBtn = findAiStudioRunButton(document);
    expect(runBtn?.id).toBe('send-zh');
    expect(isAiStudioGenerating(document)).toBe(false);

    const clicked = vi.fn();
    runBtn!.addEventListener('click', clicked);
    expect(submitAiStudioPrompt(document)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    // Switch button into Chinese generating/stop state
    runBtn!.setAttribute('aria-label', '停止生成');
    runBtn!.textContent = '停止生成';
    expect(isAiStudioGenerating(document)).toBe(true);
    expect(findAiStudioRunButton(document)).toBeNull();
  });

  it('prioritizes structural custom elements, submit type, state attributes, and Material icons across any UI language', () => {
    document.body.innerHTML = `
      <ms-system-instructions>
        <textarea id="sys-ja" aria-label="システム指示"></textarea>
      </ms-system-instructions>
      <ms-prompt-box>
        <textarea id="prompt-ja" aria-label="プロンプトを入力"></textarea>
        <ms-run-button>
          <button id="run-ja" type="submit" aria-label="実行">
            <span class="material-symbols-outlined">send</span>
          </button>
        </ms-run-button>
      </ms-prompt-box>
    `;

    expect(findAiStudioSystemInstructionInput(document)?.id).toBe('sys-ja');
    expect(findAiStudioPromptInput(document)?.id).toBe('prompt-ja');
    expect(findAiStudioRunButton(document)?.id).toBe('run-ja');
    expect(isAiStudioGenerating(document)).toBe(false);

    // Structural icon switch to stop without English/Chinese text
    const runBtn = document.getElementById('run-ja') as HTMLButtonElement;
    runBtn.innerHTML = '<span class="material-symbols-outlined">stop</span>';
    runBtn.setAttribute('aria-label', '生成を停止');
    expect(isAiStudioGenerating(document)).toBe(true);
    expect(findAiStudioRunButton(document)).toBeNull();

    // State attribute switch (aria-busy)
    runBtn.innerHTML = '';
    runBtn.setAttribute('aria-label', '状態');
    runBtn.setAttribute('aria-busy', 'true');
    expect(isAiStudioGenerating(document)).toBe(true);
  });

  it('emits localized Auto-Loop statuses and notifications in en and zh-CN with live setLocale switching', async () => {
    document.body.innerHTML = '';
    const onNotify = vi.fn();
    const loop = new AiStudioPageAutoLoop(
      {
        getToolDescriptors: () => [],
        parseToolCalls: () => [],
        executeToolCall: async () => ({ ok: true, summary: 'ok', detail: 'ok' }),
        onPendingApproval: vi.fn(),
        onToolCompleted: vi.fn(),
        onStateChange: vi.fn(),
        onNotify,
      },
      { root: document, locale: 'en', settleMs: 10 },
    );

    loop.setEnabled(true);
    expect(loop.getState().lastSummary).toBe('Watching AI Studio replies for tool calls');

    await loop.submitApprovedResults([
      {
        call: { name: 'local_workspace_list', payload: {}, raw: '' },
        result: { ok: true, summary: 'ok', detail: 'ok' },
      },
    ]);
    expect(loop.getState().lastSummary).toBe('AI Studio prompt input not found');
    expect(onNotify).toHaveBeenLastCalledWith(
      'Could not find AI Studio prompt input to send tool results.',
      'error',
    );

    loop.setLocale('zh-CN');
    loop.resetSteps();
    expect(loop.getState().lastSummary).toBe('步数计数器已重置');

    await loop.submitApprovedResults([
      {
        call: { name: 'local_workspace_list', payload: {}, raw: '' },
        result: { ok: true, summary: 'ok', detail: 'ok' },
      },
    ]);
    expect(loop.getState().lastSummary).toBe('未找到 AI Studio 提示词输入框');
    expect(onNotify).toHaveBeenLastCalledWith(
      '未找到 AI Studio 提示词输入框，无法发送工具结果。',
      'error',
    );

    loop.destroy();
  });

  it('renders AiStudioContextBar in zh-CN and updates live when locale switches to en without reload', () => {
    document.body.innerHTML = '';
    const callbacks: AiStudioBarCallbacks = {
      onInjectSystemContext: vi.fn(async () => ({ ok: true, message: 'ok' })),
      onInsertSkill: vi.fn(async () => ({ ok: true, message: 'ok' })),
      onSaveQuickMemory: vi.fn(async () => ({ ok: true, message: 'ok' })),
      onScanLatestToolCalls: vi.fn(() => []),
      onExecuteToolCall: vi.fn(async () => ({ ok: true, summary: 'ok', detail: 'ok' })),
      onInsertToolResult: vi.fn(() => ({ ok: true, message: 'ok' })),
      onApproveAndContinueAutoLoop: vi.fn(async () => true),
      onToggleAutoLoop: vi.fn(),
      onToggleAutoInject: vi.fn(),
      onResetAutoLoopSteps: vi.fn(),
      onRefreshBackend: vi.fn(async () => undefined),
    };
    const initialState: AiStudioBarState = {
      theme: 'light',
      locale: 'zh-CN',
      memoryCount: 3,
      skills: [
        {
          name: 'code-review',
          description: 'Review diff',
          instructions: 'Check bugs',
          enabled: true,
          source: 'custom',
          memoryEnabled: true,
        },
      ],
      activePreset: null,
      toolDescriptors: [],
      backendStatus: {
        ok: true,
        reachable: true,
        authorized: true,
        geminiApiKeyConfigured: false,
        mcpServers: [],
        toolCount: 0,
      },
      autoLoop: {
        enabled: true,
        status: 'watching',
        stepsUsed: 1,
        maxSteps: 8,
        lastSummary: '',
      },
      autoInjectEnabled: true,
      contextSynced: false,
    };

    const bar = new AiStudioContextBar(initialState, callbacks);
    bar.mount();

    const host = document.getElementById('aistudio-pp-context-bar-host')!;
    const shadow = host.shadowRoot!;
    expect(shadow.textContent).toContain('AI Studio++');
    expect(shadow.textContent).toContain('3 记忆 · 1 技能 · 0 工具');
    expect(shadow.textContent).toContain('无密钥就绪');
    expect(shadow.textContent).toContain('注入上下文');
    expect(shadow.textContent).toContain('自动：开');

    // Open Skills drawer in zh-CN
    const skillsBtn = Array.from(shadow.querySelectorAll('button')).find(
      (b) => b.textContent === '技能',
    )!;
    skillsBtn.click();
    expect(shadow.textContent).toContain('向 AI Studio 插入技能');
    expect(shadow.textContent).toContain('/code-review');

    // Live-switch to English while drawer is open
    bar.update({ locale: 'en' });
    expect(shadow.textContent).toContain('AI Studio++');
    expect(shadow.textContent).toContain('3 Mem · 1 Skills · 0 Tools');
    expect(shadow.textContent).toContain('Keyless Ready');
    expect(shadow.textContent).toContain('Inject Context');
    expect(shadow.textContent).toContain('Insert Skill into AI Studio');
    expect(shadow.textContent).toContain('/code-review');

    bar.destroy();
  });
});
