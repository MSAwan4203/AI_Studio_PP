import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeCrashReport } from '../core/diagnostics/crash-capture';
import ErrorBoundary from '../entrypoints/sidepanel/components/ErrorBoundary';
import { RichMessageErrorBoundary } from '../entrypoints/sidepanel/components/ChatMessage';

let container: HTMLDivElement;
let root: Root | null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function Bomb({
  shouldThrow,
  message = 'Render failed',
}: {
  shouldThrow: boolean | (() => boolean);
  message?: string;
}) {
  const fails = typeof shouldThrow === 'function' ? shouldThrow() : shouldThrow;
  if (fails) {
    throw new Error(message);
  }
  return React.createElement('div', { 'data-testid': 'healthy-view' }, 'Recovered content');
}

function ShellHarness({
  getFailSettings,
  onReportCrash,
  onExportDiagnostics,
}: {
  getFailSettings: () => boolean;
  onReportCrash: (report: RuntimeCrashReport) => void;
  onExportDiagnostics: () => Promise<void>;
}) {
  const [tab, setTab] = useState<'settings' | 'chat'>('settings');
  return React.createElement(
    'div',
    null,
    React.createElement(
      'nav',
      { 'aria-label': 'Primary' },
      React.createElement('button', { type: 'button', onClick: () => setTab('chat') }, 'Chat'),
      React.createElement(
        'button',
        { type: 'button', onClick: () => setTab('settings') },
        'Settings',
      ),
    ),
    React.createElement(
      ErrorBoundary,
      {
        key: tab,
        scope: 'route',
        viewName: tab === 'settings' ? 'Settings' : 'Chat',
        routePath: `/sidepanel/${tab}`,
        onReportCrash,
        onExportDiagnostics,
      },
      tab === 'settings'
        ? React.createElement(Bomb, {
            shouldThrow: getFailSettings,
            message: 'SETTINGS_HYDRATION_FAILED with sk-live1234567890abcdef',
          })
        : React.createElement('div', { 'data-testid': 'chat-view' }, 'Chat works'),
    ),
  );
}

describe('Layered ErrorBoundary recovery and diagnostics', () => {
  it('isolates a route crash, keeps sibling navigation interactive, and resets on Retry or tab switch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reported: RuntimeCrashReport[] = [];
    const exportSpy = vi.fn().mockResolvedValue(undefined);
    let failSettings = true;

    await act(async () => {
      root?.render(
        React.createElement(ShellHarness, {
          getFailSettings: () => failSettings,
          onReportCrash: (report) => reported.push(report),
          onExportDiagnostics: exportSpy,
        }),
      );
    });

    // Recovery card is displayed with localized copy and technical details collapsed by default.
    expect(container.querySelector('[data-error-boundary-scope="route"]')).not.toBeNull();
    expect(container.textContent).toContain('Settings');
    expect(reported).toHaveLength(1);
    expect(reported[0]?.message).not.toContain('sk-live1234567890abcdef');
    expect(reported[0]?.message).toContain('[REDACTED_KEY]');

    // Expand technical details.
    const detailsToggle = container.querySelector<HTMLButtonElement>(
      '.ds-error-boundary-details-toggle',
    );
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      detailsToggle?.click();
    });
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('/sidepanel/settings');
    expect(container.textContent).toContain(reported[0]!.reportId);

    // Export Diagnostics button triggers export handler.
    const exportBtn = container.querySelector<HTMLButtonElement>(
      '[data-error-boundary-action="export"]',
    );
    await act(async () => {
      exportBtn?.click();
    });
    expect(exportSpy).toHaveBeenCalledTimes(1);

    // Switching to another tab keeps nav interactive and mounts healthy view.
    const chatTabBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('nav button')).find(
      (b) => b.textContent === 'Chat',
    );
    await act(async () => {
      chatTabBtn?.click();
    });
    expect(container.querySelector('[data-testid="chat-view"]')?.textContent).toBe('Chat works');

    // Switch back to Settings (still failing), then fix and click Retry.
    const settingsTabBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('nav button'),
    ).find((b) => b.textContent === 'Settings');
    await act(async () => {
      settingsTabBtn?.click();
    });
    expect(container.querySelector('[data-error-boundary-scope="route"]')).not.toBeNull();

    failSettings = false;
    const retryBtn = container.querySelector<HTMLButtonElement>(
      '[data-error-boundary-action="retry"]',
    );
    await act(async () => {
      retryBtn?.click();
    });
    expect(container.querySelector('[data-testid="healthy-view"]')?.textContent).toBe(
      'Recovered content',
    );
  });

  it('renders root-level recovery view with Reload Panel and Export Diagnostics even without I18nProvider', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reloadSpy = vi.fn();
    const exportSpy = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root?.render(
        React.createElement(
          ErrorBoundary,
          {
            scope: 'root',
            routePath: '/floating-chat',
            compact: true,
            onReload: reloadSpy,
            onExportDiagnostics: exportSpy,
            onReportCrash: () => {},
          },
          React.createElement(Bomb, { shouldThrow: true, message: 'Provider boot failed' }),
        ),
      );
    });

    const shell = container.querySelector('[data-error-boundary-scope="root"]');
    expect(shell?.getAttribute('data-error-boundary-compact')).toBe('true');

    const reloadBtn = container.querySelector<HTMLButtonElement>(
      '[data-error-boundary-action="reload"]',
    );
    expect(reloadBtn).not.toBeNull();
    await act(async () => {
      reloadBtn?.click();
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    const exportBtn = container.querySelector<HTMLButtonElement>(
      '[data-error-boundary-action="export"]',
    );
    expect(exportBtn).not.toBeNull();
    await act(async () => {
      exportBtn?.click();
    });
    expect(exportSpy).toHaveBeenCalledTimes(1);
  });

  it('forwards sanitized crash entries from RichMessageErrorBoundary without leaking message text', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reported: RuntimeCrashReport[] = [];

    await act(async () => {
      root?.render(
        React.createElement(
          RichMessageErrorBoundary,
          {
            text: 'Sensitive user assistant message payload DO_NOT_LEAK',
            onReportCrash: (report) => reported.push(report),
          },
          React.createElement(Bomb, {
            shouldThrow: true,
            message: 'Markdown parse crash Bearer secret_token_value',
          }),
        ),
      );
    });

    expect(container.querySelector('[data-rich-message-fallback="plain-text"]')?.textContent).toBe(
      'Sensitive user assistant message payload DO_NOT_LEAK',
    );
    expect(reported).toHaveLength(1);
    expect(reported[0]?.context).toBe('rich-message-markdown');
    expect(reported[0]?.message).not.toContain('secret_token_value');
    expect(JSON.stringify(reported[0])).not.toContain('DO_NOT_LEAK');
  });
});
