import { Component, useId, useState, type ErrorInfo, type ReactNode } from 'react';
import type { LocaleMessageKey, MessageParams } from '../../../core/i18n';
import {
  buildCrashReportFromError,
  formatCrashDiagnosticEntry,
  sendCrashReportViaRuntime,
  type RuntimeCrashReport,
} from '../../../core/diagnostics/crash-capture';
import { useI18n } from '../i18n';
import { sidepanelRuntimeClient } from '../runtime-client';

export type ErrorBoundaryScope = 'root' | 'route' | 'subpage';

export interface ErrorBoundaryProps {
  children?: ReactNode;
  scope: ErrorBoundaryScope;
  /** Localized display name of the failed route/subpage (e.g. "Settings"). */
  viewName?: string;
  /** Machine-readable route identifier shown in technical details (e.g. "/sidepanel/settings"). */
  routePath?: string;
  /** Compact layout for the floating-chat iframe surface without navigation chrome. */
  compact?: boolean;
  /** Optional hook for tests or custom reload behavior. */
  onReload?: () => void;
  /** Optional hook for tests or custom diagnostics export behavior. */
  onExportDiagnostics?: (report: RuntimeCrashReport) => Promise<void>;
  /** Optional hook for tests or custom crash reporting. */
  onReportCrash?: (report: RuntimeCrashReport) => void;
}

interface ErrorBoundaryState {
  crashReport: RuntimeCrashReport | null;
  retryCount: number;
}

const ENGLISH_FALLBACK_COPY = {
  routeTitle: 'This view ran into a problem',
  rootTitle: 'Something went wrong',
  routeDescription:
    '{view} could not load. Your other tabs still work, and a sanitized crash report was saved.',
  subpageDescription:
    '{view} could not load. Other settings tabs still work, and a sanitized crash report was saved.',
  rootDescription:
    'The panel encountered an unexpected error. Reload to restore it, or export diagnostics for troubleshooting.',
  floatingChatDescription:
    'Floating chat ran into a problem. Reload the panel to restore chat, or export diagnostics.',
  defaultViewName: 'This view',
  retry: 'Retry',
  reloadPanel: 'Reload Panel',
  exportDiagnostics: 'Export Diagnostics',
  exporting: 'Exporting...',
  exportFailed: 'Could not download diagnostics.',
  technicalDetails: 'Technical details',
  errorLabel: 'Error',
  routeLabel: 'Route',
  reportIdLabel: 'Report ID',
} as const;

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    crashReport: null,
    retryCount: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      crashReport: buildCrashReportFromError({
        runtime: 'sidepanel',
        kind: 'react-error-boundary',
        error,
        fallbackMessage: 'Unexpected UI render error',
      }),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const context = this.props.routePath || `sidepanel:${this.props.scope}`;
    const report = buildCrashReportFromError({
      runtime: 'sidepanel',
      kind: 'react-error-boundary',
      error,
      fallbackMessage: 'Unexpected UI render error',
      context,
      componentStack: info.componentStack ?? undefined,
      reportId: this.state.crashReport?.reportId,
    });

    this.setState({ crashReport: report });
    console.error(`[AI Studio++] ErrorBoundary (${context}) caught render error:`, error, info);

    const reporter = this.props.onReportCrash ?? sendCrashReportViaRuntime;
    try {
      reporter(report);
    } catch {
      // Never throw inside error boundary reporting.
    }
  }

  private handleRetry = () => {
    this.setState((prev) => ({
      crashReport: null,
      retryCount: prev.retryCount + 1,
    }));
  };

  private handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  render() {
    if (this.state.crashReport) {
      return (
        <ErrorRecoveryFallback
          scope={this.props.scope}
          viewName={this.props.viewName}
          routePath={this.props.routePath ?? `/sidepanel/${this.props.scope}`}
          compact={Boolean(this.props.compact)}
          crashReport={this.state.crashReport}
          onRetry={this.handleRetry}
          onReload={this.handleReload}
          onExportDiagnostics={this.props.onExportDiagnostics}
        />
      );
    }

    return (
      <div key={this.state.retryCount} className="ds-error-boundary-slot">
        {this.props.children}
      </div>
    );
  }
}

interface ErrorRecoveryFallbackProps {
  scope: ErrorBoundaryScope;
  viewName?: string;
  routePath: string;
  compact: boolean;
  crashReport: RuntimeCrashReport;
  onRetry: () => void;
  onReload: () => void;
  onExportDiagnostics?: (report: RuntimeCrashReport) => Promise<void>;
}

function ErrorRecoveryFallback({
  scope,
  viewName,
  routePath,
  compact,
  crashReport,
  onRetry,
  onReload,
  onExportDiagnostics,
}: ErrorRecoveryFallbackProps) {
  const { t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const headingId = useId();
  const detailsPanelId = useId();

  const safeT = (key: LocaleMessageKey, fallback: string, params?: MessageParams): string => {
    try {
      const value = t(key, params);
      if (typeof value === 'string' && value.length > 0 && value !== key) {
        return value;
      }
    } catch {
      // Fall back to safe English copy if i18n fails.
    }
    if (!params) return fallback;
    return fallback.replace(/\{(\w+)\}/g, (_match, name: string) =>
      name in params ? String(params[name]) : `{${name}}`,
    );
  };

  const resolvedViewName =
    viewName?.trim() ||
    safeT('app.errorBoundary.defaultViewName', ENGLISH_FALLBACK_COPY.defaultViewName);

  const isRoot = scope === 'root';
  const title = isRoot
    ? safeT('app.errorBoundary.rootTitle', ENGLISH_FALLBACK_COPY.rootTitle)
    : safeT('app.errorBoundary.routeTitle', ENGLISH_FALLBACK_COPY.routeTitle);

  const description =
    compact && isRoot
      ? safeT(
          'app.errorBoundary.floatingChatDescription',
          ENGLISH_FALLBACK_COPY.floatingChatDescription,
        )
      : isRoot
        ? safeT('app.errorBoundary.rootDescription', ENGLISH_FALLBACK_COPY.rootDescription)
        : scope === 'subpage'
          ? safeT(
              'app.errorBoundary.subpageDescription',
              ENGLISH_FALLBACK_COPY.subpageDescription,
              { view: resolvedViewName },
            )
          : safeT('app.errorBoundary.routeDescription', ENGLISH_FALLBACK_COPY.routeDescription, {
              view: resolvedViewName,
            });

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      if (onExportDiagnostics) {
        await onExportDiagnostics(crashReport);
      } else {
        await downloadDiagnosticsBundle(crashReport);
      }
    } catch {
      setExportError(safeT('app.errorBoundary.exportFailed', ENGLISH_FALLBACK_COPY.exportFailed));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className={`ds-error-boundary-shell${compact ? ' ds-error-boundary-shell-compact' : ''}${isRoot ? ' ds-error-boundary-shell-root' : ''}`}
      data-error-boundary-scope={scope}
      data-error-boundary-compact={compact ? 'true' : 'false'}
    >
      <section aria-labelledby={headingId} className="ds-error-boundary-card" role="alert">
        <div className="ds-error-boundary-icon" aria-hidden="true">
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </div>

        <h2 id={headingId} className="ds-error-boundary-title">
          {title}
        </h2>
        <p className="ds-error-boundary-desc">{description}</p>

        <div className="ds-error-boundary-actions">
          {isRoot ? (
            <button
              type="button"
              data-error-boundary-action="reload"
              className="ds-error-boundary-btn ds-error-boundary-btn-primary"
              onClick={onReload}
            >
              {safeT('app.errorBoundary.reloadPanel', ENGLISH_FALLBACK_COPY.reloadPanel)}
            </button>
          ) : (
            <button
              type="button"
              data-error-boundary-action="retry"
              className="ds-error-boundary-btn ds-error-boundary-btn-primary"
              onClick={onRetry}
            >
              {safeT('app.errorBoundary.retry', ENGLISH_FALLBACK_COPY.retry)}
            </button>
          )}

          <button
            type="button"
            data-error-boundary-action="export"
            className="ds-error-boundary-btn ds-error-boundary-btn-secondary"
            onClick={() => void handleExport()}
            disabled={exporting}
          >
            {exporting
              ? safeT('app.errorBoundary.exporting', ENGLISH_FALLBACK_COPY.exporting)
              : safeT(
                  'app.errorBoundary.exportDiagnostics',
                  ENGLISH_FALLBACK_COPY.exportDiagnostics,
                )}
          </button>
        </div>

        {!isRoot && (
          <div className="ds-error-boundary-secondary-row">
            <button
              type="button"
              data-error-boundary-action="reload"
              className="ds-error-boundary-link-btn"
              onClick={onReload}
            >
              {safeT('app.errorBoundary.reloadPanel', ENGLISH_FALLBACK_COPY.reloadPanel)}
            </button>
          </div>
        )}

        {exportError && (
          <p className="ds-error-boundary-export-error" role="status">
            {exportError}
          </p>
        )}

        <div className="ds-error-boundary-details">
          <button
            type="button"
            className="ds-error-boundary-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={detailsPanelId}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <span>
              {safeT('app.errorBoundary.technicalDetails', ENGLISH_FALLBACK_COPY.technicalDetails)}
            </span>
            <svg
              className={`ds-error-boundary-chevron${detailsOpen ? ' ds-error-boundary-chevron-open' : ''}`}
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {detailsOpen && (
            <div id={detailsPanelId} className="ds-error-boundary-details-panel">
              <p className="ds-error-boundary-details-code">
                {safeT('app.errorBoundary.errorLabel', ENGLISH_FALLBACK_COPY.errorLabel)}:{' '}
                {crashReport.name}: {crashReport.message}
                <br />
                {safeT('app.errorBoundary.routeLabel', ENGLISH_FALLBACK_COPY.routeLabel)}:{' '}
                {routePath}
                <br />
                {safeT('app.errorBoundary.reportIdLabel', ENGLISH_FALLBACK_COPY.reportIdLabel)}:{' '}
                {crashReport.reportId}
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export async function downloadDiagnosticsBundle(fallbackReport: RuntimeCrashReport): Promise<void> {
  const payload = await fetchDiagnosticsPayloadWithFallback(fallbackReport);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `aistudio-pp-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function fetchDiagnosticsPayloadWithFallback(
  fallbackReport: RuntimeCrashReport,
): Promise<Record<string, unknown>> {
  try {
    const response = await sidepanelRuntimeClient.request({ type: 'EXPORT_DIAGNOSTIC_LOGS' });
    if (response && typeof response === 'object' && 'entries' in response) {
      return response as Record<string, unknown>;
    }
  } catch {
    // Fall back to local sanitized crash entry when background messaging is unavailable.
  }

  return {
    exportedAt: new Date().toISOString(),
    extensionVersion: 'unknown',
    fallback: true,
    entries: [
      {
        ...formatCrashDiagnosticEntry(fallbackReport),
        ts: Date.now(),
      },
    ],
  };
}
