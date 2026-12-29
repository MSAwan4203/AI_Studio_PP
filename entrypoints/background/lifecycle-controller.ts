import {
  AUTOMATION_WAKE_ALARM_NAME,
  AUTOMATION_WAKE_INTERVAL_MINUTES,
} from '../../core/automation/scheduler';
import { DEEPSEEK_API_KEY_STORAGE_KEY } from '../../core/chat/api-key';
import type { LocaleMessageKey, MessageParams } from '../../core/i18n/background';
import { LOCAL_BACKEND_CONFIG_STORAGE_KEY } from '../../core/local-backend/config';
import { createBackgroundErrorResponse } from '../../core/messaging/background-error';
import { deliverRuntimeMessageBestEffort } from '../../core/messaging/broadcast';
import {
  authorizeRuntimeMessage,
  createRuntimeBoundaryErrorResponse,
  createRuntimeMessageContext,
  decodeRuntimeMessageEnvelope,
  RuntimeBoundaryError,
  type RuntimeMessageContext,
  type RuntimeMessageEnvelope,
  type RuntimeMessageSenderLike,
} from '../../core/messaging/runtime-boundary';
import { requiresCurrentToolAuthorizationSubject } from '../../core/messaging/tool-runtime-contracts';
import { applyScenarioTemplate } from '../../core/scenario/store';
import { AUTO_SYNC_ALARM_NAME } from '../../core/sync/auto-sync';
import {
  refreshRuntimeMessageContextFromBrowserTab,
  type RuntimeBrowserTabReader,
} from './runtime-message-context';

export interface SidePanelApi {
  setPanelBehavior?: (options: { openPanelOnActionClick: boolean }) => Promise<void>;
  open?: (options: { tabId: number }) => Promise<void>;
}

export interface SidebarActionApi {
  open: () => Promise<void>;
}

export interface BackgroundActionApi {
  onClicked?: {
    addListener: (listener: () => void) => void;
  };
  setBadgeText?: (details: { text: string }) => Promise<void> | void;
  setBadgeBackgroundColor?: (details: { color: string }) => Promise<void> | void;
}

export interface BackgroundRuntimePort {
  readonly id: string;
  getURL(path: string): string;
  onMessage: {
    addListener(
      listener: (
        message: unknown,
        sender: RuntimeMessageSenderLike,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void,
    ): void;
  };
  onInstalled: {
    addListener(listener: (details: { reason: string; previousVersion?: string }) => void): void;
  };
  sendMessage(message: unknown): Promise<unknown>;
}

export interface BackgroundStoragePort {
  onChanged: {
    addListener(listener: (changes: Record<string, unknown>) => void): void;
  };
}

export interface BackgroundAlarmsPort {
  create(name: string, alarmInfo: { periodInMinutes: number }): Promise<void> | void;
  onAlarm: {
    addListener(listener: (alarm: { name: string }) => void): void;
  };
}

export interface BackgroundContextMenusPort {
  removeAll(): Promise<void> | void;
  create(createProperties: chrome.contextMenus.CreateProperties): void | string | number;
  onClicked: {
    addListener(
      listener: (
        info: chrome.contextMenus.OnClickData,
        tab?: chrome.tabs.Tab,
      ) => void | Promise<void>,
    ): void;
  };
}

export interface BackgroundScenarioMenuEntry {
  id: string;
  label: string;
  template: string;
  enabled: boolean;
}

export interface BackgroundLifecycleDependencies {
  isFirefox: boolean;
  deepSeekOrigin: string;
  aistudioOrigin?: string;
  runtime: BackgroundRuntimePort;
  storage: BackgroundStoragePort;
  alarms: BackgroundAlarmsPort;
  tabs: RuntimeBrowserTabReader;
  contextMenus: BackgroundContextMenusPort;
  getSidePanelApi(): SidePanelApi | undefined;
  getActionApi(): BackgroundActionApi | undefined;
  getSidebarActionApi(): SidebarActionApi | undefined;
  syncLocalRecoveryBarrier: {
    ensureReady(): Promise<void>;
  };
  acknowledgeReportedSyncRecoveryFailure(error: unknown): void;
  reportBackgroundStartupError(code: string, error: unknown): void;
  backgroundT(key: LocaleMessageKey, params?: MessageParams): string;
  refreshBackgroundLocale(): Promise<void>;
  watchLocalePreference(listener: () => void): void;
  broadcastStateUpdate(): Promise<void>;
  broadcastToolDescriptorsUpdate(): Promise<void>;
  broadcastChatAuthStatus(): Promise<void>;
  archiveStaleMemories(): Promise<unknown>;
  ensureBuiltInMcpPresets(): Promise<void>;
  reconcileInterruptedOnWake(): Promise<unknown>;
  scanDueAutomationsFromWake(): Promise<unknown>;
  flushAutoSync(reason: 'periodic_alarm'): Promise<void>;
  getAutoSyncIntervalMinutes(): Promise<number>;
  markWhatsNewPending(previousVersion: string | null): Promise<void>;
  hasPendingWhatsNew(): Promise<boolean>;
  getChatEnabled(): Promise<boolean>;
  getAllScenarios(): Promise<readonly BackgroundScenarioMenuEntry[]>;
  writePendingChatText(text: string): Promise<void>;
  handleMessage(message: RuntimeMessageEnvelope, context: RuntimeMessageContext): Promise<unknown>;
}

export interface BackgroundLifecycleController {
  start(): void;
  createContextMenus(): Promise<void>;
  refreshWhatsNewBadge(): Promise<void>;
}

export function createBackgroundLifecycleController(
  dependencies: BackgroundLifecycleDependencies,
): BackgroundLifecycleController {
  const {
    syncLocalRecoveryBarrier,
    acknowledgeReportedSyncRecoveryFailure,
    reportBackgroundStartupError,
    backgroundT,
    handleMessage,
  } = dependencies;

  async function ensureAutomationWakeAlarm(): Promise<void> {
    await dependencies.alarms.create(AUTOMATION_WAKE_ALARM_NAME, {
      periodInMinutes: AUTOMATION_WAKE_INTERVAL_MINUTES,
    });
  }

  async function ensureAutoSyncAlarm(): Promise<void> {
    const intervalMinutes = await dependencies.getAutoSyncIntervalMinutes();
    await dependencies.alarms.create(AUTO_SYNC_ALARM_NAME, {
      periodInMinutes: intervalMinutes,
    });
  }

  function registerAutomationAlarmListener(): void {
    dependencies.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === AUTO_SYNC_ALARM_NAME) {
        syncLocalRecoveryBarrier
          .ensureReady()
          .then(() => dependencies.flushAutoSync('periodic_alarm'))
          .catch(acknowledgeReportedSyncRecoveryFailure);
        return;
      }
      if (alarm.name !== AUTOMATION_WAKE_ALARM_NAME) return;
      syncLocalRecoveryBarrier
        .ensureReady()
        .then(() =>
          dependencies
            .scanDueAutomationsFromWake()
            .catch((error) => reportBackgroundStartupError('automation_alarm_scan_failed', error)),
        )
        .catch(acknowledgeReportedSyncRecoveryFailure);
    });
  }

  function enableSidePanelActionClick(): void {
    if (dependencies.isFirefox) {
      registerFirefoxActionClickOpen();
      return;
    }

    const sidePanel = dependencies.getSidePanelApi();
    sidePanel
      ?.setPanelBehavior?.({ openPanelOnActionClick: true })
      .catch((error) => reportBackgroundStartupError('sidepanel_behavior_failed', error));
  }

  /**
   * Firefox entry point for the sidebar: there is no chrome.sidePanel, so the
   * manifest declares an `action` (wxt.config.ts) and clicking it opens the
   * sidebar. The click is the user gesture `sidebarAction.open()` requires;
   * calling it directly from the onClicked listener keeps the gesture valid.
   * The action badge path (refreshWhatsNewBadge) already runs on every
   * browser through the shared chrome.action API.
   */
  function registerFirefoxActionClickOpen(): void {
    const action = dependencies.getActionApi();
    const sidebarAction = dependencies.getSidebarActionApi();
    if (!action?.onClicked?.addListener || !sidebarAction?.open) return;
    action.onClicked.addListener(() => {
      sidebarAction
        .open()
        .catch((error) => reportBackgroundStartupError('firefox_sidebar_open_failed', error));
    });
  }

  function registerWhatsNewInstallListener(): void {
    dependencies.runtime.onInstalled.addListener((details) => {
      if (details.reason !== 'update') return;

      dependencies
        .markWhatsNewPending(details.previousVersion ?? null)
        .then(() => refreshWhatsNewBadge())
        .catch((error) => reportBackgroundStartupError('whats_new_update_failed', error));
    });
  }

  async function refreshWhatsNewBadge(): Promise<void> {
    const action = dependencies.getActionApi();
    if (!action?.setBadgeText) return;

    const showBadge = await dependencies.hasPendingWhatsNew();
    await action.setBadgeText({ text: showBadge ? 'NEW' : '' });
    if (showBadge && action.setBadgeBackgroundColor) {
      await action.setBadgeBackgroundColor({ color: '#4D6BFE' });
    }
  }

  async function createContextMenus(): Promise<void> {
    const chatEnabled = await dependencies.getChatEnabled();
    if (!chatEnabled) {
      await dependencies.contextMenus.removeAll();
      return;
    }
    const menuScope = {};
    const scenarios = await dependencies.getAllScenarios();
    const enabledScenarios = scenarios.filter((s) => s.enabled);

    await dependencies.contextMenus.removeAll();

    dependencies.contextMenus.create({
      id: 'send-to-chat',
      title: backgroundT('background.contextMenus.sendToChat'),
      contexts: ['selection'],
      ...menuScope,
    });

    if (enabledScenarios.length > 0) {
      dependencies.contextMenus.create({
        id: 'separator-1',
        type: 'separator',
        contexts: ['selection'],
        ...menuScope,
      });

      for (const scenario of enabledScenarios) {
        dependencies.contextMenus.create({
          id: `scenario-${scenario.id}`,
          title: scenario.label,
          contexts: ['selection'],
          ...menuScope,
        });
      }
    }
  }

  async function openSidePanelAndSendText(text: string): Promise<void> {
    await dependencies.writePendingChatText(text);
    deliverRuntimeMessageBestEffort(
      dependencies.runtime.sendMessage({ type: 'OPEN_CHAT_WITH_TEXT', text }),
      'pending_chat_text_notification_failed',
      reportBackgroundStartupError,
    );
  }

  function registerContextMenuClickListener(): void {
    dependencies.contextMenus.onClicked.addListener(
      async (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => {
        if (!info.selectionText) return;
        const selectedText = info.selectionText.trim();
        if (!selectedText) return;

        // Open the sidepanel before async boundaries so the user gesture remains valid.
        const tabId = tab?.id;
        const sidePanel = dependencies.getSidePanelApi();
        if (tabId && sidePanel?.open) {
          sidePanel
            .open({ tabId })
            .catch((error) =>
              reportBackgroundStartupError('context_menu_sidepanel_open_failed', error),
            );
        }

        const chatEnabled = await dependencies.getChatEnabled();
        if (!chatEnabled) return;

        if (info.menuItemId === 'send-to-chat') {
          openSidePanelAndSendText(selectedText).catch((error) =>
            reportBackgroundStartupError('pending_chat_text_write_failed', error),
          );
          return;
        }

        if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith('scenario-')) {
          const scenarioId = info.menuItemId.slice('scenario-'.length);
          dependencies
            .getAllScenarios()
            .then((scenarios) => {
              const scenario = scenarios.find((s) => s.id === scenarioId);
              if (!scenario) return;
              const processed = applyScenarioTemplate(scenario.template, selectedText);
              return openSidePanelAndSendText(processed);
            })
            .catch((error) => reportBackgroundStartupError('scenario_context_menu_failed', error));
          return;
        }
      },
    );
  }

  function start(): void {
    void syncLocalRecoveryBarrier.ensureReady().catch(acknowledgeReportedSyncRecoveryFailure);
    enableSidePanelActionClick();
    registerContextMenuClickListener();
    registerWhatsNewInstallListener();
    registerAutomationAlarmListener();
    dependencies
      .refreshBackgroundLocale()
      .then(() => createContextMenus())
      .catch((error) => reportBackgroundStartupError('locale_init_failed', error));
    dependencies.watchLocalePreference(() => {
      dependencies
        .refreshBackgroundLocale()
        .then(async () => {
          await createContextMenus();
          await dependencies.broadcastStateUpdate();
          await dependencies.broadcastToolDescriptorsUpdate();
        })
        .catch((error) => reportBackgroundStartupError('locale_refresh_failed', error));
    });

    // biome-ignore format: contract test matches single-line startup recovery chain
    syncLocalRecoveryBarrier.ensureReady()
      .then(() => dependencies.archiveStaleMemories()
        .catch((error) => reportBackgroundStartupError('archive_stale_memories_failed', error)))
      .catch(acknowledgeReportedSyncRecoveryFailure);
    dependencies
      .ensureBuiltInMcpPresets()
      .catch((error) => reportBackgroundStartupError('builtin_mcp_presets_failed', error));
    refreshWhatsNewBadge().catch((error) =>
      reportBackgroundStartupError('whats_new_badge_failed', error),
    );
    ensureAutomationWakeAlarm().catch((error) =>
      reportBackgroundStartupError('automation_alarm_create_failed', error),
    );
    ensureAutoSyncAlarm().catch((error) =>
      reportBackgroundStartupError('auto_sync_alarm_create_failed', error),
    );
    dependencies
      .reconcileInterruptedOnWake()
      .catch((error) => reportBackgroundStartupError('chat_loop_reconcile_failed', error));
    // biome-ignore format: contract test matches single-line startup recovery chain
    syncLocalRecoveryBarrier.ensureReady()
      .then(() => dependencies.scanDueAutomationsFromWake()
        .catch((error) => reportBackgroundStartupError('automation_startup_scan_failed', error)))
      .catch(acknowledgeReportedSyncRecoveryFailure);

    dependencies.runtime.onMessage.addListener((message, sender, sendResponse) => {
      let envelope: RuntimeMessageEnvelope | undefined;
      let context: RuntimeMessageContext;
      try {
        envelope = decodeRuntimeMessageEnvelope(message);
        context = createRuntimeMessageContext(sender, {
          runtimeId: dependencies.runtime.id,
          extensionOrigin: dependencies.runtime.getURL('/'),
          deepSeekOrigin: dependencies.deepSeekOrigin,
          aistudioOrigin: dependencies.aistudioOrigin,
        });
        authorizeRuntimeMessage(envelope, context);
      } catch (error) {
        sendResponse(createRuntimeBoundaryErrorResponse(error, envelope));
        return false;
      }

      const contextForDispatch = requiresCurrentToolAuthorizationSubject(envelope.type)
        ? refreshRuntimeMessageContextFromBrowserTab(context, {
            tabs: dependencies.tabs,
            deepSeekOrigin: dependencies.deepSeekOrigin,
          })
        : Promise.resolve(context);

      contextForDispatch
        .then((currentContext) =>
          syncLocalRecoveryBarrier
            .ensureReady()
            .then(() => handleMessage(envelope, currentContext)),
        )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            error instanceof RuntimeBoundaryError
              ? createRuntimeBoundaryErrorResponse(error, envelope)
              : createBackgroundErrorResponse(
                  envelope,
                  error,
                  backgroundT('content.toolBlock.summaries.backgroundFailed'),
                ),
          ),
        );
      return true;
    });

    dependencies.storage.onChanged.addListener((changes) => {
      if (
        'deepseek_pp_chat_enabled' in changes ||
        DEEPSEEK_API_KEY_STORAGE_KEY in changes ||
        LOCAL_BACKEND_CONFIG_STORAGE_KEY in changes
      ) {
        createContextMenus().catch((error) =>
          reportBackgroundStartupError('context_menu_refresh_failed', error),
        );
        dependencies
          .broadcastChatAuthStatus()
          .catch((error) => reportBackgroundStartupError('chat_auth_broadcast_failed', error));
      }
    });
  }

  return Object.freeze({
    start,
    createContextMenus,
    refreshWhatsNewBadge,
  });
}
