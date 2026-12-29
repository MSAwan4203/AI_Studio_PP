import {
  definePayloadlessRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import { diagnosticLogBuffer } from '../../core/diagnostics/log-buffer';

export interface DiagnosticsRuntimeHandlerDependencies {
  getVersion(): string;
}

function sanitizeErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .slice(0, 500);
}

export function reportBackgroundError(code: string, error: unknown): void {
  const detail = sanitizeErrorDetail(error);
  diagnosticLogBuffer.record({
    level: 'error',
    source: 'background',
    message: code,
    details: detail,
  });
  console.error(`[DeepSeek++] ${code}: ${detail}`, error);
}

export function createDiagnosticsRuntimeHandlers(
  dependencies: DiagnosticsRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('EXPORT_DIAGNOSTIC_LOGS', () => ({
      exportedAt: new Date().toISOString(),
      extensionVersion: dependencies.getVersion(),
      entries: diagnosticLogBuffer.snapshot(),
    })),
  ]);
}
