import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../entrypoints/sidepanel/i18n';
import DataSubPage from '../entrypoints/sidepanel/components/settings/DataSubPage';
import type { SettingsState } from '../entrypoints/sidepanel/controllers/useSettingsController';
import type { LocalErasureReport, LocalErasureRequest } from '../core/privacy/types';
import {
  MANUAL_CLEANUP_MCP_FILE_HINT,
  MANUAL_CLEANUP_NATIVE_LOG_HINT,
} from '../core/privacy/erasure-service';

let container: HTMLDivElement;
let root: Root | null;

function createMockSettingsState(overrides: Partial<SettingsState> = {}): SettingsState {
  return {
    loading: false,
    memoryCount: 12,
    version: '1.14.0',
    modelType: null,
    chatEnabled: false,
    handleModelTypeChange: vi.fn(),
    handleChatToggle: vi.fn(),
    floatingChatEnabled: false,
    floatingChatRuntimeState: null,
    floatingChatMessage: '',
    handleFloatingChatToggle: vi.fn(),
    apiKeyConfigured: false,
    apiKeyInput: '',
    setApiKeyInput: vi.fn(),
    apiKeyStatus: 'idle',
    apiKeyMessage: '',
    handleSaveApiKey: vi.fn(),
    handleClearApiKey: vi.fn(),
    multimodalConfigured: {
      openaiConfigured: false,
      geminiConfigured: false,
      openaiImageModel: 'gpt-4.1-mini',
      geminiVideoModel: 'gemini-2.5-flash',
      openaiBaseUrl: 'https://api.openai.com/v1',
      geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    },
    openaiApiKeyInput: '',
    setOpenaiApiKeyInput: vi.fn(),
    geminiApiKeyInput: '',
    setGeminiApiKeyInput: vi.fn(),
    openaiImageModel: 'gpt-4.1-mini',
    setOpenaiImageModel: vi.fn(),
    geminiVideoModel: 'gemini-2.5-flash',
    setGeminiVideoModel: vi.fn(),
    openaiBaseUrl: 'https://api.openai.com/v1',
    setOpenaiBaseUrl: vi.fn(),
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    setGeminiBaseUrl: vi.fn(),
    multimodalStatus: 'idle',
    multimodalMessage: '',
    handleSaveMultimodal: vi.fn(),
    handleClearMultimodal: vi.fn(),
    bgEnabled: false,
    bgType: 'upload',
    bgUrl: '',
    setBgUrl: vi.fn(),
    bgImageData: '',
    bgOpacity: 0.3,
    bgPreview: '',
    fileInputRef: { current: null },
    handleBgToggle: vi.fn(),
    handleFileSelect: vi.fn(),
    handleUrlConfirm: vi.fn(),
    handleOpacityChange: vi.fn(),
    handleClearBg: vi.fn(),
    petEnabled: false,
    petPosition: 'bottom-right',
    petSize: 72,
    petOpacity: 1,
    petMotion: true,
    handlePetToggle: vi.fn(),
    handlePetPositionChange: vi.fn(),
    handlePetSizeChange: vi.fn(),
    handlePetOpacityChange: vi.fn(),
    handlePetMotionToggle: vi.fn(),
    mcpRequestTimeoutMs: 30000,
    handleMcpRequestTimeoutChange: vi.fn(),
    syncConfig: {
      provider: 'webdav',
      url: '',
      username: '',
      password: '',
      remotePath: 'DeepSeekPP',
      lastSyncAt: null,
    },
    captureSyncTarget: vi.fn() as SettingsState['captureSyncTarget'],
    updateSyncField: vi.fn(),
    switchSyncProvider: vi.fn(),
    syncRedirectUri: null,
    syncStatus: 'idle',
    syncBusy: false,
    syncMessage: '',
    handleTestSync: vi.fn(),
    handleUploadSync: vi.fn(),
    handleDownloadSync: vi.fn(),
    handleAuthorizeSync: vi.fn(),
    handleExport: vi.fn(),
    handleExportLogs: vi.fn(async () => {}),
    handleImport: vi.fn(),
    handleClearAllMemories: vi.fn(async () => {}),
    erasingLocalData: false,
    lastErasureReport: null,
    clearErasureReport: vi.fn(),
    handleEraseLocalData: vi.fn(async () => ({
      ok: true as const,
      mode: 'categories' as const,
      clearedCategories: ['memories' as const],
      deletedDatabases: [],
      clearedStorageAreas: [],
      localBackend: { attempted: false, status: 'skipped' as const },
      manualCleanupPaths: [MANUAL_CLEANUP_NATIVE_LOG_HINT],
      syncPaused: true,
      autoSyncAlarmCleared: true,
      errors: [],
      completedAt: Date.now(),
    })),
    ...overrides,
  };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = null;
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async () => ({ deepseek_pp_locale: 'en' })),
        set: vi.fn(async () => {}),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  });
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  container.remove();
  vi.unstubAllGlobals();
});

async function renderPage(state: SettingsState) {
  await act(async () => {
    root = createRoot(container);
    root.render(
      React.createElement(I18nProvider, null, React.createElement(DataSubPage, { state })),
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe('DataSubPage Local Data Erasure UI', () => {
  it('renders all 6 erasure category checkboxes and runs selective erasure after confirmation', async () => {
    const handleEraseLocalData = vi.fn(
      async (req: LocalErasureRequest): Promise<LocalErasureReport> => ({
        ok: true,
        mode: req.mode,
        clearedCategories: req.categories ?? ['memories'],
        deletedDatabases: [],
        clearedStorageAreas: [],
        localBackend: { attempted: false, status: 'skipped' },
        manualCleanupPaths: [MANUAL_CLEANUP_NATIVE_LOG_HINT],
        syncPaused: true,
        autoSyncAlarmCleared: true,
        errors: [],
        completedAt: Date.now(),
      }),
    );
    const state = createMockSettingsState({ handleEraseLocalData });
    await renderPage(state);

    const checkboxes = container.querySelectorAll('input[data-erasure-category]');
    expect(checkboxes.length).toBe(6);

    // Check 'artifacts' in addition to default 'memories'
    const artifactsCheckbox = container.querySelector(
      'input[data-erasure-category="artifacts"]',
    ) as HTMLInputElement;
    expect(artifactsCheckbox).not.toBeNull();
    await act(async () => {
      artifactsCheckbox.click();
    });

    const eraseBtn = container.querySelector(
      '[data-testid="erase-selected-btn"]',
    ) as HTMLButtonElement;
    expect(eraseBtn.textContent).toContain('Erase selected (2)');

    // Click triggers confirmation dialog first; handleEraseLocalData not yet called.
    await act(async () => {
      eraseBtn.click();
    });
    expect(handleEraseLocalData).not.toHaveBeenCalled();

    // Confirm in modal
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b !== eraseBtn && b.textContent === 'Erase selected (2)',
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn!.click();
    });

    expect(handleEraseLocalData).toHaveBeenCalledWith({
      mode: 'categories',
      categories: ['memories', 'artifacts'],
      includeLocalBackend: false,
      confirmed: true,
    });
  });

  it('runs factory reset with optional local backend wipe after explicit confirmation', async () => {
    const handleEraseLocalData = vi.fn(
      async (): Promise<LocalErasureReport> => ({
        ok: true,
        mode: 'factory_reset',
        clearedCategories: ['memories', 'artifacts', 'tool_history', 'library', 'credentials_sync'],
        deletedDatabases: ['DeepSeekPP', 'DeepSeekPPArtifacts', 'DeepSeekPPSyncRecovery'],
        clearedStorageAreas: ['local', 'session'],
        localBackend: { attempted: true, status: 'unreachable', error: 'ECONNREFUSED' },
        manualCleanupPaths: [MANUAL_CLEANUP_MCP_FILE_HINT, MANUAL_CLEANUP_NATIVE_LOG_HINT],
        syncPaused: true,
        autoSyncAlarmCleared: true,
        errors: [],
        completedAt: Date.now(),
      }),
    );
    const state = createMockSettingsState({ handleEraseLocalData });
    await renderPage(state);

    const includeBackend = container.querySelector(
      '[data-testid="factory-reset-include-backend"]',
    ) as HTMLInputElement;
    await act(async () => {
      includeBackend.click();
    });

    const resetBtn = container.querySelector(
      '[data-testid="factory-reset-btn"]',
    ) as HTMLButtonElement;
    await act(async () => {
      resetBtn.click();
    });
    expect(handleEraseLocalData).not.toHaveBeenCalled();

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Reset everything',
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn!.click();
    });

    expect(handleEraseLocalData).toHaveBeenCalledWith({
      mode: 'factory_reset',
      includeLocalBackend: true,
      confirmed: true,
    });
  });

  it('displays post-wipe status report with unreachable backend warning and DPP_LOG_FILE manual cleanup notice', async () => {
    const report: LocalErasureReport = {
      ok: true,
      mode: 'factory_reset',
      clearedCategories: ['memories', 'artifacts', 'tool_history', 'library', 'credentials_sync'],
      deletedDatabases: ['DeepSeekPP', 'DeepSeekPPArtifacts', 'DeepSeekPPSyncRecovery'],
      clearedStorageAreas: ['local', 'session'],
      localBackend: {
        attempted: true,
        status: 'unreachable',
        error: 'Failed to fetch',
      },
      manualCleanupPaths: [MANUAL_CLEANUP_MCP_FILE_HINT, MANUAL_CLEANUP_NATIVE_LOG_HINT],
      syncPaused: true,
      autoSyncAlarmCleared: true,
      errors: [],
      completedAt: Date.now(),
    };

    const state = createMockSettingsState({ lastErasureReport: report });
    await renderPage(state);

    const reportEl = container.querySelector('[data-testid="erasure-report"]');
    expect(reportEl).not.toBeNull();
    const text = reportEl!.textContent ?? '';
    expect(text).toContain('DeepSeekPP, DeepSeekPPArtifacts, DeepSeekPPSyncRecovery');
    expect(text).toContain('Local companion backend was unreachable');
    expect(text).toContain('DPP_LOG_FILE');
    expect(text).toContain('.aistudio-mcp-servers.json');
  });
});
