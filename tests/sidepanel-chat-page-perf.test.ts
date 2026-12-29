// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reactMarkdownSpy = vi.fn(({ children }: { children?: React.ReactNode }) =>
  React.createElement('div', { 'data-testid': 'mock-markdown' }, children),
);

vi.mock('react-markdown', () => ({
  default: (props: { children?: React.ReactNode }) => reactMarkdownSpy(props),
}));

const submitPromptMock = vi.fn(async (_input?: unknown) => undefined);
const loadMock = vi.fn(async () => ({
  authStatus: {
    available: true,
    backendReachable: true,
    hasToken: true,
  },
  localBackendConfig: {
    baseUrl: 'http://127.0.0.1:3456',
    model: 'gemini-helium',
    thinkingLevel: 'medium',
    enableLocalTools: true,
  },
  voiceSettings: {
    inputEnabled: false,
    readAloudEnabled: false,
    rate: 1,
    pitch: 1,
  },
  loadErrors: [],
}));

vi.mock('../entrypoints/sidepanel/controllers/chat-controller', () => ({
  chatController: {
    load: () => loadMock(),
    submitPrompt: (...args: unknown[]) => submitPromptMock(...args),
    saveLocalBackendConfig: vi.fn(),
    approveTools: vi.fn(),
    abortTurn: vi.fn(),
    insertIntoAiStudio: vi.fn(),
    newSession: vi.fn(async () => undefined),
  },
  normalizeChatAuthStatus: (value: unknown) => value,
}));

import ChatPage from '../entrypoints/sidepanel/pages/ChatPage';

type RuntimeListener = (msg: Record<string, unknown>) => void;

describe('ChatPage row stability, memoization, and rAF scroll throttling', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let runtimeListener: RuntimeListener | null = null;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cancelRafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    reactMarkdownSpy.mockClear();
    submitPromptMock.mockClear();
    loadMock.mockClear();
    runtimeListener = null;

    rafQueue = [];
    nextRafId = 1;
    rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafQueue.push({ id, cb });
        return id;
      });
    cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        onMessage: {
          addListener: vi.fn((fn: RuntimeListener) => {
            runtimeListener = fn;
          }),
          removeListener: vi.fn((fn: RuntimeListener) => {
            if (runtimeListener === fn) runtimeListener = null;
          }),
        },
      },
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.restoreAllMocks();
  });

  function flushRaf(): void {
    const pending = [...rafQueue];
    rafQueue = [];
    for (const item of pending) {
      item.cb(performance.now());
    }
  }

  function setInputAndSend(text: string): void {
    const textarea = container.querySelector('textarea.ds-chat-input') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('keeps prior ChatMessage DOM nodes mounted on send and skips re-rendering earlier RichMessageContent during streaming', async () => {
    await act(async () => {
      root?.render(React.createElement(ChatPage));
    });

    // Turn 1: send user message
    await act(async () => {
      setInputAndSend('First question');
    });
    await act(async () => {
      const sendBtn = container.querySelector('button.ds-chat-send-button') as HTMLButtonElement;
      sendBtn.click();
    });

    // Stream assistant response 1 and finish
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: 'First **answer**' });
    });
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', done: true });
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain('First **answer**');
    });

    const firstUserRow = container.querySelectorAll('.ds-chat-message-row')[0];
    const firstAssistantRow = container.querySelectorAll('.ds-chat-message-row')[1];
    expect(firstUserRow).toBeDefined();
    expect(firstAssistantRow).toBeDefined();

    // Clear render counter after turn 1 has settled.
    reactMarkdownSpy.mockClear();

    // Turn 2: send second user message
    await act(async () => {
      setInputAndSend('Second question');
    });
    await act(async () => {
      const sendBtn = container.querySelector('button.ds-chat-send-button') as HTMLButtonElement;
      sendBtn.click();
    });

    // Earlier DOM nodes must remain mounted (exact same object references, never remounted).
    const rowsAfterSecondSend = container.querySelectorAll('.ds-chat-message-row');
    expect(rowsAfterSecondSend).toHaveLength(3);
    expect(rowsAfterSecondSend[0]).toBe(firstUserRow);
    expect(rowsAfterSecondSend[1]).toBe(firstAssistantRow);

    // Stream multiple chunks into turn 2 assistant message.
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: 'Chunk 1 ' });
    });
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: 'Chunk 2 ' });
    });
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: 'Chunk 3' });
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain('Chunk 1 Chunk 2 Chunk 3');
    });

    // Earlier assistant message ("First **answer**") must NOT have been re-parsed by ReactMarkdown.
    const renderedMarkdownInputs = reactMarkdownSpy.mock.calls.map(([props]) => props.children);
    expect(renderedMarkdownInputs).not.toContain('First **answer**');
    expect(renderedMarkdownInputs.some((text) => String(text).includes('Chunk 1'))).toBe(true);
  });

  it('coalesces burst streaming scrollTop writes to one per animation frame and cancels pending rAF on unmount', async () => {
    await act(async () => {
      root?.render(React.createElement(ChatPage));
    });
    // Flush initial mount rAF
    flushRaf();
    rafSpy.mockClear();

    const messageList = container.querySelector('.ds-chat-messages') as HTMLDivElement;
    expect(messageList).not.toBeNull();

    let scrollTopWrites = 0;
    let scrollTopValue = 0;
    Object.defineProperty(messageList, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(messageList, 'scrollTop', {
      get: () => scrollTopValue,
      set: (val: number) => {
        scrollTopWrites += 1;
        scrollTopValue = val;
      },
      configurable: true,
    });

    // Burst 5 streaming chunks within the same animation frame.
    for (let i = 1; i <= 5; i += 1) {
      await act(async () => {
        runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: `part-${i} ` });
      });
    }

    // Only one animation frame scheduled and zero synchronous scrollTop writes yet.
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(scrollTopWrites).toBe(0);

    // Flushing the animation frame performs exactly one scrollTop write.
    flushRaf();
    expect(scrollTopWrites).toBe(1);
    expect(scrollTopValue).toBe(1200);

    // Queue another pending rAF, then unmount before it fires -> must cancelAnimationFrame.
    await act(async () => {
      runtimeListener?.({ type: 'CHAT_STREAM_CHUNK', text: 'more-text' });
    });
    expect(rafQueue).toHaveLength(1);
    const pendingId = rafQueue[0]!.id;

    act(() => root?.unmount());
    root = null;
    expect(cancelRafSpy).toHaveBeenCalledWith(pendingId);
  });
});
