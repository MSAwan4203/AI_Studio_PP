import {
  diagnosticLogBuffer,
  type DiagnosticLogBuffer,
} from '../../core/diagnostics/log-buffer';
import { formatDiagnosticError, redactDiagnosticText } from '../../core/diagnostics/redact';
import type { LocalBackendDiagnosticsResponse } from '../../core/local-backend/client';
import type { DiagnosticExportEnvironment } from '../../core/messaging/background-runtime-contracts';
import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import { getCurrentPlatformEnvironment } from '../../core/platform';
import { defineBackgroundPayloadRuntimeCommandHandler } from './runtime-handler';

export interface DiagnosticsRuntimeHandlerDependencies {
  getVersion(): string;
  buffer?: DiagnosticLogBuffer;
  getEnvironment?(): DiagnosticExportEnvironment;
  fetchLocalBackendDiagnostics?(): Promise<LocalBackendDiagnosticsResponse>;
}

function collectDefaultEnvironment(): DiagnosticExportEnvironment {
  const platform = getCurrentPlatformEnvironment();
  const env: DiagnosticExportEnvironment = { platform };
  if (typeof navigator !== 'undefined') {
    if (typeof navigator.userAgent === 'string' && navigator.userAgent.trim()) {
      env.userAgent = redactDiagnosticText(navigator.userAgent, 240);
    }
    if (typeof navigator.language === 'string' && navigator.language.trim()) {
      env.language = redactDiagnosticText(navigator.language, 32);
    }
  }
  return env;
}

async function resolveLocalBackendDiagnostics(
  fetcher?: () => Promise<LocalBackendDiagnosticsResponse>,
): Promise<LocalBackendDiagnosticsResponse> {
  if (!fetcher) {
    return {
      ok: false,
      reachable: false,
      authorized: false,
      entries: [],
      error: 'Local backend diagnostics fetcher not configured.',
    };
  }
  try {
    return await fetcher();
  } catch (error) {
    return {
      ok: false,
      reachable: false,
      authorized: false,
      entries: [],
      error: formatDiagnosticError(error),
    };
  }
}

export function createDiagnosticsRuntimeHandlers(
  dependencies: DiagnosticsRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  const buffer = dependencies.buffer ?? diagnosticLogBuffer;

  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('EXPORT_DIAGNOSTIC_LOGS', async () => {
      await buffer.hydrate();
      const [localBackend] = await Promise.all([
        resolveLocalBackendDiagnostics(dependencies.fetchLocalBackendDiagnostics),
      ]);
      const environment = dependencies.getEnvironment
        ? dependencies.getEnvironment()
        : collectDefaultEnvironment();

      return {
        exportedAt: new Date().toISOString(),
        extensionVersion: dependencies.getVersion(),
        environment,
        entries: buffer.snapshot(),
        localBackend,
      };
    }),
    defineBackgroundPayloadRuntimeCommandHandler('RECORD_DIAGNOSTIC_LOGS', (payload) => {
      if (payload.entries.length > 0) {
        buffer.recordBatch(payload.entries);
      }
      return { ok: true as const };
    }),
  ]);
}
