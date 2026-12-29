import { beforeEach, describe, expect, it, vi } from 'vitest';

const pyodide = vi.hoisted(() => {
  const createdGlobals: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
  const load = vi.fn();
  const runtime = {
    setStdin: vi.fn(),
    setStdout: vi.fn(),
    setStderr: vi.fn(),
    toPy: vi.fn(() => {
      const proxy = { destroy: vi.fn() };
      createdGlobals.push(proxy);
      return proxy;
    }),
    runPythonAsync: vi.fn(async () => 42),
  };
  return { load, runtime, createdGlobals };
});

vi.mock('pyodide', () => ({
  loadPyodide: pyodide.load,
}));

import '../core/sandbox/python-worker';

describe('Python worker lifecycle hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pyodide.createdGlobals.length = 0;
    pyodide.load.mockResolvedValue(pyodide.runtime);
    pyodide.runtime.runPythonAsync.mockResolvedValue(42);
    vi.stubGlobal('postMessage', vi.fn());
  });

  it('resets pyodidePromise on loadPyodide rejection so a subsequent call can retry', async () => {
    pyodide.load.mockRejectedValueOnce(new Error('transient asset load error'));

    await dispatchPython({ runId: 'retry-1', code: 'print(1)' });

    expect(pyodide.load).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runId: 'retry-1',
        ok: false,
        error: 'sandbox_python_exception',
      }),
    );

    await dispatchPython({ runId: 'retry-2', code: 'print(2)' });

    expect(pyodide.load).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith({
      runId: 'retry-2',
      ok: true,
      stdout: '',
      stderr: '',
      result: '42',
      truncated: false,
    });
  });

  it('executes each run in a fresh Python globals dict and destroys it in finally', async () => {
    await dispatchPython({ runId: 'globals-ok', code: 'x = 1' });

    expect(pyodide.runtime.toPy).toHaveBeenCalledTimes(1);
    expect(pyodide.runtime.toPy).toHaveBeenCalledWith({});
    const firstGlobals = pyodide.createdGlobals[0];
    expect(pyodide.runtime.runPythonAsync).toHaveBeenLastCalledWith('x = 1', {
      globals: firstGlobals,
    });
    expect(firstGlobals.destroy).toHaveBeenCalledTimes(1);

    pyodide.runtime.runPythonAsync.mockRejectedValueOnce(new Error('ZeroDivisionError'));
    await dispatchPython({ runId: 'globals-err', code: '1 / 0' });

    expect(pyodide.runtime.toPy).toHaveBeenCalledTimes(2);
    const secondGlobals = pyodide.createdGlobals[1];
    expect(secondGlobals).not.toBe(firstGlobals);
    expect(secondGlobals.destroy).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runId: 'globals-err',
        ok: false,
        error: 'sandbox_python_exception',
      }),
    );
  });

  it('delivers non-empty stdin once and returns null on subsequent reads for EOF', async () => {
    await dispatchPython({ runId: 'stdin-1', code: 'input()', input: 'hello\nworld' });

    const nonEmptyCall = pyodide.runtime.setStdin.mock.calls.at(-1)?.[0] as {
      stdin: () => string | null;
    };
    expect(nonEmptyCall.stdin()).toBe('hello\nworld');
    expect(nonEmptyCall.stdin()).toBeNull();
    expect(nonEmptyCall.stdin()).toBeNull();

    await dispatchPython({ runId: 'stdin-2', code: 'input()', input: '' });

    const emptyCall = pyodide.runtime.setStdin.mock.calls.at(-1)?.[0] as {
      stdin: () => string | null;
    };
    expect(emptyCall.stdin()).toBeNull();
  });
});

async function dispatchPython(request: {
  runId?: string;
  code: string;
  input?: string;
}): Promise<void> {
  if (!self.onmessage) throw new Error('Python worker message handler is unavailable');
  await self.onmessage.call(
    self,
    new MessageEvent('message', {
      data: {
        runId: request.runId,
        code: request.code,
        input: request.input ?? '',
        outputLimit: 12_000,
        pyodideBaseUrl: 'chrome-extension://contract/pyodide/',
      },
    }),
  );
}
