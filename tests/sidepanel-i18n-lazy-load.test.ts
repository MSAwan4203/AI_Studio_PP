import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_PREFERENCE_STORAGE_KEY } from '../core/i18n/store';
import {
  I18nProvider,
  resetLocaleCatalogCacheForTests,
  useI18n,
} from '../entrypoints/sidepanel/i18n';

let container: HTMLDivElement;
let root: Root | null;
let storageState: Record<string, unknown>;
let storageListeners: Array<
  (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
>;

function stubChromeStorage(initialPreference?: string) {
  storageState = initialPreference ? { [LOCALE_PREFERENCE_STORAGE_KEY]: initialPreference } : {};
  storageListeners = [];
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storageState[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [k, v] of Object.entries(values)) {
            changes[k] = { oldValue: storageState[k], newValue: v };
            storageState[k] = v;
          }
          for (const listener of storageListeners) {
            listener(changes, 'local');
          }
        }),
      },
      onChanged: {
        addListener: vi.fn(
          (
            listener: (
              changes: Record<string, chrome.storage.StorageChange>,
              areaName: string,
            ) => void,
          ) => {
            storageListeners.push(listener);
          },
        ),
        removeListener: vi.fn(
          (
            listener: (
              changes: Record<string, chrome.storage.StorageChange>,
              areaName: string,
            ) => void,
          ) => {
            storageListeners = storageListeners.filter((item) => item !== listener);
          },
        ),
      },
    },
  });
}

function Probe({ onReady }: { onReady?: (ctx: ReturnType<typeof useI18n>) => void }) {
  const ctx = useI18n();
  onReady?.(ctx);
  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'locale' }, ctx.locale),
    React.createElement('span', { 'data-testid': 'chat' }, ctx.t('app.tabs.chat')),
    React.createElement(
      'button',
      {
        type: 'button',
        onClick: () => void ctx.setPreference(ctx.locale === 'en' ? 'zh-CN' : 'en'),
      },
      'switch',
    ),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resetLocaleCatalogCacheForTests();
  container = document.createElement('div');
  document.body.append(container);
  root = null;
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  container.remove();
  vi.unstubAllGlobals();
});

describe('sidepanel i18n lazy loading', () => {
  it('does not statically import both locale catalogs or core/i18n/index.ts', () => {
    const source = readFileSync('entrypoints/sidepanel/i18n.tsx', 'utf8');
    expect(source).not.toMatch(/import\s+\{[^}]*\}\s+from\s+['"]\.\.\/\.\.\/core\/i18n['"]/);
    expect(source).not.toMatch(
      /import\s+(?!type\b).*from\s+['"]\.\.\/\.\.\/core\/i18n\/resources\//,
    );
    expect(source).toContain("import('../../core/i18n/resources/en')");
    expect(source).toContain("import('../../core/i18n/resources/zh-CN')");
  });

  it('loads the active English catalog and switches cleanly to Chinese', async () => {
    stubChromeStorage('en');

    await act(async () => {
      root = createRoot(container);
      root.render(React.createElement(I18nProvider, null, React.createElement(Probe)));
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe('en');
      expect(container.querySelector('[data-testid="chat"]')?.textContent).toBe('Chat');
    });

    const button = container.querySelector('button');
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe('zh-CN');
      expect(container.querySelector('[data-testid="chat"]')?.textContent).toBe('对话');
    });
  });

  it('loads the active Chinese catalog directly when preference is zh-CN', async () => {
    stubChromeStorage('zh-CN');

    await act(async () => {
      root = createRoot(container);
      root.render(React.createElement(I18nProvider, null, React.createElement(Probe)));
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="locale"]')?.textContent).toBe('zh-CN');
      expect(container.querySelector('[data-testid="chat"]')?.textContent).toBe('对话');
    });
  });
});
