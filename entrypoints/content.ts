import {
  AI_STUDIO_TAB_URL_PATTERN,
  detectAiStudioTheme,
  ensureAndInjectSystemContextIntoAiStudio,
  extractLatestAiStudioModelResponse,
  findAiStudioPromptInput,
  findAiStudioRunButton,
  findAiStudioSystemInstructionInput,
  injectSystemContextIntoAiStudio,
  insertTextIntoAiStudioElement,
  readAiStudioSessionId,
} from '../core/aistudio/dom-adapter';
import { AiStudioContextBar } from '../core/aistudio/context-bar';
import { AiStudioPageAutoLoop, parseAiStudioToolCalls } from '../core/aistudio/page-auto-loop';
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
let cachedComposedContext: string | null = null;
let autoInjectInFlight = false;
let autoOpenAttemptedForHref: string | null = null;
let submitFallbackCleanup: (() => void) | null = null;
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

async function startAiStudioContent(): Promise<void> {
  const prefs = await loadPageAutomationPrefs();
  autoInjectEnabled = prefs.autoInjectEnabled;
  contextSynced = false;
  cachedComposedContext = null;
  autoInjectInFlight = false;
  autoOpenAttemptedForHref = null;
  lastHref = window.location.href;

  activeAutoLoop = new AiStudioPageAutoLoop({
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
          if (autoInjectEnabled) scheduleAutoInject(400, true);
        });
        activeBar?.showToast(
          call.name === 'memory_save'
            ? `Auto-saved memory: ${result.detail || result.summary}`
            : result.summary || 'Saved reusable skill',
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
  });

  activeBar = new AiStudioContextBar(
    {
      theme: detectAiStudioTheme(document),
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
          autoOpenAttemptedForHref = null;
          scheduleAutoInject(200, true);
        }
      },
      onResetAutoLoopSteps: () => {
        activeAutoLoop?.resetSteps();
      },
      onRefreshBackend: refreshBackendStatus,
    },
  );
  activeBar.mount();

  startThemeSync();
  registerRuntimeListener();
  registerSubmitFallback();
  await Promise.all([refreshExtensionState(), refreshBackendStatus()]);

  if (prefs.autoLoopEnabled) {
    activeAutoLoop.setEnabled(true);
  }
  startAutoInjectWatcher();
  if (autoInjectEnabled) {
    scheduleAutoInject(250, true);
  }
}

function stopAiStudioContent(): void {
  stopSkillPopup();
  submitFallbackCleanup?.();
  submitFallbackCleanup = null;
  if (autoInjectTimer) {
    clearTimeout(autoInjectTimer);
    autoInjectTimer = null;
  }
  autoInjectObserver?.disconnect();
  autoInjectObserver = null;
  cachedComposedContext = null;
  autoInjectInFlight = false;
  autoOpenAttemptedForHref = null;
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
      autoOpenAttemptedForHref = null;
      activeBar?.update({ contextSynced: false });
      activeAutoLoop?.resetSteps();
      if (autoInjectEnabled) scheduleAutoInject(500, true);
      return;
    }
    if (autoInjectEnabled && !contextSynced) {
      scheduleAutoInject(500);
    }
  });
  autoInjectObserver.observe(target, { childList: true, subtree: true });
}

function scheduleAutoInject(delayMs: number, force = false): void {
  if (!autoInjectEnabled) return;
  if (autoInjectTimer) {
    if (!force) return;
    clearTimeout(autoInjectTimer);
  }
  autoInjectTimer = setTimeout(() => {
    autoInjectTimer = null;
    void runAutoInjectIfReady();
  }, delayMs);
}

async function runAutoInjectIfReady(): Promise<void> {
  if (!autoInjectEnabled || autoInjectInFlight) return;
  autoInjectInFlight = true;
  try {
    const composed = await sendRuntime<{ ok: boolean; context?: string; error?: string }>({
      type: 'COMPOSE_AISTUDIO_CONTEXT',
    });
    if (!composed?.ok || !composed.context?.trim()) return;
    cachedComposedContext = composed.context;

    const currentHref = window.location.href;
    const canAutoOpen = autoOpenAttemptedForHref !== currentHref;
    if (!findAiStudioSystemInstructionInput(document) && canAutoOpen) {
      autoOpenAttemptedForHref = currentHref;
    }

    const result = await ensureAndInjectSystemContextIntoAiStudio(composed.context, document, {
      systemInstructionsOnly: true,
      skipIfUserAuthored: true,
      allowToggleExpand: canAutoOpen,
      preserveFocus: true,
    });
    if (result.ok) {
      contextSynced = true;
      activeBar?.update({ contextSynced: true });
    }
  } catch {
    // Retry on next DOM mutation if AI Studio is still hydrating.
  } finally {
    autoInjectInFlight = false;
  }
}

function injectSubmitFallbackIfNeeded(): void {
  if (!autoInjectEnabled || contextSynced || !cachedComposedContext?.trim()) return;
  const promptInput = findAiStudioPromptInput(document);
  if (!promptInput) return;
  const currentText =
    promptInput instanceof HTMLTextAreaElement
      ? promptInput.value
      : (promptInput.textContent ?? '');
  if (!currentText.trim()) return;

  const result = injectSystemContextIntoAiStudio(cachedComposedContext, document, {
    skipIfUserAuthored: true,
    preserveFocus: true,
  });
  if (result.ok) {
    contextSynced = true;
    activeBar?.update({ contextSynced: true });
  }
}

function registerSubmitFallback(): void {
  submitFallbackCleanup?.();
  const onClickCapture = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('button');
    if (!button || button.disabled) return;
    if (button === findAiStudioRunButton(document)) {
      injectSubmitFallbackIfNeeded();
    }
  };
  const onKeydownCapture = (event: KeyboardEvent) => {
    if (event.isComposing || event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    const promptInput = findAiStudioPromptInput(document);
    if (!promptInput) return;
    if (
      event.target !== promptInput &&
      !(event.target instanceof Node && promptInput.contains(event.target))
    ) {
      return;
    }
    injectSubmitFallbackIfNeeded();
  };
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('keydown', onKeydownCapture, true);
  submitFallbackCleanup = () => {
    document.removeEventListener('click', onClickCapture, true);
    document.removeEventListener('keydown', onKeydownCapture, true);
  };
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
                  'AI Studio Chat',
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
      if (autoInjectEnabled) scheduleAutoInject(300, true);
      return;
    }

    if (message.type === 'TOOL_DESCRIPTORS_UPDATED' && Array.isArray(message.toolDescriptors)) {
      cachedToolDescriptors = message.toolDescriptors as ToolDescriptor[];
      activeBar?.update({ toolDescriptors: cachedToolDescriptors });
      if (autoInjectEnabled) scheduleAutoInject(300, true);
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
      error: 'Local backend offline',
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
  initSkillPopup(summaries);
}

async function handleInjectSystemContext(): Promise<{ ok: boolean; message: string }> {
  try {
    const composed = await sendRuntime<{ ok: boolean; context?: string; error?: string }>({
      type: 'COMPOSE_AISTUDIO_CONTEXT',
    });
    if (!composed?.ok || !composed.context?.trim()) {
      return {
        ok: false,
        message: composed?.error || 'No active memory, preset, or skill context is configured yet.',
      };
    }
    cachedComposedContext = composed.context;
    const result = await ensureAndInjectSystemContextIntoAiStudio(composed.context, document, {
      allowToggleExpand: true,
    });
    if (!result.ok) {
      return {
        ok: false,
        message: 'Could not find the AI Studio System Instructions or Prompt input on this page.',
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
            ? `Injected ${result.insertedLength} chars into System Instructions`
            : 'System Instructions already up to date'
          : `Prepended ${result.insertedLength} chars into Prompt (open System Instructions to inject there)`,
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Failed to compose system context.',
    };
  }
}

async function handleInsertSkill(skill: Skill): Promise<{ ok: boolean; message: string }> {
  const target = findAiStudioPromptInput(document);
  if (!target) {
    return { ok: false, message: 'AI Studio prompt input not found.' };
  }
  const body = skill.instructions?.trim()
    ? `[Skill: ${skill.name}]\n${skill.instructions.trim()}\n[/Skill]\n`
    : `/${skill.name} `;
  insertTextIntoAiStudioElement(target, body, 'insert');
  return { ok: true, message: `Inserted skill "/${skill.name}"` };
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
        description: 'Saved from Google AI Studio',
        tags: ['aistudio'],
        pinned: false,
        scope: 'global',
      },
    });
    await refreshExtensionState();
    return { ok: true, message: 'Saved memory to local library' };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Failed to save memory.',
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
    response && 'error' in response ? response.error : 'Local backend tool execution failed.';
  return {
    ok: false,
    name: call.name,
    summary: 'Tool execution failed',
    detail: errMsg,
  };
}

function handleInsertToolResult(
  call: ToolCall,
  result: ToolResult,
): { ok: boolean; message: string } {
  const target = findAiStudioPromptInput(document);
  if (!target) {
    return { ok: false, message: 'AI Studio prompt input not found.' };
  }
  const formatted = `<tool_result name="${call.name}" status="${result.ok ? 'ok' : 'error'}">\n${result.detail || result.summary}\n</tool_result>\n`;
  insertTextIntoAiStudioElement(target, formatted, 'insert');
  return { ok: true, message: `Inserted ${call.name} result into AI Studio` };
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
