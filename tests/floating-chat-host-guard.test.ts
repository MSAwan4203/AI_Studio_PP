import { describe, expect, it, vi } from 'vitest';
import {
  FLOATING_CHAT_EXCLUDED_HOST,
  shouldRunFloatingChatOnHost,
  startFloatingChatIfAllowed,
} from '../entrypoints/content/adapters/floating-chat-host-guard';

describe('floating-chat host guard', () => {
  it('skips launcher startup on aistudio.google.com', () => {
    const startLifecycle = vi.fn();

    expect(shouldRunFloatingChatOnHost(FLOATING_CHAT_EXCLUDED_HOST)).toBe(false);
    expect(startFloatingChatIfAllowed('aistudio.google.com', startLifecycle)).toBe(false);
    expect(startLifecycle).not.toHaveBeenCalled();
  });

  it.each(['example.com', 'github.com', 'chat.deepseek.com', 'docs.aistudio.google.com'])(
    'starts chat launcher lifecycle on %s',
    (hostname) => {
      const startLifecycle = vi.fn();

      expect(shouldRunFloatingChatOnHost(hostname)).toBe(true);
      expect(startFloatingChatIfAllowed(hostname, startLifecycle)).toBe(true);
      expect(startLifecycle).toHaveBeenCalledTimes(1);
    },
  );
});
