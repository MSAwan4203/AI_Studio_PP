import { describe, expect, it } from 'vitest';
import {
  createDeepSeekSseFrameDecoder,
  extractResponseTextFromParsed,
} from '../core/deepseek/stream-codec';

describe('DeepSeek SSE frame decoder', () => {
  it('buffers partial SSE events before parsing full-text stream state', () => {
    const parsed: unknown[] = [];
    const decoder = createDeepSeekSseFrameDecoder();
    const event = sseText('Split event text');

    parsed.push(...decoder.push(event.slice(0, 8)).map((frame) => frame.parsed));
    parsed.push(...decoder.push(event.slice(8, 21)).map((frame) => frame.parsed));
    expect(parsed).toEqual([]);

    parsed.push(...decoder.push(event.slice(21)).map((frame) => frame.parsed));
    expect(parsed).toHaveLength(1);
    expect(extractResponseTextFromParsed(parsed[0])).toBe('Split event text');
  });
});

function sseText(text: string): string {
  return `data: ${JSON.stringify({ p: 'response/content', o: 'APPEND', v: text })}\n\n`;
}
