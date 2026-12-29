import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_CONTEXT_SCHEMA_VERSION } from '../core/project/types';
import { SAVED_ITEMS_SCHEMA_VERSION } from '../core/saved-items/types';
import { SYNC_FILE_KEYS, type SyncFileKey } from '../core/sync/contracts';
import type { VersionedOAuthSyncConfig } from '../core/sync/config';
import type { SyncErrorTranslator } from '../core/sync/oauth-client';
import type { SyncDataSnapshot } from '../core/sync/snapshot';
import type { StorageBackend } from '../core/sync/storage-backend';
import type {
  LocalSkillSource,
  Memory,
  ProjectContextState,
  SavedItemsState,
  Skill,
  SkillImportSource,
  SyncConfig,
  SystemPromptPreset,
} from '../core/types';

const mockCreateStorageBackend = vi.fn();
const mockAuthorizeGDrive = vi.fn();
const mockAuthorizeOneDrive = vi.fn();
const mockWithSyncLocalStateLock = vi.fn(<T>(fn: () => Promise<T>) => fn());
const mockGetAllMemoriesAlreadyLocked = vi.fn();
const mockGetUserSkillsAlreadyLocked = vi.fn();
const mockGetAllSkillSourcesAlreadyLocked = vi.fn();
const mockGetAllPresetsAlreadyLocked = vi.fn();
const mockGetProjectContextStateAlreadyLocked = vi.fn();
const mockGetSavedItemsStateAlreadyLocked = vi.fn();
const mockReadCurrentSyncGeneration = vi.fn();
const mockUploadSyncGeneration = vi.fn();

vi.mock('../core/sync/backend-factory', () => ({
  createStorageBackend: (...args: unknown[]) => mockCreateStorageBackend(...args),
}));

vi.mock('../core/sync/gdrive-client', () => ({
  authorizeGDrive: (...args: unknown[]) => mockAuthorizeGDrive(...args),
}));

vi.mock('../core/sync/onedrive-client', () => ({
  authorizeOneDrive: (...args: unknown[]) => mockAuthorizeOneDrive(...args),
}));

vi.mock('../core/persistence/local-state-lock', () => ({
  withSyncLocalStateLock: <T>(fn: () => Promise<T>) => mockWithSyncLocalStateLock(fn),
}));

vi.mock('../core/memory/store', () => ({
  getAllMemoriesAlreadyLocked: () => mockGetAllMemoriesAlreadyLocked(),
}));

vi.mock('../core/skill/registry', () => ({
  getUserSkillsAlreadyLocked: () => mockGetUserSkillsAlreadyLocked(),
  getAllSkillSourcesAlreadyLocked: () => mockGetAllSkillSourcesAlreadyLocked(),
}));

vi.mock('../core/preset/store', () => ({
  getAllPresetsAlreadyLocked: () => mockGetAllPresetsAlreadyLocked(),
}));

vi.mock('../core/project', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/project')>();
  return {
    ...actual,
    getProjectContextStateAlreadyLocked: () => mockGetProjectContextStateAlreadyLocked(),
  };
});

vi.mock('../core/saved-items', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/saved-items')>();
  return {
    ...actual,
    getSavedItemsStateAlreadyLocked: () => mockGetSavedItemsStateAlreadyLocked(),
  };
});

vi.mock('../core/sync/generation', () => ({
  readCurrentSyncGeneration: (...args: unknown[]) => mockReadCurrentSyncGeneration(...args),
  uploadSyncGeneration: (...args: unknown[]) => mockUploadSyncGeneration(...args),
}));

import { createSyncRuntimeService } from '../entrypoints/background/sync-runtime-service';

const translate: SyncErrorTranslator = (key, params) =>
  params ? `${key}:${JSON.stringify(params)}` : key;

const WEBDAV_CONFIG: SyncConfig = {
  provider: 'webdav',
  url: 'https://dav.example.test/remote.php/dav/files/user/',
  username: 'user',
  password: 'secret',
  remotePath: '/deepseek-pp/',
  lastSyncAt: null,
};

const GDRIVE_CONFIG: VersionedOAuthSyncConfig = {
  provider: 'gdrive',
  schemaVersion: 1,
  revision: 1,
  clientId: 'gdrive-client-id',
  clientSecret: 'gdrive-client-secret',
  refreshToken: 'gdrive-refresh-token',
  lastSyncAt: null,
};

const ONEDRIVE_CONFIG: VersionedOAuthSyncConfig = {
  provider: 'onedrive',
  schemaVersion: 1,
  revision: 1,
  clientId: 'onedrive-client-id',
  clientSecret: 'onedrive-client-secret',
  refreshToken: 'onedrive-refresh-token',
  lastSyncAt: null,
};

function createMemory(overrides: Partial<Memory> = {}): Memory {
  return {
    id: 101,
    syncId: 'mem-1',
    scope: 'global',
    type: 'topic',
    name: 'Workspace',
    content: 'Use Vitest',
    description: '',
    tags: ['testing'],
    pinned: false,
    createdAt: 1000,
    updatedAt: 2000,
    accessCount: 1,
    lastAccessedAt: 2000,
    ...overrides,
  };
}

function createCustomSkill(name: string): Skill {
  return {
    name,
    description: `${name} description`,
    instructions: `${name} instructions`,
    source: 'custom',
    memoryEnabled: false,
    enabled: true,
  };
}

function createLocalSkill(name: string, sourceId: string): Skill {
  return {
    name,
    description: `${name} local description`,
    instructions: `${name} local instructions`,
    source: 'remote',
    memoryEnabled: false,
    enabled: true,
    remote: {
      provider: 'local',
      sourceId,
      path: 'SKILL.md',
      originalName: name,
      importedAt: 1000,
      updatedAt: 2000,
      localRootPath: '/tmp/demo-skills',
      localDirectory: '/tmp/demo-skills',
      localDisplayName: 'demo-skills',
      includedFiles: [],
      omittedFiles: [],
      warnings: [],
    },
  };
}

function createLocalSource(id: string, importedSkillNames: string[]): LocalSkillSource {
  return {
    id,
    provider: 'local',
    rootPath: '/tmp/demo-skills',
    displayName: 'demo-skills',
    directoryName: 'demo-skills',
    importedAt: 1000,
    updatedAt: 2000,
    skillPaths: ['SKILL.md'],
    importedSkillNames,
    warnings: [],
  };
}

function createGithubSource(id: string, importedSkillNames: string[]): SkillImportSource {
  return {
    id,
    provider: 'github',
    owner: 'octocat',
    repo: 'skills',
    repository: 'octocat/skills',
    ref: 'main',
    rootPath: '',
    commitSha: 'abc1234',
    defaultBranch: 'main',
    url: 'https://github.com/octocat/skills',
    repoUrl: 'https://github.com/octocat/skills',
    importedAt: 1000,
    updatedAt: 2000,
    skillPaths: ['SKILL.md'],
    importedSkillNames,
  };
}

function createPreset(): SystemPromptPreset {
  return {
    id: 'preset-1',
    name: 'Reviewer',
    content: 'Review carefully',
    createdAt: 1000,
    updatedAt: 2000,
  };
}

function createProjectContextState(): ProjectContextState {
  return {
    schemaVersion: PROJECT_CONTEXT_SCHEMA_VERSION,
    pendingProjectId: null,
    projects: [
      {
        id: 'proj-1',
        name: 'AI Studio++',
        description: 'Extension',
        instructions: 'Keep tests fast',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ],
    conversations: [
      {
        conversationId: 'conv-1',
        projectId: 'proj-1',
        title: 'Test plan',
        url: 'https://chat.deepseek.com/a/chat/s/conv-1',
        addedAt: 1000,
        lastSeenAt: 2000,
      },
    ],
  };
}

function createSavedItemsState(): SavedItemsState {
  return {
    schemaVersion: SAVED_ITEMS_SCHEMA_VERSION,
    items: [
      {
        id: 'item-1',
        syncId: 'saved-sync-1',
        title: 'Snippet',
        content: 'console.log(1)',
        kind: 'snippet',
        tags: [],
        createdAt: 1000,
        updatedAt: 2000,
      },
    ],
  };
}

function createMockBackend(
  files: Partial<Record<SyncFileKey, string | null>> = {},
): StorageBackend {
  return {
    test: vi.fn(async () => undefined),
    ensureStore: vi.fn(async () => undefined),
    put: vi.fn(async () => undefined),
    get: vi.fn(async (key: string) => files[key as SyncFileKey] ?? null),
  };
}

describe('createSyncRuntimeService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAllMemoriesAlreadyLocked.mockResolvedValue([]);
    mockGetUserSkillsAlreadyLocked.mockResolvedValue([]);
    mockGetAllSkillSourcesAlreadyLocked.mockResolvedValue([]);
    mockGetAllPresetsAlreadyLocked.mockResolvedValue([]);
    mockGetProjectContextStateAlreadyLocked.mockResolvedValue({ projects: [], conversations: [] });
    mockGetSavedItemsStateAlreadyLocked.mockResolvedValue({ items: [] });
  });

  it('delegates test() to the configured storage backend', async () => {
    const backend = createMockBackend();
    mockCreateStorageBackend.mockReturnValue(backend);
    const service = createSyncRuntimeService({
      translate,
      beginLocalApply: vi.fn(),
    });

    await service.test(WEBDAV_CONFIG);

    expect(mockCreateStorageBackend).toHaveBeenCalledWith(WEBDAV_CONFIG, translate);
    expect(backend.test).toHaveBeenCalledTimes(1);
  });

  it('routes authorize() to Google Drive or OneDrive based on provider', async () => {
    mockAuthorizeGDrive.mockResolvedValue('gdrive-token');
    mockAuthorizeOneDrive.mockResolvedValue('onedrive-token');
    const service = createSyncRuntimeService({
      translate,
      beginLocalApply: vi.fn(),
    });

    await expect(service.authorize(GDRIVE_CONFIG)).resolves.toBe('gdrive-token');
    expect(mockAuthorizeGDrive).toHaveBeenCalledWith(GDRIVE_CONFIG, translate);
    expect(mockAuthorizeOneDrive).not.toHaveBeenCalled();

    await expect(service.authorize(ONEDRIVE_CONFIG)).resolves.toBe('onedrive-token');
    expect(mockAuthorizeOneDrive).toHaveBeenCalledWith(ONEDRIVE_CONFIG, translate);
  });

  it('reads locked local state, strips memory IDs, filters local-only skills/sources, and uploads a generation', async () => {
    const backend = createMockBackend();
    mockCreateStorageBackend.mockReturnValue(backend);
    mockUploadSyncGeneration.mockResolvedValue(undefined);

    const localSource = createLocalSource('local:/tmp/demo-skills', ['local-skill']);
    const githubSource = createGithubSource('github:octocat/skills', ['remote-skill']);
    mockGetAllMemoriesAlreadyLocked.mockResolvedValue([createMemory({ id: 777 })]);
    mockGetUserSkillsAlreadyLocked.mockResolvedValue([
      createCustomSkill('remote-skill'),
      createLocalSkill('local-skill', localSource.id),
    ]);
    mockGetAllSkillSourcesAlreadyLocked.mockResolvedValue([githubSource, localSource]);
    mockGetAllPresetsAlreadyLocked.mockResolvedValue([createPreset()]);
    mockGetProjectContextStateAlreadyLocked.mockResolvedValue(createProjectContextState());
    mockGetSavedItemsStateAlreadyLocked.mockResolvedValue(createSavedItemsState());

    const service = createSyncRuntimeService({
      translate,
      beginLocalApply: vi.fn(),
    });

    const counts = await service.upload(WEBDAV_CONFIG);

    expect(mockWithSyncLocalStateLock).toHaveBeenCalledTimes(1);
    expect(backend.ensureStore).toHaveBeenCalledTimes(1);
    expect(mockUploadSyncGeneration).toHaveBeenCalledTimes(1);
    const [uploadedBackend, uploadedFiles] = mockUploadSyncGeneration.mock.calls[0] as [
      StorageBackend,
      Array<{ key: SyncFileKey; content: string }>,
    ];
    expect(uploadedBackend).toBe(backend);

    const fileMap = new Map(uploadedFiles.map((file) => [file.key, JSON.parse(file.content)]));
    expect(fileMap.get(SYNC_FILE_KEYS.memories)).toEqual([
      expect.not.objectContaining({ id: 777 }),
    ]);
    expect(fileMap.get(SYNC_FILE_KEYS.skills)).toEqual([
      expect.objectContaining({ name: 'remote-skill' }),
    ]);
    expect(fileMap.get(SYNC_FILE_KEYS.skillSources)).toEqual([
      expect.objectContaining({ id: githubSource.id }),
    ]);
    expect(counts).toEqual({
      memories: 1,
      skills: 1,
      presets: 1,
      projects: 1,
      projectConversations: 1,
      savedItems: 1,
    });
  });

  it('reads generation snapshots before beginLocalApply and merges local skill imports during staging', async () => {
    const backend = createMockBackend();
    mockCreateStorageBackend.mockReturnValue(backend);

    const localSource = createLocalSource('local:/tmp/demo-skills', ['shared-skill']);
    const localSkill = createLocalSkill('shared-skill', localSource.id);
    const githubSource = createGithubSource('github:octocat/skills', ['shared-skill']);
    mockGetUserSkillsAlreadyLocked.mockResolvedValue([localSkill]);
    mockGetAllSkillSourcesAlreadyLocked.mockResolvedValue([localSource]);

    const events: string[] = [];
    const generationFiles = new Map<SyncFileKey, string>([
      [SYNC_FILE_KEYS.memories, JSON.stringify([createMemory()])],
      [SYNC_FILE_KEYS.skills, JSON.stringify([createCustomSkill('shared-skill')])],
      [SYNC_FILE_KEYS.skillSources, JSON.stringify([githubSource])],
      [SYNC_FILE_KEYS.presets, JSON.stringify([createPreset()])],
      [SYNC_FILE_KEYS.projectContext, JSON.stringify(createProjectContextState())],
      [SYNC_FILE_KEYS.savedItems, JSON.stringify(createSavedItemsState())],
    ]);
    mockReadCurrentSyncGeneration.mockImplementation(async () => {
      events.push('readCurrentSyncGeneration');
      return generationFiles;
    });

    const beginLocalApply = vi.fn(async (stage: () => Promise<SyncDataSnapshot>) => {
      events.push('beginLocalApply');
      return stage();
    });

    const service = createSyncRuntimeService({ translate, beginLocalApply });
    const result = await service.download(WEBDAV_CONFIG);

    expect(events).toEqual(['readCurrentSyncGeneration', 'beginLocalApply']);
    expect(backend.get).not.toHaveBeenCalled();
    expect(beginLocalApply).toHaveBeenCalledTimes(1);
    const stagedSnapshot = (await beginLocalApply.mock.results[0].value) as SyncDataSnapshot;
    expect(stagedSnapshot.skills.map((skill) => skill.name)).toEqual([
      'shared-skill',
      'shared-skill-2',
    ]);
    expect(stagedSnapshot.skillSources.map((source) => source.id)).toEqual([
      githubSource.id,
      localSource.id,
    ]);
    expect(result).toEqual({
      counts: {
        memories: 1,
        skills: 2,
        presets: 1,
        projects: 1,
        projectConversations: 1,
        savedItems: 1,
      },
      projectContextChanged: true,
      savedItemsChanged: true,
    });
  });

  it('falls back to legacy remote files when no generation pointer exists and tolerates absent optional files', async () => {
    const backend = createMockBackend({
      [SYNC_FILE_KEYS.memories]: JSON.stringify([createMemory()]),
      [SYNC_FILE_KEYS.skills]: JSON.stringify([createCustomSkill('legacy-skill')]),
      [SYNC_FILE_KEYS.presets]: JSON.stringify([createPreset()]),
      [SYNC_FILE_KEYS.skillSources]: null,
      [SYNC_FILE_KEYS.projectContext]: null,
      [SYNC_FILE_KEYS.savedItems]: null,
    });
    mockCreateStorageBackend.mockReturnValue(backend);
    mockReadCurrentSyncGeneration.mockResolvedValue(null);

    const beginLocalApply = vi.fn(async (stage: () => Promise<SyncDataSnapshot>) => stage());
    const service = createSyncRuntimeService({ translate, beginLocalApply });

    const result = await service.download(WEBDAV_CONFIG);

    expect(backend.get).toHaveBeenCalledWith(SYNC_FILE_KEYS.memories);
    expect(backend.get).toHaveBeenCalledWith(SYNC_FILE_KEYS.skills);
    expect(backend.get).toHaveBeenCalledWith(SYNC_FILE_KEYS.presets);
    expect(result).toEqual({
      counts: {
        memories: 1,
        skills: 1,
        presets: 1,
        projects: 0,
        projectConversations: 0,
        savedItems: 0,
      },
      projectContextChanged: false,
      savedItemsChanged: false,
    });
  });

  it('throws a missing-file error and skips beginLocalApply when a required legacy file is absent', async () => {
    const backend = createMockBackend({
      [SYNC_FILE_KEYS.memories]: JSON.stringify([createMemory()]),
      [SYNC_FILE_KEYS.skills]: null,
      [SYNC_FILE_KEYS.presets]: JSON.stringify([createPreset()]),
    });
    mockCreateStorageBackend.mockReturnValue(backend);
    mockReadCurrentSyncGeneration.mockResolvedValue(null);

    const beginLocalApply = vi.fn();
    const service = createSyncRuntimeService({ translate, beginLocalApply });

    await expect(service.download(WEBDAV_CONFIG)).rejects.toThrow(
      `background.sync.missingRemoteFile:${JSON.stringify({ file: SYNC_FILE_KEYS.skills })}`,
    );
    expect(beginLocalApply).not.toHaveBeenCalled();
  });
});
