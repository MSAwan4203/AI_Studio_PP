import { describe, expect, it, vi } from 'vitest';
import {
  createTranslator,
  formatMessage,
  getLocaleArrayKeys,
  getLocaleStringKeys,
  normalizeLocalePreference,
  resolveLocalePreference,
  resolveMessage,
  translate,
  translateArray,
} from '../core/i18n';
import { createTranslator as createBackgroundTranslator } from '../core/i18n/background';
import { LocalBackendClientError } from '../core/local-backend/client';
import {
  localizeLocalBackendError,
  localizeLocalBackendHealth,
  localizeLocalBackendStatus,
} from '../core/local-backend/error-i18n';
import { getPetLines } from '../core/pet/lines';
import { getLocalizedBuiltinSkills } from '../core/skill/builtin';
import { createLocalBackendRuntimeHandlers } from '../entrypoints/background/local-backend-handlers';

describe('i18n resources', () => {
  it('keeps English and Chinese string keys in parity', () => {
    expect(getLocaleStringKeys('en').sort()).toEqual(getLocaleStringKeys('zh-CN').sort());
  });

  it('keeps English and Chinese array keys in parity', () => {
    expect(getLocaleArrayKeys('en').sort()).toEqual(getLocaleArrayKeys('zh-CN').sort());
  });
});

describe('i18n translation', () => {
  it('translates typed keys by locale', () => {
    expect(translate('en', 'app.tabs.chat')).toBe('Chat');
    expect(translate('zh-CN', 'app.tabs.chat')).toBe('对话');
  });

  it('translates sidepanel shared UI copy by locale', () => {
    expect(translate('en', 'sidepanel.memory.types.feedback')).toBe('Feedback');
    expect(translate('zh-CN', 'sidepanel.memory.types.feedback')).toBe('反馈');
    expect(
      translate('en', 'sidepanel.githubSkillImport.selectedSummary', {
        selected: 2,
        total: 5,
        bytes: '3 KB',
      }),
    ).toBe('Selected 2 / 5 · 3 KB');
  });

  it('translates runtime page status copy by locale without touching dynamic names', () => {
    expect(
      translate('en', 'sidepanel.mcpPage.summary', {
        servers: 2,
        enabled: 1,
        tools: 4,
      }),
    ).toBe('2 servers, 1 enabled, 4 auto tools');
    expect(
      translate('zh-CN', 'sidepanel.mcpPage.summary', {
        servers: 2,
        enabled: 1,
        tools: 4,
      }),
    ).toBe('2 个服务，1 个启用，4 个自动工具');
    expect(
      translate('en', 'sidepanel.mcpPage.messages.deleteConfirm', {
        name: 'Filesystem MCP',
      }),
    ).toBe('Delete MCP server "Filesystem MCP"?');
    expect(
      translate('zh-CN', 'sidepanel.mcpPage.messages.deleteConfirm', {
        name: 'Filesystem MCP',
      }),
    ).toBe('删除 MCP 服务「Filesystem MCP」？');
    expect(translate('en', 'sidepanel.automationPage.status.timeout')).toBe('Timed out');
    expect(translate('zh-CN', 'sidepanel.automationPage.status.timeout')).toBe('超时');
  });

  it('translates content/background injected surfaces and locale-backed pet lines', () => {
    expect(translate('en', 'background.contextMenus.sendToChat')).toBe('Send to chat');
    expect(translate('zh-CN', 'background.contextMenus.sendToChat')).toBe('发送到对话');
    expect(translate('en', 'content.export.buttonIdle')).toBe('Export current conversation');
    expect(translate('zh-CN', 'content.export.buttonIdle')).toBe('导出当前对话');
    expect(
      translate('en', 'content.permission.webFetch', {
        origin: 'https://example.com',
      }),
    ).toBe('AI Studio++ needs permission to access https://example.com so it can fetch that page');
    expect(getPetLines('success', 'en')).toContain('Done');
    expect(getPetLines('success', 'zh-CN')).toContain('搞定！');
  });

  it('interpolates message parameters without swallowing missing placeholders', () => {
    expect(
      formatMessage('Hello {name}, count {count}, flag {flag}', {
        name: 'AI Studio++',
        count: 3,
        flag: false,
      }),
    ).toBe('Hello AI Studio++, count 3, flag false');

    expect(formatMessage('Hello {missing}')).toBe('Hello {missing}');
  });

  it('returns observable fallback metadata for unsupported locales', () => {
    const resolved = resolveMessage('fr-FR', 'app.tabs.chat');

    expect(resolved).toEqual({
      value: '对话',
      locale: 'zh-CN',
      fallback: true,
    });
  });

  it('reads localized string-array resources', () => {
    expect(translateArray('en', 'pet.lines.success')).toEqual(['Done', 'Handled', 'Finished']);
    expect(translateArray('zh-CN', 'pet.lines.success')).toEqual(['大功告成', '搞定！', '收工！']);
  });

  it('creates stable translators for repeated calls', () => {
    const translator = createTranslator('en');

    expect(translator.locale).toBe('en');
    expect(translator.fallback).toBe(false);
    expect(translator.t('app.version', { version: '0.6.4' })).toBe('v0.6.4');
    expect(translator.ta('pet.lines.error')).toEqual([
      'Stuck...',
      'Something failed',
      'Needs a retry',
    ]);
  });

  it('throws on missing keys instead of returning silent defaults', () => {
    expect(() => translate('en', 'missing.key' as never)).toThrow(
      'Missing locale key "missing.key"',
    );
  });
});

describe('i18n locale preference resolution', () => {
  it('normalizes invalid locale preferences to auto', () => {
    expect(normalizeLocalePreference('en')).toBe('en');
    expect(normalizeLocalePreference('zh-CN')).toBe('zh-CN');
    expect(normalizeLocalePreference('auto')).toBe('auto');
    expect(normalizeLocalePreference('fr-FR')).toBe('auto');
    expect(normalizeLocalePreference(null)).toBe('auto');
  });

  it('lets explicit locale preference override browser languages', () => {
    expect(resolveLocalePreference('en', ['zh-CN'])).toMatchObject({
      preference: 'en',
      locale: 'en',
      fallback: false,
    });

    expect(resolveLocalePreference('zh-CN', ['en-US'])).toMatchObject({
      preference: 'zh-CN',
      locale: 'zh-CN',
      fallback: false,
    });
  });

  it('resolves auto from browser language candidates', () => {
    expect(resolveLocalePreference('auto', ['fr-FR', 'en-US'])).toMatchObject({
      preference: 'auto',
      locale: 'en',
      fallback: false,
    });

    expect(resolveLocalePreference('auto', ['zh-Hans-CN', 'en-US'])).toMatchObject({
      preference: 'auto',
      locale: 'zh-CN',
      fallback: false,
    });
  });

  it('falls back to zh-CN when auto has no supported browser language', () => {
    expect(resolveLocalePreference('auto', ['fr-FR', 'ja-JP'])).toMatchObject({
      preference: 'auto',
      locale: 'zh-CN',
      fallback: true,
    });
  });
});

describe('zh-CN catalog, builtin skill, and background local-backend i18n parity', () => {
  it('contains zero DeepSeek++ brand strings in builtin skills and localizes zh-CN skills', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const skills = getLocalizedBuiltinSkills(locale);
      for (const skill of skills) {
        expect(skill.description).not.toContain('DeepSeek++');
        expect(skill.instructions).not.toContain('DeepSeek++');
      }
    }

    const zhSkills = getLocalizedBuiltinSkills('zh-CN');
    const zhShell = zhSkills.find((skill) => skill.name === 'shell');
    const zhMemory = zhSkills.find((skill) => skill.name === 'memory');
    const zhUltraThink = zhSkills.find((skill) => skill.name === 'ultra-think');

    expect(zhShell?.instructions).toContain('AI Studio++ Shell MCP');
    expect(zhMemory?.instructions).not.toContain('You MUST strictly follow');
    expect(zhMemory?.instructions).toContain('严格遵循上述定义的工具名称和参数 Schema');
    expect(zhUltraThink?.instructions).not.toContain('Reasoning Effort:');
    expect(zhUltraThink?.instructions).toContain('推理力度');
  });

  it('localizes zh-CN prompt, sidepanel MCP/tools, and content.agent copy', () => {
    expect(translate('zh-CN', 'prompt.toolCallReminderTitle')).toBe('工具调用格式提醒：');
    expect(translate('zh-CN', 'prompt.systemChat')).toContain('## 工具');
    expect(translate('zh-CN', 'prompt.systemChat')).toContain('### 扩展能力');
    expect(translate('zh-CN', 'prompt.systemChat')).toContain('### 可用工具');
    expect(translate('zh-CN', 'prompt.systemChat')).toContain('<memory_save>');
    expect(translate('zh-CN', 'prompt.systemChat')).not.toContain(
      'You have access to a set of tools.',
    );
    expect(translate('zh-CN', 'prompt.systemThinking')).toContain('## 工具');
    expect(translate('zh-CN', 'prompt.systemThinking')).not.toContain(
      'You have access to a set of tools.',
    );

    expect(translate('zh-CN', 'sidepanel.mcpPage.transportHints.http')).toContain('HTTP POST');
    expect(translate('zh-CN', 'sidepanel.mcpPage.transportHints.http')).not.toBe(
      'JSON-RPC over HTTP POST',
    );
    expect(translate('zh-CN', 'sidepanel.mcpPage.headers.headerName')).toBe('请求头');
    expect(translate('zh-CN', 'sidepanel.mcpPage.headers.headerValue')).toBe('值');
    expect(translate('zh-CN', 'sidepanel.mcpPage.headers.secretValue')).toBe('密钥值');
    expect(translate('zh-CN', 'sidepanel.mcpPage.headers.secretHeaderName')).toBe('请求头名称');
    expect(translate('zh-CN', 'sidepanel.mcpPage.status.ready')).toBe('就绪');
    expect(translate('zh-CN', 'sidepanel.mcpPage.status.error')).toBe('错误');
    expect(translate('zh-CN', 'sidepanel.mcpPage.status.disabled')).toBe('已禁用');
    expect(translate('zh-CN', 'sidepanel.mcpPage.status.unknown')).toBe('未知');
    expect(translate('zh-CN', 'sidepanel.mcpPage.endpoint.nativeMessaging')).toBe('原生消息');
    expect(translate('zh-CN', 'sidepanel.mcpPage.endpoint.bridgeUrl')).toBe('桥接 URL');
    expect(translate('zh-CN', 'sidepanel.mcpPage.endpoint.command')).toBe('命令');

    const zhDefaultQuery = translate('zh-CN', 'sidepanel.toolsPage.diagnosticsDefaultQuery');
    expect(zhDefaultQuery).toContain('Google AI Studio');
    expect(zhDefaultQuery).not.toContain('橘鸦');

    expect(translate('zh-CN', 'content.agent.step', { index: 2 })).toBe('第 2 步');
    expect(translate('zh-CN', 'content.agent.streaming')).toBe('流式输出中...');
  });

  it('localizes background local-backend errors and preserves server-returned messages', () => {
    const zh = createBackgroundTranslator('zh-CN');
    const en = createBackgroundTranslator('en');

    expect(
      localizeLocalBackendStatus(
        {
          ok: false,
          reachable: false,
          authorized: false,
          geminiApiKeyConfigured: false,
          mcpServers: [],
          toolCount: 0,
          error: 'Local backend is offline.',
          errorCode: 'offline',
        },
        zh.t,
      ).error,
    ).toBe('本地后端未运行。');

    expect(
      localizeLocalBackendStatus(
        {
          ok: false,
          reachable: true,
          authorized: false,
          geminiApiKeyConfigured: false,
          mcpServers: [],
          toolCount: 0,
          error: 'Pairing token mismatch.',
          errorCode: 'pairing_token_mismatch',
          errorStatus: 401,
        },
        zh.t,
      ).error,
    ).toContain('配对令牌不匹配');

    expect(
      localizeLocalBackendHealth(
        {
          ok: false,
          reachable: true,
          authorized: false,
          geminiApiKeyConfigured: false,
          error: 'Local backend returned HTTP 503.',
          errorCode: 'http_error',
          errorStatus: 503,
        },
        zh.t,
      ).error,
    ).toBe('本地后端返回 HTTP 503。');

    expect(
      localizeLocalBackendError(
        new LocalBackendClientError('chat_failed', 'fallback', { status: 502, fromServer: false }),
        zh.t,
      ),
    ).toContain('本地后端对话失败（HTTP 502）');

    expect(
      localizeLocalBackendError(
        new LocalBackendClientError('chat_failed', 'Server specific message', {
          status: 500,
          fromServer: true,
        }),
        zh.t,
      ),
    ).toBe('Server specific message');

    expect(zh.t('background.localBackend.missingGeminiApiKey')).toContain('GEMINI_API_KEY');
    expect(zh.t('background.localBackend.missingGeminiApiKey')).toContain('未设置');
    expect(zh.t('background.localBackend.toolExecutionCancelled')).toContain('已取消');
    expect(zh.t('prompt.aiStudioContext.userMemoriesTitle')).toBe('# 用户记忆');
    expect(en.t('prompt.aiStudioContext.userMemoriesTitle')).toBe('# User Memories');
    expect(zh.t('tool.localBackend.mcpProviderName')).toBe('本地后端 MCP');
    expect(zh.t('tool.localBackend.shellProviderName')).toBe('本地后端 Shell');
    expect(zh.t('tool.localBackend.toolFailed')).toBe('本地后端工具执行失败');
  });

  it('routes local-backend runtime handler validation errors through injected translator', async () => {
    const zh = createBackgroundTranslator('zh-CN');
    const handlers = createLocalBackendRuntimeHandlers({
      composeAiStudioContext: vi.fn(async () => ''),
      executeExtensionToolCall: vi.fn(),
      refreshToolDescriptors: vi.fn(async () => {}),
      broadcastToolDescriptorsUpdate: vi.fn(async () => {}),
      broadcastLocalBackendStatusUpdate: vi.fn(async () => {}),
      broadcastChatAuthStatus: vi.fn(async () => {}),
      approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
      abortActiveChatTurn: vi.fn(async () => {}),
      translate: zh.t,
    });

    const execHandler = handlers.find((h) => h.type === 'LOCAL_BACKEND_EXECUTE_TOOL')!;
    const removeHandler = handlers.find((h) => h.type === 'LOCAL_BACKEND_MCP_REMOVE')!;
    const ctx = {
      runtimeId: 'ext',
      surface: 'extension_context' as const,
      senderUrl: 'chrome-extension://ext/sidepanel.html',
      senderOrigin: 'chrome-extension://ext',
      tabId: 1,
      documentId: 'doc-1',
      documentSessionId: 'doc-1',
    };

    const execResult = await execHandler.handle(
      { type: 'LOCAL_BACKEND_EXECUTE_TOOL', payload: {} },
      ctx,
    );
    expect(execResult).toEqual({ ok: false, error: '工具名称不能为空。' });

    const removeResult = await removeHandler.handle(
      { type: 'LOCAL_BACKEND_MCP_REMOVE', payload: {} },
      ctx,
    );
    expect(removeResult).toEqual({ ok: false, error: '服务 ID 不能为空。' });
  });
});
