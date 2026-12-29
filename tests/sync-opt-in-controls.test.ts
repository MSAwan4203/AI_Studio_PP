import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_SYNC_SETTINGS_STORAGE_KEY, DEFAULT_SELECTED_DATASETS } from '../core/sync/auto-sync';
import { SYNC_DATASET_KEYS } from '../core/sync/contracts';
import DataSubPage from '../entrypoints/sidepanel/components/settings/DataSubPage';
import { I18nProvider } from '../entrypoints/sidepanel/i18n';
import type { SettingsState } from '../entrypoints/sidepanel/controllers/useSettingsController';
import type { SyncConfig } from '../core/types';

let container: HTMLDivElement;
let root: Root | null;
let localStore: Record<string, unknown>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = null;
  localStore = {};

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string | string[]) => {
          if (Array.isArray(key)) {
            return Object.fromEntries(
              key.filter((k) => k in localStore).map((k) => [k, structuredClone(localStore[k])]),
            );
          }
          return key in localStore ? { [key]: structuredClone(localStore[key]) } : {};
        }),
        set: vi.fn(async (patch: Record<string, unknown>) => {
          Object.assign(localStore, structuredClone(patch));
        }),
        remove: vi.fn(async (key: string) => {
          delete localStore[key];
        }),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  });
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function createSettingsState(syncConfig: SyncConfig): SettingsState {
  return {
    syncConfig,
    syncBusy: false,
    syncStatus: 'idle',
    syncMessage: '',
    syncRedirectUri: 'https://test-extension.chromiumapp.org/',
    memoryCount: 3,
    updateSyncField: vi.fn(),
    switchSyncProvider: vi.fn(),
    captureSyncTarget: vi.fn(() => ({ config: syncConfig, expectedRevision: 1 })),
    handleAuthorizeSync: vi.fn(),
    handleTestSync: vi.fn(),
    handleUploadSync: vi.fn(),
    handleDownloadSync: vi.fn(),
    handleExport: vi.fn(),
    handleExportLogs: vi.fn(async () => {}),
    handleImport: vi.fn(),
    handleClearAllMemories: vi.fn(async () => {}),
  } as unknown as SettingsState;
}

async function renderDataSubPage(syncConfig: SyncConfig) {
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(DataSubPage, { state: createSettingsState(syncConfig) }),
      ),
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Opt-in cloud sync UI and privacy controls', () => {
  it('renders all six dataset toggles, dynamic provider label, and requires explicit consent to enable', async () => {
    await renderDataSubPage({
      provider: 'onedrive',
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: '',
      lastSyncAt: null,
    });

    // Dynamic provider name shown (not hardcoded Google Drive)
    expect(container.textContent).toContain('Auto-Sync to OneDrive');
    expect(container.textContent).not.toContain('authorize Google Drive above');

    // All six dataset checkboxes exist and start unchecked
    for (const key of SYNC_DATASET_KEYS) {
      const box = container.querySelector<HTMLInputElement>(`[data-testid="sync-dataset-${key}"]`);
      expect(box).toBeTruthy();
      expect(box!.checked).toBe(false);
    }

    const autoSyncToggle = container.querySelector<HTMLInputElement>(
      '[data-testid="auto-sync-toggle"]',
    )!;
    expect(autoSyncToggle.checked).toBe(false);

    // Attempting to enable auto-sync with 0 datasets shows guidance and stays off
    await act(async () => {
      autoSyncToggle.click();
    });
    expect(autoSyncToggle.checked).toBe(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Select memories and presets
    const memoriesBox = container.querySelector<HTMLInputElement>(
      '[data-testid="sync-dataset-memories"]',
    )!;
    const presetsBox = container.querySelector<HTMLInputElement>(
      '[data-testid="sync-dataset-presets"]',
    )!;
    await act(async () => {
      memoriesBox.click();
    });
    await act(async () => {
      presetsBox.click();
    });
    expect(memoriesBox.checked).toBe(true);
    expect(presetsBox.checked).toBe(true);

    // Clicking auto-sync opens explicit confirmation dialog mentioning selected datasets and OneDrive
    await act(async () => {
      autoSyncToggle.click();
    });
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Memories');
    expect(dialog!.textContent).toContain('Prompt presets');
    expect(dialog!.textContent).toContain('OneDrive');

    // Confirming enables auto-sync and persists settings
    const confirmBtn = Array.from(dialog!.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Enable Auto-Sync',
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => {
      confirmBtn!.click();
    });
    expect(autoSyncToggle.checked).toBe(true);
    expect(localStore[AUTO_SYNC_SETTINGS_STORAGE_KEY]).toMatchObject({
      enabled: true,
      selectedDatasets: {
        ...DEFAULT_SELECTED_DATASETS,
        memories: true,
        presets: true,
      },
    });
  });

  it('disables skillSources when skills is unchecked to avoid dangling import references', async () => {
    localStore[AUTO_SYNC_SETTINGS_STORAGE_KEY] = {
      enabled: false,
      selectedDatasets: {
        ...DEFAULT_SELECTED_DATASETS,
        skills: true,
        skillSources: true,
      },
      intervalMinutes: 15,
      debounceMs: 15000,
      lastAutoSyncAt: null,
      lastAutoSyncError: null,
    };

    await renderDataSubPage({
      provider: 'webdav',
      url: 'https://dav.example.com/dav/',
      username: 'u',
      password: 'p',
      remotePath: 'backup',
      lastSyncAt: null,
    });

    const skillsBox = container.querySelector<HTMLInputElement>(
      '[data-testid="sync-dataset-skills"]',
    )!;
    const sourcesBox = container.querySelector<HTMLInputElement>(
      '[data-testid="sync-dataset-skillSources"]',
    )!;
    expect(skillsBox.checked).toBe(true);
    expect(sourcesBox.checked).toBe(true);

    await act(async () => {
      skillsBox.click();
    });
    expect(skillsBox.checked).toBe(false);
    expect(sourcesBox.checked).toBe(false);
    expect(container.textContent).toContain('Requires Skills to be enabled');
  });

  it('defaults Workspace Console gdrive-autosync-toggle to unchecked and opts in only on savedPref === 1', () => {
    const previewServer = readFileSync('packages/local-backend/src/preview-server.ts', 'utf8');
    expect(previewServer).toContain('<input id="gdrive-autosync-toggle" type="checkbox" />');
    expect(previewServer).not.toContain(
      '<input id="gdrive-autosync-toggle" type="checkbox" checked />',
    );
    expect(previewServer).toContain(
      "document.getElementById('gdrive-autosync-toggle').checked = savedPref === '1';",
    );
    expect(previewServer).toContain('return toggle ? toggle.checked : false;');
  });

  it('gates background auto-sync alarms and debounced uploads behind explicit opt-in', () => {
    const background = readFileSync('entrypoints/background.ts', 'utf8');
    expect(background).toContain('await chrome.alarms.clear(AUTO_SYNC_ALARM_NAME);');
    expect(background).toContain('scheduleAutoSyncIfEnabled(');
    expect(background).not.toContain("autoSyncScheduler.schedule('committed_state_update')");
    expect(background).not.toContain("autoSyncScheduler.schedule('tool_state_change')");
  });

  it('discloses all six syncable datasets and opt-in auto-sync in English and Chinese privacy policy', () => {
    const policy = readFileSync('docs/chrome-web-store/privacy-policy.md', 'utf8');
    const [english, chinese] = policy.split('# AI Studio++ 隐私政策（中文参考）');
    expect(english).toBeTruthy();
    expect(chinese).toBeTruthy();

    for (const term of [
      'memories',
      'custom skills',
      'skillSources',
      'presets',
      'projectContext',
      'savedItems',
      'opt-in',
    ]) {
      expect(english).toContain(term);
    }
    for (const term of [
      '记忆',
      '自定义技能',
      'skillSources',
      '提示词预设',
      'projectContext',
      'savedItems',
      '默认关闭',
    ]) {
      expect(chinese).toContain(term);
    }
  });
});
