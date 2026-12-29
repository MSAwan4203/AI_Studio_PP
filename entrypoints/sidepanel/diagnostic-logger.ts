import type { DiagnosticClientLogger } from '../../core/diagnostics/client-logger';

let loggerPromise: Promise<DiagnosticClientLogger> | null = null;

function loadLogger(): Promise<DiagnosticClientLogger> {
  if (!loggerPromise) {
    loggerPromise = import('../../core/diagnostics/client-logger').then(
      ({ createDiagnosticClientLogger }) => {
        const isFloatingChatSurface =
          typeof window !== 'undefined' &&
          new URLSearchParams(window.location.search).get('surface') === 'floating-chat';
        return createDiagnosticClientLogger({
          context: isFloatingChatSurface ? 'floating-chat' : 'sidepanel',
          defaultSource: isFloatingChatSurface ? 'floating-chat' : 'sidepanel',
        });
      },
    );
  }
  return loggerPromise;
}

export const sidepanelDiagnosticLogger = {
  installGlobalErrorListeners() {
    void loadLogger().then((logger) => logger.installGlobalErrorListeners());
  },
  error(message: string, errorOrDetails?: unknown, source?: string) {
    void loadLogger().then((logger) => logger.error(message, errorOrDetails, source));
  },
  warn(message: string, details?: string, source?: string) {
    void loadLogger().then((logger) => logger.warn(message, details, source));
  },
  flush(): Promise<void> {
    if (!loggerPromise) return Promise.resolve();
    return loggerPromise.then((logger) => logger.flush());
  },
};
