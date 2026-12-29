import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import { SKILLS_STORAGE_KEY, getAllSkills, getSkillLibrary } from '../core/skill/registry';
import type { Skill } from '../core/types';
import { createLocalBackendRuntimeHandlers } from '../entrypoints/background/local-backend-handlers';
import { collectBundledSkillInventory } from '../scripts/bundled-skill-inventory.mjs';
import { fetchBundledSkillAsset, getBundledSkillAssetUrl } from './helpers/bundled-skill-assets';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const customSkill: Skill = {
  name: 'custom-triage',
  description: 'Custom user skill for verifying fallback',
  instructions: 'Step 1: inspect logs. Step 2: report root cause.',
  source: 'custom',
  memoryEnabled: true,
  enabled: true,
};

const runtimeContext: RuntimeMessageContext = {
  runtimeId: 'test-extension',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://test-extension/sidepanel.html',
  senderOrigin: 'chrome-extension://test-extension',
  documentSessionId: 'doc-1',
  tabId: 7,
};

function stubChromeStorage(skills: Skill[] = [customSkill]) {
  vi.stubGlobal('chrome', {
    runtime: { getURL: getBundledSkillAssetUrl },
    storage: {
      local: {
        get: vi.fn(async (key?: string | string[] | Record<string, unknown>) => {
          if (key === SKILLS_STORAGE_KEY) {
            return { [SKILLS_STORAGE_KEY]: skills };
          }
          return {};
        }),
        set: vi.fn(async () => undefined),
      },
    },
  });
}

beforeEach(() => {
  stubChromeStorage();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('bundled Skill fallback and shared inventory', () => {
  it('falls back to built-in and user skills with a structured warning when bundled assets fail', async () => {
    const fetchReject = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchReject);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const activeSkills = await getAllSkills();
    expect(activeSkills.map(({ name }) => name)).toContain('shell');
    expect(activeSkills.map(({ name }) => name)).toContain('memory');
    expect(activeSkills.map(({ name }) => name)).toContain('custom-triage');
    expect(activeSkills.map(({ name }) => name)).not.toContain('deep-discuss');

    expect(warnSpy).toHaveBeenCalledWith(
      '[DeepSeek++] bundled_skills_load_failed',
      expect.objectContaining({
        requestedNames: ['deep-discuss'],
        includeDisabled: false,
        error: 'Failed to fetch',
      }),
      expect.any(TypeError),
    );

    const library = await getSkillLibrary();
    expect(library.map(({ name }) => name)).toContain('shell');
    expect(library.map(({ name }) => name)).toContain('custom-triage');
    expect(library.map(({ name }) => name)).not.toContain('officecli');
  });

  it('keeps broadcastStateUpdate and COMPOSE_AISTUDIO_CONTEXT resolving when bundled assets reject', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // Simulates broadcastStateUpdate's Promise.all aggregation in entrypoints/background.ts
    const broadcastStateUpdate = async () => {
      const [memories, skills] = await Promise.all([Promise.resolve([]), getAllSkills()]);
      return { type: 'STATE_UPDATED' as const, memories, skills };
    };

    const statePayload = await broadcastStateUpdate();
    expect(statePayload.skills.map(({ name }) => name)).toContain('shell');
    expect(statePayload.skills.map(({ name }) => name)).toContain('custom-triage');

    // Exercises COMPOSE_AISTUDIO_CONTEXT through the real runtime handler
    const handlers = createLocalBackendRuntimeHandlers({
      executeExtensionToolCall: vi.fn(async () => ({
        ok: true,
        summary: '',
        output: '',
      })),
      abortActiveChatTurn: vi.fn(async () => undefined),
      approvePendingChatTools: vi.fn(async () => ({ ok: true as const })),
      refreshToolDescriptors: vi.fn(async () => undefined),
      broadcastToolDescriptorsUpdate: vi.fn(async () => undefined),
      broadcastLocalBackendStatusUpdate: vi.fn(async () => undefined),
      broadcastChatAuthStatus: vi.fn(async () => undefined),
      composeAiStudioContext: async () => {
        const skills = await getAllSkills();
        return skills.map((skill) => `/${skill.name}`).join('\n');
      },
    });
    const composeHandler = handlers.find((handler) => handler.type === 'COMPOSE_AISTUDIO_CONTEXT');
    expect(composeHandler).toBeDefined();

    const result = (await composeHandler!.handle(
      { type: 'COMPOSE_AISTUDIO_CONTEXT' },
      runtimeContext,
    )) as { ok: boolean; context?: string };
    expect(result.ok).toBe(true);
    expect(result.context).toContain('/shell');
    expect(result.context).toContain('/custom-triage');
  });

  it('recovers and loads bundled skills on a subsequent call after a transient fetch failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const degraded = await getAllSkills();
    expect(degraded.map(({ name }) => name)).not.toContain('deep-discuss');

    vi.stubGlobal('fetch', vi.fn(fetchBundledSkillAsset));
    const recovered = await getAllSkills();
    expect(recovered.map(({ name }) => name)).toContain('deep-discuss');
    expect(recovered.map(({ name }) => name)).toContain('custom-triage');
  });

  it('keeps the shared bundled skill inventory aligned with the package policy', () => {
    const policy = JSON.parse(
      readFileSync(resolve(rootDir, 'scripts/bundled-skill-package-policy.json'), 'utf8'),
    ) as { schemaVersion: number; budget: { assetCount: number; assetRawBytes: number } };
    const inventory = collectBundledSkillInventory(rootDir);

    expect(inventory.schemaVersion).toBe(policy.schemaVersion);
    const allPaths = [
      ...inventory.groups.officecli.map((rel) => ({ group: 'officecli' as const, rel })),
      ...inventory.groups['spec-driven-develop'].map((rel) => ({
        group: 'spec-driven-develop' as const,
        rel,
      })),
    ];
    expect(allPaths).toHaveLength(policy.budget.assetCount);
    const totalBytes = allPaths.reduce(
      (sum, { group, rel }) =>
        sum + readFileSync(resolve(inventory.sourceRoots[group], rel)).byteLength,
      0,
    );
    expect(totalBytes).toBe(policy.budget.assetRawBytes);
  });
});
