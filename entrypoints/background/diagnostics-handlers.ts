import {
  definePayloadlessRuntimeCommandHandler,
  defineRuntimeCommandHandler,
  type RuntimeCommandHandler,
} from '../../core/messaging/runtime-command-registry';
import {
  RUNTIME_BOUNDARY_ERROR_CODES,
  RuntimeBoundaryError,
} from '../../core/messaging/runtime-boundary';
import {
  createCrashRateLimiter,
  decodeRuntimeCrashReport,
  recordCrashToBuffer,
  type CrashRateLimiter,
} from '../../core/diagnostics/crash-capture';
import {
  diagnosticLogBuffer,
  type DiagnosticLogBuffer,
} from '../../core/diagnostics/log-buffer';

export interface DiagnosticsRuntimeHandlerDependencies {
  getVersion(): string;
  buffer?: DiagnosticLogBuffer;
  crashRateLimiter?: CrashRateLimiter;
}

export function createDiagnosticsRuntimeHandlers(
  dependencies: DiagnosticsRuntimeHandlerDependencies,
): readonly RuntimeCommandHandler[] {
  const buffer = dependencies.buffer ?? diagnosticLogBuffer;
  const crashRateLimiter = dependencies.crashRateLimiter ?? createCrashRateLimiter();

  return Object.freeze([
    definePayloadlessRuntimeCommandHandler('EXPORT_DIAGNOSTIC_LOGS', () => ({
      exportedAt: new Date().toISOString(),
      extensionVersion: dependencies.getVersion(),
      entries: buffer.snapshot(),
    })),
    defineRuntimeCommandHandler({
      type: 'REPORT_RUNTIME_CRASH',
      decode(message) {
        const report = decodeRuntimeCrashReport(message.payload);
        if (!report) {
          throw new RuntimeBoundaryError(
            RUNTIME_BOUNDARY_ERROR_CODES.invalidMessage,
            'REPORT_RUNTIME_CRASH requires a valid sanitized crash payload.',
          );
        }
        return report;
      },
      handle(report) {
        recordCrashToBuffer(buffer, report, crashRateLimiter);
        return { ok: true };
      },
    }),
  ]);
}
