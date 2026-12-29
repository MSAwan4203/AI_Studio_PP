import { transform } from 'sucrase';
import type { SandboxExecutionResult, SandboxLanguage } from './types';
import PythonWorker from './python-worker?worker&inline';

const WORKER_OUTPUT_LIMIT = 12_000;

export function canRunWorkerSandbox(language: SandboxLanguage): boolean {
  return (
    (language === 'javascript' || language === 'typescript' || language === 'python') &&
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined'
  );
}

export function runWorkerSandbox(input: {
  language: SandboxLanguage;
  code: string;
  userInput?: string;
  timeoutMs: number;
  pyodideBaseUrl?: string;
}): Promise<SandboxExecutionResult> {
  if (!canRunWorkerSandbox(input.language)) {
    return Promise.resolve({
      ok: false,
      stdout: '',
      stderr: '',
      durationMs: 0,
      truncated: false,
      error: `${input.language} sandbox is not available in this context`,
    });
  }
  if (input.language === 'python') return runPythonWorkerSandbox(input);

  return new Promise((resolve) => {
    const startedAt = Date.now();
    const workerUrl = URL.createObjectURL(
      new Blob([createWorkerSource()], { type: 'text/javascript' }),
    );
    const worker = new Worker(workerUrl);
    let settled = false;

    const settle = (result: Omit<SandboxExecutionResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
      resolve({
        ...result,
        durationMs: Date.now() - startedAt,
      });
    };

    const timeout = setTimeout(() => {
      settle({
        ok: false,
        stdout: '',
        stderr: 'Sandbox execution timed out.',
        truncated: false,
        error: 'sandbox_timeout',
      });
    }, input.timeoutMs);

    worker.onmessage = (event) => {
      settle(normalizeWorkerResult(event.data));
    };
    worker.onerror = (event) => {
      settle({
        ok: false,
        stdout: '',
        stderr: event.message,
        truncated: false,
        error: 'sandbox_worker_error',
      });
    };

    worker.postMessage({
      code: input.language === 'typescript' ? transpileTypeScript(input.code) : input.code,
      input: input.userInput ?? '',
      outputLimit: WORKER_OUTPUT_LIMIT,
    });
  });
}

export const PYTHON_WORKER_IDLE_MS = 60_000;

interface PythonSandboxInput {
  language: SandboxLanguage;
  code: string;
  userInput?: string;
  timeoutMs: number;
  pyodideBaseUrl: string;
}

interface QueuedPythonRun {
  input: PythonSandboxInput;
  startedAt: number;
  deadlineAt: number;
  runId: string | null;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: SandboxExecutionResult) => void;
}

let warmPythonWorker: Worker | null = null;
let warmPythonWorkerBaseUrl: string | null = null;
let pythonIdleTimer: ReturnType<typeof setTimeout> | null = null;
let activePythonRun: QueuedPythonRun | null = null;
const pythonRunQueue: QueuedPythonRun[] = [];
let pythonRunSequence = 0;

export function terminateWarmPythonWorker(): void {
  clearPythonIdleTimer();
  const worker = warmPythonWorker;
  warmPythonWorker = null;
  warmPythonWorkerBaseUrl = null;
  if (!worker) return;
  worker.onmessage = null;
  worker.onerror = null;
  worker.terminate();
}

function runPythonWorkerSandbox(input: {
  language: SandboxLanguage;
  code: string;
  userInput?: string;
  timeoutMs: number;
  pyodideBaseUrl?: string;
}): Promise<SandboxExecutionResult> {
  if (!input.pyodideBaseUrl) {
    return Promise.resolve({
      ok: false,
      stdout: '',
      stderr: 'Pyodide runtime assets are unavailable.',
      durationMs: 0,
      truncated: false,
      error: 'sandbox_pyodide_assets_unavailable',
    });
  }

  const pyodideBaseUrl = input.pyodideBaseUrl;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timeoutMs = Math.max(0, input.timeoutMs);
    const entry: QueuedPythonRun = {
      input: {
        ...input,
        pyodideBaseUrl,
      },
      startedAt,
      deadlineAt: startedAt + timeoutMs,
      runId: null,
      settled: false,
      timer: setTimeout(() => {
        handlePythonRunTimeout(entry);
      }, timeoutMs),
      resolve,
    };

    pythonRunQueue.push(entry);
    pumpPythonQueue();
  });
}

function handlePythonRunTimeout(entry: QueuedPythonRun): void {
  if (entry.settled) return;
  const timeoutResult: Omit<SandboxExecutionResult, 'durationMs'> = {
    ok: false,
    stdout: '',
    stderr: 'Python sandbox execution timed out.',
    truncated: false,
    error: 'sandbox_timeout',
  };

  if (activePythonRun === entry) {
    finishActivePythonRun(timeoutResult, true);
    return;
  }

  const index = pythonRunQueue.indexOf(entry);
  if (index !== -1) pythonRunQueue.splice(index, 1);
  settlePythonEntry(entry, timeoutResult);
  if (!activePythonRun && pythonRunQueue.length === 0) {
    schedulePythonIdleEviction();
  }
}

function pumpPythonQueue(): void {
  if (activePythonRun) return;

  while (pythonRunQueue.length > 0) {
    const next = pythonRunQueue.shift();
    if (!next || next.settled) continue;

    if (Date.now() >= next.deadlineAt) {
      settlePythonEntry(next, {
        ok: false,
        stdout: '',
        stderr: 'Python sandbox execution timed out.',
        truncated: false,
        error: 'sandbox_timeout',
      });
      continue;
    }

    clearPythonIdleTimer();
    const runId = createPythonRunId();
    next.runId = runId;
    activePythonRun = next;

    try {
      const worker = ensureWarmPythonWorker(next.input.pyodideBaseUrl);
      worker.postMessage({
        runId,
        code: next.input.code,
        input: next.input.userInput ?? '',
        outputLimit: WORKER_OUTPUT_LIMIT,
        pyodideBaseUrl: next.input.pyodideBaseUrl,
      });
      return;
    } catch (error) {
      finishActivePythonRun(
        {
          ok: false,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          truncated: false,
          error: 'sandbox_pyodide_worker_error',
        },
        true,
      );
      return;
    }
  }

  schedulePythonIdleEviction();
}

function ensureWarmPythonWorker(pyodideBaseUrl: string): Worker {
  if (warmPythonWorker && warmPythonWorkerBaseUrl !== pyodideBaseUrl) {
    terminateWarmPythonWorker();
  }
  if (warmPythonWorker) return warmPythonWorker;

  const worker = new PythonWorker();
  warmPythonWorker = worker;
  warmPythonWorkerBaseUrl = pyodideBaseUrl;

  worker.onmessage = (event) => {
    if (worker !== warmPythonWorker || !activePythonRun || !activePythonRun.runId) return;
    const result = parsePythonWorkerMessage(event.data, activePythonRun.runId);
    const shouldTerminate = result.error === 'sandbox_invalid_result';
    finishActivePythonRun(result, shouldTerminate);
  };

  worker.onerror = (event) => {
    if (worker !== warmPythonWorker) return;
    if (!activePythonRun) {
      terminateWarmPythonWorker();
      return;
    }
    finishActivePythonRun(
      {
        ok: false,
        stdout: '',
        stderr: event.message,
        truncated: false,
        error: 'sandbox_pyodide_worker_error',
      },
      true,
    );
  };

  return worker;
}

function finishActivePythonRun(
  result: Omit<SandboxExecutionResult, 'durationMs'>,
  shouldTerminate: boolean,
): void {
  const entry = activePythonRun;
  activePythonRun = null;
  if (shouldTerminate) {
    terminateWarmPythonWorker();
  }
  if (entry) {
    settlePythonEntry(entry, result);
  }
  pumpPythonQueue();
}

function settlePythonEntry(
  entry: QueuedPythonRun,
  result: Omit<SandboxExecutionResult, 'durationMs'>,
): void {
  if (entry.settled) return;
  entry.settled = true;
  clearTimeout(entry.timer);
  entry.resolve({
    ...result,
    durationMs: Date.now() - entry.startedAt,
  });
}

function schedulePythonIdleEviction(): void {
  clearPythonIdleTimer();
  if (!warmPythonWorker || activePythonRun || pythonRunQueue.length > 0) return;
  pythonIdleTimer = setTimeout(() => {
    pythonIdleTimer = null;
    if (!activePythonRun && pythonRunQueue.length === 0) {
      terminateWarmPythonWorker();
    }
  }, PYTHON_WORKER_IDLE_MS);
}

function clearPythonIdleTimer(): void {
  if (pythonIdleTimer !== null) {
    clearTimeout(pythonIdleTimer);
    pythonIdleTimer = null;
  }
}

function createPythonRunId(): string {
  pythonRunSequence += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `py-${Date.now()}-${pythonRunSequence}`;
}

function parsePythonWorkerMessage(
  value: unknown,
  expectedRunId: string,
): Omit<SandboxExecutionResult, 'durationMs'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      ok: false,
      stdout: '',
      stderr: 'Invalid sandbox worker result.',
      truncated: false,
      error: 'sandbox_invalid_result',
    };
  }
  const record = value as Record<string, unknown>;
  if (record.runId !== expectedRunId || typeof record.ok !== 'boolean') {
    return {
      ok: false,
      stdout: '',
      stderr: 'Invalid sandbox worker result.',
      truncated: false,
      error: 'sandbox_invalid_result',
    };
  }
  return normalizeWorkerResult(record);
}

function normalizeWorkerResult(value: unknown): Omit<SandboxExecutionResult, 'durationMs'> {
  if (!value || typeof value !== 'object') {
    return {
      ok: false,
      stdout: '',
      stderr: 'Invalid sandbox worker result.',
      truncated: false,
      error: 'sandbox_invalid_result',
    };
  }
  const result = value as Partial<SandboxExecutionResult>;
  // Hard caps on every string field regardless of envelope provenance: user
  // code inside the worker can self.postMessage a fabricated envelope, so the
  // receiver must not trust the worker-side truncation (H2).
  const stdout = limitText(
    typeof result.stdout === 'string' ? result.stdout : '',
    WORKER_RESULT_MAX_CHARS,
  );
  const stderr = limitText(
    typeof result.stderr === 'string' ? result.stderr : '',
    WORKER_STDERR_MAX_CHARS,
  );
  const rawResult = typeof result.result === 'string' ? result.result : undefined;
  const resultText = limitText(rawResult ?? '', WORKER_RESULT_MAX_CHARS);
  return {
    ok: result.ok === true,
    stdout: stdout.text,
    stderr: stderr.text,
    result: rawResult === undefined ? undefined : resultText.text,
    truncated:
      result.truncated === true || stdout.truncated || stderr.truncated || resultText.truncated,
    error: typeof result.error === 'string' ? result.error : undefined,
  };
}

const WORKER_RESULT_MAX_CHARS = 512 * 1024;
const WORKER_STDERR_MAX_CHARS = 64 * 1024;

function limitText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit)}\n...[truncated]`, truncated: true };
}

function transpileTypeScript(code: string): string {
  return transform(code, {
    transforms: ['typescript'],
    disableESTransforms: true,
    production: true,
  }).code;
}

function createWorkerSource(): string {
  return `
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const WORKER_RESULT_MAX_CHARS = 512 * 1024;
const WORKER_STDERR_MAX_CHARS = 64 * 1024;
self.onmessage = async (event) => {
  const { code, input, outputLimit } = event.data || {};
  const logs = [];
  const push = (level, values) => {
    const line = '[' + level + '] ' + values.map(formatValue).join(' ');
    logs.push(line);
  };
  const consoleProxy = {
    log: (...values) => push('log', values),
    info: (...values) => push('info', values),
    warn: (...values) => push('warn', values),
    error: (...values) => push('error', values),
  };
  try {
    const fn = new AsyncFunction('input', 'console', '"use strict";\\n' + String(code));
    const result = await fn(input, consoleProxy);
    const stdout = limitText(logs.join('\\n'), outputLimit);
    const resultText = limitText(formatValue(result), WORKER_RESULT_MAX_CHARS);
    self.postMessage({ ok: true, stdout: stdout.text, stderr: '', result: resultText.text, truncated: stdout.truncated || resultText.truncated });
  } catch (error) {
    const stdout = limitText(logs.join('\\n'), outputLimit);
    const stderr = limitText(error && error.stack ? String(error.stack) : String(error), WORKER_STDERR_MAX_CHARS);
    self.postMessage({
      ok: false,
      stdout: stdout.text,
      stderr: stderr.text,
      truncated: stdout.truncated || stderr.truncated,
      error: 'sandbox_exception',
    });
  }
};
function formatValue(value) {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}
function limitText(text, limit) {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit) + '\\n...[truncated]', truncated: true };
}
`;
}
