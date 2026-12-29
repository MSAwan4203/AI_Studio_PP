import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countEligibleAiStudioMemories,
  resolveAiStudioProjectIdForUrl,
} from '../core/aistudio/memory-count';
import { DEFAULT_OFFICIAL_API_CHAT_CONFIG } from '../core/chat/official-api-config-contract';
import { MCP_CAPABILITY_SETTINGS_VERSION } from '../core/mcp/capability-types';
import { getAllMemories } from '../core/memory/store';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import { addConversationToProject, createProjectContext } from '../core/project';
import { PROJECT_CONTEXT_SCHEMA_VERSION } from '../core/project/types';
import { createRuntimeToolRuntime } from '../core/tool/runtime';
import type {
  McpCapabilitySettings,
  Memory,
  ProjectContext,
  ProjectContextState,
  PromptInjectionSettings,
} from '../core/types';
import {
  buildInteractiveLocalBackendSystemInstruction,
  buildInteractiveSidepanelPrompt,
  composeInteractiveAiStudioContext,
} from '../entrypoints/background/interactive-prompt-context';
import { createLocalBackendRuntimeHandlers } from '../entrypoints/background/local-backend-handlers';
import { createChatRuntimeService } from '../entrypoints/background/chat-runtime-service';
import { createTrustedToolExecutionContext } from '../entrypoints/background/tool-execution-handlers';
import { createProductionToolProviderRegistry } from '../entrypoints/background/tool-provider-composition';

const DEFAULT_PROMPT_SETTINGS: PromptInjectionSettings = {
  memoryEnabled: true,
  systemPromptEnabled: true,
  presetCadence: 'first_message',
  forceResponseLanguage: 'auto',
};

const DEFAULT_MCP_CAPABILITY_SETTINGS: McpCapabilitySettings = {
  version: MCP_CAPABILITY_SETTINGS_VERSION,
  adaptiveMaxDirectTools: 10,
  adaptiveMaxPromptBytes: 8192,
  servers: {},
};

const PROJECT_ALPHA: ProjectContext = {
  id: 'project-alpha',
  name: 'Alpha',
  description: 'Alpha workspace',
  instructions: 'Use Alpha conventions.',
  createdAt: 1,
  updatedAt: 1,
};

const PROJECT_BETA: ProjectContext = {
  id: 'project-beta',
  name: 'Beta',
  description: 'Beta workspace',
  instructions: 'Use Beta conventions.',
  createdAt: 1,
  updatedAt: 1,
};

function makeMemory(id: number, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    syncId: `sync-${id}`,
    scope: 'global',
    type: 'reference',
    name: `Memory ${id}`,
    content: `Memory content ${id}`,
    description: `Memory ${id}`,
    tags: [],
    pinned: true,
    createdAt: 1,
    updatedAt: 1,
    accessCount: 0,
    lastAccessedAt: 1,
    ...overrides,
  };
}

function makeContentRuntimeContext(chatSessionId?: string): RuntimeMessageContext {
  return {
    runtimeId: 'ext-1',
    surface: 'deepseek_content',
    senderUrl: chatSessionId
      ? `https://aistudio.google.com/prompts/${chatSessionId}`
      : 'https://aistudio.google.com/prompts/new_chat',
    senderOrigin: 'https://aistudio.google.com',
    tabId: 7,
    tabUrl: chatSessionId
      ? `https://aistudio.google.com/prompts/${chatSessionId}`
      : 'https://aistudio.google.com/prompts/new_chat',
    frameId: 0,
    documentSessionId: 'doc-1',
    chatSessionId,
  };
}

const SAMPLE_MEMORIES: Memory[] = [
  makeMemory(1, { scope: 'global', name: 'Global fact', content: 'Global preference fact' }),
  makeMemory(2, {
    scope: 'project',
    projectId: 'project-alpha',
    name: 'Alpha fact',
    content: 'Alpha repository uses Vitest',
  }),
  makeMemory(3, {
    scope: 'project',
    projectId: 'project-beta',
    name: 'Beta fact',
    content: 'Beta secret deployment token policy',
  }),
];

const resolveProjectBySession = async (conversationId: string): Promise<ProjectContext | null> => {
  if (conversationId === 'session-alpha') return PROJECT_ALPHA;
  if (conversationId === 'session-beta') return PROJECT_BETA;
  return null;
};

describe('interactive prompt builders project scope', () => {
  it('buildInteractiveSidepanelPrompt injects matching project and global memories and isolates other projects', async () => {
    const bound = await buildInteractiveSidepanelPrompt(
      {
        prompt: 'Check the Alpha repository test setup',
        isFirstMessage: true,
        messageCount: 1,
        chatSessionId: 'session-alpha',
      },
      {
        getAllMemories: async () => SAMPLE_MEMORIES,
        getActivePreset: async () => null,
        getRuntimeToolDescriptors: async () => [],
        getPromptInjectionSettings: async () => DEFAULT_PROMPT_SETTINGS,
        getMcpCapabilitySettings: async () => DEFAULT_MCP_CAPABILITY_SETTINGS,
        getProjectForConversation: resolveProjectBySession,
        locale: 'en',
      },
    );

    expect(bound.augmented).toContain('Global preference fact');
    expect(bound.augmented).toContain('Alpha repository uses Vitest');
    expect(bound.augmented).not.toContain('Beta secret deployment token policy');

    const unbound = await buildInteractiveSidepanelPrompt(
      {
        prompt: 'Check the repository test setup',
        isFirstMessage: true,
        messageCount: 1,
        chatSessionId: null,
      },
      {
        getAllMemories: async () => SAMPLE_MEMORIES,
        getActivePreset: async () => null,
        getRuntimeToolDescriptors: async () => [],
        getPromptInjectionSettings: async () => DEFAULT_PROMPT_SETTINGS,
        getMcpCapabilitySettings: async () => DEFAULT_MCP_CAPABILITY_SETTINGS,
        getProjectForConversation: resolveProjectBySession,
        locale: 'en',
      },
    );

    expect(unbound.augmented).toContain('Global preference fact');
    expect(unbound.augmented).not.toContain('Alpha repository uses Vitest');
    expect(unbound.augmented).not.toContain('Beta secret deployment token policy');
  });

  it('composeInteractiveAiStudioContext injects matching project and global memories for bound sessions and falls back to global', async () => {
    const deps = {
      getAllMemories: async () => SAMPLE_MEMORIES,
      getActivePreset: async () => null,
      getAllSkills: async () => [],
      getRuntimeToolDescriptors: async () => [],
      getPromptInjectionSettings: async () => DEFAULT_PROMPT_SETTINGS,
      getProjectForConversation: resolveProjectBySession,
      locale: 'en' as const,
    };

    const bound = await composeInteractiveAiStudioContext('session-alpha', deps);
    expect(bound).toContain('Global preference fact');
    expect(bound).toContain('Alpha repository uses Vitest');
    expect(bound).not.toContain('Beta secret deployment token policy');

    const unbound = await composeInteractiveAiStudioContext('session-unbound', deps);
    expect(unbound).toContain('Global preference fact');
    expect(unbound).not.toContain('Alpha repository uses Vitest');
    expect(unbound).not.toContain('Beta secret deployment token policy');

    const noSession = await composeInteractiveAiStudioContext(null, deps);
    expect(noSession).toContain('Global preference fact');
    expect(noSession).not.toContain('Alpha repository uses Vitest');
  });

  it('buildInteractiveLocalBackendSystemInstruction injects matching project and global memories and falls back to global', async () => {
    const deps = {
      getAllMemories: async () => SAMPLE_MEMORIES,
      getActivePreset: async () => null,
      getAllSkills: async () => [],
      getPromptInjectionSettings: async () => DEFAULT_PROMPT_SETTINGS,
      getProjectForConversation: resolveProjectBySession,
      locale: 'en' as const,
    };

    const bound = await buildInteractiveLocalBackendSystemInstruction(
      {
        prompt: 'Hello',
        isFirstMessage: true,
        messageCount: 1,
        chatSessionId: 'session-beta',
      },
      deps,
    );
    expect(bound).toContain('Global preference fact');
    expect(bound).toContain('Beta secret deployment token policy');
    expect(bound).not.toContain('Alpha repository uses Vitest');

    const unbound = await buildInteractiveLocalBackendSystemInstruction(
      {
        prompt: 'Hello',
        isFirstMessage: true,
        messageCount: 1,
        chatSessionId: undefined,
      },
      deps,
    );
    expect(unbound).toContain('Global preference fact');
    expect(unbound).not.toContain('Alpha repository uses Vitest');
    expect(unbound).not.toContain('Beta secret deployment token policy');
  });
});

describe('local-backend runtime handlers project session forwarding', () => {
  it('forwards context.chatSessionId into COMPOSE_AISTUDIO_CONTEXT and LOCAL_BACKEND_EXECUTE_TOOL', async () => {
    const composeAiStudioContext = vi.fn(
      async (chatSessionId?: string | null) => `ctx:${chatSessionId ?? 'none'}`,
    );
    const executeExtensionToolCall = vi.fn(async () => ({
      ok: true,
      name: 'memory_save',
      summary: 'Saved memory',
      detail: 'Alpha note',
    }));
    const handlers = createLocalBackendRuntimeHandlers({
      composeAiStudioContext,
      executeExtensionToolCall,
      refreshToolDescriptors: vi.fn(async () => undefined),
      broadcastStateUpdate: vi.fn(async () => undefined),
      broadcastToolDescriptorsUpdate: vi.fn(async () => undefined),
      broadcastLocalBackendStatusUpdate: vi.fn(async () => undefined),
      broadcastChatAuthStatus: vi.fn(async () => undefined),
      approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
      abortActiveChatTurn: vi.fn(async () => undefined),
    });

    const composeHandler = handlers.find((h) => h.type === 'COMPOSE_AISTUDIO_CONTEXT')!;
    const executeHandler = handlers.find((h) => h.type === 'LOCAL_BACKEND_EXECUTE_TOOL')!;

    const boundCompose = await composeHandler.handle(
      { type: 'COMPOSE_AISTUDIO_CONTEXT' },
      makeContentRuntimeContext('session-alpha'),
    );
    expect(boundCompose).toEqual({ ok: true, context: 'ctx:session-alpha' });
    expect(composeAiStudioContext).toHaveBeenCalledWith('session-alpha');

    const unboundCompose = await composeHandler.handle(
      { type: 'COMPOSE_AISTUDIO_CONTEXT' },
      makeContentRuntimeContext(undefined),
    );
    expect(unboundCompose).toEqual({ ok: true, context: 'ctx:none' });
    expect(composeAiStudioContext).toHaveBeenCalledWith(null);

    await executeHandler.handle(
      {
        type: 'LOCAL_BACKEND_EXECUTE_TOOL',
        payload: {
          name: 'memory_save',
          arguments: { type: 'reference', name: 'Alpha note', content: 'Alpha fact' },
          approved: true,
        },
      },
      makeContentRuntimeContext('session-alpha'),
    );
    expect(executeExtensionToolCall).toHaveBeenCalledWith({
      name: 'memory_save',
      payload: { type: 'reference', name: 'Alpha note', content: 'Alpha fact' },
      raw: '',
      source: {
        trigger: 'manual_chat',
        chatSessionId: 'session-alpha',
      },
    });

    executeExtensionToolCall.mockClear();
    await executeHandler.handle(
      {
        type: 'LOCAL_BACKEND_EXECUTE_TOOL',
        payload: {
          name: 'memory_save',
          arguments: { type: 'reference', name: 'Global note', content: 'Global fact' },
          approved: true,
        },
      },
      makeContentRuntimeContext(undefined),
    );
    expect(executeExtensionToolCall).toHaveBeenCalledWith({
      name: 'memory_save',
      payload: { type: 'reference', name: 'Global note', content: 'Global fact' },
      raw: '',
      source: {
        trigger: 'manual_chat',
      },
    });
  });

  it('persists memory_save with scope project and bound projectId through production memory runtime', async () => {
    let storage: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
            if (typeof keys === 'string') return { [keys]: storage[keys] };
            if (Array.isArray(keys)) {
              return Object.fromEntries(keys.map((k) => [k, storage[k]]));
            }
            if (keys && typeof keys === 'object') {
              return Object.fromEntries(
                Object.entries(keys).map(([k, fallback]) => [
                  k,
                  k in storage ? storage[k] : fallback,
                ]),
              );
            }
            return { ...storage };
          }),
          set: vi.fn(async (values: Record<string, unknown>) => {
            storage = { ...storage, ...values };
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const key of list) delete storage[key];
          }),
        },
      },
    });

    try {
      const project = await createProjectContext({ name: 'Bound Project' });
      await addConversationToProject(project.id, {
        conversationId: 'aistudio-bound-session',
        title: 'Bound AI Studio Chat',
        url: 'https://aistudio.google.com/prompts/aistudio-bound-session',
      });

      const runtime = createRuntimeToolRuntime(createProductionToolProviderRegistry());
      const handlers = createLocalBackendRuntimeHandlers({
        composeAiStudioContext: vi.fn(async () => ''),
        executeExtensionToolCall: (call) =>
          runtime.executeToolCall(
            call,
            createTrustedToolExecutionContext(call, 'manual_chat'),
            'en',
          ),
        refreshToolDescriptors: vi.fn(async () => undefined),
        broadcastStateUpdate: vi.fn(async () => undefined),
        broadcastToolDescriptorsUpdate: vi.fn(async () => undefined),
        broadcastLocalBackendStatusUpdate: vi.fn(async () => undefined),
        broadcastChatAuthStatus: vi.fn(async () => undefined),
        approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
        abortActiveChatTurn: vi.fn(async () => undefined),
      });

      const executeHandler = handlers.find((h) => h.type === 'LOCAL_BACKEND_EXECUTE_TOOL')!;
      const response = await executeHandler.handle(
        {
          type: 'LOCAL_BACKEND_EXECUTE_TOOL',
          payload: {
            name: 'memory_save',
            arguments: {
              type: 'reference',
              name: 'Project build rule',
              content: 'Always run vitest before merging',
              tags: ['testing'],
            },
            approved: true,
          },
        },
        makeContentRuntimeContext('aistudio-bound-session'),
      );

      expect(response).toMatchObject({ ok: true, result: { ok: true } });
      const saved = await getAllMemories();
      const created = saved.find((m) => m.name === 'Project build rule');
      expect(created).toBeDefined();
      expect(created?.scope).toBe('project');
      expect(created?.projectId).toBe(project.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chatRuntimeService session ID propagation', () => {
  it('passes active chatSessionId to buildPrompt during web chat turns', async () => {
    const buildPrompt = vi.fn(async () => ({
      augmented: 'augmented prompt',
      enabledDescriptors: [],
    }));
    let terminalChunk: { done: boolean } | null = null;
    const service = createChatRuntimeService({
      getChatEnabled: async () => true,
      getDeepSeekApiKey: async () => null,
      getOfficialApiChatConfig: async () => DEFAULT_OFFICIAL_API_CHAT_CONFIG,
      loadClientHeaders: async () => ({ Authorization: 'Bearer test' }),
      getModelType: async () => 'chat',
      buildPrompt,
      executeToolCall: vi.fn(async () => ({ ok: true, summary: 'ok', detail: '' })),
      createChatSession: async () => 'session-alpha',
      createPowHeaders: async () => ({}),
      createUploadPowHeaders: async () => ({}),
      submitWebPrompt: async () => ({
        assistantText: 'done',
        responseMessageId: 1,
        requestMessageId: 0,
        finished: true,
      }),
      submitOfficialPrompt: vi.fn(),
      uploadFile: vi.fn(),
      markChatLoopStarted: async () => undefined,
      markChatLoopFinished: async () => undefined,
      reconcileInterruptedChatLoop: async () => null,
      broadcastChunk: (chunk) => {
        if (chunk.done) terminalChunk = chunk;
      },
      continueWithToolResults: (text) => text,
      maxToolStepsMessage: () => 'max',
      missingAuthMessage: () => 'missing auth',
      interruptedMessage: () => 'interrupted',
      reportError: vi.fn(),
    });

    const submitted = await service.submitPrompt({ text: 'hello', refFileIds: [] });
    expect(submitted).toEqual({ ok: true });
    await vi.waitFor(() => expect(terminalChunk?.done).toBe(true));

    expect(buildPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'hello',
        chatSessionId: 'session-alpha',
      }),
    );
  });
});

describe('AI Studio context bar eligible memory count', () => {
  const projectState: ProjectContextState = {
    schemaVersion: PROJECT_CONTEXT_SCHEMA_VERSION,
    projects: [PROJECT_ALPHA, PROJECT_BETA],
    conversations: [
      {
        conversationId: 'session-alpha',
        projectId: 'project-alpha',
        title: 'Alpha chat',
        url: 'https://aistudio.google.com/prompts/session-alpha',
        addedAt: 1,
        lastSeenAt: 1,
      },
      {
        conversationId: 'session-beta',
        projectId: 'project-beta',
        title: 'Beta chat',
        url: 'https://aistudio.google.com/prompts/session-beta',
        addedAt: 1,
        lastSeenAt: 1,
      },
      {
        conversationId: 'session-orphan',
        projectId: 'project-deleted',
        title: 'Deleted project chat',
        url: 'https://aistudio.google.com/prompts/session-orphan',
        addedAt: 1,
        lastSeenAt: 1,
      },
    ],
    pendingProjectId: null,
  };

  it('counts only global memories for new_chat and unbound sessions', () => {
    expect(
      countEligibleAiStudioMemories(
        SAMPLE_MEMORIES,
        projectState,
        'https://aistudio.google.com/prompts/new_chat',
      ),
    ).toBe(1);

    expect(
      countEligibleAiStudioMemories(
        SAMPLE_MEMORIES,
        projectState,
        'https://aistudio.google.com/prompts/session-unbound',
      ),
    ).toBe(1);

    expect(
      countEligibleAiStudioMemories(
        SAMPLE_MEMORIES,
        null,
        'https://aistudio.google.com/prompts/session-alpha',
      ),
    ).toBe(1);
  });

  it('counts global plus bound project memories and updates across URL navigation', () => {
    const memoriesWithTwoAlpha = [
      ...SAMPLE_MEMORIES,
      makeMemory(4, {
        scope: 'project',
        projectId: 'project-alpha',
        name: 'Alpha second fact',
        content: 'Alpha uses TypeScript strict mode',
      }),
    ];

    expect(
      resolveAiStudioProjectIdForUrl(
        projectState,
        'https://aistudio.google.com/prompts/session-alpha',
      ),
    ).toBe('project-alpha');
    expect(
      countEligibleAiStudioMemories(
        memoriesWithTwoAlpha,
        projectState,
        'https://aistudio.google.com/prompts/session-alpha',
      ),
    ).toBe(3);

    expect(
      resolveAiStudioProjectIdForUrl(
        projectState,
        'https://aistudio.google.com/prompts/session-beta',
      ),
    ).toBe('project-beta');
    expect(
      countEligibleAiStudioMemories(
        memoriesWithTwoAlpha,
        projectState,
        'https://aistudio.google.com/prompts/session-beta',
      ),
    ).toBe(2);
  });

  it('falls back to global memories when conversation membership points to a deleted project', () => {
    expect(
      resolveAiStudioProjectIdForUrl(
        projectState,
        'https://aistudio.google.com/prompts/session-orphan',
      ),
    ).toBeNull();
    expect(
      countEligibleAiStudioMemories(
        SAMPLE_MEMORIES,
        projectState,
        'https://aistudio.google.com/prompts/session-orphan',
      ),
    ).toBe(1);
  });
});
