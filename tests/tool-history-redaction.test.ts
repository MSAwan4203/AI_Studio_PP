import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendToolCallHistory,
  getToolCallHistory,
  TOOL_HISTORY_STORAGE_KEY,
} from '../core/tool/history';
import { REDACTED_PII, REDACTED_SECRET } from '../core/privacy/redactor';
import type { ToolCall, ToolResult } from '../core/tool/types';

let storage: Record<string, unknown>;

beforeEach(() => {
  storage = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        QUOTA_BYTES: 10_485_760,
        get: vi.fn(async (key: string) => ({ [key]: storage[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(storage, values);
        }),
        remove: vi.fn(async (key: string) => {
          delete storage[key];
        }),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('tool history secret and PII redaction', () => {
  it('redacts payload, raw, detail, output, and error before persistence without mutating live objects', async () => {
    const call: ToolCall = {
      name: 'http_fetch',
      payload: {
        url: 'https://user:topsecret@api.example.com/data',
        headers: {
          Authorization: 'Bearer ghp_1234567890abcdef1234567890abcdef',
          Cookie: 'sid=cookie_secret_value',
        },
        email: 'alice@example.com',
      },
      raw: '<http_fetch>{"password":"my-live-password","apiKey":"sk-1234567890abcdefghij123456"}</http_fetch>',
    };
    const result: ToolResult = {
      ok: false,
      summary: 'Request failed for alice@example.com',
      detail:
        'Authorization: Bearer ghp_1234567890abcdef1234567890abcdef\nSet-Cookie: session=abc123xyz',
      output: {
        token: 'live-output-token',
        contact: 'bob@example.org',
      },
      error: {
        code: 'http_error',
        message: 'Failed with api_key=sk-proj-9876543210abcdefghij',
        retryable: false,
        details: {
          authorization: 'Basic dXNlcjpwYXNzMTIz',
        },
      },
    };

    const callSnapshot = JSON.stringify(call);
    const resultSnapshot = JSON.stringify(result);

    await appendToolCallHistory(call, result, 'manual_chat');

    // Live objects must not be mutated
    expect(JSON.stringify(call)).toBe(callSnapshot);
    expect(JSON.stringify(result)).toBe(resultSnapshot);

    const persistedSerialized = JSON.stringify(storage[TOOL_HISTORY_STORAGE_KEY]);
    expect(persistedSerialized).not.toContain('topsecret');
    expect(persistedSerialized).not.toContain('ghp_1234567890abcdef1234567890abcdef');
    expect(persistedSerialized).not.toContain('cookie_secret_value');
    expect(persistedSerialized).not.toContain('alice@example.com');
    expect(persistedSerialized).not.toContain('my-live-password');
    expect(persistedSerialized).not.toContain('sk-1234567890abcdefghij123456');
    expect(persistedSerialized).not.toContain('session=abc123xyz');
    expect(persistedSerialized).not.toContain('live-output-token');
    expect(persistedSerialized).not.toContain('bob@example.org');
    expect(persistedSerialized).not.toContain('sk-proj-9876543210abcdefghij');
    expect(persistedSerialized).not.toContain('dXNlcjpwYXNzMTIz');

    const [record] = await getToolCallHistory(1);
    expect(record).toBeDefined();
    expect(record!.call.payload).toMatchObject({
      email: REDACTED_PII,
      headers: {
        Authorization: REDACTED_SECRET,
        Cookie: REDACTED_SECRET,
      },
    });
    expect(record!.result.summary).toContain(REDACTED_PII);
    expect(record!.result.detail).toContain(REDACTED_SECRET);
    expect(record!.result.error?.message).toContain(REDACTED_SECRET);
    expect(record!.result.error?.details).toEqual({ authorization: REDACTED_SECRET });
  });

  it('redacts secrets spanning the 4000-character truncation boundary before truncating', async () => {
    const padding = 'a'.repeat(3_990);
    const boundarySecret = 'sk-proj-BOUNDARY1234567890SECRETKEY';
    const call: ToolCall = {
      name: 'shell_exec',
      payload: { cmd: 'echo test' },
      raw: `${padding}${boundarySecret}`,
    };
    const result: ToolResult = {
      ok: true,
      summary: 'done',
      detail: `${padding}${boundarySecret}`,
    };

    await appendToolCallHistory(call, result, 'manual_chat');

    const [record] = await getToolCallHistory(1);
    expect(record).toBeDefined();
    expect(record!.call.raw).not.toContain('sk-proj-BOUNDARY');
    expect(record!.call.raw).toContain('...[truncated]');
    expect(record!.result.detail).not.toContain('sk-proj-BOUNDARY');
    expect(record!.result.detail).toContain('...[truncated]');
  });
});
