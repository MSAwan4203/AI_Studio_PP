import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchLocalBackendWorkspaceSnapshot,
  restoreLocalBackendWorkspaceSnapshot,
} from '../core/local-backend/client';
import { SYNC_FILE_KEYS } from '../core/sync/contracts';
import { readCurrentSyncGeneration } from '../core/sync/generation';
import type { SyncDataSnapshot } from '../core/sync/snapshot';
import type { StorageBackend } from '../core/sync/storage-backend';
import type { SyncConfig } from '../core/types';
import { startLocalBackendServer } from '../packages/local-backend/src/server';

const memoryStore = new Map<string, string>();
const mockBackend: StorageBackend = {
  async test() {},
  async ensureStore() {},
  async get(key: string) {
    return memoryStore.get(key) ?? null;
  },
  async put(key: string, content: string) {
    memoryStore.set(key, content);
  },
};

vi.mock('../core/sync/backend-factory', () => ({
  createStorageBackend: () => mockBackend,
}));

vi.mock('../core/persistence/local-state-lock', () => ({
  withSyncLocalStateLock: async <T>(fn: () => Promise<T>) => fn(),
}));

vi.mock('../core/memory/store', () => ({
  getAllMemoriesAlreadyLocked: async () => [],
}));

vi.mock('../core/skill/registry', () => ({
  getUserSkillsAlreadyLocked: async () => [],
  getAllSkillSourcesAlreadyLocked: async () => [],
}));

vi.mock('../core/preset/store', () => ({
  getAllPresetsAlreadyLocked: async () => [],
}));

vi.mock('../core/project', () => ({
  getProjectContextStateAlreadyLocked: async () => ({
    schemaVersion: 2,
    projects: [],
    conversations: [],
    pendingProjectId: null,
  }),
  decodeProjectContextState: (v: unknown) => v,
}));

vi.mock('../core/saved-items', () => ({
  getSavedItemsStateAlreadyLocked: async () => ({
    schemaVersion: 1,
    items: [],
  }),
  decodeSavedItemsState: (v: unknown) => v,
}));

const { createSyncRuntimeService } = await import('../entrypoints/background/sync-runtime-service');

const TEST_SYNC_CONFIG: SyncConfig = {
  provider: 'webdav',
  url: 'https://dav.example.com/root',
  username: 'user',
  password: 'pass',
  remotePath: 'AIStudioPP',
  lastSyncAt: null,
};

describe('sync runtime service <-> local backend MCP bridge', () => {
  afterEach(() => {
    memoryStore.clear();
  });

  it('uploads mcp-servers.json inside the checksummed generation when local backend is reachable, and restores with secret preservation on download', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-sync-bridge-'));
    const backendServer = await startLocalBackendServer({
      port: 0,
      shellRoot: tempDir,
      mcpServersFile: join(tempDir, 'mcp-servers.json'),
      authToken: 'bridge-test-token',
      authTokenGenerated: false,
    });
    const addr = backendServer.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const clientConfig = {
      baseUrl: `http://127.0.0.1:${port}`,
      pairingToken: 'bridge-test-token',
      model: 'gemini-helium' as const,
      thinkingLevel: 'medium' as const,
      enableLocalTools: true,
    };

    try {
      // Seed local backend with an HTTP server holding a local auth header and a stdio server holding an env secret
      await backendServer.mcpManager.addServer({
        id: 'github-ro',
        name: 'github',
        transport: 'http',
        url: 'https://api.githubcopilot.com/mcp/',
        headers: { Authorization: 'Bearer ghp_keep_me_local' },
        readOnly: true,
        requireApproval: false,
        enabled: false,
      });
      await backendServer.mcpManager.addServer({
        id: 'local-stdio',
        name: 'my-cli',
        transport: 'stdio',
        command: 'node',
        args: ['-e', 'process.exit(0)'],
        env: { API_SECRET: 'stdio_keep_me_local' },
        readOnly: true,
        requireApproval: false,
        enabled: false,
      });

      const runtime = createSyncRuntimeService({
        translate: (key) => key,
        beginLocalApply: async (stage) => stage(),
        localBackendBridge: {
          fetchWorkspaceSnapshot: () => fetchLocalBackendWorkspaceSnapshot(clientConfig),
          restoreWorkspaceSnapshot: (servers) =>
            restoreLocalBackendWorkspaceSnapshot(clientConfig, servers),
        },
      });

      // 1. Upload includes mcp-servers.json without any secrets
      const uploadCounts = await runtime.upload(TEST_SYNC_CONFIG);
      expect(uploadCounts.mcpServers).toBe(2);
      expect(uploadCounts.mcpSyncDeferred).toBeUndefined();

      const remoteGen = await readCurrentSyncGeneration(mockBackend);
      expect(remoteGen).not.toBeNull();
      const mcpRaw = remoteGen!.get(SYNC_FILE_KEYS.mcpServers);
      expect(mcpRaw).toBeDefined();
      expect(mcpRaw).not.toContain('ghp_keep_me_local');
      expect(mcpRaw).not.toContain('stdio_keep_me_local');

      // 2. Add an extra local server that is NOT in the cloud snapshot
      await backendServer.mcpManager.addServer({
        id: 'stale-server',
        name: 'stale',
        transport: 'http',
        url: 'https://example.com/mcp',
        readOnly: true,
        requireApproval: false,
        enabled: false,
      });
      expect(backendServer.mcpManager.listServers()).toHaveLength(3);

      // 3. Download reconciles local MCP servers: removes stale-server, preserves local headers & env
      const downloadResult = await runtime.download(TEST_SYNC_CONFIG);
      expect(downloadResult.counts.mcpServers).toBe(2);
      expect(downloadResult.counts.mcpSyncDeferred).toBeUndefined();

      const afterServers = backendServer.mcpManager.listServers();
      expect(afterServers.map((s) => s.id).sort()).toEqual(['github-ro', 'local-stdio']);
      expect(afterServers.find((s) => s.id === 'github-ro')?.hasHeaders).toBe(true);
      expect(afterServers.find((s) => s.id === 'local-stdio')?.hasEnv).toBe(true);
    } finally {
      await backendServer.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('succeeds for browser domains and notes deferred MCP sync when local backend is offline', async () => {
    const runtime = createSyncRuntimeService({
      translate: (key) => key,
      beginLocalApply: async (stage) => stage(),
      localBackendBridge: {
        fetchWorkspaceSnapshot: async () => ({
          ok: false,
          reachable: false,
          deferred: true,
          reason: 'Local backend is offline.',
        }),
        restoreWorkspaceSnapshot: async () => ({
          ok: false,
          reachable: false,
          deferred: true,
          reason: 'Local backend is offline.',
        }),
      },
    });

    // Upload succeeds without mcp-servers.json
    const uploadCounts = await runtime.upload(TEST_SYNC_CONFIG);
    expect(uploadCounts.mcpSyncDeferred).toBe(true);
    expect(uploadCounts.mcpServers).toBeUndefined();

    const remoteGen = await readCurrentSyncGeneration(mockBackend);
    expect(remoteGen).not.toBeNull();
    expect(remoteGen!.has(SYNC_FILE_KEYS.mcpServers)).toBe(false);

    // Download of generation without mcp-servers.json succeeds cleanly
    const downloadWithoutMcp = await runtime.download(TEST_SYNC_CONFIG);
    expect(downloadWithoutMcp.counts.mcpSyncDeferred).toBeUndefined();

    // Now upload a generation WITH mcp-servers.json from another machine, then download while offline
    const onlineRuntime = createSyncRuntimeService({
      translate: (key) => key,
      beginLocalApply: async (stage) => stage(),
      localBackendBridge: {
        fetchWorkspaceSnapshot: async () => ({
          ok: true,
          reachable: true,
          deferred: false,
          snapshot: {
            schemaVersion: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
            mcpServers: [
              {
                id: 'cloud-mcp-1',
                name: 'sentry',
                transport: 'http',
                enabled: true,
                readOnly: true,
                requireApproval: false,
                url: 'https://mcp.sentry.dev/mcp',
              },
            ],
          },
        }),
        restoreWorkspaceSnapshot: async () => ({ ok: true, reachable: true, deferred: false }),
      },
    });
    await onlineRuntime.upload(TEST_SYNC_CONFIG);

    const appliedSnapshots: SyncDataSnapshot[] = [];
    const offlineDownloadRuntime = createSyncRuntimeService({
      translate: (key) => key,
      beginLocalApply: async (stage) => {
        const snap = await stage();
        appliedSnapshots.push(snap);
        return snap;
      },
      localBackendBridge: {
        fetchWorkspaceSnapshot: async () => ({ ok: false, reachable: false, deferred: true }),
        restoreWorkspaceSnapshot: async () => ({
          ok: false,
          reachable: false,
          deferred: true,
          reason: 'Local backend is offline.',
        }),
      },
    });
    const offlineDownloadResult = await offlineDownloadRuntime.download(TEST_SYNC_CONFIG);
    expect(appliedSnapshots).toHaveLength(1);
    expect(offlineDownloadResult.counts.mcpSyncDeferred).toBe(true);
  });
});
