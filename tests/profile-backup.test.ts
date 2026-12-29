import { describe, expect, it, vi } from 'vitest';
import { createSavedItemsJsonArtifact } from '../core/export/secondary-artifacts';
import type { RuntimeMessageContext } from '../core/messaging/runtime-boundary';
import type { ProjectContextState } from '../core/project/types';
import type { SavedItemsState } from '../core/saved-items/types';
import {
  createSyncLocalApplyCoordinator,
  type SyncApplyStep,
  type SyncLocalApplyJournalPort,
  type SyncLocalApplyPlan,
  type SyncLocalStatePort,
  type SyncUndoPreimageV1,
} from '../core/sync/local-apply';
import { mergeLocalSkillImportsIntoSyncSnapshot } from '../core/sync/local-skill-merge';
import { stageSyncLocalApply } from '../core/sync/local-state-browser';
import {
  createProfileBackupEnvelope,
  getProfileBackupCounts,
  parseAndValidateProfileBackup,
  PROFILE_BACKUP_KIND,
  PROFILE_BACKUP_SCHEMA_VERSION,
  toProfileBackupPreview,
} from '../core/sync/profile-backup';
import type { SyncDataSnapshot } from '../core/sync/snapshot';
import type { Memory, Skill, SkillImportSource, SystemPromptPreset } from '../core/types';
import { createProfileBackupRuntimeHandlers } from '../entrypoints/background/profile-backup-handlers';
import { createProfileBackupService } from '../entrypoints/background/profile-backup-service';

const RUNTIME_CONTEXT: RuntimeMessageContext = {
  runtimeId: 'ext-id',
  surface: 'extension_context',
  senderUrl: 'chrome-extension://ext-id/sidepanel.html',
  senderOrigin: 'chrome-extension://ext-id',
  documentSessionId: 'doc-1',
  tabId: 42,
};

function makeSnapshot(): SyncDataSnapshot {
  const memories: Omit<Memory, 'id'>[] = [
    {
      syncId: 'mem-1',
      scope: 'global',
      type: 'user',
      name: 'Prefers TypeScript',
      content: 'Always use strict TypeScript',
      description: 'Code preference',
      tags: ['ts'],
      pinned: true,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_100,
      accessCount: 2,
      lastAccessedAt: 1_700_000_000_200,
    },
  ];
  const skills: Skill[] = [
    {
      name: 'review-pr',
      description: 'Review PR changes',
      instructions: 'Check for bugs and regressions.',
      source: 'custom',
      memoryEnabled: false,
      enabled: true,
    },
    {
      name: 'local-only-skill',
      description: 'Local disk skill',
      instructions: 'Reads local folder',
      source: 'remote',
      memoryEnabled: false,
      enabled: true,
      remote: {
        provider: 'local',
        sourceId: 'local-src-1',
        path: 'local-only-skill/SKILL.md',
        originalName: 'local-only-skill',
        includedFiles: [],
        omittedFiles: [],
        warnings: [],
        importedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    },
  ];
  const skillSources: SkillImportSource[] = [
    {
      id: 'gh-src-1',
      provider: 'github',
      url: 'https://github.com/octocat/skills',
      owner: 'octocat',
      repo: 'skills',
      repository: 'octocat/skills',
      ref: 'main',
      rootPath: '',
      commitSha: '0123456789abcdef0123456789abcdef01234567',
      defaultBranch: 'main',
      repoUrl: 'https://github.com/octocat/skills',
      importedSkillNames: ['review-pr'],
      skillPaths: ['review-pr/SKILL.md'],
      importedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
    {
      id: 'local-src-1',
      provider: 'local',
      rootPath: '/Users/dev/skills',
      displayName: 'Local Skills',
      directoryName: 'skills',
      importedSkillNames: ['local-only-skill'],
      skillPaths: ['local-only-skill/SKILL.md'],
      warnings: [],
      importedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ];
  const presets: SystemPromptPreset[] = [
    {
      id: 'preset-1',
      name: 'Strict Reviewer',
      content: 'Be concise and thorough.',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ];
  const projectContext: ProjectContextState = {
    schemaVersion: 2,
    projects: [
      {
        id: 'proj-1',
        name: 'AI Studio++',
        description: 'Extension',
        instructions: 'Follow AGENTS.md',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ],
    conversations: [],
    pendingProjectId: null,
  };
  const savedItems: SavedItemsState = {
    schemaVersion: 1,
    items: [
      {
        id: 'saved-1',
        syncId: 'saved-sync-1',
        kind: 'snippet',
        title: 'Release Checklist',
        content: 'Run npm test before tagging.',
        tags: ['release'],
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ],
  };

  return {
    memories,
    skills,
    skillSources,
    presets,
    projectContext,
    savedItems,
  };
}

describe('profile backup envelope & validation', () => {
  it('creates a v1 envelope with SHA-256 checksum, filters local-only skills, and excludes credentials', async () => {
    const snapshot = makeSnapshot();
    const envelope = await createProfileBackupEnvelope(snapshot, {
      appVersion: '1.14.0',
      exportedAt: '2026-12-28T12:00:00.000Z',
    });

    expect(envelope.kind).toBe(PROFILE_BACKUP_KIND);
    expect(envelope.schemaVersion).toBe(PROFILE_BACKUP_SCHEMA_VERSION);
    expect(envelope.exportedAt).toBe('2026-12-28T12:00:00.000Z');
    expect(envelope.appVersion).toBe('1.14.0');
    expect(envelope.checksum.algorithm).toBe('sha256');
    expect(envelope.checksum.value).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(envelope.domains).sort()).toEqual([
      'memories',
      'presets',
      'projectContext',
      'savedItems',
      'skillSources',
      'skills',
    ]);
    // Local-only skills and sources are filtered out by sync-policy
    expect(envelope.domains.skills.map((s) => s.name)).toEqual(['review-pr']);
    expect(envelope.domains.skillSources.map((s) => s.id)).toEqual(['gh-src-1']);

    const serialized = JSON.stringify(envelope, null, 2);
    expect(serialized).not.toContain('deepseek_pp_mcp_servers');
    expect(serialized).not.toContain('deepseek_pp_official_api_key');
    expect(serialized).not.toContain('deepseek_pp_multimodal_settings');
    expect(serialized).not.toContain('deepseekCachedClientHeaders');
    expect(serialized).not.toContain('deepseek_pp_sync_config');

    const parsed = await parseAndValidateProfileBackup(serialized);
    expect(parsed.format).toBe('profile-v1');
    if (parsed.format !== 'profile-v1') throw new Error('Expected profile-v1');
    expect(parsed.counts).toEqual({
      memories: 1,
      skills: 1,
      skillSources: 1,
      presets: 1,
      projects: 1,
      savedItems: 1,
    });
    expect(toProfileBackupPreview(parsed)).toEqual({
      format: 'profile-v1',
      exportedAt: '2026-12-28T12:00:00.000Z',
      appVersion: '1.14.0',
      counts: {
        memories: 1,
        skills: 1,
        skillSources: 1,
        presets: 1,
        projects: 1,
        savedItems: 1,
      },
    });
  });

  it('rejects tampered checksums, malformed JSON, unknown kind, future schemaVersion, and corrupt domains', async () => {
    const envelope = await createProfileBackupEnvelope(makeSnapshot(), {
      appVersion: '1.14.0',
      exportedAt: '2026-12-28T12:00:00.000Z',
    });

    await expect(parseAndValidateProfileBackup('{not json')).rejects.toThrow(/Invalid JSON/i);

    const tampered = structuredClone(envelope);
    tampered.domains.memories[0].name = 'Tampered Name';
    await expect(parseAndValidateProfileBackup(JSON.stringify(tampered))).rejects.toThrow(
      /checksum/i,
    );

    const badKind = { ...envelope, kind: 'deepseek-pp.unknown-kind' };
    await expect(parseAndValidateProfileBackup(JSON.stringify(badKind))).rejects.toThrow(/kind/i);

    const futureVersion = { ...envelope, schemaVersion: 2 };
    await expect(parseAndValidateProfileBackup(JSON.stringify(futureVersion))).rejects.toThrow(
      /schemaVersion/i,
    );

    const futureSavedItems = {
      schemaVersion: 'deepseek-pp.saved-items-export.v2',
      exportedAt: '2026-12-28T12:00:00.000Z',
      items: [],
    };
    await expect(parseAndValidateProfileBackup(JSON.stringify(futureSavedItems))).rejects.toThrow(
      /schemaVersion/i,
    );

    // Corrupt domain record with recomputed checksum must still fail domain validation
    const corruptDomains = { ...envelope.domains, presets: [{ id: 123 }] };
    const { createSha256Checksum } = await import('../core/sync/checksum');
    const corruptEnvelope = {
      ...envelope,
      domains: corruptDomains,
      checksum: await createSha256Checksum(JSON.stringify(corruptDomains)),
    };
    await expect(parseAndValidateProfileBackup(JSON.stringify(corruptEnvelope))).rejects.toThrow();
  });

  it('detects and validates legacy Memory[] (EX-001) and saved-items-export.v1 (EX-003)', async () => {
    const legacyMemories = [
      {
        id: 99,
        syncId: 'legacy-1',
        type: 'user',
        name: 'Legacy Pref',
        content: 'Use dark theme',
        description: 'Theme pref',
        tags: ['ui'],
        pinned: false,
      },
    ];
    const parsedMemories = await parseAndValidateProfileBackup(JSON.stringify(legacyMemories));
    expect(parsedMemories.format).toBe('legacy-memories');
    expect(parsedMemories.counts.memories).toBe(1);
    expect(parsedMemories.counts.skills).toBe(0);

    const savedArtifact = createSavedItemsJsonArtifact(makeSnapshot().savedItems!.items);
    const parsedSaved = await parseAndValidateProfileBackup(savedArtifact.content);
    expect(parsedSaved.format).toBe('saved-items-v1');
    expect(parsedSaved.counts.savedItems).toBe(1);
    expect(parsedSaved.counts.memories).toBe(0);
  });
});

describe('transactional restore & mid-import rollback', () => {
  it('rolls back all six stores and activePresetId when a storage write fails mid-import', async () => {
    const initialMemory: Memory = {
      id: 1,
      syncId: 'orig-mem-1',
      scope: 'global',
      type: 'user',
      name: 'Original Memory',
      content: 'Original content',
      description: 'Original',
      tags: [],
      pinned: false,
      createdAt: 1_600_000_000_000,
      updatedAt: 1_600_000_000_000,
      accessCount: 0,
      lastAccessedAt: 1_600_000_000_000,
    };
    const initialStore = {
      memories: [initialMemory] as unknown as Record<string, unknown>[],
      skills: [
        {
          name: 'orig-skill',
          description: 'orig',
          instructions: 'orig',
          source: 'custom',
          enabled: true,
        },
      ] as unknown,
      skillSources: [] as unknown,
      presets: [
        { id: 'orig-preset', name: 'Orig', content: 'Orig', createdAt: 1, updatedAt: 1 },
      ] as unknown,
      activePreset: 'orig-preset' as unknown,
      projectContext: {
        schemaVersion: 2,
        projects: [],
        conversations: [],
        pendingProjectId: null,
      } as unknown,
      savedItems: { schemaVersion: 1, items: [] } as unknown,
    };
    const store = structuredClone(initialStore);
    let journalRecord: unknown | null = null;

    const journal: SyncLocalApplyJournalPort = {
      readCurrent: async () => journalRecord,
      writeCurrent: async (record) => {
        journalRecord = structuredClone(record);
      },
      clearCurrent: async () => {
        journalRecord = null;
      },
    };

    let failStep: SyncApplyStep | null = 'projectContext';
    const localState: SyncLocalStatePort = {
      async captureUndoPreimage(): Promise<SyncUndoPreimageV1> {
        return {
          memoryRecords: structuredClone(store.memories),
          storage: {
            skills: { present: true, value: structuredClone(store.skills) },
            skillSources: { present: true, value: structuredClone(store.skillSources) },
            presets: { present: true, value: structuredClone(store.presets) },
            activePreset: { present: true, value: structuredClone(store.activePreset) },
            projectContext: { present: true, value: structuredClone(store.projectContext) },
            savedItems: { present: true, value: structuredClone(store.savedItems) },
          },
        };
      },
      stage: stageSyncLocalApply,
      async applyStep(step: SyncApplyStep, plan: SyncLocalApplyPlan): Promise<void> {
        if (step === failStep) {
          throw new Error('Injected mid-import storage quota failure');
        }
        if (step === 'memories')
          store.memories = structuredClone(plan.snapshot.memories) as unknown as Record<
            string,
            unknown
          >[];
        if (step === 'skills') store.skills = structuredClone(plan.snapshot.skills);
        if (step === 'skillSources')
          store.skillSources = structuredClone(plan.snapshot.skillSources);
        if (step === 'presets') store.presets = structuredClone(plan.snapshot.presets);
        if (step === 'activePreset') store.activePreset = undefined;
        if (step === 'projectContext')
          store.projectContext = structuredClone(plan.snapshot.projectContext);
        if (step === 'savedItems') store.savedItems = structuredClone(plan.snapshot.savedItems);
      },
      async restoreStep(step: SyncApplyStep, before: SyncUndoPreimageV1): Promise<void> {
        if (step === 'memories') {
          store.memories = structuredClone(before.memoryRecords);
          return;
        }
        const pre = before.storage[step];
        (store as Record<string, unknown>)[step] = pre.present
          ? structuredClone(pre.value)
          : undefined;
      },
    };

    const coordinator = createSyncLocalApplyCoordinator(localState, journal, {
      now: () => 1_700_000_000_000,
      createOperationId: () => 'op-profile-restore-1',
    });

    const envelope = await createProfileBackupEnvelope(makeSnapshot(), {
      appVersion: '1.14.0',
      exportedAt: '2026-12-28T12:00:00.000Z',
    });
    const parsed = await parseAndValidateProfileBackup(JSON.stringify(envelope));
    if (parsed.format !== 'profile-v1') throw new Error('Expected profile-v1');

    // Mid-import failure at 'projectContext' must roll back memories, skills, skillSources, presets, activePreset
    await expect(coordinator.apply(parsed.snapshot)).rejects.toThrow(
      'Injected mid-import storage quota failure',
    );
    expect(store).toEqual(initialStore);
    expect(journalRecord).toBeNull();

    // Now allow apply to succeed: all 6 domains restore AND dangling activePresetId is cleared
    failStep = null;
    await coordinator.apply(parsed.snapshot);
    expect((store.memories as unknown as Memory[]).map((m) => m.syncId)).toEqual(['mem-1']);
    expect((store.skills as Skill[]).map((s) => s.name)).toEqual(['review-pr']);
    expect((store.presets as SystemPromptPreset[]).map((p) => p.id)).toEqual(['preset-1']);
    expect(store.activePreset).toBeUndefined();
    expect((store.projectContext as ProjectContextState).projects).toHaveLength(1);
    expect((store.savedItems as SavedItemsState).items).toHaveLength(1);
    expect(journalRecord).toBeNull();
  });
});

describe('profile backup service & runtime handlers', () => {
  it('handles export, preview, v1 restore, legacy memory append, saved-items isolated restore, and post-commit broadcasts', async () => {
    let currentSnapshot = makeSnapshot();
    const stageAndApply = vi.fn(async (stage: () => Promise<SyncDataSnapshot>) => {
      const merged = await stage();
      currentSnapshot = merged;
      return merged;
    });
    const importMemories = vi.fn(async (memories: readonly unknown[]) => {
      currentSnapshot = {
        ...currentSnapshot,
        memories: [
          ...currentSnapshot.memories,
          ...memories.map((_, idx) => ({
            ...currentSnapshot.memories[0],
            syncId: `appended-${idx}`,
          })),
        ],
      };
      return memories.map((_, idx) => idx + 10);
    });
    const replaceSavedItems = vi.fn(async (savedItems: SavedItemsState) => {
      currentSnapshot = { ...currentSnapshot, savedItems };
    });
    const notifyCommittedRestore = vi.fn(async () => undefined);

    const service = createProfileBackupService({
      getExtensionVersion: () => '1.14.0',
      now: () => new Date('2026-12-28T15:00:00.000Z'),
      getLocalSnapshot: async () => ({
        ...currentSnapshot,
        skills: currentSnapshot.skills.filter((s) => s.remote?.provider !== 'local'),
        skillSources: currentSnapshot.skillSources.filter((s) => s.provider !== 'local'),
      }),
      mergeWithLocalSkillImports: async (snapshot) => {
        const merged = mergeLocalSkillImportsIntoSyncSnapshot(
          { skills: snapshot.skills, skillSources: snapshot.skillSources },
          { skills: currentSnapshot.skills, skillSources: currentSnapshot.skillSources },
        );
        return { ...snapshot, skills: merged.skills, skillSources: merged.skillSources };
      },
      stageAndApplySnapshotLocally: stageAndApply,
      importMemoriesAtomically: importMemories,
      replaceSavedItemsWithRecovery: replaceSavedItems,
    });

    const handlers = createProfileBackupRuntimeHandlers({
      service,
      notifyCommittedRestore,
    });
    const byType = new Map(handlers.map((h) => [h.type, h]));

    // 1. Export
    const exported = (await byType
      .get('EXPORT_PROFILE_BACKUP')!
      .handle({ type: 'EXPORT_PROFILE_BACKUP' }, RUNTIME_CONTEXT)) as {
      ok: true;
      filename: string;
      content: string;
      counts: ReturnType<typeof getProfileBackupCounts>;
    };
    expect(exported.ok).toBe(true);
    expect(exported.filename).toBe('aistudio-pp-profile-2026-12-28.json');

    // 2. Preview does zero writes and zero broadcasts
    const preview = (await byType
      .get('PREVIEW_PROFILE_BACKUP')!
      .handle(
        { type: 'PREVIEW_PROFILE_BACKUP', payload: { rawText: exported.content } },
        RUNTIME_CONTEXT,
      )) as {
      ok: true;
      preview: { format: string; counts: ReturnType<typeof getProfileBackupCounts> };
    };
    expect(preview.ok).toBe(true);
    expect(preview.preview.format).toBe('profile-v1');
    expect(stageAndApply).not.toHaveBeenCalled();
    expect(notifyCommittedRestore).not.toHaveBeenCalled();

    // 3. Invalid checksum fails with zero writes and zero broadcasts
    const invalidJson = JSON.stringify({
      ...JSON.parse(exported.content),
      checksum: { algorithm: 'sha256', value: '0'.repeat(64) },
    });
    const failedImport = (await byType
      .get('IMPORT_PROFILE_BACKUP')!
      .handle(
        { type: 'IMPORT_PROFILE_BACKUP', payload: { rawText: invalidJson } },
        RUNTIME_CONTEXT,
      )) as { ok: false; error: string };
    expect(failedImport.ok).toBe(false);
    expect(failedImport.error).toMatch(/checksum/i);
    expect(stageAndApply).not.toHaveBeenCalled();
    expect(notifyCommittedRestore).not.toHaveBeenCalled();

    // 4. Full profile v1 restore commits and broadcasts all 3 channels
    const restored = (await byType
      .get('IMPORT_PROFILE_BACKUP')!
      .handle(
        { type: 'IMPORT_PROFILE_BACKUP', payload: { rawText: exported.content } },
        RUNTIME_CONTEXT,
      )) as { ok: true; format: string; currentCounts: ReturnType<typeof getProfileBackupCounts> };
    expect(restored.ok).toBe(true);
    expect(restored.format).toBe('profile-v1');
    expect(stageAndApply).toHaveBeenCalledTimes(1);
    expect(notifyCommittedRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        broadcastState: true,
        broadcastProjectContext: true,
        broadcastSavedItems: true,
      }),
      RUNTIME_CONTEXT,
    );

    // 5. Legacy Memory[] appends and broadcasts only state
    notifyCommittedRestore.mockClear();
    const legacyRes = (await byType.get('IMPORT_PROFILE_BACKUP')!.handle(
      {
        type: 'IMPORT_PROFILE_BACKUP',
        payload: {
          rawText: JSON.stringify([
            {
              type: 'user',
              name: 'Extra',
              content: 'Extra content',
              description: 'Extra description',
              tags: [],
              pinned: false,
            },
          ]),
        },
      },
      RUNTIME_CONTEXT,
    )) as { ok: true; format: string; currentCounts: ReturnType<typeof getProfileBackupCounts> };
    expect(legacyRes.ok).toBe(true);
    expect(legacyRes.format).toBe('legacy-memories');
    expect(importMemories).toHaveBeenCalledTimes(1);
    expect(legacyRes.currentCounts.memories).toBe(2);
    expect(notifyCommittedRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        broadcastState: true,
        broadcastProjectContext: false,
        broadcastSavedItems: false,
      }),
      RUNTIME_CONTEXT,
    );

    // 6. Saved items v1 restores only savedItems and broadcasts only savedItems
    notifyCommittedRestore.mockClear();
    const savedArtifact = createSavedItemsJsonArtifact([
      ...makeSnapshot().savedItems!.items,
      {
        id: 'saved-2',
        syncId: 'saved-sync-2',
        kind: 'bookmark',
        title: 'Docs',
        content: 'https://example.com',
        tags: [],
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ]);
    const savedRes = (await byType
      .get('IMPORT_PROFILE_BACKUP')!
      .handle(
        { type: 'IMPORT_PROFILE_BACKUP', payload: { rawText: savedArtifact.content } },
        RUNTIME_CONTEXT,
      )) as { ok: true; format: string; currentCounts: ReturnType<typeof getProfileBackupCounts> };
    expect(savedRes.ok).toBe(true);
    expect(savedRes.format).toBe('saved-items-v1');
    expect(replaceSavedItems).toHaveBeenCalledTimes(1);
    expect(savedRes.currentCounts.savedItems).toBe(2);
    expect(savedRes.currentCounts.memories).toBe(2);
    expect(notifyCommittedRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        broadcastState: false,
        broadcastProjectContext: false,
        broadcastSavedItems: true,
      }),
      RUNTIME_CONTEXT,
    );
  });
});
