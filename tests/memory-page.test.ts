import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memory } from '../core/types';
import MemoryPage from '../entrypoints/sidepanel/pages/MemoryPage';

let container: HTMLDivElement;
let root: Root | null;
let runtimeListeners: Array<(message: unknown) => void>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = null;
  runtimeListeners = [];
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('MemoryPage', () => {
  it('does not let an older initial read replace a newer state update', async () => {
    let resolveInitialRead!: (value: unknown) => void;
    const initialRead = new Promise<unknown>((resolve) => {
      resolveInitialRead = resolve;
    });
    const sendMessage = vi.fn(() => initialRead);
    await renderMemoryPage(sendMessage);

    await act(async () => {
      runtimeListeners.forEach((listener) => {
        listener({
          type: 'STATE_UPDATED',
          memories: [createMemory('newer-update')],
        });
      });
    });
    expect(container.textContent).toContain('newer-update');

    await act(async () => {
      resolveInitialRead([createMemory('older-read')]);
      await initialRead;
    });
    expect(container.textContent).toContain('newer-update');
    expect(container.textContent).not.toContain('older-read');
  });

  it('retains the last valid list and surfaces a corrupt state update', async () => {
    const sendMessage = vi.fn(async () => [createMemory('remember-me')]);
    await renderMemoryPage(sendMessage);

    expect(container.textContent).toContain('remember-me');

    await act(async () => {
      runtimeListeners.forEach((listener) => {
        listener({
          type: 'STATE_UPDATED',
          memories: [{ name: 'corrupt' }],
        });
      });
    });

    expect(container.textContent).toContain('remember-me');
    expect(container.textContent).toContain('memoryUpdate[0].id must be a positive safe integer');
    expect(container.textContent).not.toContain('还没有记忆');
  });

  it('does not render an empty-state success when the initial repository read fails', async () => {
    const sendMessage = vi.fn(async () => ({ ok: false, error: 'memory database unavailable' }));
    await renderMemoryPage(sendMessage);

    expect(container.textContent).toContain('memory database unavailable');
    expect(container.textContent).not.toContain('还没有记忆');
  });

  it('shows archived memories in the Archived tab and supports Restore and Permanent Delete with confirmation', async () => {
    let currentMemories: Memory[] = [
      createMemory('active-memory', { id: 1, syncId: 'sync-1' }),
      createMemory('archived-memory', { id: 2, syncId: 'sync-2', archivedAt: 1_700_000_000_000 }),
    ];
    const sendMessage = vi.fn(async (message: { type: string; payload?: unknown }) => {
      if (message.type === 'GET_MEMORIES') return currentMemories;
      if (message.type === 'UPDATE_MEMORY') {
        const updated = message.payload as Memory;
        currentMemories = currentMemories.map((item) => (item.id === updated.id ? updated : item));
        return { ok: true };
      }
      if (message.type === 'DELETE_MEMORY') {
        const { id } = message.payload as { id: number };
        currentMemories = currentMemories.filter((item) => item.id !== id);
        return { ok: true };
      }
      return null;
    });
    await renderMemoryPage(sendMessage);

    // Default active view hides archived records.
    expect(container.textContent).toContain('active-memory');
    expect(container.textContent).not.toContain('archived-memory');

    // Click Archived tab (click 1).
    const archivedTab = Array.from(container.querySelectorAll('button')).find(
      (button) =>
        button.textContent?.includes('已归档') || button.textContent?.includes('Archived'),
    );
    expect(archivedTab).toBeTruthy();
    await act(async () => {
      archivedTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('archived-memory');
    expect(container.textContent).not.toContain('active-memory');

    // Click Restore (click 2) — clears archivedAt and updates lastAccessedAt.
    const restoreButton = Array.from(container.querySelectorAll('button')).find(
      (button) =>
        button.getAttribute('aria-label') === '恢复' ||
        button.getAttribute('aria-label') === 'Restore',
    );
    expect(restoreButton).toBeTruthy();
    await act(async () => {
      restoreButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const updateCall = sendMessage.mock.calls.find(([msg]) => msg.type === 'UPDATE_MEMORY');
    expect(updateCall).toBeTruthy();
    const updatedPayload = updateCall![0].payload as Memory;
    expect(updatedPayload.id).toBe(2);
    expect('archivedAt' in updatedPayload).toBe(false);
    expect(updatedPayload.lastAccessedAt).toBeGreaterThan(1);

    // Re-add an archived memory via STATE_UPDATED and permanently delete it after confirming.
    await act(async () => {
      currentMemories = [
        createMemory('active-memory', { id: 1, syncId: 'sync-1' }),
        createMemory('archived-delete-me', {
          id: 3,
          syncId: 'sync-3',
          archivedAt: 1_700_000_000_000,
        }),
      ];
      for (const listener of runtimeListeners) {
        listener({
          type: 'STATE_UPDATED',
          memories: currentMemories,
        });
      }
    });
    expect(container.textContent).toContain('archived-delete-me');

    const deleteButton = Array.from(container.querySelectorAll('button')).find(
      (button) =>
        button.getAttribute('aria-label') === '永久删除' ||
        button.getAttribute('aria-label') === 'Delete permanently',
    );
    expect(deleteButton).toBeTruthy();
    await act(async () => {
      deleteButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Confirmation dialog appears before DELETE_MEMORY is sent.
    expect(sendMessage.mock.calls.some(([msg]) => msg.type === 'DELETE_MEMORY')).toBe(false);
    const confirmButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) =>
        button.textContent?.trim() === '永久删除' ||
        button.textContent?.trim() === 'Delete permanently',
    );
    expect(confirmButtons.length).toBeGreaterThan(0);
    await act(async () => {
      confirmButtons[confirmButtons.length - 1]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'DELETE_MEMORY',
      payload: { id: 3 },
    });
  });
});

async function renderMemoryPage(sendMessage: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: vi.fn((listener: (message: unknown) => void) => {
          runtimeListeners.push(listener);
        }),
        removeListener: vi.fn((listener: (message: unknown) => void) => {
          runtimeListeners = runtimeListeners.filter((item) => item !== listener);
        }),
      },
    },
  });

  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(MemoryPage));
  });
}

function createMemory(name: string, overrides?: Partial<Memory>): Memory {
  return {
    id: 1,
    syncId: 'sync-1',
    scope: 'global',
    type: 'topic',
    name,
    content: 'content',
    description: '',
    tags: [],
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
    accessCount: 0,
    lastAccessedAt: 1,
    ...overrides,
  };
}
