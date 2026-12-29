import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sucraseTransform: vi.fn((code: string) => ({
    code: code.replace(/:\s*number/g, ''),
  })),
  pythonWorkerInstances: [] as Array<{
    posted: unknown[];
    terminated: boolean;
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
  }>,
  pythonWorkerCtorCalls: 0,
}));

vi.mock('sucrase', () => ({
  transform: mocks.sucraseTransform,
}));

vi.mock('../core/sandbox/python-worker?worker&inline', () => ({
  default: class FakePythonWorker {
    posted: unknown[] = [];
    terminated = false;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;

    constructor() {
      mocks.pythonWorkerCtorCalls += 1;
      mocks.pythonWorkerInstances.push(this);
    }

    postMessage(payload: unknown) {
      this.posted.push(payload);
      queueMicrotask(() => {
        this.onmessage?.(
          new MessageEvent('message', {
            data: {
              ok: true,
              stdout: '[log] py-ok',
              stderr: '',
              result: '42',
              truncated: false,
            },
          }),
        );
      });
    }

    terminate() {
      this.terminated = true;
    }
  },
}));

import { runWorkerSandbox } from '../core/sandbox/worker-runner';

class FakeJsWorker {
  static instances: FakeJsWorker[] = [];
  posted: Array<{ code: string; input: string; outputLimit: number }> = [];
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  constructor(public readonly url: string) {
    FakeJsWorker.instances.push(this);
  }

  postMessage(payload: { code: string; input: string; outputLimit: number }) {
    this.posted.push(payload);
    queueMicrotask(() => {
      this.onmessage?.(
        new MessageEvent('message', {
          data: {
            ok: true,
            stdout: '',
            stderr: '',
            result: payload.code,
            truncated: false,
          },
        }),
      );
    });
  }

  terminate() {
    this.terminated = true;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pythonWorkerInstances.length = 0;
  mocks.pythonWorkerCtorCalls = 0;
  FakeJsWorker.instances.length = 0;
  vi.stubGlobal('Worker', FakeJsWorker);
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:fake-worker'),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sandbox worker-runner lazy loading', () => {
  it('contains no top-level static imports of sucrase or python-worker', () => {
    const source = readFileSync('core/sandbox/worker-runner.ts', 'utf8');
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]sucrase['"]/m);
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]\.\/python-worker\?worker&inline['"]/m);
    expect(source).toContain("import('sucrase')");
    expect(source).toContain("import('./python-worker?worker&inline')");
  });

  it('executes JavaScript without loading sucrase or the Python worker', async () => {
    const result = await runWorkerSandbox({
      language: 'javascript',
      code: 'return 1 + 2;',
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(true);
    expect(result.result).toBe('return 1 + 2;');
    expect(mocks.sucraseTransform).not.toHaveBeenCalled();
    expect(mocks.pythonWorkerCtorCalls).toBe(0);
    expect(FakeJsWorker.instances).toHaveLength(1);
    expect(FakeJsWorker.instances[0].terminated).toBe(true);
  });

  it('loads sucrase on demand for TypeScript without loading the Python worker', async () => {
    const result = await runWorkerSandbox({
      language: 'typescript',
      code: 'const n: number = 42; return n;',
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(true);
    expect(mocks.sucraseTransform).toHaveBeenCalledTimes(1);
    expect(result.result).toBe('const n = 42; return n;');
    expect(mocks.pythonWorkerCtorCalls).toBe(0);
    expect(FakeJsWorker.instances).toHaveLength(1);
    expect(FakeJsWorker.instances[0].terminated).toBe(true);
  });

  it('loads the Python worker on demand for Python without loading sucrase', async () => {
    const result = await runWorkerSandbox({
      language: 'python',
      code: 'print(42)',
      timeoutMs: 5_000,
      pyodideBaseUrl: 'chrome-extension://test/pyodide/',
    });

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('[log] py-ok');
    expect(result.result).toBe('42');
    expect(mocks.sucraseTransform).not.toHaveBeenCalled();
    expect(mocks.pythonWorkerCtorCalls).toBe(1);
    expect(mocks.pythonWorkerInstances[0].terminated).toBe(true);
    expect(mocks.pythonWorkerInstances[0].posted[0]).toMatchObject({
      code: 'print(42)',
      pyodideBaseUrl: 'chrome-extension://test/pyodide/',
    });
  });

  it('returns an explicit error when Python runs without pyodideBaseUrl', async () => {
    const result = await runWorkerSandbox({
      language: 'python',
      code: 'print(42)',
      timeoutMs: 5_000,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('sandbox_pyodide_assets_unavailable');
    expect(mocks.pythonWorkerCtorCalls).toBe(0);
  });
});
