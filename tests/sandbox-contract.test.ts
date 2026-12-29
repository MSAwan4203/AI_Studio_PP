import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeWorkerMessage = {
  runId?: string;
  code?: string;
  input?: string;
  outputLimit?: number;
  pyodideBaseUrl?: string;
};

const fakePythonWorkers = vi.hoisted(() => {
  const instances: Array<{
    posted: FakeWorkerMessage[];
    terminated: boolean;
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    postMessage: (data: FakeWorkerMessage) => void;
    terminate: () => void;
    emitMessage: (data: unknown) => void;
    emitError: (message: string) => void;
  }> = [];

  class MockPythonWorker {
    posted: FakeWorkerMessage[] = [];
    terminated = false;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;

    constructor() {
      instances.push(this);
    }

    postMessage(data: FakeWorkerMessage): void {
      this.posted.push(data);
    }

    terminate(): void {
      this.terminated = true;
    }

    emitMessage(data: unknown): void {
      this.onmessage?.({ data } as MessageEvent);
    }

    emitError(message: string): void {
      this.onerror?.({ message } as ErrorEvent);
    }
  }

  return { instances, MockPythonWorker };
});

vi.mock('../core/sandbox/python-worker?worker&inline', () => ({
  default: fakePythonWorkers.MockPythonWorker,
}));

import {
  PYTHON_WORKER_IDLE_MS,
  runWorkerSandbox,
  terminateWarmPythonWorker,
} from '../core/sandbox/worker-runner';
import {
  executeSandboxToolCall,
  isTrustedSandboxMessageEvent,
  normalizeSandboxBoundaryRequest,
  normalizeSandboxExecutionResult,
  normalizeSandboxRunRequest,
  parseSandboxEnvelope,
  readSandboxRequestId,
  SANDBOX_FRAME_TARGET_ORIGIN,
  SANDBOX_MESSAGE_TYPES,
  SANDBOX_OFFSCREEN_PORT,
} from '../core/sandbox';
import { decodeToolRuntimePayload } from '../core/messaging/tool-runtime-request-codec';
import type { ToolCall } from '../core/tool/types';
import {
  SANDBOX_BOUNDARY_REGRESSION_CASES,
  SANDBOX_ENVELOPE_TYPES,
  SANDBOX_ERROR_CODES,
  SANDBOX_EXECUTION_RESULT,
  SANDBOX_LEGAL_ENVELOPES,
  SANDBOX_NORMALIZATION_CASES,
  SANDBOX_REJECTED_REQUESTS,
} from './fixtures/runtime-contract/sandbox';

const sandboxSources = [
  'core/sandbox/tool.ts',
  'core/sandbox/worker-runner.ts',
  'core/sandbox/python-worker.ts',
  'entrypoints/background.ts',
  'entrypoints/sandbox-offscreen/main.ts',
  'entrypoints/sandbox-runner/main.ts',
].map((path) => readFileSync(path, 'utf8'));
const combinedSandboxSource = sandboxSources.join('\n');

describe('sandbox compatibility contract', () => {
  it.each(SANDBOX_NORMALIZATION_CASES)('normalizes legal request: $name', ({ input, output }) => {
    expect(normalizeSandboxRunRequest(input)).toEqual(output);
  });

  it('accepts exactly 30000 UTF-8 bytes and rejects the next multibyte character', () => {
    expect(new TextEncoder().encode('界'.repeat(10_000))).toHaveLength(30_000);
    expect(
      normalizeSandboxRunRequest({
        language: 'javascript',
        code: '界'.repeat(10_000),
      }).code,
    ).toHaveLength(10_000);
    expect(() =>
      normalizeSandboxRunRequest({
        language: 'javascript',
        code: '界'.repeat(10_001),
      }),
    ).toThrow('code is too large; max 30000 bytes');
  });

  it.each(SANDBOX_REJECTED_REQUESTS)('rejects malformed request: $name', ({ input, error }) => {
    expect(() => normalizeSandboxRunRequest(input)).toThrow(error);
  });

  it('preserves successful ToolResult identity across the injected runtime', async () => {
    const result = await executeSandboxToolCall(
      {
        async runSandbox(request) {
          expect(request).toEqual({
            language: 'javascript',
            code: 'return 42;',
            input: undefined,
            timeoutMs: 5_000,
          });
          return {
            ok: SANDBOX_EXECUTION_RESULT.ok,
            summary: 'Sandbox executed',
            detail: SANDBOX_EXECUTION_RESULT.result,
            output: SANDBOX_EXECUTION_RESULT,
          };
        },
      },
      sandboxCall('sandbox_run', { language: 'javascript', code: 'return 42;' }),
      'en',
    );

    expect(result).toEqual({
      ok: true,
      summary: 'Sandbox executed',
      detail: '42',
      output: SANDBOX_EXECUTION_RESULT,
      name: 'sandbox_run',
      provider: {
        kind: 'local',
        id: 'sandbox',
        displayName: 'Browser Sandbox',
        transport: 'in_process',
      },
      descriptorId: undefined,
    });
  });

  it('preserves explicit tool, runtime, and invalid-request error codes', async () => {
    const unsupported = await executeSandboxToolCall(null, sandboxCall('not_sandbox', {}), 'en');
    const unavailable = await executeSandboxToolCall(
      null,
      sandboxCall('sandbox_run', {
        language: 'javascript',
        code: 'return 42;',
      }),
      'en',
    );
    const invalid = await executeSandboxToolCall(
      {
        async runSandbox() {
          throw new Error('must not execute invalid input');
        },
      },
      sandboxCall('sandbox_run', { language: 'ruby', code: 'puts 42' }),
      'en',
    );

    expect(unsupported).toMatchObject({
      ok: false,
      error: { code: 'sandbox_tool_unsupported', retryable: false },
    });
    expect(unavailable).toMatchObject({
      ok: false,
      error: { code: 'sandbox_runtime_unavailable', retryable: false },
    });
    expect(invalid).toMatchObject({
      ok: false,
      error: { code: 'sandbox_invalid_request', retryable: false },
    });
  });

  it('enumerates every multi-hop envelope and stable sandbox error code', () => {
    expect(SANDBOX_OFFSCREEN_PORT).toBe(SANDBOX_ENVELOPE_TYPES.backgroundPort.port);
    expect(SANDBOX_MESSAGE_TYPES).toEqual({
      offscreenRun: SANDBOX_ENVELOPE_TYPES.backgroundPort.request,
      offscreenResult: SANDBOX_ENVELOPE_TYPES.backgroundPort.response,
      frameRun: SANDBOX_ENVELOPE_TYPES.frame.request,
      frameResult: SANDBOX_ENVELOPE_TYPES.frame.response,
      htmlLog: SANDBOX_ENVELOPE_TYPES.html.log,
      htmlError: SANDBOX_ENVELOPE_TYPES.html.error,
      htmlDone: SANDBOX_ENVELOPE_TYPES.html.done,
    });
    expect(SANDBOX_LEGAL_ENVELOPES.map((envelope) => envelope.type)).toEqual(
      Object.values(SANDBOX_MESSAGE_TYPES),
    );
    for (const envelope of SANDBOX_LEGAL_ENVELOPES) {
      expect(parseSandboxEnvelope(envelope, envelope.type)).toEqual(envelope);
    }
    expect(parseSandboxEnvelope(null, SANDBOX_MESSAGE_TYPES.frameRun)).toBeNull();
    expect(parseSandboxEnvelope([], SANDBOX_MESSAGE_TYPES.frameRun)).toBeNull();
    expect(
      parseSandboxEnvelope(
        { type: 'UNKNOWN', requestId: 'sandbox-contract-1' },
        SANDBOX_MESSAGE_TYPES.frameRun,
      ),
    ).toBeNull();
    expect(
      parseSandboxEnvelope(
        { type: SANDBOX_MESSAGE_TYPES.frameRun, requestId: 7 },
        SANDBOX_MESSAGE_TYPES.frameRun,
      ),
    ).toBeNull();
    expect(
      parseSandboxEnvelope(
        {
          type: SANDBOX_MESSAGE_TYPES.offscreenResult,
          requestId: 'stale',
          result: SANDBOX_EXECUTION_RESULT,
        },
        SANDBOX_MESSAGE_TYPES.offscreenResult,
        'sandbox-contract-1',
      ),
    ).toBeNull();

    const sourceErrorCodes = new Set(
      [...combinedSandboxSource.matchAll(/['"](sandbox_[a-z_]+)['"]/g)]
        .map((match) => match[1])
        .filter((code) => code !== 'sandbox_run'),
    );
    expect(sourceErrorCodes).toEqual(new Set(SANDBOX_ERROR_CODES));
  });

  it('closes divergent validators and permissive result normalization gaps', () => {
    expect(SANDBOX_BOUNDARY_REGRESSION_CASES.map((gap) => gap.target)).toEqual([
      'explicit-strip-at-T2.1-boundary',
      'shared-sandbox-boundary-at-T2.1',
      'explicit-invalid-result-at-T2.1-boundary',
      'opaque-sandbox-origin-policy-at-T2.1',
      'reject-malformed-envelope-at-T2.1-boundary',
      'reject-malformed-envelope-at-T2.1-boundary',
    ]);
    expect(normalizeSandboxRunRequest(SANDBOX_BOUNDARY_REGRESSION_CASES[0].input)).toEqual({
      language: 'javascript',
      code: 'return 42;',
      input: undefined,
      timeoutMs: 5_000,
    });
    expect(() =>
      normalizeSandboxBoundaryRequest(SANDBOX_BOUNDARY_REGRESSION_CASES[1].input.payload, {
        invalidLanguage: 'invalid language',
        invalidCode: 'invalid code',
      }),
    ).toThrow('code is too large; max 30000 bytes');
    expect(() =>
      normalizeSandboxExecutionResult(SANDBOX_BOUNDARY_REGRESSION_CASES[2].input),
    ).toThrow('Invalid sandbox execution result.');
    expect(SANDBOX_FRAME_TARGET_ORIGIN).toBe(
      SANDBOX_BOUNDARY_REGRESSION_CASES[3].input.targetOrigin,
    );
    expect(
      parseSandboxEnvelope(
        SANDBOX_BOUNDARY_REGRESSION_CASES[4].input,
        SANDBOX_MESSAGE_TYPES.frameRun,
      ),
    ).toBeNull();
    expect(
      parseSandboxEnvelope(
        SANDBOX_BOUNDARY_REGRESSION_CASES[5].input,
        SANDBOX_MESSAGE_TYPES.offscreenResult,
      ),
    ).toBeNull();
  });

  it('keeps opaque-origin sending bounded by exact source and origin checks', () => {
    const source = {};
    expect(SANDBOX_FRAME_TARGET_ORIGIN).toBe('*');
    expect(isTrustedSandboxMessageEvent(source, source, 'null', 'null')).toBe(true);
    expect(isTrustedSandboxMessageEvent({}, source, 'null', 'null')).toBe(false);
    expect(isTrustedSandboxMessageEvent(source, source, 'https://example.test', 'null')).toBe(
      false,
    );
  });

  it.each([
    [
      'run without payload',
      { type: SANDBOX_MESSAGE_TYPES.offscreenRun, requestId: 'bad-1' },
      SANDBOX_MESSAGE_TYPES.offscreenRun,
    ],
    [
      'result with negative duration',
      {
        type: SANDBOX_MESSAGE_TYPES.offscreenResult,
        requestId: 'bad-2',
        result: { ...SANDBOX_EXECUTION_RESULT, durationMs: -1 },
      },
      SANDBOX_MESSAGE_TYPES.offscreenResult,
    ],
    [
      'HTML log with non-string value',
      {
        type: SANDBOX_MESSAGE_TYPES.htmlLog,
        requestId: 'bad-3',
        level: 'log',
        values: [{}],
      },
      SANDBOX_MESSAGE_TYPES.htmlLog,
    ],
    [
      'HTML error without message',
      {
        type: SANDBOX_MESSAGE_TYPES.htmlError,
        requestId: 'bad-4',
      },
      SANDBOX_MESSAGE_TYPES.htmlError,
    ],
    [
      'HTML done without serialized document',
      {
        type: SANDBOX_MESSAGE_TYPES.htmlDone,
        requestId: 'bad-5',
        title: '',
        text: '',
      },
      SANDBOX_MESSAGE_TYPES.htmlDone,
    ],
  ] as const)('rejects malformed nested sandbox envelope: %s', (_name, message, type) => {
    expect(readSandboxRequestId(message, type)).toBe(message.requestId);
    expect(parseSandboxEnvelope(message, type)).toBeNull();
  });

  it('validates Pyodide asset URLs at the frame execution boundary', () => {
    expect(
      normalizeSandboxBoundaryRequest(
        {
          language: 'python',
          code: 'print(42)',
          pyodideBaseUrl: 'chrome-extension://contract/pyodide/',
        },
        {
          invalidLanguage: 'invalid language',
          invalidCode: 'invalid code',
          includePyodideBaseUrl: true,
          pyodideOrigin: 'chrome-extension://contract',
        },
      ),
    ).toEqual({
      language: 'python',
      code: 'print(42)',
      input: undefined,
      timeoutMs: 15_000,
      pyodideBaseUrl: 'chrome-extension://contract/pyodide/',
    });

    for (const pyodideBaseUrl of [
      'https://example.test/pyodide/',
      'chrome-extension://other/pyodide/',
      'chrome-extension://contract/other/',
      'chrome-extension://contract/pyodide/?override=1',
    ]) {
      expect(() =>
        normalizeSandboxBoundaryRequest(
          {
            language: 'python',
            code: 'print(42)',
            pyodideBaseUrl,
          },
          {
            invalidLanguage: 'invalid language',
            invalidCode: 'invalid code',
            includePyodideBaseUrl: true,
            pyodideOrigin: 'chrome-extension://contract',
          },
        ),
      ).toThrow('Pyodide base URL is invalid.');
    }
  });

  it('normalizes RUN_ARTIFACT_CODE at the typed handler boundary', () => {
    expect(
      decodeToolRuntimePayload('RUN_ARTIFACT_CODE', {
        language: 'javascript',
        code: 'return 42;',
      }),
    ).toEqual({
      ok: true,
      payload: {
        language: 'javascript',
        code: 'return 42;',
        input: undefined,
        timeoutMs: 5_000,
      },
    });
    expect(
      decodeToolRuntimePayload('RUN_ARTIFACT_CODE', {
        language: 'ruby',
        code: 'puts 42',
      }),
    ).toMatchObject({
      ok: false,
      detail: 'language must be javascript, typescript, python, or html',
    });
  });
});

describe('warm serialized Python worker lifecycle (SB-004)', () => {
  const pyodideBaseUrl = 'chrome-extension://contract/pyodide/';

  beforeEach(() => {
    vi.useFakeTimers();
    fakePythonWorkers.instances.length = 0;
    vi.stubGlobal('Worker', fakePythonWorkers.MockPythonWorker);
    terminateWarmPythonWorker();
  });

  afterEach(() => {
    terminateWarmPythonWorker();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reuses one warm PythonWorker across consecutive calls and attaches distinct runIds', async () => {
    const firstPromise = runWorkerSandbox({
      language: 'python',
      code: 'print(1)',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    expect(fakePythonWorkers.instances).toHaveLength(1);
    const worker = fakePythonWorkers.instances[0];
    expect(worker.posted).toHaveLength(1);
    const firstRunId = worker.posted[0].runId;
    expect(typeof firstRunId).toBe('string');
    expect(firstRunId?.length).toBeGreaterThan(0);

    worker.emitMessage({
      runId: firstRunId,
      ok: true,
      stdout: '1',
      stderr: '',
      result: '',
      truncated: false,
    });
    const firstResult = await firstPromise;
    expect(firstResult).toMatchObject({ ok: true, stdout: '1', stderr: '', truncated: false });
    expect(worker.terminated).toBe(false);

    const secondPromise = runWorkerSandbox({
      language: 'python',
      code: 'print(2)',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    expect(fakePythonWorkers.instances).toHaveLength(1);
    expect(worker.posted).toHaveLength(2);
    const secondRunId = worker.posted[1].runId;
    expect(secondRunId).not.toBe(firstRunId);

    worker.emitMessage({
      runId: secondRunId,
      ok: true,
      stdout: '2',
      stderr: '',
      result: '',
      truncated: false,
    });
    const secondResult = await secondPromise;
    expect(secondResult).toMatchObject({ ok: true, stdout: '2', stderr: '', truncated: false });
    expect(worker.terminated).toBe(false);
  });

  it('serializes simultaneous Python calls in FIFO order on a single worker', async () => {
    const firstPromise = runWorkerSandbox({
      language: 'python',
      code: 'first()',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    const secondPromise = runWorkerSandbox({
      language: 'python',
      code: 'second()',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });

    expect(fakePythonWorkers.instances).toHaveLength(1);
    const worker = fakePythonWorkers.instances[0];
    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0].code).toBe('first()');

    worker.emitMessage({
      runId: worker.posted[0].runId,
      ok: true,
      stdout: 'first',
      stderr: '',
      result: '1',
      truncated: false,
    });
    expect(await firstPromise).toMatchObject({ ok: true, stdout: 'first', result: '1' });

    expect(fakePythonWorkers.instances).toHaveLength(1);
    expect(worker.posted).toHaveLength(2);
    expect(worker.posted[1].code).toBe('second()');

    worker.emitMessage({
      runId: worker.posted[1].runId,
      ok: true,
      stdout: 'second',
      stderr: '',
      result: '2',
      truncated: false,
    });
    expect(await secondPromise).toMatchObject({ ok: true, stdout: 'second', result: '2' });
  });

  it('enforces timeoutMs for queued calls waiting behind a slow active run', async () => {
    const slowPromise = runWorkerSandbox({
      language: 'python',
      code: 'slow()',
      timeoutMs: 10_000,
      pyodideBaseUrl,
    });
    const queuedPromise = runWorkerSandbox({
      language: 'python',
      code: 'queued()',
      timeoutMs: 2_000,
      pyodideBaseUrl,
    });

    const worker = fakePythonWorkers.instances[0];
    vi.advanceTimersByTime(2_000);

    const queuedResult = await queuedPromise;
    expect(queuedResult).toMatchObject({
      ok: false,
      error: 'sandbox_timeout',
    });
    expect(worker.terminated).toBe(false);
    expect(worker.posted).toHaveLength(1);

    worker.emitMessage({
      runId: worker.posted[0].runId,
      ok: true,
      stdout: 'slow done',
      stderr: '',
      result: '',
      truncated: false,
    });
    expect(await slowPromise).toMatchObject({ ok: true, stdout: 'slow done' });
  });

  it('terminates and discards the worker on timeout, worker error, and invalid result before the next call', async () => {
    // 1. Timeout on active run terminates worker and next queued run spawns a fresh worker
    const timedOutPromise = runWorkerSandbox({
      language: 'python',
      code: 'while True: pass',
      timeoutMs: 1_000,
      pyodideBaseUrl,
    });
    const queuedAfterTimeout = runWorkerSandbox({
      language: 'python',
      code: 'print("recovered")',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });

    const worker1 = fakePythonWorkers.instances[0];
    vi.advanceTimersByTime(1_000);
    expect(await timedOutPromise).toMatchObject({ ok: false, error: 'sandbox_timeout' });
    expect(worker1.terminated).toBe(true);

    expect(fakePythonWorkers.instances).toHaveLength(2);
    const worker2 = fakePythonWorkers.instances[1];
    worker2.emitMessage({
      runId: worker2.posted[0].runId,
      ok: true,
      stdout: 'recovered',
      stderr: '',
      result: '',
      truncated: false,
    });
    expect(await queuedAfterTimeout).toMatchObject({ ok: true, stdout: 'recovered' });

    // 2. Worker error terminates worker2 and next call spawns worker3
    const erroredPromise = runWorkerSandbox({
      language: 'python',
      code: 'crash()',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    worker2.emitError('WASM crash');
    expect(await erroredPromise).toMatchObject({
      ok: false,
      stderr: 'WASM crash',
      error: 'sandbox_pyodide_worker_error',
    });
    expect(worker2.terminated).toBe(true);

    // 3. Malformed / forged envelope terminates worker3 and next call spawns worker4
    const forgedPromise = runWorkerSandbox({
      language: 'python',
      code: 'forge()',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    expect(fakePythonWorkers.instances).toHaveLength(3);
    const worker3 = fakePythonWorkers.instances[2];
    worker3.emitMessage({
      runId: 'wrong-run-id',
      ok: true,
      stdout: 'spoofed',
      stderr: '',
      truncated: false,
    });
    expect(await forgedPromise).toMatchObject({
      ok: false,
      error: 'sandbox_invalid_result',
    });
    expect(worker3.terminated).toBe(true);

    const recoveredPromise = runWorkerSandbox({
      language: 'python',
      code: 'print("fresh")',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    expect(fakePythonWorkers.instances).toHaveLength(4);
    const worker4 = fakePythonWorkers.instances[3];
    worker4.emitMessage({
      runId: worker4.posted[0].runId,
      ok: true,
      stdout: 'fresh',
      stderr: '',
      result: '',
      truncated: false,
    });
    expect(await recoveredPromise).toMatchObject({ ok: true, stdout: 'fresh' });
  });

  it('ignores stray worker messages when no run is active and evicts the warm worker after idle timeout', async () => {
    const firstPromise = runWorkerSandbox({
      language: 'python',
      code: 'print("warm")',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    const worker = fakePythonWorkers.instances[0];
    worker.emitMessage({
      runId: worker.posted[0].runId,
      ok: true,
      stdout: 'warm',
      stderr: '',
      result: '',
      truncated: false,
    });
    expect(await firstPromise).toMatchObject({ ok: true, stdout: 'warm' });

    // Stray messages while idle must be ignored without terminating or breaking the warm worker
    worker.emitMessage({
      runId: 'stray',
      ok: true,
      stdout: 'unexpected',
      stderr: '',
      truncated: false,
    });
    worker.emitMessage('raw stray payload');
    expect(worker.terminated).toBe(false);

    // Advance just under idle window: worker remains warm
    vi.advanceTimersByTime(PYTHON_WORKER_IDLE_MS - 1);
    expect(worker.terminated).toBe(false);

    // Advance final millisecond: idle eviction terminates the warm worker
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(true);

    // Next call boots a fresh worker
    const nextPromise = runWorkerSandbox({
      language: 'python',
      code: 'print("rebooted")',
      timeoutMs: 5_000,
      pyodideBaseUrl,
    });
    expect(fakePythonWorkers.instances).toHaveLength(2);
    const freshWorker = fakePythonWorkers.instances[1];
    freshWorker.emitMessage({
      runId: freshWorker.posted[0].runId,
      ok: true,
      stdout: 'rebooted',
      stderr: '',
      result: '',
      truncated: false,
    });
    expect(await nextPromise).toMatchObject({ ok: true, stdout: 'rebooted' });
  });
});

function sandboxCall(name: string, payload: Record<string, unknown>): ToolCall {
  return {
    name,
    payload,
    raw: `<${name}>${JSON.stringify(payload)}</${name}>`,
  };
}
