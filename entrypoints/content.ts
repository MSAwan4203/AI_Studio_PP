import {
  AI_STUDIO_TAB_URL_PATTERN,
  detectAiStudioTheme,
  extractLatestAiStudioModelResponse,
  findAiStudioPromptInput,
  injectSystemContextIntoAiStudio,
  insertTextIntoAiStudioElement,
  readAiStudioSessionId,
} from '../core/aistudio/dom-adapter';
import { AiStudioContextBar } from '../core/aistudio/context-bar';
import { AiStudioPageAutoLoop, parseAiStudioToolCalls } from '../core/aistudio/page-auto-loop';
import { createTranslator, DEFAULT_LOCALE, type SupportedLocale } from '../core/i18n/aistudio';
import { getResolvedLocaleState, watchLocalePreference } from '../core/i18n/store';
import type { LocalBackendStatusResponse } from '../core/local-backend/client';
import type { LocalBackendRuntimeCommandContracts } from '../core/messaging/local-backend-runtime-contracts';
import type {
  DeepSeekTheme,
  Memory,
  MessageAction,
  Skill,
  SystemPromptPreset,
  ToolCall,
  ToolDescriptor,
  ToolResult,
} from '../core/types';
import { initSkillPopup, stopSkillPopup } from '../core/ui/skill-popup';

type LocalBackendRuntimeRequest =
  LocalBackendRuntimeCommandContracts[keyof LocalBackendRuntimeCommandContracts]['request'];
type ContentRuntimeRequest = MessageAction | LocalBackendRuntimeRequest;
type SetDeepSeekThemeMessage = Extract<MessageAction, { type: 'SET_DEEPSEEK_THEME' }>;
type SetDeepSeekThemeResponse = { ok: true } | { ok: false; error?: string };

const PAGE_AUTOMATION_STORAGE_KEY = 'aistudio_pp_page_automation';

interface PageAutomationPrefs {
  autoInjectEnabled: boolean;
  autoLoopEnabled: boolean;
}

const DEFAULT_PAGE_AUTOMATION_PREFS: PageAutomationPrefs = {
  autoInjectEnabled: true,
  autoLoopEnabled: true,
};

let activeBar: AiStudioContextBar | null = null;
let activeAutoLoop: AiStudioPageAutoLoop | null = null;
let themeObserver: MutationObserver | null = null;
let lastSyncedTheme: DeepSeekTheme | null = null;
let pendingSyncedTheme: DeepSeekTheme | null = null;
let themeSyncGeneration = 0;
let autoInjectObserver: MutationObserver | null = null;
let autoInjectTimer: ReturnType<typeof setTimeout> | null = null;
let lastHref = '';
let autoInjectEnabled = true;
let contextSynced = false;
let runtimeListener:
  | ((
      message: Record<string, unknown>,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => boolean | void)
  | null = null;

let cachedMemories: Memory[] = [];
let cachedSkills: Skill[] = [];
let cachedActivePreset: SystemPromptPreset | null = null;
let cachedToolDescriptors: ToolDescriptor[] = [];
let cachedBackendStatus: LocalBackendStatusResponse | null = null;
let currentContentLocale: SupportedLocale = DEFAULT_LOCALE;
let currentContentTranslator = createTranslator(DEFAULT_LOCALE);
let stopLocaleWatcher: (() => void) | null = null;
let localeSyncGeneration = 0;

export default defineContentScript({
  matches: [AI_STUDIO_TAB_URL_PATTERN],
  runAt: 'document_idle',
  async main() {
    stopAiStudioContent();
    await startAiStudioContent();
  },
});

async function loadPageAutomationPrefs(): Promise<PageAutomationPrefs> {
  try {
    const stored = (await chrome.storage.local.get(PAGE_AUTOMATION_STORAGE_KEY)) as Record<
      string,
      unknown
    >;
    const raw = stored[PAGE_AUTOMATION_STORAGE_KEY];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      return {
        autoInjectEnabled: obj.autoInjectEnabled !== false,
        autoLoopEnabled: obj.autoLoopEnabled !== false,
      };
    }
  } catch {
    // Fall back to defaults when storage is unavailable.
  }
  return { ...DEFAULT_PAGE_AUTOMATION_PREFS };
}

async function savePageAutomationPrefs(patch: Partial<PageAutomationPrefs>): Promise<void> {
  try {
    const current = await loadPageAutomationPrefs();
    await chrome.storage.local.set({
      [PAGE_AUTOMATION_STORAGE_KEY]: { ...current, ...patch },
    });
  } catch {
    // Non-fatal persistence error.
  }
}

async function resolveInitialContentLocale(): Promise<SupportedLocale> {
  try {
    const resolved = await getResolvedLocaleState();
    return resolved.locale;
  } catch {
    return DEFAULT_LOCALE;
  }
}

function applyContentLocale(locale: SupportedLocale): void {
  currentContentLocale = locale;
  currentContentTranslator = createTranslator(locale);
  activeAutoLoop?.setLocale(locale);
  activeBar?.update({ locale });
  syncSkillPopup();
}

async function refreshContentLocale(): Promise<void> {
  const generation = localeSyncGeneration;
  const nextLocale = await resolveInitialContentLocale();
  if (generation !== localeSyncGeneration) return;
  applyContentLocale(nextLocale);
}

async function startAiStudioContent(): Promise<void> {
  localeSyncGeneration += 1;
  const [prefs, initialLocale] = await Promise.all([
    loadPageAutomationPrefs(),
    resolveInitialContentLocale(),
  ]);
  currentContentLocale = initialLocale;
  currentContentTranslator = createTranslator(initialLocale);
  autoInjectEnabled = prefs.autoInjectEnabled;
  contextSynced = false;
  lastHref = window.location.href;

  activeAutoLoop = new AiStudioPageAutoLoop(
    {
      getToolDescriptors: () => cachedToolDescriptors,
      parseToolCalls: (text) => parseAiStudioToolCalls(text, cachedToolDescriptors),
      executeToolCall: (call, approved) => handleExecuteToolCall(call, approved),
      onPendingApproval: (calls) => {
        activeBar?.queuePendingToolCalls(calls, true);
      },
      onToolCompleted: (call, result) => {
        activeBar?.recordCompletedToolCall(call, result);
        if (result.ok && (call.name === 'memory_save' || call.name === 'skill_draft_create')) {
          void refreshExtensionState().then(() => {
            if (autoInjectEnabled) scheduleAutoInject(400);
          });
          activeBar?.showToast(
            call.name === 'memory_save'
              ? currentContentTranslator.t('content.aiStudio.toasts.autoSavedMemory', {
                  detail: result.detail || result.summary,
                })
              : result.summary ||
                  currentContentTranslator.t('content.aiStudio.toasts.savedReusableSkill'),
            'success',
          );
        }
      },
      onStateChange: (autoLoop) => {
        activeBar?.update({ autoLoop });
      },
      onNotify: (message, tone) => {
        activeBar?.showToast(message, tone);
      },
    },
    { locale: currentContentLocale },
  );

  activeBar = new AiStudioContextBar(
    {
      theme: detectAiStudioTheme(document),
      locale: currentContentLocale,
      memoryCount: cachedMemories.length,
      skills: cachedSkills,
      activePreset: cachedActivePreset,
      toolDescriptors: cachedToolDescriptors,
      backendStatus: cachedBackendStatus,
      autoLoop: activeAutoLoop.getState(),
      autoInjectEnabled,
      contextSynced,
    },
    {
      onInjectSystemContext: handleInjectSystemContext,
      onInsertSkill: handleInsertSkill,
      onSaveQuickMemory: handleSaveQuickMemory,
      onScanLatestToolCalls: handleScanLatestToolCalls,
      onExecuteToolCall: (call) => handleExecuteToolCall(call, true),
      onInsertToolResult: handleInsertToolResult,
      onApproveAndContinueAutoLoop: async (call, result) =>
        activeAutoLoop ? activeAutoLoop.submitApprovedResults([{ call, result }]) : false,
      onToggleAutoLoop: (enabled) => {
        activeAutoLoop?.setEnabled(enabled);
        void savePageAutomationPrefs({ autoLoopEnabled: enabled });
      },
      onToggleAutoInject: (enabled) => {
        autoInjectEnabled = enabled;
        activeBar?.update({ autoInjectEnabled: enabled });
        void savePageAutomationPrefs({ autoInjectEnabled: enabled });
        if (enabled) {
          scheduleAutoInject(200);
        }
      },
      onResetAutoLoopSteps: () => {
        activeAutoLoop?.resetSteps();
      },
      onRefreshBackend: refreshBackendStatus,
    },
  );
  activeBar.mount();

  stopLocaleWatcher?.();
  stopLocaleWatcher =
    typeof chrome !== 'undefined' && typeof chrome.storage?.onChanged?.addListener === 'function'
      ? watchLocalePreference(() => {
          void refreshContentLocale();
        })
      : null;
  startThemeSync();
  registerRuntimeListener();
  await Promise.all([refreshExtensionState(), refreshBackendStatus()]);

  if (prefs.autoLoopEnabled) {
    activeAutoLoop.setEnabled(true);
  }
  startAutoInjectWatcher();
  if (autoInjectEnabled) {
    scheduleAutoInject(500);
  }
}

function stopAiStudioContent(): void {
  localeSyncGeneration += 1;
  stopLocaleWatcher?.();
  stopLocaleWatcher = null;
  stopSkillPopup();
  if (autoInjectTimer) {
    clearTimeout(autoInjectTimer);
    autoInjectTimer = null;
  }
  autoInjectObserver?.disconnect();
  autoInjectObserver = null;
  activeAutoLoop?.destroy();
  activeAutoLoop = null;
  activeBar?.destroy();
  activeBar = null;
  themeObserver?.disconnect();
  themeObserver = null;
  lastSyncedTheme = null;
  pendingSyncedTheme = null;
  themeSyncGeneration += 1;
  if (runtimeListener) {
    chrome.runtime.onMessage.removeListener(runtimeListener);
    runtimeListener = null;
  }
}

function startAutoInjectWatcher(): void {
  autoInjectObserver?.disconnect();
  const target = document.body;
  if (!target || typeof MutationObserver === 'undefined') return;
  autoInjectObserver = new MutationObserver(() => {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      contextSynced = false;
      activeBar?.update({ contextSynced: false });
      activeAutoLoop?.resetSteps();
      if (autoInjectEnabled) scheduleAutoInject(700);
      return;
    }
    if (autoInjectEnabled && !contextSynced) {
      scheduleAutoInject(600);
    }
  });
  autoInjectObserver.observe(target, { childList: true, subtree: true });
}

function scheduleAutoInject(delayMs: number): void {
  if (autoInjectTimer) clearTimeout(autoInjectTimer);
  autoInjectTimer = setTimeout(() => {
    autoInjectTimer = null;
    void runAutoInjectIfReady();
  }, delayMs);
}

async function runAutoInjectIfReady(): Promise<void> {
  if (!autoInjectEnabled) return;
  try {
    const composed = await sendRuntime<{ ok: boolean; context?: string; error?: string }>({
      type: 'COMPOSE_AISTUDIO_CONTEXT',
    });
    if (!composed?.ok || !composed.context?.trim()) return;
    const result = injectSystemContextIntoAiStudio(composed.context, document, {
      systemInstructionsOnly: true,
      skipIfUserAuthored: true,
    });
    if (result.ok) {
      contextSynced = true;
      activeBar?.update({ contextSynced: true });
    }
  } catch {
    // Retry on next DOM mutation if AI Studio is still hydrating.
  }
}

function startThemeSync(): void {
  const syncTheme = () => {
    const theme = detectAiStudioTheme(document);
    activeBar?.update({ theme });
    if (
      (theme === lastSyncedTheme && pendingSyncedTheme === null) ||
      theme === pendingSyncedTheme
    ) {
      return;
    }

    const generation = ++themeSyncGeneration;
    pendingSyncedTheme = theme;
    const message: SetDeepSeekThemeMessage = {
      type: 'SET_DEEPSEEK_THEME',
      payload: { theme },
    };
    void sendRuntime<SetDeepSeekThemeResponse>(message)
      .then((response) => {
        if (generation !== themeSyncGeneration) return;
        pendingSyncedTheme = null;
        if (response?.ok === true) {
          lastSyncedTheme = theme;
        }
      })
      .catch(() => {
        if (generation !== themeSyncGeneration) return;
        pendingSyncedTheme = null;
      });
  };
  syncTheme();

  themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  }
}

function registerRuntimeListener(): void {
  runtimeListener = (message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'INSERT_PROMPT_TEXT' && typeof message.text === 'string') {
      const target = findAiStudioPromptInput(document);
      if (!target) {
        sendResponse({ ok: false, error: 'prompt_input_not_found' });
        return;
      }
      const insertedLength = insertTextIntoAiStudioElement(target, message.text, 'insert');
      sendResponse({ ok: true, insertedLength });
      return;
    }

    if (message.type === 'GET_CURRENT_DEEPSEEK_CONVERSATION') {
      const sessionId = readAiStudioSessionId(window.location.href);
      sendResponse(
        sessionId
          ? {
              ok: true,
              conversation: {
                chatSessionId: sessionId,
                title:
                  document.title.replace(/\s*[-|]\s*Google AI Studio.*$/i, '').trim() ||
                  currentContentTranslator.t('content.aiStudio.conversation.defaultTitle'),
                url: window.location.href,
              },
            }
          : { ok: false, error: 'no_current_conversation' },
      );
      return;
    }

    if (message.type === 'STATE_UPDATED') {
      if (Array.isArray(message.memories)) cachedMemories = message.memories as Memory[];
      if (Array.isArray(message.skills)) cachedSkills = message.skills as Skill[];
      if ('activePreset' in message)
        cachedActivePreset = (message.activePreset as SystemPromptPreset | null) ?? null;
      syncSkillPopup();
      activeBar?.update({
        memoryCount: cachedMemories.length,
        skills: cachedSkills,
        activePreset: cachedActivePreset,
      });
      if (autoInjectEnabled) scheduleAutoInject(400);
      return;
    }

    if (message.type === 'TOOL_DESCRIPTORS_UPDATED' && Array.isArray(message.toolDescriptors)) {
      cachedToolDescriptors = message.toolDescriptors as ToolDescriptor[];
      activeBar?.update({ toolDescriptors: cachedToolDescriptors });
      if (autoInjectEnabled) scheduleAutoInject(400);
      return;
    }

    if (message.type === 'LOCAL_BACKEND_STATUS_UPDATED' && message.status) {
      cachedBackendStatus = message.status as LocalBackendStatusResponse;
      activeBar?.update({ backendStatus: cachedBackendStatus });
    }
  };
  chrome.runtime.onMessage.addListener(runtimeListener);
}

async function refreshExtensionState(): Promise<void> {
  try {
    const [memoriesRes, skillsRes, presetRes, toolsRes] = await Promise.all([
      sendRuntime<Memory[]>({ type: 'GET_MEMORIES' }),
      sendRuntime<Skill[]>({ type: 'GET_SKILLS' }),
      sendRuntime<SystemPromptPreset | null>({ type: 'GET_ACTIVE_PRESET' }),
      sendRuntime<ToolDescriptor[]>({ type: 'GET_TOOL_DESCRIPTORS' }),
    ]);
    cachedMemories = Array.isArray(memoriesRes) ? memoriesRes : [];
    cachedSkills = Array.isArray(skillsRes) ? skillsRes : [];
    cachedActivePreset = presetRes ?? null;
    cachedToolDescriptors = Array.isArray(toolsRes) ? toolsRes : [];
    syncSkillPopup();
    activeBar?.update({
      memoryCount: cachedMemories.length,
      skills: cachedSkills,
      activePreset: cachedActivePreset,
      toolDescriptors: cachedToolDescriptors,
    });
  } catch (error) {
    console.error('[AI Studio++] Failed to load extension state on page:', error);
  }
}

async function refreshBackendStatus(): Promise<void> {
  try {
    const status = await sendRuntime<LocalBackendStatusResponse>({
      type: 'GET_LOCAL_BACKEND_STATUS',
    });
    if (status && typeof status === 'object') {
      cachedBackendStatus = status;
      activeBar?.update({ backendStatus: status });
    }
  } catch {
    cachedBackendStatus = {
      ok: false,
      reachable: false,
      authorized: false,
      geminiApiKeyConfigured: false,
      mcpServers: [],
      toolCount: 0,
      error: currentContentTranslator.t('content.aiStudio.errors.localBackendOffline'),
    };
    activeBar?.update({ backendStatus: cachedBackendStatus });
  }
}

function syncSkillPopup(): void {
  const summaries = cachedSkills
    .filter((skill) => skill.enabled !== false)
    .map((skill) => ({
      name: skill.name,
      description: skill.description ?? '',
    }));
  initSkillPopup(summaries, {
    hint: currentContentTranslator.t('content.skillPopup.hint'),
  });
}

async function handleInjectSystemContext(): Promise<{ ok: boolean; message: string }> {
  try {
    const composed = await sendRuntime<{ ok: boolean; context?: string; error?: string }>({
      type: 'COMPOSE_AISTUDIO_CONTEXT',
    });
    if (!composed?.ok || !composed.context?.trim()) {
      return {
        ok: false,
        message:
          composed?.error || currentContentTranslator.t('content.aiStudio.errors.noActiveContext'),
      };
    }
    const result = injectSystemContextIntoAiStudio(composed.context, document);
    if (!result.ok) {
      return {
        ok: false,
        message: currentContentTranslator.t('content.aiStudio.errors.inputsNotFound'),
      };
    }
    if (result.target === 'system-instructions') {
      contextSynced = true;
      activeBar?.update({ contextSynced: true });
    }
    return {
      ok: true,
      message:
        result.target === 'system-instructions'
          ? result.insertedLength > 0
            ? currentContentTranslator.t('content.aiStudio.toasts.injectedSystemInstructions', {
                count: result.insertedLength,
              })
            : currentContentTranslator.t('content.aiStudio.toasts.systemInstructionsUpToDate')
          : currentContentTranslator.t('content.aiStudio.toasts.prependedPrompt', {
              count: result.insertedLength,
            }),
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : currentContentTranslator.t('content.aiStudio.errors.composeContextFailed'),
    };
  }
}

async function handleInsertSkill(skill: Skill): Promise<{ ok: boolean; message: string }> {
  const target = findAiStudioPromptInput(document);
  if (!target) {
    return {
      ok: false,
      message: currentContentTranslator.t('content.aiStudio.errors.promptInputNotFound'),
    };
  }
  const body = skill.instructions?.trim()
    ? `[Skill: ${skill.name}]\n${skill.instructions.trim()}\n[/Skill]\n`
    : `/${skill.name} `;
  insertTextIntoAiStudioElement(target, body, 'insert');
  return {
    ok: true,
    message: currentContentTranslator.t('content.aiStudio.toasts.insertedSkill', {
      name: skill.name,
    }),
  };
}

async function handleSaveQuickMemory(
  content: string,
  category: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const memoryType =
      category === 'user' ||
      category === 'feedback' ||
      category === 'topic' ||
      category === 'reference'
        ? category
        : 'reference';
    await sendRuntime({
      type: 'SAVE_MEMORY',
      payload: {
        type: memoryType,
        name: content.slice(0, 48),
        content,
        description: currentContentTranslator.t('content.aiStudio.memory.savedFromAiStudio'),
        tags: ['aistudio'],
        pinned: false,
        scope: 'global',
      },
    });
    await refreshExtensionState();
    return { ok: true, message: currentContentTranslator.t('content.aiStudio.toasts.savedMemory') };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : currentContentTranslator.t('content.aiStudio.errors.saveMemoryFailed'),
    };
  }
}

function handleScanLatestToolCalls(): ToolCall[] {
  const latest = extractLatestAiStudioModelResponse(document);
  if (!latest) return [];
  return parseAiStudioToolCalls(latest, cachedToolDescriptors);
}

async function handleExecuteToolCall(call: ToolCall, approved: boolean): Promise<ToolResult> {
  const response = await sendRuntime<
    | {
        ok: true;
        result: { ok: boolean; name: string; summary: string; detail: string; durationMs?: number };
      }
    | { ok: false; error: string }
  >({
    type: 'LOCAL_BACKEND_EXECUTE_TOOL',
    payload: {
      name: call.name,
      arguments: call.payload ?? {},
      approved,
    },
  });
  if (response && response.ok && 'result' in response) {
    return {
      ok: response.result.ok,
      name: response.result.name,
      summary: response.result.summary,
      detail: response.result.detail,
      durationMs: response.result.durationMs,
    };
  }
  const errMsg =
    response && 'error' in response
      ? response.error
      : currentContentTranslator.t('content.aiStudio.errors.localBackendToolFailed');
  return {
    ok: false,
    name: call.name,
    summary: currentContentTranslator.t('content.aiStudio.errors.toolExecutionFailed'),
    detail: errMsg,
  };
}

function handleInsertToolResult(
  call: ToolCall,
  result: ToolResult,
): { ok: boolean; message: string } {
  const target = findAiStudioPromptInput(document);
  if (!target) {
    return {
      ok: false,
      message: currentContentTranslator.t('content.aiStudio.errors.promptInputNotFound'),
    };
  }
  const formatted = `<tool_result name="${call.name}" status="${result.ok ? 'ok' : 'error'}">\n${result.detail || result.summary}\n</tool_result>\n`;
  insertTextIntoAiStudioElement(target, formatted, 'insert');
  return {
    ok: true,
    message: currentContentTranslator.t('content.aiStudio.toasts.insertedToolResult', {
      name: call.name,
    }),
  };
}

function sendRuntime<T = unknown>(message: ContentRuntimeRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response as T);
    });
  });
}
