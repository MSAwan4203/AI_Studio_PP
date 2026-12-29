import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diagnosticLogBuffer } from '../core/diagnostics/log-buffer';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import { createDiagnosticsRuntimeHandlers } from '../entrypoints/background/diagnostics-handlers';

const EXTENSION_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'diag-test-runtime',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://diag-test-runtime/sidepanel.html',
  senderOrigin: 'chrome-extension://diag-test-runtime',
  tabId: undefined,
  tabUrl: undefined,
  frameId: undefined,
  documentId: 'diag-doc-1',
  documentLifecycle: 'active',
  documentSessionId: 'diag-doc-1',
};

describe('createDiagnosticsRuntimeHandlers', () => {
  beforeEach(() => {
    diagnosticLogBuffer.clear();
  });

  afterEach(() => {
    diagnosticLogBuffer.clear();
  });

  it('exports diagnostic logs with ISO timestamp, extension version, and buffer snapshot', async () => {
    diagnosticLogBuffer.record({
      level: 'info',
      source: 'tool-runtime',
      message: 'Executed read-only query',
      details: 'tool=github.get_issue',
    });
    diagnosticLogBuffer.record({
      level: 'warn',
      source: 'sync',
      message: 'Retrying transient error',
    });

    const handlers = createDiagnosticsRuntimeHandlers({
      getVersion: () => '1.14.0-test',
    });

    expect(handlers).toHaveLength(1);
    expect(handlers[0].type).toBe('EXPORT_DIAGNOSTIC_LOGS');

    const result = (await handlers[0].handle(
      { type: 'EXPORT_DIAGNOSTIC_LOGS' },
      EXTENSION_CONTEXT,
    )) as {
      exportedAt: string;
      extensionVersion: string;
      entries: ReturnType<typeof diagnosticLogBuffer.snapshot>;
    };

    expect(Number.isNaN(Date.parse(result.exportedAt))).toBe(false);
    expect(result.extensionVersion).toBe('1.14.0-test');
    expect(result.entries).toEqual(diagnosticLogBuffer.snapshot());
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      level: 'info',
      source: 'tool-runtime',
      message: 'Executed read-only query',
      details: 'tool=github.get_issue',
    });
  });
});
