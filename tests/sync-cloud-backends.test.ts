import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GDriveSyncConfig, OneDriveSyncConfig, WebdavSyncConfig } from '../core/types';
import { createStorageBackend } from '../core/sync/backend-factory';
import {
  getAccessToken,
  getOptionalRedirectUri,
  getRedirectUri,
  invalidateToken,
  authedFetch,
  runAuthCodeFlow,
} from '../core/sync/oauth-client';
import { createGDriveBackend } from '../core/sync/gdrive-client';
import { createOneDriveBackend } from '../core/sync/onedrive-client';
import type { LocaleMessageKey, MessageParams } from '../core/i18n';

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ permissions: ['identity'] }) },
    identity: {
      getRedirectURL: () => 'https://test-ext.chromiumapp.org/',
      launchWebAuthFlow: vi.fn(),
    },
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

function testT(key: LocaleMessageKey, params?: MessageParams): string {
  const suffix = params ? ` ${JSON.stringify(params)}` : '';
  return `translated:${key}${suffix}`;
}

describe('createStorageBackend routing', () => {
  it('routes each provider to its backend implementation', () => {
    const webdav: WebdavSyncConfig = {
      provider: 'webdav',
      url: 'https://dav',
      username: 'u',
      password: 'p',
      remotePath: 'r',
      lastSyncAt: null,
    };
    const gdrive: GDriveSyncConfig = {
      provider: 'gdrive',
      clientId: 'c',
      clientSecret: 's',
      lastSyncAt: null,
    };
    const onedrive: OneDriveSyncConfig = {
      provider: 'onedrive',
      clientId: 'c',
      clientSecret: 's',
      lastSyncAt: null,
    };

    // No throw + distinct objects per provider is the contract.
    for (const cfg of [webdav, gdrive, onedrive]) {
      const backend = createStorageBackend(cfg);
      expect(typeof backend.test).toBe('function');
      expect(typeof backend.ensureStore).toBe('function');
      expect(typeof backend.get).toBe('function');
      expect(typeof backend.put).toBe('function');
      expect(typeof backend.list).toBe('function');
      expect(typeof backend.delete).toBe('function');
    }
  });
});

describe('WebDAV backend', () => {
  const config: WebdavSyncConfig = {
    provider: 'webdav',
    url: 'https://dav.example.test/remote.php/dav/files/alice',
    username: 'alice',
    password: 'secret',
    remotePath: 'ai-studio-pp',
    lastSyncAt: null,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('list issues PROPFIND with Depth: 1, skips collections, filters by prefix, and handles 404', async () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/remote.php/dav/files/alice/ai-studio-pp/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/remote.php/dav/files/alice/ai-studio-pp/subdir/</D:href>
          <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/remote.php/dav/files/alice/ai-studio-pp/sync-current.json</D:href>
          <D:propstat><D:prop><D:getlastmodified>Mon, 28 Dec 2026 10:00:00 GMT</D:getlastmodified><D:resourcetype/></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>/remote.php/dav/files/alice/ai-studio-pp/sync-generation-g1--manifest.json</D:href>
          <D:propstat><D:prop><D:getlastmodified>Mon, 28 Dec 2026 11:00:00 GMT</D:getlastmodified><D:resourcetype/></D:prop></D:propstat>
        </D:response>
      </D:multistatus>`;

    let missingDir = false;
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.method).toBe('PROPFIND');
      expect((init?.headers as Record<string, string>)?.Depth).toBe('1');
      if (missingDir) return new Response('not found', { status: 404 });
      return new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml' } });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createStorageBackend(config);
    const filtered = await backend.list('sync-generation-');
    expect(filtered).toEqual([
      {
        key: 'sync-generation-g1--manifest.json',
        modifiedAt: Date.parse('Mon, 28 Dec 2026 11:00:00 GMT'),
      },
    ]);

    missingDir = true;
    expect(await backend.list('sync-generation-')).toEqual([]);
  });

  it('delete issues HTTP DELETE and treats 404 as a successful no-op', async () => {
    let status = 204;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(init?.method).toBe('DELETE');
      expect(url).toBe(
        'https://dav.example.test/remote.php/dav/files/alice/ai-studio-pp/sync-generation-g1--memories.json',
      );
      return new Response(null, { status });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createStorageBackend(config);
    await expect(backend.delete('sync-generation-g1--memories.json')).resolves.toBeUndefined();

    status = 404;
    await expect(backend.delete('sync-generation-g1--memories.json')).resolves.toBeUndefined();

    status = 500;
    await expect(backend.delete('sync-generation-g1--memories.json')).rejects.toThrow('HTTP 500');
  });
});

describe('oauth token management', () => {
  const REFRESH_URL = 'https://example.test/token';

  afterEach(() => {
    invalidateToken('test-key');
  });

  it('fails closed when identity is not declared by the active manifest', async () => {
    const launchWebAuthFlow = vi.fn(async () => 'https://test-ext.chromiumapp.org/#code=ignored');
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ permissions: [] }) },
      identity: {
        getRedirectURL: () => 'https://test-ext.chromiumapp.org/',
        launchWebAuthFlow,
      },
    });

    expect(getOptionalRedirectUri()).toBeNull();
    expect(() => getRedirectUri(testT)).toThrow('translated:background.sync.identityUnavailable');
    await expect(runAuthCodeFlow('https://accounts.example.test/auth', testT)).rejects.toThrow(
      'translated:background.sync.identityUnavailable',
    );
    expect(launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('runs OAuth through the sync-owned identity port when permission and APIs exist', async () => {
    const launchWebAuthFlow = vi.fn(
      async () => 'https://test-ext.chromiumapp.org/#code=authorization-code',
    );
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ permissions: ['identity'] }) },
      identity: {
        getRedirectURL: () => 'https://test-ext.chromiumapp.org/',
        launchWebAuthFlow,
      },
    });

    expect(getOptionalRedirectUri()).toBe('https://test-ext.chromiumapp.org/');
    await expect(runAuthCodeFlow('https://accounts.example.test/auth', testT)).resolves.toBe(
      'authorization-code',
    );
    expect(launchWebAuthFlow).toHaveBeenCalledWith({
      url: 'https://accounts.example.test/auth',
      interactive: true,
    });
  });

  it('caches access tokens and reuses them until expiry', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ access_token: 'token-1', expires_in: 3600 }),
    );
    vi.stubGlobal('fetch', fetchImpl);

    await getAccessToken('test-key', 'refresh', REFRESH_URL, { client_id: 'c' });
    await getAccessToken('test-key', 'refresh', REFRESH_URL, { client_id: 'c' });

    // Second call hits the cache — no extra token request.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refreshes the token after invalidation', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ access_token: 'token-2', expires_in: 3600 }),
    );
    vi.stubGlobal('fetch', fetchImpl);

    await getAccessToken('test-key', 'refresh', REFRESH_URL, { client_id: 'c' });
    invalidateToken('test-key');
    await getAccessToken('test-key', 'refresh', REFRESH_URL, { client_id: 'c' });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not reuse an access token for a different refresh-token identity', async () => {
    let tokenCall = 0;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      tokenCall += 1;
      return jsonResponse({ access_token: `token-${tokenCall}`, expires_in: 3600 });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const first = await getAccessToken('test-key', 'refresh-account-a', REFRESH_URL, {
      client_id: 'c',
    });
    const second = await getAccessToken('test-key', 'refresh-account-b', REFRESH_URL, {
      client_id: 'c',
    });

    expect(first).toBe('token-1');
    expect(second).toBe('token-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const secondBody = fetchImpl.mock.calls[1][1]?.body as URLSearchParams;
    expect(secondBody.get('refresh_token')).toBe('refresh-account-b');
  });

  it('uses the injected translator for token refresh failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => textResponse('bad token', 500)),
    );

    await expect(
      getAccessToken('test-key', 'refresh', REFRESH_URL, { client_id: 'c' }, testT),
    ).rejects.toThrow(
      'translated:background.sync.oauthRefreshFailed {"status":500,"detail":": bad token"}',
    );
  });

  it('retries once with a fresh token on 401', async () => {
    // First access token fetch, then the 401, then the refreshed token fetch.
    let tokenCall = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === REFRESH_URL) {
        tokenCall += 1;
        return jsonResponse({ access_token: `token-${tokenCall}`, expires_in: 3600 });
      }
      // API call: 401 first time (with token-1), success after refresh (token-2).
      return tokenCall === 1 ? new Response('unauthorized', { status: 401 }) : textResponse('ok');
    });
    vi.stubGlobal('fetch', fetchImpl);

    const res = await authedFetch(
      'test-key',
      'refresh',
      REFRESH_URL,
      { client_id: 'c' },
      'https://api.test/resource',
      { method: 'GET' },
    );
    expect(res.ok).toBe(true);
    // 1 initial token + 1 API 401 + 1 refresh token + 1 API retry.
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('Google Drive backend', () => {
  const config: GDriveSyncConfig = {
    provider: 'gdrive',
    clientId: 'cid',
    clientSecret: 'sec',
    refreshToken: 'rtok',
    lastSyncAt: null,
  };

  afterEach(() => {
    invalidateToken(`gdrive:${config.clientId}`);
    vi.unstubAllGlobals();
  });

  it('get returns null when the file is absent', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/oauth2.googleapis.com/token')) {
        return jsonResponse({ access_token: 'atok', expires_in: 3600 });
      }
      // files list returns empty → file not found.
      return jsonResponse({ files: [] });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createGDriveBackend(config);
    expect(await backend.get('memories.json')).toBeNull();
  });

  it('uses the newest live object as the canonical file when Drive contains duplicate names', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/oauth2.googleapis.com/token')) {
          return jsonResponse({ access_token: 'atok', expires_in: 3600 });
        }
        if (url.includes('/drive/v3/files?')) {
          return jsonResponse({
            files: [
              {
                id: 'old-file',
                name: 'sync-current.json',
                createdTime: '2026-07-13T10:00:00.000Z',
                modifiedTime: '2026-07-13T10:00:00.000Z',
              },
              {
                id: 'new-file',
                name: 'sync-current.json',
                createdTime: '2026-07-13T10:01:00.000Z',
                modifiedTime: '2026-07-13T10:02:00.000Z',
              },
            ],
          });
        }
        if (url.includes('/drive/v3/files/new-file?alt=media'))
          return textResponse('{"canonical":true}');
        if (url.includes('upload/drive/v3/files/new-file') && init?.method === 'PATCH') {
          return new Response('{}', { status: 200 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createGDriveBackend(config);
    expect(await backend.get('sync-current.json')).toBe('{"canonical":true}');
    await backend.put('sync-current.json', '{"candidate":true}');
    const queryUrl = fetchImpl.mock.calls
      .map(([input]) => (typeof input === 'string' ? input : input.toString()))
      .find((url) => url.includes('/drive/v3/files?'));
    expect(queryUrl).toContain('pageSize=1000');
    expect(new URL(queryUrl!).searchParams.get('q')).toContain('trashed = false');
    expect(
      fetchImpl.mock.calls.some(
        ([input, init]) =>
          (typeof input === 'string' ? input : input.toString()).includes('/new-file') &&
          init?.method === 'PATCH',
      ),
    ).toBe(true);
  });

  it('uses the injected translator when Google Drive is not authorized', async () => {
    const backend = createGDriveBackend({ ...config, refreshToken: undefined }, testT);

    await expect(backend.test()).rejects.toThrow(
      'translated:background.sync.gdriveMissingAuthorization',
    );
  });

  it('put creates a file when absent, updates when present', async () => {
    let listHasFile = false;
    const fetchImpl = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/oauth2.googleapis.com/token')) {
          return jsonResponse({ access_token: 'atok', expires_in: 3600 });
        }
        if (url.includes('/drive/v3/files') && init?.method === 'GET') {
          return jsonResponse(
            listHasFile ? { files: [{ id: 'file-1', name: 'memories.json' }] } : { files: [] },
          );
        }
        if (url.includes('upload/drive/v3/files') && init?.method === 'POST') {
          listHasFile = true;
          return jsonResponse({ id: 'file-1' });
        }
        if (url.includes('upload/drive/v3/files/file-1') && init?.method === 'PATCH') {
          return new Response('{}', { status: 200 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createGDriveBackend(config);
    // First put: no existing file → POST create.
    await backend.put('memories.json', '{"a":1}');
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);

    // Second put: file now exists → PATCH update.
    await backend.put('memories.json', '{"a":2}');
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true);
  });

  it('list paginates across nextPageToken and filters by prefix', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/oauth2.googleapis.com/token')) {
        return jsonResponse({ access_token: 'atok', expires_in: 3600 });
      }
      const parsed = new URL(url);
      const token = parsed.searchParams.get('pageToken');
      if (!token) {
        return jsonResponse({
          nextPageToken: 'page-2',
          files: [
            { id: '1', name: 'sync-current.json', modifiedTime: '2026-12-28T10:00:00.000Z' },
            {
              id: '2',
              name: 'sync-generation-g1--memories.json',
              modifiedTime: '2026-12-28T09:00:00.000Z',
            },
          ],
        });
      }
      if (token === 'page-2') {
        return jsonResponse({
          files: [
            {
              id: '3',
              name: 'sync-generation-g1--manifest.json',
              modifiedTime: '2026-12-28T09:01:00.000Z',
            },
          ],
        });
      }
      return new Response('unexpected', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createGDriveBackend(config);
    const entries = await backend.list('sync-generation-');

    expect(entries).toEqual([
      {
        key: 'sync-generation-g1--memories.json',
        modifiedAt: Date.parse('2026-12-28T09:00:00.000Z'),
      },
      {
        key: 'sync-generation-g1--manifest.json',
        modifiedAt: Date.parse('2026-12-28T09:01:00.000Z'),
      },
    ]);
    expect(fetchImpl.mock.calls.some(([input]) => String(input).includes('pageToken=page-2'))).toBe(
      true,
    );
  });

  it('delete removes matching file IDs and treats missing files and 404 responses as no-ops', async () => {
    const deletedIds: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/oauth2.googleapis.com/token')) {
          return jsonResponse({ access_token: 'atok', expires_in: 3600 });
        }
        if (url.includes('/drive/v3/files?') && init?.method === 'GET') {
          const q = new URL(url).searchParams.get('q') ?? '';
          if (q.includes('missing.json')) return jsonResponse({ files: [] });
          return jsonResponse({
            files: [
              {
                id: 'id-1',
                name: 'sync-generation-g1--memories.json',
                modifiedTime: '2026-12-28T09:00:00.000Z',
              },
              {
                id: 'id-2',
                name: 'sync-generation-g1--memories.json',
                modifiedTime: '2026-12-28T09:01:00.000Z',
              },
            ],
          });
        }
        if (url.includes('/drive/v3/files/id-2') && init?.method === 'DELETE') {
          deletedIds.push('id-2');
          return new Response(null, { status: 204 });
        }
        if (url.includes('/drive/v3/files/id-1') && init?.method === 'DELETE') {
          deletedIds.push('id-1');
          return new Response('not found', { status: 404 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createGDriveBackend(config);
    await expect(backend.delete('missing.json')).resolves.toBeUndefined();
    await expect(backend.delete('sync-generation-g1--memories.json')).resolves.toBeUndefined();
    expect(deletedIds).toEqual(['id-2', 'id-1']);
  });
});

describe('OneDrive backend', () => {
  const config: OneDriveSyncConfig = {
    provider: 'onedrive',
    clientId: 'cid',
    clientSecret: 'sec',
    refreshToken: 'rtok',
    lastSyncAt: null,
  };

  afterEach(() => {
    invalidateToken(`onedrive:${config.clientId}`);
    vi.unstubAllGlobals();
  });

  it('get returns null on 404, content otherwise', async () => {
    let missing = true;
    const fetchImpl = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('login.microsoftonline.com')) {
        return jsonResponse({ access_token: 'atok', expires_in: 3600 });
      }
      return missing ? new Response('not found', { status: 404 }) : textResponse('{"a":1}');
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createOneDriveBackend(config);
    expect(await backend.get('memories.json')).toBeNull();
    missing = false;
    expect(await backend.get('memories.json')).toBe('{"a":1}');
  });

  it('put issues a PUT to the app-root content endpoint', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async (input: string | URL | Request, _init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('login.microsoftonline.com')) {
          return jsonResponse({ access_token: 'atok', expires_in: 3600 });
        }
        return new Response('{}', { status: 200 });
      },
    );
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createOneDriveBackend(config);
    await backend.put('skills.json', '[]');

    const [calledUrl, init] =
      fetchImpl.mock.calls.find(([url]) => typeof url === 'string' && url.includes('approot')) ??
      [];
    expect(calledUrl).toBeDefined();
    expect((init as RequestInit | undefined)?.method).toBe('PUT');
  });

  it('list paginates across @odata.nextLink, skips folders, and filters by prefix', async () => {
    const nextLink =
      'https://graph.microsoft.com/v1.0/me/drive/special/approot/children?$skiptoken=page2';
    const fetchImpl = vi.fn<typeof fetch>(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('login.microsoftonline.com')) {
        return jsonResponse({ access_token: 'atok', expires_in: 3600 });
      }
      if (url === nextLink) {
        return jsonResponse({
          value: [
            {
              name: 'sync-generation-g1--manifest.json',
              lastModifiedDateTime: '2026-12-28T09:01:00.000Z',
            },
          ],
        });
      }
      return jsonResponse({
        value: [
          { name: 'subfolder', folder: { childCount: 1 } },
          { name: 'sync-current.json', lastModifiedDateTime: '2026-12-28T10:00:00.000Z' },
          {
            name: 'sync-generation-g1--memories.json',
            lastModifiedDateTime: '2026-12-28T09:00:00.000Z',
          },
        ],
        '@odata.nextLink': nextLink,
      });
    });
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createOneDriveBackend(config);
    const entries = await backend.list('sync-generation-');

    expect(entries).toEqual([
      {
        key: 'sync-generation-g1--memories.json',
        modifiedAt: Date.parse('2026-12-28T09:00:00.000Z'),
      },
      {
        key: 'sync-generation-g1--manifest.json',
        modifiedAt: Date.parse('2026-12-28T09:01:00.000Z'),
      },
    ]);
    expect(fetchImpl.mock.calls.some(([input]) => String(input) === nextLink)).toBe(true);
  });

  it('delete issues HTTP DELETE and treats 404 as a successful no-op', async () => {
    let status = 204;
    const fetchImpl = vi.fn<typeof fetch>(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('login.microsoftonline.com')) {
          return jsonResponse({ access_token: 'atok', expires_in: 3600 });
        }
        expect(init?.method).toBe('DELETE');
        expect(url).toBe(
          'https://graph.microsoft.com/v1.0/me/drive/special/approot:/sync-generation-g1--memories.json',
        );
        return new Response(null, { status });
      },
    );
    vi.stubGlobal('fetch', fetchImpl);

    const backend = createOneDriveBackend(config);
    await expect(backend.delete('sync-generation-g1--memories.json')).resolves.toBeUndefined();

    status = 404;
    await expect(backend.delete('sync-generation-g1--memories.json')).resolves.toBeUndefined();

    status = 500;
    await expect(backend.delete('sync-generation-g1--memories.json')).rejects.toThrow('HTTP 500');
  });
});
