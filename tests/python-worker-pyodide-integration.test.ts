// @vitest-environment node
import { resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const pyodideBaseUrl = `${resolve(process.cwd(), 'node_modules/pyodide')}/`;
const messages: Array<Record<string, unknown>> = [];

describe('Python worker real Pyodide integration', () => {
  beforeAll(async () => {
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('postMessage', (payload: Record<string, unknown>) => {
      messages.push(payload);
    });
    await import('../core/sandbox/python-worker');
  });

  beforeEach(() => {
    messages.length = 0;
  });

  it('isolates variables across consecutive runs without reloading Pyodide', async () => {
    await dispatch('run-1', 'secret_var = 42\nsecret_var');
    expect(messages.at(-1)).toMatchObject({
      runId: 'run-1',
      ok: true,
      result: '42',
    });

    await dispatch('run-2', '"secret_var" in globals()');
    expect(messages.at(-1)).toMatchObject({
      runId: 'run-2',
      ok: true,
      result: 'false',
    });
  }, 30_000);

  it('delivers stdin cleanly to sys.stdin.read() and input() loops until EOF', async () => {
    await dispatch('stdin-read', 'import sys\nsys.stdin.read().strip()', 'alpha\nbeta');
    expect(messages.at(-1)).toMatchObject({
      runId: 'stdin-read',
      ok: true,
      result: 'alpha\nbeta',
    });

    await dispatch(
      'stdin-loop',
      [
        'lines = []',
        'while True:',
        '    try:',
        '        lines.append(input())',
        '    except EOFError:',
        '        break',
        '",".join(lines)',
      ].join('\n'),
      'first\nsecond',
    );
    expect(messages.at(-1)).toMatchObject({
      runId: 'stdin-loop',
      ok: true,
      result: 'first,second',
    });
  }, 30_000);
});

async function dispatch(runId: string, code: string, input = ''): Promise<void> {
  const handler = (globalThis as unknown as { onmessage?: (event: MessageEvent) => Promise<void> })
    .onmessage;
  if (!handler) throw new Error('Python worker message handler is unavailable');
  await handler({
    data: {
      runId,
      code,
      input,
      outputLimit: 12_000,
      pyodideBaseUrl,
    },
  } as MessageEvent);
}
