import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { MEMORY_TOKEN_BUDGET } from '../core/constants';
import { estimateTokens, getMemoryBudget } from '../core/memory/selector';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import type { PromptInjectionSettings } from '../core/prompt/settings';
import { executeMemoryToolCall, type MemoryToolRuntime } from '../core/tool/memory';
import type { Memory } from '../core/types';
import {
  renderAiStudioContext,
  renderLocalBackendSystemInstruction,
} from '../entrypoints/background/context-builders';
import {
  createLocalBackendRuntimeHandlers,
  type LocalBackendRuntimeHandlerDependencies,
} from '../entrypoints/background/local-backend-handlers';

const DEFAULT_PROMPT_SETTINGS: PromptInjectionSettings = {
  memoryEnabled: true,
  systemPromptEnabled: true,
  presetCadence: 'every_message',
  forceResponseLanguage: 'auto',
};

function makeMemory(id: number, overrides: Partial<Memory> = {}): Memory {
  const now = Date.now();
  return {
    id,
    syncId: `sync-${id}`,
    scope: 'global',
    type: 'topic',
    name: `Memory ${id}`,
    content: `Stored fact number ${id} for general context.`,
    description: '',
    tags: [],
    createdAt: now - 30 * 86_400_000,
    updatedAt: now - 30 * 86_400_000,
    lastAccessedAt: now - 30 * 86_400_000,
    accessCount: 0,
    pinned: false,
    ...overrides,
  };
}

function extractUserMemoriesSection(rendered: string): string | null {
  const match = rendered.match(/# User Memories\n([\s\S]*?)(?:\n\n# |$)/);
  return match ? match[1] : null;
}

describe('AI Studio and local backend context builders', () => {
  it('selects a pinned memory at index 50 before older unpinned memories in both builders', () => {
    const now = Date.now();
    const memories: Memory[] = Array.from({ length: 60 }, (_, index) => {
      const id = index + 1;
      if (index === 50) {
        return makeMemory(id, {
          type: 'user',
          name: 'Pinned Preference',
          content: 'Always use strict TypeScript and Vitest.',
          pinned: true,
          lastAccessedAt: now - 20 * 86_400_000,
        });
      }
      return makeMemory(id, {
        name: `Older Note ${id}`,
        content: `General background note ${id}.`,
        lastAccessedAt: now - (60 - index) * 86_400_000,
      });
    });

    const aiStudioContext = renderAiStudioContext({
      memories,
      activePreset: null,
      skills: [],
      toolDescriptors: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    const localBackendInstruction = renderLocalBackendSystemInstruction({
      request: {
        prompt: 'Hello there',
        isFirstMessage: true,
        messageCount: 1,
      },
      memories,
      activePreset: null,
      skills: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    for (const rendered of [aiStudioContext, localBackendInstruction]) {
      const block = extractUserMemoriesSection(rendered);
      expect(block).not.toBeNull();
      const lines = block!.split('\n');
      expect(lines[0]).toBe(
        '- #51 [user] Pinned Preference: Always use strict TypeScript and Vitest.',
      );
    }
  });

  it('ranks keyword-matching memories for request.prompt ahead of unrelated memories in buildLocalBackendSystemInstruction', () => {
    const now = Date.now();
    const memories: Memory[] = [
      ...Array.from({ length: 45 }, (_, index) =>
        makeMemory(index + 1, {
          name: `Unrelated ${index + 1}`,
          content: `Miscellaneous cooking recipe note ${index + 1}.`,
          tags: ['cooking'],
          lastAccessedAt: now - 10 * 86_400_000,
        }),
      ),
      makeMemory(46, {
        type: 'reference',
        name: 'Cloudflare Worker Deployment',
        content: 'Deploy the edge worker using wrangler deploy --env production.',
        tags: ['cloudflare', 'wrangler'],
        lastAccessedAt: now - 40 * 86_400_000,
      }),
    ];

    const instruction = renderLocalBackendSystemInstruction({
      request: {
        prompt: 'How do we run cloudflare wrangler deployment for production?',
        isFirstMessage: false,
        messageCount: 3,
      },
      memories,
      activePreset: null,
      skills: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    const block = extractUserMemoriesSection(instruction);
    expect(block).not.toBeNull();
    const lines = block!.split('\n');
    expect(lines[0]).toBe(
      '- #46 [reference] Cloudflare Worker Deployment: Deploy the edge worker using wrangler deploy --env production.',
    );
  });

  it('ranks keyword-matching memories when composeAiStudioContext receives an optional prompt and stays within token budgets', () => {
    const now = Date.now();
    const longContent = 'Detailed architectural specification and deployment guidelines '.repeat(
      12,
    );
    const memories: Memory[] = Array.from({ length: 50 }, (_, index) => {
      const id = index + 1;
      if (id === 48) {
        return makeMemory(id, {
          type: 'reference',
          name: 'Sentry Triage Runbook',
          content: 'Check sentry release sourcemaps before rolling back.',
          tags: ['sentry', 'triage'],
          lastAccessedAt: now - 50 * 86_400_000,
        });
      }
      return makeMemory(id, {
        name: `Verbose Record ${id}`,
        content: `${longContent} item ${id}`,
        lastAccessedAt: now - index * 86_400_000,
      });
    });

    const draftPrompt = 'Help me triage this sentry release error';
    const aiStudioContext = renderAiStudioContext({
      prompt: draftPrompt,
      memories,
      activePreset: null,
      skills: [],
      toolDescriptors: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    const aiStudioBlock = extractUserMemoriesSection(aiStudioContext);
    expect(aiStudioBlock).not.toBeNull();
    const aiStudioLines = aiStudioBlock!.split('\n');
    expect(aiStudioLines[0]).toBe(
      '- #48 [reference] Sentry Triage Runbook: Check sentry release sourcemaps before rolling back.',
    );
    expect(aiStudioLines.every((line) => /^- #\d+ \[[a-z]+\] .+: .+$/.test(line))).toBe(true);
    expect(estimateTokens(aiStudioBlock!)).toBeLessThanOrEqual(MEMORY_TOKEN_BUDGET);

    // Long prompt (> 3000 tokens) should use the reduced dynamic budget from getMemoryBudget.
    const longPrompt = 'cloudflare '.repeat(2200);
    const dynamicBudget = getMemoryBudget(estimateTokens(longPrompt));
    expect(dynamicBudget).toBeLessThan(MEMORY_TOKEN_BUDGET);

    const localInstruction = renderLocalBackendSystemInstruction({
      request: {
        prompt: longPrompt,
        isFirstMessage: true,
        messageCount: 1,
      },
      memories,
      activePreset: null,
      skills: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    const localBlock = extractUserMemoriesSection(localInstruction);
    expect(localBlock).not.toBeNull();
    const localLines = localBlock!.split('\n');
    expect(localLines.every((line) => /^- #\d+ \[[a-z]+\] .+: .+$/.test(line))).toBe(true);
    expect(estimateTokens(localBlock!)).toBeLessThanOrEqual(dynamicBudget);
  });

  it('preserves project-scope filtering and omits # User Memories when disabled or empty', () => {
    const projectOnly = [
      makeMemory(1, { scope: 'project', projectId: 'proj-1', content: 'Project secret' }),
    ];

    const withProjectOnly = renderAiStudioContext({
      memories: projectOnly,
      activePreset: null,
      skills: [],
      toolDescriptors: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });
    expect(withProjectOnly).not.toContain('# User Memories');

    const withMemoryDisabled = renderLocalBackendSystemInstruction({
      request: { prompt: 'hello', isFirstMessage: true, messageCount: 1 },
      memories: [makeMemory(2, { content: 'Should not appear' })],
      activePreset: null,
      skills: [],
      promptSettings: { ...DEFAULT_PROMPT_SETTINGS, memoryEnabled: false },
      locale: 'en',
    });
    expect(withMemoryDisabled).not.toContain('# User Memories');
  });

  it('produces #id lines that work directly with memory_update and memory_delete tool calls', async () => {
    const store = new Map<number, Memory>([
      [
        77,
        makeMemory(77, {
          type: 'user',
          name: 'Editor Preference',
          content: 'Prefers Neovim with LSP',
          tags: ['editor'],
          pinned: true,
        }),
      ],
    ]);

    const rendered = renderAiStudioContext({
      memories: [...store.values()],
      activePreset: null,
      skills: [],
      toolDescriptors: [],
      promptSettings: DEFAULT_PROMPT_SETTINGS,
      locale: 'en',
    });

    const block = extractUserMemoriesSection(rendered);
    expect(block).not.toBeNull();
    const idMatch = block!.match(/^- #(\d+) \[user\] Editor Preference: /m);
    expect(idMatch).not.toBeNull();
    const parsedId = Number(idMatch![1]);
    expect(parsedId).toBe(77);

    const runtime: MemoryToolRuntime = {
      async saveMemory() {
        return { id: 999 };
      },
      async getMemoryById(id) {
        return store.get(id) ?? null;
      },
      async updateMemory(memory) {
        if (memory.id != null) store.set(memory.id, memory);
      },
      async deleteMemory(id) {
        store.delete(id);
      },
    };

    const updateRes = await executeMemoryToolCall(
      runtime,
      {
        name: 'memory_update',
        payload: {
          id: parsedId,
          type: 'user',
          name: 'Editor Preference',
          content: 'Prefers Neovim with Tree-sitter',
          tags: ['editor'],
        },
        raw: '<memory_update />',
      },
      'en',
    );
    expect(updateRes.ok).toBe(true);
    expect(store.get(77)?.content).toBe('Prefers Neovim with Tree-sitter');

    const deleteRes = await executeMemoryToolCall(
      runtime,
      {
        name: 'memory_delete',
        payload: { id: parsedId },
        raw: '<memory_delete />',
      },
      'en',
    );
    expect(deleteRes.ok).toBe(true);
    expect(store.has(77)).toBe(false);
  });

  it('forwards optional prompt in COMPOSE_AISTUDIO_CONTEXT handler while staying backward compatible', async () => {
    const composeAiStudioContext = vi.fn(async (prompt?: string) => `context:${prompt ?? ''}`);
    const deps: LocalBackendRuntimeHandlerDependencies = {
      composeAiStudioContext,
      executeExtensionToolCall: vi.fn(),
      refreshToolDescriptors: vi.fn(),
      broadcastToolDescriptorsUpdate: vi.fn(),
      broadcastLocalBackendStatusUpdate: vi.fn(),
      broadcastChatAuthStatus: vi.fn(),
      approvePendingChatTools: vi.fn(),
      abortActiveChatTurn: vi.fn(),
    };
    const handlers = createLocalBackendRuntimeHandlers(deps);
    const handler = handlers.find((h) => h.type === 'COMPOSE_AISTUDIO_CONTEXT');
    expect(handler).toBeDefined();

    const ctx: RuntimeMessageContext = {
      runtimeId: 'ext-1',
      surface: 'deepseek_content',
      senderUrl: 'https://aistudio.google.com/prompts/new_chat',
      senderOrigin: 'https://aistudio.google.com',
      documentSessionId: 'doc-1',
    };

    const emptyRes = await handler!.handle({ type: 'COMPOSE_AISTUDIO_CONTEXT' }, ctx);
    expect(emptyRes).toEqual({ ok: true, context: 'context:' });
    expect(composeAiStudioContext).toHaveBeenLastCalledWith(undefined);

    const promptRes = await handler!.handle(
      { type: 'COMPOSE_AISTUDIO_CONTEXT', payload: { prompt: 'Check wrangler config' } },
      ctx,
    );
    expect(promptRes).toEqual({ ok: true, context: 'context:Check wrangler config' });
    expect(composeAiStudioContext).toHaveBeenLastCalledWith('Check wrangler config');
  });

  it('contains no .slice(0, 40) memory truncation in entrypoints/background.ts', () => {
    const backgroundSource = readFileSync('entrypoints/background.ts', 'utf8');
    expect(backgroundSource).not.toContain('globalMemories.slice(0, 40)');
  });
});
