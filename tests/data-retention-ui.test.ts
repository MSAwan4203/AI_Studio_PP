// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETENTION_POLICY_STORAGE_KEY } from '../core/privacy/retention-policy';
import DataSubPage from '../entrypoints/sidepanel/components/settings/DataSubPage';
import { I18nProvider } from '../entrypoints/sidepanel/i18n';
import type { SettingsState } from '../entrypoints/sidepanel/controllers/useSettingsController';

let container: HTMLDivElement;
let root: Root | null;
let storage: Record<string, unknown>;
let sendMessage: ReturnType<typeof vi.fn>;

function createStubSettingsState(): SettingsState {
  return {
    syncConfig: {
      provider: 'webdav',
      url: '',
      username: '',
      password: '',
      remotePath: 'DeepSeekPP',
      lastSyncAt: null,
    },
    syncBusy: false,
    syncStatus: 'idle',
    syncMessage: '',
    syncRedirectUri: null,
    memoryCount: 5,
    captureSyncTarget: vi.fn(),
    updateSyncField: vi.fn(),
    switchSyncProvider: vi.fn(),
    handleTestSync: vi.fn(),
    handleUploadSync: vi.fn(),
    handleDownloadSync: vi.fn(),
    handleAuthorizeSync: vi.fn(),
    handleExport: vi.fn(),
    handleExportLogs: vi.fn(async () => {}),
    handleImport: vi.fn(),
    handleClearAllMemories: vi.fn(async () => {}),
  } as unknown as SettingsState;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = null;
  storage = { deepseek_pp_locale: 'en' };
  sendMessage = vi.fn(async (message: { type?: string }) => {
    if (message.type === 'CLEAR_TOOL_CALL_HISTORY') return { ok: true };
    if (message.type === 'CLEAR_USAGE_STATS') return { ok: true };
    return { ok: true };
  });

  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => (
          Object.prototype.hasOwnProperty.call(storage, key) ? { [key]: storage[key] } : {}
        )),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(storage, values);
        }),
        remove: vi.fn(async (key: string) => {
          delete storage[key];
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
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('DataSubPage retention UI', () => {
  it('renders all 5 retention categories, persists TTL changes, and purges after confirmation', async () => {
    const state = createStubSettingsState();
    await act(async () => {
      root = createRoot(container);
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(DataSubPage, { state }),
        ),
      );
    });
    await flushMicrotasks();

    const selects = Array.from(container.querySelectorAll('select'));
    expect(selects).toHaveLength(5);
    expect(selects.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Tool history',
      'Artifacts',
      'Automation runs',
      'Usage metrics',
      'Stale memories',
    ]);

    // Update Tool history TTL to 7d.
    const toolHistorySelect = selects[0] as HTMLSelectElement;
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        'value',
      )?.set;
      valueSetter?.call(toolHistorySelect, '7d');
      toolHistorySelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushMicrotasks();

    expect(storage[RETENTION_POLICY_STORAGE_KEY]).toMatchObject({
      version: 1,
      categories: { toolHistory: '7d' },
    });
    expect(container.textContent).toContain('Retention policy updated');

    // Click Purge now on Tool history, confirm dialog, and verify runtime clear + banner.
    const purgeButtons = Array.from(container.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Purge now',
    );
    expect(purgeButtons).toHaveLength(5);

    await act(async () => {
      purgeButtons[0].click();
    });
    await flushMicrotasks();

    // Confirm modal should be rendered; click its confirm button.
    const dialogConfirmButton = Array.from(document.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Purge now' && !purgeButtons.includes(btn),
    );
    expect(dialogConfirmButton).toBeTruthy();

    await act(async () => {
      dialogConfirmButton!.click();
    });
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEAR_TOOL_CALL_HISTORY' });
    expect(container.textContent).toContain('Tool history cleared');
  });
});
