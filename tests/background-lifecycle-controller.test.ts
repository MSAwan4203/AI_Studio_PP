import { describe, expect, it, vi } from 'vitest';
import {
  AUTOMATION_WAKE_ALARM_NAME,
  AUTOMATION_WAKE_INTERVAL_MINUTES,
} from '../core/automation/scheduler';
import { DEEPSEEK_API_KEY_STORAGE_KEY } from '../core/chat/api-key';
import { LOCAL_BACKEND_CONFIG_STORAGE_KEY } from '../core/local-backend/config';
import {
  RUNTIME_BOUNDARY_ERROR_CODES,
  type RuntimeMessageSenderLike,
} from '../core/messaging/runtime-boundary';
import { AUTO_SYNC_ALARM_NAME } from '../core/sync/auto-sync';
import {
  createBackgroundLifecycleController,
  type BackgroundActionApi,
  type BackgroundLifecycleDependencies,
  type BackgroundScenarioMenuEntry,
  type SidePanelApi,
  type SidebarActionApi,
} from '../entrypoints/background/lifecycle-controller';

const EXTENSION_ID = 'test-extension-id';
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const DEEPSEEK_ORIGIN = 'https://chat.deepseek.com';
const AISTUDIO_ORIGIN = 'https://aistudio.google.com';

const EXTENSION_SENDER: RuntimeMessageSenderLike = {
  id: EXTENSION_ID,
  url: `${EXTENSION_ORIGIN}sidepanel.html`,
  origin: `chrome-extension://${EXTENSION_ID}`,
  documentId: 'ext-doc-1',
  documentLifecycle: 'active',
};

const DEEPSEEK_SENDER: RuntimeMessageSenderLike = {
  id: EXTENSION_ID,
  url: `${DEEPSEEK_ORIGIN}/a/chat/s/session-1`,
  origin: DEEPSEEK_ORIGIN,
  frameId: 0,
  documentId: 'ds-doc-1',
  documentLifecycle: 'active',
  tab: {
    id: 42,
    url: `${DEEPSEEK_ORIGIN}/a/chat/s/session-1`,
  },
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createLifecycleHarness(overrides: Partial<BackgroundLifecycleDependencies> = {}) {
  let onMessageListener:
    | ((
        message: unknown,
        sender: RuntimeMessageSenderLike,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void)
    | undefined;
  let onInstalledListener:
    | ((details: { reason: string; previousVersion?: string }) => void)
    | undefined;
  let onChangedListener: ((changes: Record<string, unknown>) => void) | undefined;
  let onAlarmListener: ((alarm: { name: string }) => void) | undefined;
  let onContextMenuClickListener:
    | ((info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void | Promise<void>)
    | undefined;
  let onActionClickedListener: (() => void) | undefined;
  let onLocalePreferenceChanged: (() => void) | undefined;

  const sidePanel: SidePanelApi = {
    setPanelBehavior: vi.fn(async () => undefined),
    open: vi.fn(async () => undefined),
  };
  const action: BackgroundActionApi = {
    onClicked: {
      addListener: vi.fn((listener: () => void) => {
        onActionClickedListener = listener;
      }),
    },
    setBadgeText: vi.fn(async () => undefined),
    setBadgeBackgroundColor: vi.fn(async () => undefined),
  };
  const sidebarAction: SidebarActionApi = {
    open: vi.fn(async () => undefined),
  };

  const deps: BackgroundLifecycleDependencies = {
    isFirefox: false,
    deepSeekOrigin: DEEPSEEK_ORIGIN,
    aistudioOrigin: AISTUDIO_ORIGIN,
    runtime: {
      id: EXTENSION_ID,
      getURL: (path) => `${EXTENSION_ORIGIN}${path.replace(/^\//, '')}`,
      onMessage: {
        addListener: vi.fn((listener) => {
          onMessageListener = listener;
        }),
      },
      onInstalled: {
        addListener: vi.fn((listener) => {
          onInstalledListener = listener;
        }),
      },
      sendMessage: vi.fn(async () => undefined),
    },
    storage: {
      onChanged: {
        addListener: vi.fn((listener) => {
          onChangedListener = listener;
        }),
      },
    },
    alarms: {
      create: vi.fn(async () => undefined),
      onAlarm: {
        addListener: vi.fn((listener) => {
          onAlarmListener = listener;
        }),
      },
    },
    tabs: {
      get: vi.fn(async (tabId: number) => ({
        id: tabId,
        url: `${DEEPSEEK_ORIGIN}/a/chat/s/live-session`,
      })),
    },
    contextMenus: {
      removeAll: vi.fn(async () => undefined),
      create: vi.fn(),
      onClicked: {
        addListener: vi.fn((listener) => {
          onContextMenuClickListener = listener;
        }),
      },
    },
    getSidePanelApi: () => sidePanel,
    getActionApi: () => action,
    getSidebarActionApi: () => sidebarAction,
    syncLocalRecoveryBarrier: {
      ensureReady: vi.fn(async () => undefined),
    },
    acknowledgeReportedSyncRecoveryFailure: vi.fn(),
    reportBackgroundStartupError: vi.fn(),
    backgroundT: vi.fn((key) => `t:${key}`),
    refreshBackgroundLocale: vi.fn(async () => undefined),
    watchLocalePreference: vi.fn((listener) => {
      onLocalePreferenceChanged = listener;
    }),
    broadcastStateUpdate: vi.fn(async () => undefined),
    broadcastToolDescriptorsUpdate: vi.fn(async () => undefined),
    broadcastChatAuthStatus: vi.fn(async () => undefined),
    archiveStaleMemories: vi.fn(async () => 0),
    ensureBuiltInMcpPresets: vi.fn(async () => undefined),
    reconcileInterruptedOnWake: vi.fn(async () => undefined),
    scanDueAutomationsFromWake: vi.fn(async () => undefined),
    flushAutoSync: vi.fn(async () => undefined),
    getAutoSyncIntervalMinutes: vi.fn(async () => 15),
    markWhatsNewPending: vi.fn(async () => undefined),
    hasPendingWhatsNew: vi.fn(async () => false),
    getChatEnabled: vi.fn(async () => true),
    getAllScenarios: vi.fn(
      async (): Promise<BackgroundScenarioMenuEntry[]> => [
        { id: 'translate', label: 'Translate', template: 'Translate: {text}', enabled: true },
        { id: 'disabled', label: 'Disabled', template: 'Skip: {{text}}', enabled: false },
      ],
    ),
    writePendingChatText: vi.fn(async () => undefined),
    handleMessage: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };

  const controller = createBackgroundLifecycleController(deps);

  return {
    controller,
    deps,
    sidePanel,
    action,
    sidebarAction,
    get onMessage() {
      if (!onMessageListener) throw new Error('onMessage listener not registered');
      return onMessageListener;
    },
    get onInstalled() {
      if (!onInstalledListener) throw new Error('onInstalled listener not registered');
      return onInstalledListener;
    },
    get onChanged() {
      if (!onChangedListener) throw new Error('onChanged listener not registered');
      return onChangedListener;
    },
    get onAlarm() {
      if (!onAlarmListener) throw new Error('onAlarm listener not registered');
      return onAlarmListener;
    },
    get onContextMenuClick() {
      if (!onContextMenuClickListener) throw new Error('contextMenus.onClicked not registered');
      return onContextMenuClickListener;
    },
    get onActionClicked() {
      return onActionClickedListener;
    },
    get onLocalePreferenceChanged() {
      if (!onLocalePreferenceChanged) throw new Error('locale watcher not registered');
      return onLocalePreferenceChanged;
    },
  };
}

describe('background lifecycle controller', () => {
  it('enforces startup recovery barrier ordering before stale memory archival, automation scan, and message dispatch', async () => {
    const recovery = createDeferred<void>();
    const order: string[] = [];
    const harness = createLifecycleHarness({
      syncLocalRecoveryBarrier: {
        ensureReady: vi.fn(() => {
          order.push('ensureReady');
          return recovery.promise;
        }),
      },
      archiveStaleMemories: vi.fn(async () => {
        order.push('archiveStaleMemories');
      }),
      scanDueAutomationsFromWake: vi.fn(async () => {
        order.push('scanDueAutomationsFromWake');
      }),
      handleMessage: vi.fn(async () => {
        order.push('handleMessage');
        return { ok: true };
      }),
    });

    harness.controller.start();
    const sendResponse = vi.fn();
    const keepChannelOpen = harness.onMessage(
      { type: 'GET_MEMORIES' },
      EXTENSION_SENDER,
      sendResponse,
    );
    expect(keepChannelOpen).toBe(true);

    await flushMicrotasks();
    expect(order.every((entry) => entry === 'ensureReady')).toBe(true);
    expect(harness.deps.archiveStaleMemories).not.toHaveBeenCalled();
    expect(harness.deps.scanDueAutomationsFromWake).not.toHaveBeenCalled();
    expect(harness.deps.handleMessage).not.toHaveBeenCalled();
    expect(sendResponse).not.toHaveBeenCalled();

    recovery.resolve();
    await flushMicrotasks();

    expect(harness.deps.archiveStaleMemories).toHaveBeenCalledTimes(1);
    expect(harness.deps.scanDueAutomationsFromWake).toHaveBeenCalledTimes(1);
    expect(harness.deps.handleMessage).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
    expect(harness.deps.alarms.create).toHaveBeenCalledWith(AUTOMATION_WAKE_ALARM_NAME, {
      periodInMinutes: AUTOMATION_WAKE_INTERVAL_MINUTES,
    });
    expect(harness.deps.alarms.create).toHaveBeenCalledWith(AUTO_SYNC_ALARM_NAME, {
      periodInMinutes: 15,
    });
  });

  it('acknowledges startup recovery failures without running recovery-gated startup tasks', async () => {
    const failure = new Error('corrupt journal');
    const harness = createLifecycleHarness({
      syncLocalRecoveryBarrier: {
        ensureReady: vi.fn(async () => {
          throw failure;
        }),
      },
    });

    harness.controller.start();
    await flushMicrotasks();

    expect(harness.deps.archiveStaleMemories).not.toHaveBeenCalled();
    expect(harness.deps.scanDueAutomationsFromWake).not.toHaveBeenCalled();
    expect(harness.deps.acknowledgeReportedSyncRecoveryFailure).toHaveBeenCalledWith(failure);
  });

  it('rejects malformed envelopes and unauthorized senders synchronously in onMessage', () => {
    const harness = createLifecycleHarness();
    harness.controller.start();

    const invalidResponse = vi.fn();
    expect(harness.onMessage('not-an-envelope', EXTENSION_SENDER, invalidResponse)).toBe(false);
    expect(invalidResponse).toHaveBeenCalledWith({
      ok: false,
      error: RUNTIME_BOUNDARY_ERROR_CODES.invalidMessage,
    });

    const unauthorizedResponse = vi.fn();
    expect(
      harness.onMessage({ type: 'GET_SYNC_CONFIG' }, DEEPSEEK_SENDER, unauthorizedResponse),
    ).toBe(false);
    expect(unauthorizedResponse).toHaveBeenCalledWith({
      ok: false,
      error: RUNTIME_BOUNDARY_ERROR_CODES.unauthorizedSender,
    });
    expect(harness.deps.handleMessage).not.toHaveBeenCalled();
  });

  it('authorizes AI Studio content senders when aistudioOrigin is configured', async () => {
    const harness = createLifecycleHarness({
      handleMessage: vi.fn(async (_envelope, context) => ({
        surface: context.surface,
        chatSessionId: context.chatSessionId,
      })),
    });
    harness.controller.start();

    const response = vi.fn();
    const keepOpen = harness.onMessage(
      { type: 'COMPOSE_AISTUDIO_CONTEXT' },
      {
        id: EXTENSION_ID,
        url: `${AISTUDIO_ORIGIN}/prompts/session-ai-1`,
        origin: AISTUDIO_ORIGIN,
        frameId: 0,
        documentId: 'ai-doc-1',
        documentLifecycle: 'active',
        tab: {
          id: 99,
          url: `${AISTUDIO_ORIGIN}/prompts/session-ai-1`,
        },
      },
      response,
    );
    expect(keepOpen).toBe(true);
    await flushMicrotasks();

    expect(response).toHaveBeenCalledWith({
      surface: 'aistudio_content',
      chatSessionId: 'session-ai-1',
    });
  });

  it('refreshes browser tab context for tool authorization commands and formats handler errors', async () => {
    const harness = createLifecycleHarness({
      handleMessage: vi.fn(async (_envelope, context) => ({
        chatSessionId: context.chatSessionId,
      })),
    });
    harness.controller.start();

    const toolResponse = vi.fn();
    expect(harness.onMessage({ type: 'EXECUTE_TOOL_CALL' }, DEEPSEEK_SENDER, toolResponse)).toBe(
      true,
    );
    await flushMicrotasks();

    expect(harness.deps.tabs.get).toHaveBeenCalledWith(42);
    expect(toolResponse).toHaveBeenCalledWith({ chatSessionId: 'live-session' });

    const failingHarness = createLifecycleHarness({
      handleMessage: vi.fn(async () => {
        throw new Error('database unavailable');
      }),
    });
    failingHarness.controller.start();

    const errorResponse = vi.fn();
    failingHarness.onMessage({ type: 'GET_MEMORIES' }, EXTENSION_SENDER, errorResponse);
    await flushMicrotasks();

    expect(errorResponse).toHaveBeenCalledWith({
      ok: false,
      error: 'database unavailable',
    });

    const toolErrorResponse = vi.fn();
    failingHarness.onMessage({ type: 'EXECUTE_TOOL_CALL' }, EXTENSION_SENDER, toolErrorResponse);
    await flushMicrotasks();

    expect(toolErrorResponse).toHaveBeenCalledWith({
      ok: false,
      summary: 't:content.toolBlock.summaries.backgroundFailed',
      detail: 'database unavailable',
      error: {
        code: 'background_tool_execution_failed',
        message: 'database unavailable',
        retryable: true,
      },
    });
  });

  it('routes periodic auto-sync and automation wake alarms through the recovery barrier', async () => {
    const harness = createLifecycleHarness();
    harness.controller.start();
    await flushMicrotasks();
    vi.clearAllMocks();

    harness.onAlarm({ name: AUTO_SYNC_ALARM_NAME });
    await flushMicrotasks();
    expect(harness.deps.syncLocalRecoveryBarrier.ensureReady).toHaveBeenCalledTimes(1);
    expect(harness.deps.flushAutoSync).toHaveBeenCalledWith('periodic_alarm');
    expect(harness.deps.scanDueAutomationsFromWake).not.toHaveBeenCalled();

    harness.onAlarm({ name: AUTOMATION_WAKE_ALARM_NAME });
    await flushMicrotasks();
    expect(harness.deps.syncLocalRecoveryBarrier.ensureReady).toHaveBeenCalledTimes(2);
    expect(harness.deps.scanDueAutomationsFromWake).toHaveBeenCalledTimes(1);

    harness.onAlarm({ name: 'unrelated-alarm' });
    await flushMicrotasks();
    expect(harness.deps.syncLocalRecoveryBarrier.ensureReady).toHaveBeenCalledTimes(2);
  });

  it('refreshes context menus and chat auth status only on relevant storage changes', async () => {
    const harness = createLifecycleHarness();
    harness.controller.start();
    await flushMicrotasks();
    vi.clearAllMocks();

    harness.onChanged({ unrelated_key: { newValue: 1 } });
    await flushMicrotasks();
    expect(harness.deps.contextMenus.removeAll).not.toHaveBeenCalled();
    expect(harness.deps.broadcastChatAuthStatus).not.toHaveBeenCalled();

    for (const key of [
      'deepseek_pp_chat_enabled',
      DEEPSEEK_API_KEY_STORAGE_KEY,
      LOCAL_BACKEND_CONFIG_STORAGE_KEY,
    ]) {
      vi.clearAllMocks();
      harness.onChanged({ [key]: { newValue: 'changed' } });
      await flushMicrotasks();
      expect(harness.deps.contextMenus.removeAll).toHaveBeenCalledTimes(1);
      expect(harness.deps.broadcastChatAuthStatus).toHaveBeenCalledTimes(1);
    }
  });

  it('updates the whats-new badge on extension update and ignores fresh installs', async () => {
    let pending = false;
    const harness = createLifecycleHarness({
      markWhatsNewPending: vi.fn(async () => {
        pending = true;
      }),
      hasPendingWhatsNew: vi.fn(async () => pending),
    });
    harness.controller.start();
    await flushMicrotasks();
    expect(harness.action.setBadgeText).toHaveBeenCalledWith({ text: '' });
    expect(harness.action.setBadgeBackgroundColor).not.toHaveBeenCalled();

    vi.clearAllMocks();
    harness.onInstalled({ reason: 'install' });
    await flushMicrotasks();
    expect(harness.deps.markWhatsNewPending).not.toHaveBeenCalled();

    harness.onInstalled({ reason: 'update', previousVersion: '1.13.0' });
    await flushMicrotasks();
    expect(harness.deps.markWhatsNewPending).toHaveBeenCalledWith('1.13.0');
    expect(harness.action.setBadgeText).toHaveBeenCalledWith({ text: 'NEW' });
    expect(harness.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#4D6BFE' });
  });

  it('builds context menus for enabled scenarios and handles send-to-chat and scenario clicks', async () => {
    const order: string[] = [];
    const harness = createLifecycleHarness({
      getChatEnabled: vi.fn(async () => {
        order.push('getChatEnabled');
        return true;
      }),
      writePendingChatText: vi.fn(async () => {
        order.push('writePendingChatText');
      }),
    });
    harness.sidePanel.open = vi.fn(async () => {
      order.push('sidePanel.open');
    });

    harness.controller.start();
    await flushMicrotasks();

    expect(harness.deps.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'send-to-chat',
        title: 't:background.contextMenus.sendToChat',
      }),
    );
    expect(harness.deps.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'separator-1',
        type: 'separator',
      }),
    );
    expect(harness.deps.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'scenario-translate',
        title: 'Translate',
      }),
    );
    expect(harness.deps.contextMenus.create).not.toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'scenario-disabled',
      }),
    );

    order.length = 0;
    await harness.onContextMenuClick(
      {
        menuItemId: 'send-to-chat',
        selectionText: '  hello world  ',
        editable: false,
        pageUrl: '',
      },
      { id: 99 } as chrome.tabs.Tab,
    );
    await flushMicrotasks();

    expect(order).toEqual(['sidePanel.open', 'getChatEnabled', 'writePendingChatText']);
    expect(harness.sidePanel.open).toHaveBeenCalledWith({ tabId: 99 });
    expect(harness.deps.writePendingChatText).toHaveBeenCalledWith('hello world');
    expect(harness.deps.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'OPEN_CHAT_WITH_TEXT',
      text: 'hello world',
    });

    vi.clearAllMocks();
    await harness.onContextMenuClick(
      { menuItemId: 'scenario-translate', selectionText: 'bonjour', editable: false, pageUrl: '' },
      { id: 99 } as chrome.tabs.Tab,
    );
    await flushMicrotasks();

    expect(harness.deps.writePendingChatText).toHaveBeenCalledWith('Translate: bonjour');
    expect(harness.deps.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'OPEN_CHAT_WITH_TEXT',
      text: 'Translate: bonjour',
    });

    vi.clearAllMocks();
    await harness.onContextMenuClick(
      { menuItemId: 'send-to-chat', selectionText: '   ', editable: false, pageUrl: '' },
      { id: 99 } as chrome.tabs.Tab,
    );
    await flushMicrotasks();
    expect(harness.deps.writePendingChatText).not.toHaveBeenCalled();
  });

  it('clears context menus when chat is disabled and refreshes menus/state on locale changes', async () => {
    const harness = createLifecycleHarness({
      getChatEnabled: vi.fn(async () => false),
    });

    await harness.controller.createContextMenus();
    expect(harness.deps.contextMenus.removeAll).toHaveBeenCalledTimes(1);
    expect(harness.deps.contextMenus.create).not.toHaveBeenCalled();

    harness.controller.start();
    await flushMicrotasks();
    vi.clearAllMocks();

    harness.onLocalePreferenceChanged();
    await flushMicrotasks();
    expect(harness.deps.refreshBackgroundLocale).toHaveBeenCalledTimes(1);
    expect(harness.deps.contextMenus.removeAll).toHaveBeenCalledTimes(1);
    expect(harness.deps.broadcastStateUpdate).toHaveBeenCalledTimes(1);
    expect(harness.deps.broadcastToolDescriptorsUpdate).toHaveBeenCalledTimes(1);
  });

  it('configures Chrome sidePanel.setPanelBehavior and Firefox action.onClicked sidebarAction.open paths', async () => {
    const chromeHarness = createLifecycleHarness({ isFirefox: false });
    chromeHarness.controller.start();
    await flushMicrotasks();

    expect(chromeHarness.sidePanel.setPanelBehavior).toHaveBeenCalledWith({
      openPanelOnActionClick: true,
    });
    expect(chromeHarness.action.onClicked?.addListener).not.toHaveBeenCalled();
    expect(chromeHarness.sidebarAction.open).not.toHaveBeenCalled();

    const firefoxHarness = createLifecycleHarness({ isFirefox: true });
    firefoxHarness.controller.start();
    await flushMicrotasks();

    expect(firefoxHarness.sidePanel.setPanelBehavior).not.toHaveBeenCalled();
    expect(firefoxHarness.action.onClicked?.addListener).toHaveBeenCalledTimes(1);
    expect(firefoxHarness.onActionClicked).toBeDefined();

    firefoxHarness.onActionClicked?.();
    await flushMicrotasks();
    expect(firefoxHarness.sidebarAction.open).toHaveBeenCalledTimes(1);
  });
});
