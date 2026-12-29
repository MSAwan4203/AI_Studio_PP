import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import {
  diagnosticLogBuffer,
  type DiagnosticLogBuffer,
} from '../../core/diagnostics/log-buffer';
import { redactDiagnosticEntry } from '../../core/diagnostics/redact';

export interface DiagnosticsRuntimeHandlerDependencies {
  getVersion(): string;
  logBuffer?: Pick<DiagnosticLogBuffer, 'snapshot'>;
}

export function createDiagnosticsRuntimeHandlers(
  dependencies: DiagnosticsRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  const logBuffer = dependencies.logBuffer ?? diagnosticLogBuffer;
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('EXPORT_DIAGNOSTIC_LOGS', () => ({
      exportedAt: new Date().toISOString(),
      extensionVersion: dependencies.getVersion(),
      entries: logBuffer.snapshot().map((entry) => redactDiagnosticEntry(entry)),
    })),
  ]);
}
