import { describe, expect, it, vi } from 'vitest';
import {
  DEEPSEEK_API_URL,
  DEEPSEEK_BYPASS_HOOK_HEADER,
  DEEPSEEK_FILE_FETCH_PATH,
  DEEPSEEK_FILE_UPLOAD_PATH,
  DEEPSEEK_OFFICIAL_API_URL,
  DEEPSEEK_WEB_ORIGIN,
  DEEPSEEK_WEB_ROUTES,
} from '../core/deepseek/contracts';
import { matchDeepSeekWebRoute } from '../core/deepseek/request-codec';
import { submitOfficialDeepSeekStreaming } from '../core/deepseek/official-api';
import {
  extractResponseTextFromParsed,
  isStreamFinishedFromParsed,
  parseSSEChunk,
  parseSSEData,
  createDeepSeekSseFrameDecoder,
} from '../core/deepseek/stream-codec';
import {
  CRLF_DEEPSEEK_SSE_FIXTURE,
  DEEPSEEK_ROUTE_CONTRACT,
  DEEPSEEK_SSE_CURRENT_GAPS,
  LEGAL_DEEPSEEK_ROUTE_FIXTURES,
  LEGAL_DEEPSEEK_SSE_FIXTURES,
  REJECTED_DEEPSEEK_ROUTE_FIXTURES,
} from './fixtures/external-runtime/deepseek';

describe('DeepSeek external protocol contract', () => {
  it('keeps one production authority for all released web and official routes', () => {
    expect(DEEPSEEK_WEB_ORIGIN).toBe(DEEPSEEK_ROUTE_CONTRACT.origin);
    expect(DEEPSEEK_WEB_ROUTES).toEqual(DEEPSEEK_ROUTE_CONTRACT.routes);
    expect(DEEPSEEK_API_URL).toBe(
      `${DEEPSEEK_ROUTE_CONTRACT.origin}${DEEPSEEK_ROUTE_CONTRACT.routes.completion}`,
    );
    expect(DEEPSEEK_OFFICIAL_API_URL).toBe(DEEPSEEK_ROUTE_CONTRACT.officialApi);
    expect(DEEPSEEK_FILE_UPLOAD_PATH).toBe(DEEPSEEK_ROUTE_CONTRACT.routes.uploadFile);
    expect(DEEPSEEK_FILE_FETCH_PATH).toBe(DEEPSEEK_ROUTE_CONTRACT.routes.fetchFiles);
    expect(DEEPSEEK_BYPASS_HOOK_HEADER).toBe(DEEPSEEK_ROUTE_CONTRACT.bypassHeader);
  });

  it('matches released routes by exact origin, path, and method', () => {
    for (const fixture of LEGAL_DEEPSEEK_ROUTE_FIXTURES) {
      expect(
        matchDeepSeekWebRoute({
          url: fixture.url,
          method: fixture.method,
          ...('baseUrl' in fixture ? { baseUrl: fixture.baseUrl } : {}),
        }),
        fixture.url,
      ).toBe(fixture.route);
    }

    for (const fixture of REJECTED_DEEPSEEK_ROUTE_FIXTURES) {
      expect(
        matchDeepSeekWebRoute({
          url: fixture.url,
          method: fixture.method,
          ...('baseUrl' in fixture ? { baseUrl: fixture.baseUrl } : {}),
        }),
        fixture.name,
      ).toBeNull();
    }
  });

  it('decodes every released DeepSeek SSE text and finished shape', () => {
    for (const fixture of LEGAL_DEEPSEEK_SSE_FIXTURES) {
      const events = parseSSEChunk(fixture.wire);
      expect(events, fixture.name).toHaveLength(1);
      const parsed = parseSSEData(events[0].data);
      expect(parsed, fixture.name).toEqual(fixture.parsed);
      expect(extractResponseTextFromParsed(parsed), fixture.name).toBe(fixture.text);
      expect(isStreamFinishedFromParsed(parsed), fixture.name).toBe(fixture.finished);
    }
  });

  it('keeps malformed JSON observable as the remaining protocol gap', () => {
    const malformed = parseSSEChunk(DEEPSEEK_SSE_CURRENT_GAPS[0].wire);
    expect(malformed).toHaveLength(1);
    expect(parseSSEData(malformed[0].data)).toBeNull();
    expect(DEEPSEEK_SSE_CURRENT_GAPS[0]).toMatchObject({
      status: 'deferred',
      owner: 'deferred:deepseek-stream-observability',
      target: 'observable-protocol-error',
    });
  });

  it('decodes CRLF frames without merging adjacent events', () => {
    for (let splitAt = 0; splitAt <= CRLF_DEEPSEEK_SSE_FIXTURE.wire.length; splitAt++) {
      const decoder = createDeepSeekSseFrameDecoder();
      const frames = [
        ...decoder.push(CRLF_DEEPSEEK_SSE_FIXTURE.wire.slice(0, splitAt)),
        ...decoder.push(CRLF_DEEPSEEK_SSE_FIXTURE.wire.slice(splitAt)),
        ...decoder.finish(),
      ];
      expect(
        frames.map((frame) => ({
          type: frame.event?.type,
          parsed: frame.parsed,
        })),
        `split ${splitAt}`,
      ).toEqual(CRLF_DEEPSEEK_SSE_FIXTURE.events);
    }
  });

  it('passes official API cancellation through and fails explicitly on a missing stream body', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      const signal = init?.signal;
      expect(signal).toBe(controller.signal);
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });

    const pending = submitOfficialDeepSeekStreaming(
      {
        apiKey: 'contract-key',
        messages: [{ role: 'user', content: 'cancel' }],
        fetchImpl,
      },
      {},
      controller.signal,
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);

    await expect(
      submitOfficialDeepSeekStreaming(
        {
          apiKey: 'contract-key',
          messages: [{ role: 'user', content: 'missing body' }],
          fetchImpl: vi.fn(async () => new Response(null, { status: 200 })),
        },
        {},
      ),
    ).rejects.toThrow('DeepSeek official API response did not include a stream body.');
  });

  it('preserves the official thinking_content response alias', async () => {
    const encoder = new TextEncoder();
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"choices":[{"delta":{"thinking_content":"legacy thinking"},"finish_reason":null}]}',
                'data: [DONE]',
              ].join('\n\n'),
            ),
          );
          controller.close();
        },
      }),
    );

    await expect(
      submitOfficialDeepSeekStreaming(
        {
          apiKey: 'contract-key',
          messages: [{ role: 'user', content: 'alias' }],
          fetchImpl: vi.fn(async () => response),
        },
        {},
      ),
    ).resolves.toEqual({
      assistantText: '',
      reasoningText: 'legacy thinking',
      finished: true,
    });
  });
});
