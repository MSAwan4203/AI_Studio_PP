import {
  getAllMemories,
  getMemoryById,
  importMemoriesAtomically,
  saveMemory,
  updateMemory,
  deleteMemory,
  touchMemories,
  archiveStaleMemories,
} from '../core/memory/store';
import { filterMemoriesByProjectScope } from '../core/memory/scope';
import {
  getAllSkillSources,
  getAllSkills,
  getSkillLibrary,
  saveSkill,
  setSkillEnabled,
  setSkillsEnabled,
  stageDeleteSkillAlreadyLocked,
  stageDeleteSkillSourceAlreadyLocked,
} from '../core/skill/registry';
import {
  checkGitHubSkillSourceUpdates,
  importGitHubSkillSource,
  previewGitHubSkillSource,
  updateGitHubSkillSource,
} from '../core/skill/github-importer';
import {
  importLocalSkillSource,
  pickLocalSkillFolder,
  previewLocalSkillSource,
  relocateLocalSkillSource,
  updateLocalSkillSource,
} from '../core/skill/local-importer';
import {
  getAllPresets,
  savePreset,
  getActivePreset,
  setActivePresetId,
  stageDeletePresetAlreadyLocked,
} from '../core/preset/store';
import { getModelType, setModelType } from '../core/model/store';
import { getDeepSeekTheme, saveDeepSeekTheme } from '../core/theme/store';
import {
  getBackgroundConfig,
  saveBackgroundConfig,
  clearBackgroundConfig,
} from '../core/background/store';
import { getPetConfig, savePetConfig, clearPetConfig } from '../core/pet/store';
import {
  getMcpRequestTimeoutMs,
  saveMcpRequestTimeoutMs,
  clearMcpRequestTimeoutMs,
} from '../core/mcp/config';
import { clearUsageRecords, getUsageSummary, recordUsageTurn } from '../core/usage/store';
import { getExtensionVersion } from '../core/version';
import {
  createBrowserSyncConfigStoragePort,
  createSyncCommandTarget,
  createSyncConfigStore,
} from '../core/sync/config';
import {
  AUTO_SYNC_ALARM_NAME,
  AutoSyncScheduler,
  getAutoSyncSettings,
  shouldRunAutoSync,
  updateAutoSyncSettings,
} from '../core/sync/auto-sync';
import {
  createSyncOperationCoordinator,
  type SyncDownloadResult,
} from '../core/sync/operation-coordinator';
import {
  recoverPendingSyncLocalApply,
  runLocalStateMutationWithRecovery,
  stageAndApplySyncSnapshotLocally,
} from '../core/sync/local-apply-runtime';
import { createSyncRecoveryBarrier } from '../core/sync/recovery-barrier';
import { clearToolCallHistory, getToolCallHistory } from '../core/tool/history';
import {
  appendExternalizedToolPayloadChunk,
  clearExternalizedToolPayloadNamespace,
} from '../core/tool/externalized-payload';
import {
  createInvalidToolCallResult,
  createRuntimeToolRuntime,
  type RuntimeToolCallOptions,
} from '../core/tool/runtime';
import { createProductionToolProviderRegistry } from './background/tool-provider-composition';
import { createMcpCapabilityInvocationResolver } from '../core/mcp/capability-runtime';
import {
  getMcpCapabilitySettings,
  setMcpCapabilityServerExposure,
  updateMcpCapabilitySettings,
} from '../core/mcp/capability-settings';
import { projectMcpCapabilityDescriptors } from '../core/mcp/capability-projection';
import {
  authorizeExternalToolPayloadChunk,
  closeToolAuthorization,
  createToolAuthorization,
  createToolAuthorizationResult,
} from '../core/tool/authorization';
import { ExternalPayloadAuthorizationCache } from '../core/tool/external-payload-authorization-cache';
import {
  browserControlService,
  getBrowserControlSettings,
  getBrowserControlState,
  saveBrowserControlSettings,
  setBrowserControlEnabled,
} from '../core/browser-control';
import { filterSidepanelChatToolDescriptors } from '../core/tool/sidepanel';
import { filterRetiredModelFacingTools } from '../core/tool/model-facing';
import {
  addConversationToProject,
  bindPendingProjectConversation,
  createProjectContext,
  stageDeleteProjectContextAndMemoriesAlreadyLocked,
  formatProjectPromptContext,
  getProjectContextState,
  getProjectForConversation,
  getProjectPromptContextForConversation,
  refreshProjectConversation,
  removeConversationFromProject,
  setPendingProjectContext,
  updateProjectContext,
} from '../core/project';
import { getArtifact } from '../core/artifact';
import { deleteSavedItem, getAllSavedItems, saveSavedItem } from '../core/saved-items';
import {
  getPromptInjectionSettings,
  savePromptInjectionSettings,
  shouldInjectPresetForTurn,
} from '../core/prompt/settings';
import {
  getSkillAutoActivationSettings,
  saveSkillAutoActivationSettings,
} from '../core/skill/auto-activation-settings';
import {
  detectVoiceCapabilities,
  getVoiceSettings,
  saveVoiceSettings,
} from '../core/voice/settings';
import {
  normalizeSandboxExecutionResult,
  parseSandboxEnvelope,
  readSandboxRequestId,
  SANDBOX_MESSAGE_TYPES,
  SANDBOX_OFFSCREEN_PORT,
  type SandboxExecutionResult,
  type SandboxRunRequest,
} from '../core/sandbox';
import { getCurrentPlatformEnvironment } from '../core/platform';
import { readOptionalChromeApi } from '../core/platform/chrome-api';
import { dismissWhatsNew, hasPendingWhatsNew, markWhatsNewPending } from '../core/whats-new';
import {
  createMcpServer,
  deleteMcpServer,
  getAllMcpServers,
  getMcpToolCache,
  getMcpServerById,
  updateMcpServer,
} from '../core/mcp/store';
import { refreshMcpServerDiscovery } from '../core/mcp/discovery';
import { getMcpOriginPattern, hasMcpServerOriginPermission } from '../core/mcp/transports';
import {
  buildShellAllowlistUpgrade,
  createShellMcpPresetInput,
  isShellMcpServer,
} from '../core/shell';
import { createMultimodalMcpPresetInput, isMultimodalMcpServer } from '../core/multimodal';
import {
  clearMultimodalSettings,
  getMultimodalSettingsStatus,
  saveMultimodalSettings,
} from '../core/multimodal/settings';
import { getWebToolSettings, setWebToolEnabled } from '../core/tool/web-settings';
import {
  addCustomScenario,
  applyScenarioTemplate,
  deleteScenario,
  getAllScenarios,
  saveScenario,
} from '../core/scenario/store';
import { getChatEnabled } from '../core/chat/store';
import { pendingChatTextStore } from '../core/chat/pending-text';
import {
  markChatLoopFinished,
  markChatLoopStarted,
  reconcileInterruptedChatLoop,
} from '../core/chat/active-loop';
import {
  clearDeepSeekApiKey,
  DEEPSEEK_API_KEY_STORAGE_KEY,
  getDeepSeekApiKey,
  hasDeepSeekApiKey,
  saveDeepSeekApiKey,
} from '../core/chat/api-key';
import {
  getOfficialApiChatConfig,
  saveOfficialApiChatConfig,
} from '../core/chat/official-api-config';
import {
  createAutomation,
  deleteAutomation,
  getAllAutomations,
  getAutomationById,
  getAutomationRuns,
  setAutomationStatus,
  updateAutomation,
} from '../core/automation/store';
import { runDeepSeekAutomation } from '../core/automation/runner';
import { createAutomationRunnerFailure } from '../core/automation/messages';
import {
  AUTOMATION_WAKE_ALARM_NAME,
  AUTOMATION_WAKE_INTERVAL_MINUTES,
  cancelActiveAutomationRun,
  refreshAutomationNextRunAt,
  runAutomation,
  scanDueAutomations,
} from '../core/automation/scheduler';
import {
  createChatSession,
  createDeepSeekAutomationClient,
  createPowHeadersForPath,
  createPowHeaders,
  DEEPSEEK_FILE_UPLOAD_PATH,
  submitPromptStreaming,
  loadClientHeadersFromStorage,
  uploadDeepSeekFile,
} from '../core/deepseek/active-client';
import { submitOfficialDeepSeekStreaming } from '../core/deepseek/official-api';
import { createDeepSeekConversationExportTransport } from '../core/deepseek/conversation-export';
import {
  buildConversationExportArtifactsCancellable,
  runConversationExport,
} from '../core/export/service';
import { buildPromptAugmentation } from '../core/prompt';
import {
  broadcastRuntimeUpdate,
  deliverRuntimeMessageBestEffort,
} from '../core/messaging/broadcast';
import { createBackgroundErrorResponse } from '../core/messaging/background-error';
import {
  authorizeRuntimeMessage,
  createRuntimeBoundaryErrorResponse,
  createRuntimeMessageContext,
  decodeRuntimeMessageEnvelope,
  RuntimeBoundaryError,
  type RuntimeMessageContext,
  type RuntimeMessageEnvelope,
} from '../core/messaging/runtime-boundary';
import { requiresCurrentToolAuthorizationSubject } from '../core/messaging/tool-runtime-contracts';
import { createRuntimeCommandRegistry } from '../core/messaging/runtime-command-registry';
import { createBootstrapRuntimeHandlers } from './background/bootstrap-handlers';
import { createDiagnosticsRuntimeHandlers } from './background/diagnostics-handlers';
import { createTrackedLocalStateMutationRunner } from './background/local-state-mutation-runner';
import { createPersistenceMutationBindings } from './background/persistence-mutation-bindings';
import { createPersistenceRuntimeHandlers } from './background/persistence-handlers';
import { createToolRuntimeHandlers } from './background/tool-runtime-handlers';
import { createTrustedToolExecutionContext } from './background/tool-execution-handlers';
import {
  createChatRuntimeService,
  type ChatPromptBuildRequest,
  type ChatStreamChunk,
} from './background/chat-runtime-service';
import { createDeepSeekRuntimeHandlers } from './background/deepseek-runtime-handlers';
import { createBackgroundRuntimeHandlers } from './background/background-runtime-handlers';
import { createLocalBackendRuntimeHandlers } from './background/local-backend-handlers';
import { createPrivacyRuntimeHandlers } from './background/privacy-runtime-handlers';
import { refreshRuntimeMessageContextFromBrowserTab } from './background/runtime-message-context';
import { refreshDeepSeekAuthFromTabs } from './background/deepseek-auth-refresh';
import { createSyncRuntimeService } from './background/sync-runtime-service';
import {
  AI_STUDIO_HOME_URL,
  AI_STUDIO_TAB_URL_PATTERN,
  isAiStudioUrl,
} from '../core/aistudio/dom-adapter';
import {
  checkLocalBackendHealth,
  fetchLocalBackendStatus,
  streamLocalBackendChat,
} from '../core/local-backend/client';
import {
  getLocalBackendConfig,
  LOCAL_BACKEND_CONFIG_STORAGE_KEY,
} from '../core/local-backend/config';
import { executeLocalErasure } from '../core/privacy/erasure-service';
import type { LocalErasureReport, LocalErasureRequest } from '../core/privacy/types';
import {
  createTranslator,
  DEFAULT_LOCALE,
  type LocaleMessageKey,
  type MessageParams,
  type SupportedLocale,
} from '../core/i18n/background';
import { getResolvedLocaleState, watchLocalePreference } from '../core/i18n/store';
import type {
  BackgroundConfig,
  CurrentDeepSeekConversation,
  DeepSeekTheme,
  PetConfig,
  ToolCall,
  ToolDescriptor,
  ToolExecutionTrigger,
  ToolResult,
} from '../core/types';
import type { McpServerConfig } from '../core/mcp/types';
import type { AutomationRunnerRequest, AutomationRunnerResult } from '../core/automation/types';
import type { AutomationExecutionContext } from '../core/automation/execution';
import type { ConversationExportProgress } from '../core/export/types';

const DEEPSEEK_HOME_URL = AI_STUDIO_HOME_URL;
const DEEPSEEK_TAB_URL_PATTERN = AI_STUDIO_TAB_URL_PATTERN;
const REFRESH_AUTH_MESSAGE = { type: 'REFRESH_DEEPSEEK_AUTH' } as const;
const AUTOMATION_AUTH_TOKEN_MISSING_MESSAGE =
  'Local backend is offline or not paired. Start the local backend server and pair it in Settings.';
const deepSeekAutomationClient = createDeepSeekAutomationClient();
const externalPayloadAuthorizationCache = new ExternalPayloadAuthorizationCache();
const {
  executeToolCall: executeRuntimeToolCall,
  getAuthorizationDescriptors: getRuntimeAuthorizationDescriptors,
  getToolDescriptors: getRuntimeToolDescriptors,
  refreshToolDescriptors: refreshRuntimeToolDescriptors,
} = createRuntimeToolRuntime(createProductionToolProviderRegistry(), {
  capabilityInvocationResolver: createMcpCapabilityInvocationResolver(),
});
let currentBackgroundLocale: SupportedLocale = DEFAULT_LOCALE;
let currentBackgroundTranslator = createTranslator(DEFAULT_LOCALE);
let sandboxOffscreenCreation: Promise<void> | null = null;
const chatRuntimeService = createChatRuntimeService({
  getChatEnabled,
  getDeepSeekApiKey,
  getOfficialApiChatConfig,
  loadClientHeaders: loadOrRefreshClientHeaders,
  getModelType,
  buildPrompt: buildSidepanelPrompt,
  executeToolCall: (call, options) =>
    executeBackgroundRuntimeToolCall(call, 'sidepanel_chat', options),
  createChatSession: (headers, signal) => createChatSession(headers, signal),
  createPowHeaders: (headers, signal) => createPowHeaders(headers, undefined, signal),
  createUploadPowHeaders: (headers, signal) =>
    createPowHeadersForPath(headers, DEEPSEEK_FILE_UPLOAD_PATH, undefined, signal),
  submitWebPrompt: submitPromptStreaming,
  submitOfficialPrompt: submitOfficialDeepSeekStreaming,
  uploadFile: uploadDeepSeekFile,
  localBackend: {
    getConfig: getLocalBackendConfig,
    buildSystemInstruction: buildLocalBackendSystemInstruction,
    streamChat: streamLocalBackendChat,
  },
  markChatLoopStarted,
  markChatLoopFinished,
  reconcileInterruptedChatLoop,
  broadcastChunk: broadcastChatChunk,
  continueWithToolResults: (toolResults) =>
    backgroundT('background.chat.continueWithToolResults', { toolResults }),
  maxToolStepsMessage: () => backgroundT('background.chat.maxToolSteps'),
  missingAuthMessage: () => backgroundT('background.auth.missingDeepSeek'),
  interruptedMessage: () => backgroundT('background.chat.interrupted'),
  reportError: reportBackgroundStartupError,
});
const syncLocalRecoveryBarrier = createSyncRecoveryBarrier({
  recover: recoverPendingSyncLocalApply,
  async notifyRecovered() {
    await Promise.all([
      broadcastStateUpdate(),
      broadcastProjectContextUpdate(),
      broadcastSavedItemsUpdate(),
    ]);
  },
  onRecoveryFailure(error) {
    reportBackgroundStartupError('sync_local_recovery_failed', error);
  },
  onNotificationFailure(error) {
    reportBackgroundStartupError('sync_local_recovery_broadcast_failed', error);
  },
});
const beginLocalStateMutation = createTrackedLocalStateMutationRunner({
  runWithRecovery: runLocalStateMutationWithRecovery,
  trackApply: (operation) => syncLocalRecoveryBarrier.trackApply(operation),
});
const persistenceMutations = createPersistenceMutationBindings({
  runLocalStateMutation: beginLocalStateMutation,
  stageDeleteSkillAlreadyLocked,
  stageDeleteSkillSourceAlreadyLocked,
  stageDeletePresetAlreadyLocked,
  stageDeleteProjectContextAndMemoriesAlreadyLocked,
  importGitHubSkillSource,
  importLocalSkillSource,
  updateLocalSkillSource,
  relocateLocalSkillSource,
  updateGitHubSkillSource,
  executeLocalSkillImporterToolCall,
});
const syncConfigStore = createSyncConfigStore(createBrowserSyncConfigStoragePort(), {
  conflictMessage: () => backgroundT('background.sync.configChanged'),
  commitIndeterminateMessage: () => backgroundT('background.sync.configCommitIndeterminate'),
});
const syncRuntimeService = createSyncRuntimeService({
  translate: (key, params) => backgroundT(key, params),
  beginLocalApply(stage) {
    return syncLocalRecoveryBarrier.trackApply(stageAndApplySyncSnapshotLocally(stage));
  },
});
const syncOperationCoordinator = createSyncOperationCoordinator(syncConfigStore, {
  test: syncRuntimeService.test,
  authorize: syncRuntimeService.authorize,
  upload: syncRuntimeService.upload,
  download: syncRuntimeService.download,
  authorizationNotRequiredMessage: () => backgroundT('background.sync.authorizationNotRequired'),
});
const autoSyncScheduler = new AutoSyncScheduler({
  runSync: async () => {
    await runBackgroundAutoSyncUpload();
  },
  onError: (error) => {
    reportBackgroundStartupError('auto_sync_upload_failed', error);
  },
});
const SANDBOX_OFFSCREEN_URL = 'sandbox-offscreen.html';
const runtimeCommandRegistry = createRuntimeCommandRegistry({
  typedHandlers: [
    ...createBootstrapRuntimeHandlers({
      getVersion: getExtensionVersion,
      dismissWhatsNew,
      refreshWhatsNewBadge,
    }),
    ...createDiagnosticsRuntimeHandlers({
      getVersion: getExtensionVersion,
    }),
    ...createPersistenceRuntimeHandlers({
      memory: {
        getAllMemories,
        getMemoryById,
        saveMemory,
        importMemoriesAtomically,
        updateMemory,
        deleteMemory,
        touchMemories,
        notifyCommittedStateUpdate,
      },
      skill: {
        getLocale: () => currentBackgroundLocale,
        getAllSkills: (locale) => getAllSkills({ locale }),
        getSkillLibrary,
        getAllSkillSources,
        saveSkill,
        deleteSkill: persistenceMutations.deleteSkill,
        setSkillEnabled,
        setSkillsEnabled,
        previewGitHubSkillSource,
        importGitHubSkillSource: persistenceMutations.importGitHubSkillSource,
        previewLocalSkillSource: (rootPath) =>
          previewLocalSkillSource(rootPath, { executeToolCall: executeLocalSkillImporterToolCall }),
        pickLocalSkillFolder: (defaultPath) =>
          pickLocalSkillFolder(defaultPath, { executeToolCall: executeLocalSkillImporterToolCall }),
        importLocalSkillSource: persistenceMutations.importLocalSkillSource,
        updateLocalSkillSource: persistenceMutations.updateLocalSkillSource,
        relocateLocalSkillSource: persistenceMutations.relocateLocalSkillSource,
        checkGitHubSkillSourceUpdates,
        updateGitHubSkillSource: persistenceMutations.updateGitHubSkillSource,
        deleteGitHubSkillSource: persistenceMutations.deleteGitHubSkillSource,
        broadcastStateUpdate,
      },
      library: {
        getAllPresets,
        savePreset,
        deletePreset: persistenceMutations.deletePreset,
        setActivePresetId,
        getActivePreset,
        getPromptInjectionSettings,
        savePromptInjectionSettings,
        getSkillAutoActivationSettings,
        saveSkillAutoActivationSettings,
        getAllSavedItems,
        saveSavedItem,
        deleteSavedItem,
        insertPromptIntoActiveDeepSeekTab,
        getVoiceSettings,
        saveVoiceSettings,
        detectVoiceCapabilities,
        broadcastStateUpdate,
        broadcastSavedItemsUpdate,
        broadcastVoiceSettingsUpdate,
      },
      project: {
        getProjectContextState,
        createProjectContext,
        updateProjectContext,
        deleteProjectContext: persistenceMutations.deleteProjectContext,
        addConversationToProject,
        removeConversationFromProject,
        setPendingProjectContext,
        getCurrentDeepSeekConversation,
        bindPendingProjectConversation,
        refreshProjectConversation,
        getProjectForConversation,
        getProjectPromptContextForConversation,
        formatProjectPromptContext,
        getArtifact,
        notifyCommittedProjectContextUpdate,
        notifyCommittedStateUpdate,
      },
      localPreference: {
        getDeepSeekTheme,
        saveDeepSeekTheme,
        broadcastThemeUpdate,
        getModelType,
        setModelType,
        broadcastStateUpdate,
        getBackgroundConfig,
        saveBackgroundConfig,
        clearBackgroundConfig,
        broadcastBackgroundUpdate,
        getPetConfig,
        savePetConfig,
        clearPetConfig,
        broadcastPetUpdate,
        getMcpRequestTimeoutMs,
        saveMcpRequestTimeoutMs,
        clearMcpRequestTimeoutMs,
        broadcastMcpRequestTimeoutUpdate,
      },
    }),
    ...createToolRuntimeHandlers({
      mcp: {
        getAllMcpServers,
        getMcpCapabilitySettings,
        updateMcpCapabilitySettings,
        setMcpCapabilityServerExposure,
        getMcpServerById,
        createMcpServer,
        updateMcpServer,
        deleteMcpServer,
        getMcpToolCache,
        refreshMcpServerDiscovery,
        getMcpOriginPattern,
        hasMcpServerOriginPermission,
        broadcastMcpServersUpdate,
        broadcastToolDescriptorsUpdate,
      },
      browser: {
        getWebToolSettings,
        setWebToolEnabled,
        getBrowserControlSettings,
        saveBrowserControlSettings,
        setBrowserControlEnabled,
        getBrowserControlState,
        setBrowserControlTarget: (tabId) => browserControlService.setTarget(tabId),
        detachBrowserControl: () => browserControlService.detach(),
        requestHostPermission: (origins) => chrome.permissions.request({ origins }),
        fetch: (input, init) => fetch(input, init),
        broadcastToolDescriptorsUpdate,
        broadcastBrowserControlUpdate,
      },
      execution: {
        getLocale: () => currentBackgroundLocale,
        getToolDescriptors: getRuntimeToolDescriptors,
        getPromptToolDescriptors: getPromptToolDescriptors,
        getAuthorizationDescriptors: getRuntimeAuthorizationDescriptors,
        refreshToolDescriptors: refreshRuntimeToolDescriptors,
        createToolAuthorization,
        // Review #2: validate whether a directory belongs to an imported local
        // skill (owned and trusted by background).
        validateLocalSkillDirectory: async (dir: string): Promise<boolean> => {
          if (!dir) return false;
          const sources = await getAllSkillSources();
          // Review #2: treat dir as trusted when it matches an imported local
          // skill source's root path, OR when it matches the actual install
          // directory (localDirectory) of any imported local skill. The latter
          // is required because activeLocalSkillDir is set to the skill's
          // localDirectory (e.g. rootPath/subSkill) rather than the source
          // rootPath when a multi-skill folder is imported.
          if (sources.some((source) => source.provider === 'local' && source.rootPath === dir)) {
            return true;
          }
          const skills = await getAllSkills({ includeDisabled: true });
          return skills.some(
            (skill) => skill.remote?.provider === 'local' && skill.remote?.localDirectory === dir,
          );
        },
        closeToolAuthorization,
        authorizeExternalToolPayloadChunk,
        createToolAuthorizationResult,
        createInvalidToolCallResult,
        externalPayloadAuthorizationCache,
        appendExternalizedToolPayloadChunk,
        clearExternalizedToolPayloadNamespace,
        executeToolCall: executeRuntimeToolCall,
        runSandbox: runBrowserSandboxToolResult,
        getToolCallHistory,
        clearToolCallHistory,
        getPlatformEnvironment: getCurrentPlatformEnvironment,
        createRequestId: () => crypto.randomUUID(),
        now: () => Date.now(),
        sandboxInvalidRequestSummary: () => backgroundT('tool.sandbox.invalidRequest'),
        broadcastToolDescriptorsUpdate,
        broadcastMcpServersUpdate,
        broadcastToolCallHistoryUpdate,
      },
    }),
    ...createDeepSeekRuntimeHandlers({
      auth: {
        hasDeepSeekApiKey,
        saveDeepSeekApiKey,
        clearDeepSeekApiKey,
        resetChatSession: () => chatRuntimeService.resetSession(),
        refreshContextMenus: createContextMenus,
        getChatAuthStatus,
        broadcastChatAuthStatus,
      },
      multimodal: {
        getSettingsStatus: getMultimodalSettingsStatus,
        saveSettings: saveMultimodalSettings,
        clearSettings: clearMultimodalSettings,
        getMcpServers: () => getAllMcpServers({ includeSecrets: false }),
        executeToolCall: (call, options) =>
          executeBackgroundRuntimeToolCall(call, 'manual_chat', options),
        broadcastToolCallHistoryUpdate,
      },
      chat: {
        service: chatRuntimeService,
        getOfficialApiChatConfig,
        saveOfficialApiChatConfig,
      },
      conversationExport: {
        baseUrl: new URL(DEEPSEEK_HOME_URL).origin,
        getExtensionVersion,
        createExportId: () => crypto.randomUUID(),
        loadClientHeaders: loadOrRefreshClientHeaders,
        createTransport: ({ baseUrl, clientHeaders }) =>
          createDeepSeekConversationExportTransport({
            baseUrl,
            clientHeaders,
            fetchImpl: fetch,
          }),
        runExport: runConversationExport,
        buildArtifacts: buildConversationExportArtifactsCancellable,
        broadcastProgress: broadcastConversationExportProgress,
        missingAuthMessage: () => backgroundT('background.auth.missingDeepSeek'),
        generatingMessage: () => backgroundT('background.export.generating'),
        cancelledMessage: () => backgroundT('background.export.cancelled'),
        emptyHistoryMessage: () => backgroundT('background.export.emptyHistory'),
      },
    }),
    ...createBackgroundRuntimeHandlers({
      usage: {
        recordUsageTurn,
        getUsageSummary,
        clearUsageRecords,
      },
      sync: {
        coordinator: syncOperationCoordinator,
        notifyDownloadedState: notifyDownloadedSyncState,
      },
      automation: {
        getAllAutomations,
        getAutomationRuns,
        createAutomation,
        updateAutomation,
        setAutomationStatus,
        deleteAutomation,
        refreshAutomationNextRunAt,
        cancelActiveAutomationRun,
        runAutomationNow,
        broadcastAutomationUpdate,
        broadcastAutomationRunsUpdate,
      },
      scenario: {
        getAllScenarios,
        saveScenario,
        addCustomScenario,
        deleteScenario,
        refreshScenarioMenus: createContextMenus,
      },
    }),
    ...createPrivacyRuntimeHandlers({
      eraseAllLocalData,
    }),
    ...createLocalBackendRuntimeHandlers({
      composeAiStudioContext,
      executeExtensionToolCall: (call) => executeBackgroundRuntimeToolCall(call, 'manual_chat'),
      refreshToolDescriptors: () => refreshRuntimeToolDescriptors(currentBackgroundLocale),
      broadcastStateUpdate: async (excludeTabId) => {
        await broadcastStateUpdate(excludeTabId);
        autoSyncScheduler.schedule('tool_state_change');
      },
      broadcastToolDescriptorsUpdate,
      broadcastLocalBackendStatusUpdate,
      broadcastChatAuthStatus,
      approvePendingChatTools: (payload, excludeTabId) =>
        chatRuntimeService.approvePendingTools(payload, excludeTabId),
      abortActiveChatTurn: () => chatRuntimeService.abortActiveTurn(),
    }),
  ],
});

function backgroundT(key: LocaleMessageKey, params?: MessageParams): string {
  return currentBackgroundTranslator.t(key, params);
}

async function refreshBackgroundLocale(): Promise<void> {
  const resolved = await getResolvedLocaleState();
  currentBackgroundLocale = resolved.locale;
  currentBackgroundTranslator = createTranslator(resolved.locale);
}
type SidePanelApi = {
  setPanelBehavior?: (options: { openPanelOnActionClick: boolean }) => Promise<void>;
};

type SidebarActionApi = {
  open: () => Promise<void>;
};

type FirefoxActionApi = {
  onClicked?: {
    addListener: (listener: () => void) => void;
  };
};

type ActionApi = {
  setBadgeText?: (details: { text: string }) => Promise<void> | void;
  setBadgeBackgroundColor?: (details: { color: string }) => Promise<void> | void;
};

export default defineBackground(() => {
  void syncLocalRecoveryBarrier.ensureReady().catch(acknowledgeReportedSyncRecoveryFailure);
  enableSidePanelActionClick();
  registerContextMenuClickListener();
  registerWhatsNewInstallListener();
  registerAutomationAlarmListener();
  refreshBackgroundLocale()
    .then(() => createContextMenus())
    .catch((error) => reportBackgroundStartupError('locale_init_failed', error));
  watchLocalePreference(() => {
    refreshBackgroundLocale()
      .then(async () => {
        await createContextMenus();
        await broadcastStateUpdate();
        await broadcastToolDescriptorsUpdate();
      })
      .catch((error) => reportBackgroundStartupError('locale_refresh_failed', error));
  });

  // biome-ignore format: contract test matches single-line startup recovery chain
  syncLocalRecoveryBarrier.ensureReady()
    .then(() => archiveStaleMemories()
      .catch((error) => reportBackgroundStartupError('archive_stale_memories_failed', error)))
    .catch(acknowledgeReportedSyncRecoveryFailure);
  ensureBuiltInMcpPresets().catch((error) =>
    reportBackgroundStartupError('builtin_mcp_presets_failed', error),
  );
  refreshWhatsNewBadge().catch((error) =>
    reportBackgroundStartupError('whats_new_badge_failed', error),
  );
  ensureAutomationWakeAlarm().catch((error) =>
    reportBackgroundStartupError('automation_alarm_create_failed', error),
  );
  ensureAutoSyncAlarm().catch((error) =>
    reportBackgroundStartupError('auto_sync_alarm_create_failed', error),
  );
  chatRuntimeService
    .reconcileInterruptedOnWake()
    .catch((error) => reportBackgroundStartupError('chat_loop_reconcile_failed', error));
  // biome-ignore format: contract test matches single-line startup recovery chain
  syncLocalRecoveryBarrier.ensureReady()
    .then(() => scanDueAutomationsFromWake()
      .catch((error) => reportBackgroundStartupError('automation_startup_scan_failed', error)))
    .catch(acknowledgeReportedSyncRecoveryFailure);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    let envelope: RuntimeMessageEnvelope | undefined;
    let context: RuntimeMessageContext;
    try {
      envelope = decodeRuntimeMessageEnvelope(message);
      context = createRuntimeMessageContext(sender, {
        runtimeId: chrome.runtime.id,
        extensionOrigin: chrome.runtime.getURL('/'),
        deepSeekOrigin: new URL(DEEPSEEK_HOME_URL).origin,
      });
      authorizeRuntimeMessage(envelope, context);
    } catch (error) {
      sendResponse(createRuntimeBoundaryErrorResponse(error, envelope));
      return false;
    }

    const contextForDispatch = requiresCurrentToolAuthorizationSubject(envelope.type)
      ? refreshRuntimeMessageContextFromBrowserTab(context, {
          tabs: chrome.tabs,
          deepSeekOrigin: new URL(DEEPSEEK_HOME_URL).origin,
        })
      : Promise.resolve(context);

    contextForDispatch
      .then((currentContext) =>
        syncLocalRecoveryBarrier.ensureReady().then(() => handleMessage(envelope, currentContext)),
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

  chrome.storage.onChanged.addListener((changes) => {
    if (
      'deepseek_pp_chat_enabled' in changes ||
      DEEPSEEK_API_KEY_STORAGE_KEY in changes ||
      LOCAL_BACKEND_CONFIG_STORAGE_KEY in changes
    ) {
      createContextMenus().catch((error) =>
        reportBackgroundStartupError('context_menu_refresh_failed', error),
      );
      broadcastChatAuthStatus().catch((error) =>
        reportBackgroundStartupError('chat_auth_broadcast_failed', error),
      );
    }
  });
});

function registerAutomationAlarmListener() {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === AUTO_SYNC_ALARM_NAME) {
      syncLocalRecoveryBarrier
        .ensureReady()
        .then(() => autoSyncScheduler.flush('periodic_alarm'))
        .catch(acknowledgeReportedSyncRecoveryFailure);
      return;
    }
    if (alarm.name !== AUTOMATION_WAKE_ALARM_NAME) return;
    syncLocalRecoveryBarrier
      .ensureReady()
      .then(() =>
        scanDueAutomationsFromWake().catch((error) =>
          reportBackgroundStartupError('automation_alarm_scan_failed', error),
        ),
      )
      .catch(acknowledgeReportedSyncRecoveryFailure);
  });
}

async function ensureAutomationWakeAlarm() {
  await chrome.alarms.create(AUTOMATION_WAKE_ALARM_NAME, {
    periodInMinutes: AUTOMATION_WAKE_INTERVAL_MINUTES,
  });
}

async function ensureAutoSyncAlarm() {
  const settings = await getAutoSyncSettings();
  await chrome.alarms.create(AUTO_SYNC_ALARM_NAME, {
    periodInMinutes: settings.intervalMinutes,
  });
}

async function runBackgroundAutoSyncUpload(): Promise<void> {
  const settings = await getAutoSyncSettings();
  const stored = await syncConfigStore.read();
  if (!stored || !shouldRunAutoSync(stored.config, settings)) {
    return;
  }
  try {
    const result = await syncOperationCoordinator.upload(
      createSyncCommandTarget(stored.config, stored.revision),
    );
    await updateAutoSyncSettings({
      lastAutoSyncAt: result.lastSyncAt,
      lastAutoSyncError: null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateAutoSyncSettings({
      lastAutoSyncError: message,
    });
    throw error;
  }
}

function enableSidePanelActionClick() {
  if (import.meta.env.FIREFOX) {
    registerFirefoxActionClickOpen();
    return;
  }

  const sidePanel = readOptionalChromeApi(
    () => (chrome as typeof chrome & { sidePanel?: SidePanelApi }).sidePanel,
  );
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
function registerFirefoxActionClickOpen() {
  const action = readOptionalChromeApi(
    () => (chrome as typeof chrome & { action?: FirefoxActionApi }).action,
  );
  const sidebarAction = readOptionalChromeApi(
    () => (chrome as typeof chrome & { sidebarAction?: SidebarActionApi }).sidebarAction,
  );
  if (!action?.onClicked?.addListener || !sidebarAction?.open) return;
  action.onClicked.addListener(() => {
    sidebarAction
      .open()
      .catch((error) => reportBackgroundStartupError('firefox_sidebar_open_failed', error));
  });
}

function registerWhatsNewInstallListener() {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason !== 'update') return;

    markWhatsNewPending(details.previousVersion ?? null)
      .then(() => refreshWhatsNewBadge())
      .catch((error) => reportBackgroundStartupError('whats_new_update_failed', error));
  });
}

async function refreshWhatsNewBadge() {
  const action = readOptionalChromeApi(
    () => (chrome as typeof chrome & { action?: ActionApi }).action,
  );
  if (!action?.setBadgeText) return;

  const showBadge = await hasPendingWhatsNew();
  await action.setBadgeText({ text: showBadge ? 'NEW' : '' });
  if (showBadge && action.setBadgeBackgroundColor) {
    await action.setBadgeBackgroundColor({ color: '#4D6BFE' });
  }
}

async function createContextMenus() {
  const chatEnabled = await getChatEnabled();
  if (!chatEnabled) {
    await chrome.contextMenus.removeAll();
    return;
  }
  const menuScope = {};
  const scenarios = await getAllScenarios();
  const enabledScenarios = scenarios.filter((s) => s.enabled);

  await chrome.contextMenus.removeAll();

  chrome.contextMenus.create({
    id: 'send-to-chat',
    title: backgroundT('background.contextMenus.sendToChat'),
    contexts: ['selection'],
    ...menuScope,
  });

  if (enabledScenarios.length > 0) {
    chrome.contextMenus.create({
      id: 'separator-1',
      type: 'separator',
      contexts: ['selection'],
      ...menuScope,
    });

    for (const scenario of enabledScenarios) {
      chrome.contextMenus.create({
        id: `scenario-${scenario.id}`,
        title: scenario.label,
        contexts: ['selection'],
        ...menuScope,
      });
    }
  }
}

function registerContextMenuClickListener(): void {
  chrome.contextMenus.onClicked.addListener(
    async (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => {
      if (!info.selectionText) return;
      const selectedText = info.selectionText.trim();
      if (!selectedText) return;

      // Open the sidepanel before async boundaries so the user gesture remains valid.
      const tabId = tab?.id;
      if (tabId && chrome.sidePanel?.open) {
        chrome.sidePanel
          .open({ tabId })
          .catch((error) =>
            reportBackgroundStartupError('context_menu_sidepanel_open_failed', error),
          );
      }

      const chatEnabled = await getChatEnabled();
      if (!chatEnabled) return;

      if (info.menuItemId === 'send-to-chat') {
        openSidePanelAndSendText(selectedText).catch((error) =>
          reportBackgroundStartupError('pending_chat_text_write_failed', error),
        );
        return;
      }

      if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith('scenario-')) {
        const scenarioId = info.menuItemId.slice('scenario-'.length);
        getAllScenarios()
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

async function openSidePanelAndSendText(text: string) {
  await pendingChatTextStore.write(text);
  deliverRuntimeMessageBestEffort(
    chrome.runtime.sendMessage({ type: 'OPEN_CHAT_WITH_TEXT', text }),
    'pending_chat_text_notification_failed',
    reportBackgroundStartupError,
  );
}

async function ensureBuiltInMcpPresets() {
  const servers = await getAllMcpServers();
  const shellServer = servers.find(isShellMcpServer);
  if (!shellServer) {
    const requestMs = await getMcpRequestTimeoutMs();
    await createMcpServer(createShellMcpPresetInput({ enabled: false, requestMs }));
  } else {
    await ensureShellMcpCompatibility(shellServer);
  }
  const multimodalExists = servers.some(isMultimodalMcpServer);
  if (!multimodalExists) {
    await createMcpServer(createMultimodalMcpPresetInput({ enabled: false }));
  }
}

async function ensureShellMcpCompatibility(server: McpServerConfig) {
  let nextServer = server;
  const upgradedAllowlist = buildShellAllowlistUpgrade(server.allowlist);
  if (upgradedAllowlist) {
    nextServer =
      (await updateMcpServer(server.id, {
        allowlist: upgradedAllowlist,
      })) ?? server;
  }

  if (
    !nextServer.enabled ||
    !nextServer.execution.enabled ||
    nextServer.execution.mode === 'disabled'
  ) {
    return;
  }

  const hasCache = Boolean(await getMcpToolCache(nextServer.id));
  if (!hasCache && !upgradedAllowlist) return;

  try {
    await refreshMcpServerDiscovery(nextServer.id);
  } catch (error) {
    reportBackgroundStartupError('shell_mcp_discovery_refresh_failed', error);
  }
}

function reportBackgroundStartupError(code: string, error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[DeepSeek++] ${code}: ${detail}`, error);
}

function acknowledgeReportedSyncRecoveryFailure(error: unknown): void {
  // The recovery barrier invokes onRecoveryFailure before rejecting. Startup
  // observers consume that already-reported rejection to prevent an unhandled promise.
  void error;
}

async function handleMessage(message: RuntimeMessageEnvelope, context: RuntimeMessageContext) {
  return runtimeCommandRegistry.dispatch(message, context);
}

async function executeLocalSkillImporterToolCall(call: ToolCall): Promise<ToolResult> {
  return executeBackgroundRuntimeToolCall(call, 'manual_chat');
}

async function broadcastToTabs(payload: Record<string, unknown>, excludeTabId?: number) {
  await broadcastRuntimeUpdate(payload, excludeTabId, {
    tabUrlPattern: DEEPSEEK_TAB_URL_PATTERN,
    sendRuntimeMessage: (message) => chrome.runtime.sendMessage(message),
    queryTabsByUrl: (urlPattern) => chrome.tabs.query({ url: urlPattern }),
    sendTabMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
    reportError: reportBackgroundStartupError,
  });
}

async function loadOrRefreshClientHeaders(
  preferredTabId?: number,
): Promise<Record<string, string> | null> {
  const cached = await loadClientHeadersFromStorage();
  if (cached) return cached;

  await refreshClientHeadersFromDeepSeekTabs(preferredTabId);
  return loadClientHeadersFromStorage();
}

async function refreshClientHeadersFromDeepSeekTabs(preferredTabId?: number): Promise<boolean> {
  const tabs = await getDeepSeekTabsForAuthRefresh(preferredTabId);
  return refreshDeepSeekAuthFromTabs(tabs, {
    sendMessage: (tabId) => chrome.tabs.sendMessage(tabId, REFRESH_AUTH_MESSAGE),
    reportError: reportBackgroundStartupError,
  });
}

async function getDeepSeekTabsForAuthRefresh(preferredTabId?: number): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({ url: DEEPSEEK_TAB_URL_PATTERN });
  if (!preferredTabId) {
    return tabs.sort((a, b) => Number(b.active) - Number(a.active));
  }

  const preferred = tabs.find((tab) => tab.id === preferredTabId);
  if (!preferred) return tabs;
  return [preferred, ...tabs.filter((tab) => tab.id !== preferredTabId)];
}

async function broadcastStateUpdate(excludeTabId?: number) {
  const [memories, skills, activePreset, modelType, promptSettings, skillAutoActivation] =
    await Promise.all([
      getAllMemories(),
      getAllSkills({ locale: currentBackgroundLocale }),
      getActivePreset(),
      getModelType(),
      getPromptInjectionSettings(),
      getSkillAutoActivationSettings(),
    ]);
  // biome-ignore format: keep single-line broadcast call for runtime-command-contract
  await broadcastToTabs({ type: 'STATE_UPDATED', memories, skills, activePreset, modelType, promptSettings, skillAutoActivation }, excludeTabId);
}

async function notifyCommittedStateUpdate(excludeTabId?: number): Promise<void> {
  try {
    await broadcastStateUpdate(excludeTabId);
  } catch (error) {
    reportBackgroundStartupError('committed_state_broadcast_failed', error);
  }
  autoSyncScheduler.schedule('committed_state_update');
}

async function eraseAllLocalData(
  request: LocalErasureRequest,
  excludeTabId?: number,
): Promise<LocalErasureReport> {
  const report = await executeLocalErasure(request, {
    autoSyncScheduler,
  });

  // Broadcast reset state to open tabs and side panel views without calling
  // notifyCommittedStateUpdate (so zero cloud sync uploads are scheduled) and
  // without re-opening deleted IndexedDB databases after a full factory reset.
  const broadcastTasks: Promise<unknown>[] = [];
  if (request.mode === 'factory_reset') {
    const [skills, promptSettings, skillAutoActivation] = await Promise.all([
      getAllSkills({ locale: currentBackgroundLocale }).catch(() => []),
      getPromptInjectionSettings().catch(() => null),
      getSkillAutoActivationSettings().catch(() => null),
    ]);
    const resetPayloads: Record<string, unknown>[] = [
      {
        type: 'STATE_UPDATED',
        memories: [],
        skills,
        activePreset: null,
        modelType: null,
        promptSettings,
        skillAutoActivation,
      },
      {
        type: 'PROJECT_CONTEXT_UPDATED',
        state: {
          schemaVersion: 2,
          projects: [],
          conversations: [],
          activeProjectId: null,
          pendingProjectId: null,
        },
      },
      { type: 'SAVED_ITEMS_UPDATED', items: [] },
      { type: 'TOOL_CALL_HISTORY_UPDATED' },
      { type: 'MCP_SERVERS_UPDATED', servers: [] },
      { type: 'BACKGROUND_UPDATED', config: null },
      { type: 'THEME_UPDATED', theme: null },
      { type: 'AUTOMATIONS_UPDATED', automations: [] },
      { type: 'AUTOMATION_RUNS_UPDATED', runs: [] },
    ];
    broadcastTasks.push(
      ...resetPayloads.map((payload) => broadcastToTabs(payload, excludeTabId)),
      broadcastChatAuthStatus(),
      broadcastLocalBackendStatusUpdate(excludeTabId),
    );
  } else {
    const cleared = new Set(report.clearedCategories);
    if (cleared.has('memories') || cleared.has('library')) {
      broadcastTasks.push(broadcastStateUpdate(excludeTabId));
    }
    if (cleared.has('library')) {
      broadcastTasks.push(
        broadcastProjectContextUpdate(excludeTabId),
        broadcastSavedItemsUpdate(excludeTabId),
        broadcastAutomationUpdate(excludeTabId),
        broadcastAutomationRunsUpdate(excludeTabId),
      );
    }
    if (cleared.has('tool_history')) {
      broadcastTasks.push(broadcastToolCallHistoryUpdate(excludeTabId));
    }
    if (cleared.has('credentials_sync') || cleared.has('local_backend')) {
      broadcastTasks.push(
        broadcastMcpServersUpdate(excludeTabId),
        broadcastToolDescriptorsUpdate(excludeTabId),
        broadcastChatAuthStatus(),
        broadcastLocalBackendStatusUpdate(excludeTabId),
      );
    }
  }

  await Promise.allSettled(broadcastTasks);
  return report;
}

async function broadcastBackgroundUpdate(config: BackgroundConfig | null) {
  await broadcastToTabs({ type: 'BACKGROUND_UPDATED', config });
}

async function broadcastPetUpdate(config: PetConfig) {
  await broadcastToTabs({ type: 'PET_UPDATED', config });
}

async function broadcastMcpRequestTimeoutUpdate(requestTimeoutMs: number) {
  await broadcastToTabs({ type: 'MCP_REQUEST_TIMEOUT_UPDATED', requestTimeoutMs });
}

async function broadcastThemeUpdate(theme: DeepSeekTheme, excludeTabId?: number) {
  await broadcastToTabs({ type: 'THEME_UPDATED', theme }, excludeTabId);
}

async function broadcastMcpServersUpdate(excludeTabId?: number) {
  const servers = await getAllMcpServers();
  await broadcastToTabs({ type: 'MCP_SERVERS_UPDATED', servers }, excludeTabId);
}

async function broadcastToolDescriptorsUpdate(excludeTabId?: number) {
  const toolDescriptors = await getRuntimeToolDescriptors(currentBackgroundLocale);
  await broadcastToTabs({ type: 'TOOL_DESCRIPTORS_UPDATED', toolDescriptors }, excludeTabId);
}

async function broadcastBrowserControlUpdate(excludeTabId?: number) {
  await broadcastToTabs({ type: 'BROWSER_CONTROL_UPDATED' }, excludeTabId);
}

async function broadcastToolCallHistoryUpdate(excludeTabId?: number) {
  await broadcastToTabs({ type: 'TOOL_CALL_HISTORY_UPDATED' }, excludeTabId);
}

async function broadcastProjectContextUpdate(excludeTabId?: number) {
  const state = await getProjectContextState();
  await broadcastToTabs({ type: 'PROJECT_CONTEXT_UPDATED', state }, excludeTabId);
}

async function notifyCommittedProjectContextUpdate(excludeTabId?: number): Promise<void> {
  try {
    await broadcastProjectContextUpdate(excludeTabId);
  } catch (error) {
    reportBackgroundStartupError('committed_project_broadcast_failed', error);
  }
}

async function getCurrentDeepSeekConversation(): Promise<
  { ok: true; conversation: CurrentDeepSeekConversation } | { ok: false; error: string }
> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((item) => item.id != null && isDeepSeekChatUrl(item.url));
  if (!tab?.id) return { ok: false, error: 'no_active_deepseek_conversation' };

  try {
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'GET_CURRENT_DEEPSEEK_CONVERSATION',
    });
    if (response?.ok && response.conversation) {
      return { ok: true, conversation: response.conversation as CurrentDeepSeekConversation };
    }
    return { ok: false, error: response?.error ?? 'no_current_conversation' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function isDeepSeekChatUrl(url: string | undefined): boolean {
  return isAiStudioUrl(url);
}

async function insertPromptIntoActiveDeepSeekTab(
  text: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (text.length === 0) {
    return { ok: false, error: 'empty_prompt_text' };
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((item) => item.id != null && isDeepSeekPageUrl(item.url));
  if (!tab?.id) {
    return { ok: false, error: backgroundT('background.auth.missingDeepSeek') };
  }

  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'INSERT_PROMPT_TEXT', text });
    if (response?.ok) return { ok: true };
    return {
      ok: false,
      error: getPromptInsertionErrorMessage(response?.error),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function getPromptInsertionErrorMessage(error: unknown): string {
  if (error === 'empty_prompt_text') return 'empty_prompt_text';
  if (error === 'prompt_input_not_found') return backgroundT('background.auth.missingDeepSeek');
  return typeof error === 'string' && error.length > 0
    ? error
    : backgroundT('background.auth.missingDeepSeek');
}

function isDeepSeekPageUrl(url: string | undefined): boolean {
  return isAiStudioUrl(url);
}

async function broadcastSavedItemsUpdate(excludeTabId?: number) {
  const savedItems = await getAllSavedItems();
  await broadcastToTabs({ type: 'SAVED_ITEMS_UPDATED', savedItems }, excludeTabId);
}

async function broadcastVoiceSettingsUpdate(excludeTabId?: number) {
  const voiceSettings = await getVoiceSettings();
  await broadcastToTabs({ type: 'VOICE_SETTINGS_UPDATED', voiceSettings }, excludeTabId);
}

async function broadcastAutomationUpdate(excludeTabId?: number) {
  const automations = await getAllAutomations();
  await broadcastToTabs({ type: 'AUTOMATIONS_UPDATED', automations }, excludeTabId);
}

async function broadcastAutomationRunsUpdate(excludeTabId?: number) {
  await broadcastToTabs({ type: 'AUTOMATION_RUNS_UPDATED' }, excludeTabId);
}

async function broadcastLocalBackendStatusUpdate(excludeTabId?: number) {
  const config = await getLocalBackendConfig();
  const status = await fetchLocalBackendStatus(config);
  await broadcastToTabs({ type: 'LOCAL_BACKEND_STATUS_UPDATED', status }, excludeTabId);
}

async function getChatAuthStatus(_preferredTabId?: number) {
  const config = await getLocalBackendConfig();
  const health = await checkLocalBackendHealth(config);
  const available = health.ok && health.authorized && health.geminiApiKeyConfigured;
  let error = health.error;
  if (!error && health.reachable && !health.authorized) {
    error =
      'Pairing token mismatch. Copy the token printed by the local backend into Settings -> Local Backend.';
  } else if (!error && health.reachable && !health.geminiApiKeyConfigured) {
    error = 'GEMINI_API_KEY is not set in the local backend .env file.';
  }
  return {
    ok: true as const,
    available,
    provider: 'local-backend' as const,
    hasApiKey: health.geminiApiKeyConfigured,
    hasToken: health.authorized,
    backendReachable: health.reachable,
    ...(error ? { error } : {}),
  };
}

async function broadcastChatAuthStatus(preferredTabId?: number) {
  const status = await getChatAuthStatus(preferredTabId);
  deliverRuntimeMessageBestEffort(
    chrome.runtime.sendMessage({ type: 'AUTH_STATUS_CHANGED', ...status }),
    'chat_auth_notification_failed',
    reportBackgroundStartupError,
  );
}

async function broadcastConversationExportProgress(
  progress: ConversationExportProgress,
  excludeTabId?: number,
) {
  await broadcastToTabs({ type: 'DEEPSEEK_EXPORT_PROGRESS', progress }, excludeTabId);
}

async function executeBackgroundRuntimeToolCall(
  call: ToolCall,
  source: ToolExecutionTrigger,
  options?: RuntimeToolCallOptions,
): Promise<ToolResult> {
  return executeRuntimeToolCall(
    call,
    createTrustedToolExecutionContext(call, source, undefined, options?.trustedCapabilityScopeId),
    currentBackgroundLocale,
    options,
  );
}

async function getPromptToolDescriptors(
  locale: SupportedLocale,
  intent: string,
): Promise<ToolDescriptor[]> {
  const [descriptors, settings] = await Promise.all([
    getRuntimeToolDescriptors(locale),
    getMcpCapabilitySettings(),
  ]);
  return projectMcpCapabilityDescriptors({ descriptors, settings, intent }).descriptors;
}

async function runBrowserSandboxToolResult(request: SandboxRunRequest): Promise<ToolResult> {
  const startedAt = Date.now();
  const result = await requestOffscreenSandboxRun(request);
  const completedAt = Date.now();
  const detail = result.ok
    ? result.result || result.stdout || ''
    : result.stderr || result.error || backgroundT('tool.sandbox.failed');

  return {
    ok: result.ok,
    summary: result.ok ? backgroundT('tool.sandbox.executed') : backgroundT('tool.sandbox.failed'),
    detail,
    output: sandboxExecutionResultToJson(result),
    error: result.ok
      ? undefined
      : {
          code: result.error || 'sandbox_execution_failed',
          message: detail,
          retryable: result.error === 'sandbox_timeout' || result.error === 'sandbox_frame_timeout',
        },
    startedAt,
    completedAt,
    durationMs: result.durationMs,
    truncated: result.truncated,
  };
}

async function requestOffscreenSandboxRun(
  request: SandboxRunRequest,
): Promise<SandboxExecutionResult> {
  if (!chrome.offscreen?.createDocument || !chrome.offscreen?.hasDocument) {
    return createSandboxFailure(
      backgroundT('tool.sandbox.offscreenUnavailableDetail'),
      'sandbox_offscreen_unavailable',
    );
  }

  try {
    await ensureSandboxOffscreenDocument();
  } catch (error) {
    return createSandboxFailure(
      error instanceof Error ? error.message : String(error),
      'sandbox_offscreen_create_failed',
    );
  }

  return sendSandboxRunToOffscreen(request);
}

async function ensureSandboxOffscreenDocument(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;

  if (!sandboxOffscreenCreation) {
    // biome-ignore format: manifest-policy-check matches single-line createDocument call
    sandboxOffscreenCreation = chrome.offscreen.createDocument({
      url: SANDBOX_OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.IFRAME_SCRIPTING, chrome.offscreen.Reason.WORKERS],
      justification:
        'Run DeepSeek-requested JavaScript, TypeScript, Python, and HTML in an isolated extension sandbox instead of the DeepSeek page.',
    }).finally(() => {
      sandboxOffscreenCreation = null;
    });
  }

  await sandboxOffscreenCreation;
}

function sendSandboxRunToOffscreen(request: SandboxRunRequest): Promise<SandboxExecutionResult> {
  const requestId = crypto.randomUUID();
  const timeoutMs = Math.max(2_000, request.timeoutMs + 2_000);

  return new Promise((resolve) => {
    let settled = false;
    const port = chrome.runtime.connect({ name: SANDBOX_OFFSCREEN_PORT });
    const settle = (result: SandboxExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        port.disconnect();
      } catch (error) {
        reportBackgroundStartupError('offscreen_port_disconnect_cleanup_failed', error);
      }
      resolve(result);
    };
    const timeout = setTimeout(() => {
      settle(
        createSandboxFailure(
          'Sandbox offscreen document timed out.',
          'sandbox_offscreen_timeout',
          timeoutMs,
        ),
      );
    }, timeoutMs);

    port.onMessage.addListener((message: unknown) => {
      const envelope = parseSandboxEnvelope(
        message,
        SANDBOX_MESSAGE_TYPES.offscreenResult,
        requestId,
      );
      if (!envelope) {
        if (readSandboxRequestId(message, SANDBOX_MESSAGE_TYPES.offscreenResult) === requestId) {
          settle(
            createSandboxFailure('Invalid sandbox offscreen result.', 'sandbox_invalid_result'),
          );
        }
        return;
      }
      settle(normalizeSandboxExecutionResult(envelope.result));
    });

    port.onDisconnect.addListener(() => {
      const lastError = chrome.runtime.lastError?.message;
      if (settled) return;
      settle(
        createSandboxFailure(
          lastError || 'Sandbox offscreen document disconnected.',
          'sandbox_offscreen_disconnected',
        ),
      );
    });

    port.postMessage({
      type: SANDBOX_MESSAGE_TYPES.offscreenRun,
      requestId,
      payload: request,
    });
  });
}

function createSandboxFailure(
  message: string,
  code: string,
  durationMs = 0,
): SandboxExecutionResult {
  return {
    ok: false,
    stdout: '',
    stderr: message,
    durationMs,
    truncated: false,
    error: code,
  };
}

function sandboxExecutionResultToJson(
  result: SandboxExecutionResult,
): Record<string, string | number | boolean> {
  return {
    ok: result.ok,
    stdout: result.stdout,
    stderr: result.stderr,
    result: result.result ?? '',
    html: result.html ?? '',
    previewText: result.previewText ?? '',
    durationMs: result.durationMs,
    truncated: result.truncated,
    error: result.error ?? '',
  };
}

async function scanDueAutomationsFromWake() {
  const result = await scanDueAutomations(executeAutomationWithContext);
  if (result.initialized > 0 || result.started > 0 || result.failed > 0) {
    await broadcastAutomationUpdate();
  }
  if (result.started > 0 || result.failed > 0) {
    await broadcastAutomationRunsUpdate();
    await broadcastToolCallHistoryUpdate();
  }
  return result;
}

async function runAutomationNow(id: string, excludeTabId?: number) {
  const automation = await getAutomationById(id);
  if (!automation) return { ok: false as const, error: 'automation_not_found' };

  const run = await runAutomation({
    automationId: id,
    trigger: 'manual',
    scheduledFor: null,
    executor: executeAutomationWithContext,
  });

  await broadcastAutomationUpdate(excludeTabId);
  await broadcastAutomationRunsUpdate(excludeTabId);
  await broadcastToolCallHistoryUpdate(excludeTabId);

  return run ?? { ok: false as const, error: 'automation_already_running' };
}

async function executeAutomationWithContext(
  request: AutomationRunnerRequest,
  execution: AutomationExecutionContext,
): Promise<AutomationRunnerResult> {
  execution.assertActive();
  const [memories, activePreset, toolDescriptors] = await Promise.all([
    getAllMemories(),
    getActivePreset(),
    getRuntimeToolDescriptors(currentBackgroundLocale),
  ]);
  const enabledDescriptors = projectMcpCapabilityDescriptors({
    descriptors: toolDescriptors.filter((descriptor) => descriptor.execution.enabled),
    settings: await getMcpCapabilitySettings(),
    intent: request.prompt,
  }).descriptors;
  const [project, projectPromptContext] = request.chatSessionId
    ? await Promise.all([
        getProjectForConversation(request.chatSessionId),
        getProjectPromptContextForConversation(request.chatSessionId),
      ])
    : [null, null];
  execution.assertActive();

  const clientHeaders = await loadOrRefreshClientHeaders();
  execution.assertActive();
  if (!clientHeaders) {
    return createAutomationRunnerFailure(
      { ...request },
      'deepseek_auth_token_missing',
      AUTOMATION_AUTH_TOKEN_MISSING_MESSAGE,
      'auth',
      true,
      Date.now(),
      { externalOutcome: 'not_started', retrySafe: true },
    );
  }

  return runDeepSeekAutomation(
    {
      ...request,
      locale: currentBackgroundLocale,
      promptContext: {
        memories: filterMemoriesByProjectScope(memories, project?.id ?? null),
        presetContent: activePreset?.content ?? null,
        projectContext: projectPromptContext
          ? formatProjectPromptContext(projectPromptContext)
          : null,
        toolDescriptors: enabledDescriptors,
      },
    },
    {
      deepSeekClient: deepSeekAutomationClient,
      executeToolCall: (call, toolExecution) =>
        executeBackgroundRuntimeToolCall(call, 'automation', {
          signal: toolExecution.signal,
          idempotencyKey: toolExecution.idempotencyKey,
          assertActive: () => execution.assertActive(),
          trustedCapabilityScopeId: `automation:${execution.runId}:${execution.attempt}`,
        }),
      clientHeaders,
      execution,
    },
  );
}

async function notifyDownloadedSyncState(
  result: SyncDownloadResult,
  context: RuntimeMessageContext,
): Promise<void> {
  await broadcastStateUpdate(context.tabId);
  if (result.projectContextChanged) await broadcastProjectContextUpdate(context.tabId);
  if (result.savedItemsChanged) await broadcastSavedItemsUpdate(context.tabId);
}

async function buildSidepanelPrompt(request: ChatPromptBuildRequest): Promise<{
  augmented: string;
  enabledDescriptors: ToolDescriptor[];
}> {
  const [memories, activePreset, toolDescriptors] = await Promise.all([
    getAllMemories(),
    getActivePreset(),
    getRuntimeToolDescriptors(currentBackgroundLocale),
  ]);
  const promptSettings = await getPromptInjectionSettings();
  const shouldInjectPreset = shouldInjectPresetForTurn({
    hasActivePreset: Boolean(activePreset),
    isFirstMessage: request.isFirstMessage,
    messageCount: request.messageCount,
    cadence: promptSettings.presetCadence,
  });

  const sidepanelDescriptors = filterSidepanelChatToolDescriptors(toolDescriptors);
  const enabledDescriptors = projectMcpCapabilityDescriptors({
    descriptors: sidepanelDescriptors,
    settings: await getMcpCapabilitySettings(),
    intent: request.prompt,
  }).descriptors;
  // Model-facing retirement (drop plugin artifact extension): the sidepanel
  // prompt must never list the retired artifact tools, or the model keeps
  // delivering files as artifact XML. The EXECUTION catalog (enabledDescriptors)
  // stays intact so residual artifact XML from in-flight sessions is still
  // parsed and executed instead of leaking into the displayed markdown.
  const modelFacingDescriptors = filterRetiredModelFacingTools(enabledDescriptors);
  const { augmented } = buildPromptAugmentation(request.prompt, {
    memories: memories.filter((memory) => memory.scope !== 'project'),
    presetContent: shouldInjectPreset ? (activePreset?.content ?? null) : null,
    toolDescriptors: modelFacingDescriptors,
    thinkingEnabled: false,
    locale: currentBackgroundLocale,
    memoryEnabled: promptSettings.memoryEnabled,
    systemPromptEnabled: promptSettings.systemPromptEnabled,
    forceResponseLanguage:
      promptSettings.forceResponseLanguage === 'auto' ? null : promptSettings.forceResponseLanguage,
  });

  return { augmented, enabledDescriptors };
}

async function composeAiStudioContext(): Promise<string> {
  const [memories, activePreset, skills, toolDescriptors, promptSettings] = await Promise.all([
    getAllMemories(),
    getActivePreset(),
    getAllSkills({ locale: currentBackgroundLocale }),
    getRuntimeToolDescriptors(currentBackgroundLocale),
    getPromptInjectionSettings(),
  ]);

  const sections: string[] = [];

  if (promptSettings.systemPromptEnabled && activePreset?.content?.trim()) {
    sections.push(`# Active Preset: ${activePreset.name}\n${activePreset.content.trim()}`);
  }

  const globalMemories = memories.filter(
    (memory) => memory.scope !== 'project' && memory.content.trim(),
  );
  if (promptSettings.memoryEnabled && globalMemories.length > 0) {
    const lines = globalMemories
      .slice(0, 40)
      .map((memory) => `- [${memory.type}] ${memory.content.trim()}`);
    sections.push(`# User Memories\n${lines.join('\n')}`);
  }

  const enabledSkills = skills.filter(
    (skill) => skill.enabled !== false && skill.instructions?.trim(),
  );
  if (enabledSkills.length > 0) {
    const skillBlocks = enabledSkills.slice(0, 12).map((skill) => {
      const desc = skill.description ? ` — ${skill.description}` : '';
      return `## /${skill.name}${desc}\n${skill.instructions.trim()}`;
    });
    sections.push(`# Active Skills\n${skillBlocks.join('\n\n')}`);
  }

  const enabledTools = filterRetiredModelFacingTools(
    toolDescriptors.filter((descriptor) => descriptor.execution.enabled),
  );
  if (enabledTools.length > 0) {
    const toolLines = enabledTools.slice(0, 40).map((tool) => {
      const props =
        tool.inputSchema?.properties && typeof tool.inputSchema.properties === 'object'
          ? Object.keys(tool.inputSchema.properties as Record<string, unknown>)
          : [];
      const argHint = props.length > 0 ? ` (args: ${props.join(', ')})` : '';
      const modeTag = tool.execution.risk === 'low' ? '[auto]' : '[approval]';
      return `- ${tool.invocationName} ${modeTag}${argHint}: ${tool.description}`;
    });
    sections.push(
      `# Local, MCP & Agent Tools Available\n` +
        `To execute a tool from Google AI Studio, emit an XML block on its own line:\n` +
        `<tool_call name="tool_name">{"arg":"value"}</tool_call>\n` +
        `Tools marked [auto] (read-only workspace/MCP tools, memory_save, skill_draft_create) run automatically and return a <tool_result> reply.\n\n` +
        `Available tools:\n${toolLines.join('\n')}`,
    );
  }

  sections.push(
    `# Autonomous Memory & Reusable Skills\n` +
      `- Auto-Save Memories: When you learn durable facts over time (user preferences, tech stack, GitHub repos, Sentry projects, Cloudflare setup, coding conventions, or recurring constraints), proactively save them with:\n` +
      `  <tool_call name="memory_save">{"type":"user|topic|feedback|reference","name":"Short title","content":"Concise fact","tags":["tag"]}</tool_call>\n` +
      `- Custom & Auto-Reusable Skills: When the user asks you to create a custom skill, OR when you notice a repeatable multi-step workflow (e.g., Sentry error triage, PR review checklist, Cloudflare audit) worth reusing across future chats, create and save it directly with:\n` +
      `  <tool_call name="skill_draft_create">{"name":"kebab-case-name","description":"When to use this skill","instructions":"Detailed step-by-step reusable workflow (>=40 chars)","memoryEnabled":true}</tool_call>`,
  );

  if (promptSettings.forceResponseLanguage && promptSettings.forceResponseLanguage !== 'auto') {
    sections.push(
      `# Response Language\nAlways respond in ${promptSettings.forceResponseLanguage}.`,
    );
  }

  return sections.join('\n\n');
}

async function buildLocalBackendSystemInstruction(
  request: ChatPromptBuildRequest,
): Promise<string> {
  const [memories, activePreset, skills, promptSettings] = await Promise.all([
    getAllMemories(),
    getActivePreset(),
    getAllSkills({ locale: currentBackgroundLocale }),
    getPromptInjectionSettings(),
  ]);

  const shouldInjectPreset = shouldInjectPresetForTurn({
    hasActivePreset: Boolean(activePreset),
    isFirstMessage: request.isFirstMessage,
    messageCount: request.messageCount,
    cadence: promptSettings.presetCadence,
  });

  const sections: string[] = [];

  if (promptSettings.systemPromptEnabled && shouldInjectPreset && activePreset?.content?.trim()) {
    sections.push(`# Active Preset: ${activePreset.name}\n${activePreset.content.trim()}`);
  }

  const globalMemories = memories.filter(
    (memory) => memory.scope !== 'project' && memory.content.trim(),
  );
  if (promptSettings.memoryEnabled && globalMemories.length > 0) {
    const lines = globalMemories
      .slice(0, 40)
      .map((memory) => `- [${memory.type}] ${memory.content.trim()}`);
    sections.push(`# User Memories\n${lines.join('\n')}`);
  }

  const enabledSkills = skills.filter(
    (skill) => skill.enabled !== false && skill.instructions?.trim(),
  );
  const matchedSlashSkills = enabledSkills.filter((skill) =>
    request.prompt.includes(`/${skill.name}`),
  );
  if (matchedSlashSkills.length > 0) {
    const blocks = matchedSlashSkills.map(
      (skill) => `## /${skill.name}\n${skill.instructions.trim()}`,
    );
    sections.push(`# Invoked Skills\n${blocks.join('\n\n')}`);
  }

  if (promptSettings.forceResponseLanguage && promptSettings.forceResponseLanguage !== 'auto') {
    sections.push(
      `# Response Language\nAlways respond in ${promptSettings.forceResponseLanguage}.`,
    );
  }

  return sections.join('\n\n');
}

function broadcastChatChunk(chunk: ChatStreamChunk, _excludeTabId?: number) {
  deliverRuntimeMessageBestEffort(
    chrome.runtime.sendMessage({ type: 'CHAT_STREAM_CHUNK', ...chunk }),
    'chat_stream_notification_failed',
    reportBackgroundStartupError,
  );
}
