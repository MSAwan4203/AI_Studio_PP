import type { GDriveSyncConfig } from '../types';
import {
  StoragePreconditionFailedError,
  type StorageBackend,
  type StorageConditionalPutOptions,
  type StoragePutResult,
  type StorageReadWithMetaResult,
} from './storage-backend';
import {
  authedFetch,
  defaultSyncErrorTranslator,
  exchangeCodeForTokens,
  getRedirectUri,
  runAuthCodeFlow,
  type SyncErrorTranslator,
} from './oauth-client';

/**
 * Google Drive sync backend using the hidden appDataFolder.
 *
 * Files are addressed by name inside appDataFolder — users never see them in
 * their Drive and cannot accidentally delete them. Sync keys (memories.json,
 * etc.) map 1:1 to Drive file names.
 */

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://www.googleapis.com/drive/v3';

/** Minimal credentials needed to run the authorization flow (no timestamp). */
type GDriveAuthInput = Pick<GDriveSyncConfig, 'clientId' | 'clientSecret'>;

interface DriveFileMeta {
  id: string;
  name: string;
  createdTime?: string;
  modifiedTime?: string;
  version?: string | number;
  md5Checksum?: string;
  headRevisionId?: string;
}

const SYNTHETIC_GDRIVE_ETAG_PREFIX = '"gdrive:';

function normalizeEtag(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildDriveMetaEtag(meta: DriveFileMeta): string | null {
  const versionToken =
    meta.version !== undefined && String(meta.version).length > 0
      ? String(meta.version)
      : (meta.headRevisionId ?? meta.md5Checksum ?? meta.modifiedTime ?? null);
  if (!versionToken) return null;
  return `${SYNTHETIC_GDRIVE_ETAG_PREFIX}${meta.id}:${versionToken}"`;
}

function buildAuthUrl(config: GDriveAuthInput, t: SyncErrorTranslator): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: getRedirectUri(t),
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    scope: DRIVE_SCOPE,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

function cacheKey(config: GDriveSyncConfig): string {
  return `gdrive:${config.clientId}`;
}

function refreshParams(config: GDriveSyncConfig): Record<string, string> {
  return {
    client_id: config.clientId,
    client_secret: config.clientSecret,
  };
}

/**
 * Run first-time authorization: opens the consent screen, exchanges the code
 * for tokens, and returns the durable refresh_token (to persist in config).
 */
export async function authorizeGDrive(
  config: GDriveAuthInput,
  t: SyncErrorTranslator = defaultSyncErrorTranslator,
): Promise<string> {
  const code = await runAuthCodeFlow(buildAuthUrl(config, t), t);
  const tokens = await exchangeCodeForTokens(
    TOKEN_URL,
    {
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: getRedirectUri(t),
    },
    t,
  );
  if (!tokens.refreshToken) {
    throw new Error(t('background.sync.gdriveMissingRefreshToken'));
  }
  return tokens.refreshToken;
}

// Escape a string for safe embedding in a Drive API `q` filter literal.
// Drive's query language requires escaping both backslashes and single quotes.
function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findFileMeta(
  config: GDriveSyncConfig,
  name: string,
  t: SyncErrorTranslator,
): Promise<DriveFileMeta | null> {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    fields: 'files(id,name,createdTime,modifiedTime,version,md5Checksum,headRevisionId)',
    q: `name = '${escapeDriveQueryLiteral(name)}' and trashed = false`,
    pageSize: '1000',
  });
  const res = await authedFetch(
    cacheKey(config),
    requireRefreshToken(config, t),
    TOKEN_URL,
    refreshParams(config),
    `${API_BASE}/files?${params.toString()}`,
    { method: 'GET' },
    t,
  );
  if (!res.ok)
    throw new Error(t('background.sync.gdriveQueryFailed', { name, status: res.status }));
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  const matches = (data.files ?? [])
    .filter((file) => file.name === name)
    .sort(compareDriveFilesNewestFirst);
  return matches[0] ?? null;
}

function compareDriveFilesNewestFirst(left: DriveFileMeta, right: DriveFileMeta): number {
  const modifiedDelta = driveTimestamp(right.modifiedTime) - driveTimestamp(left.modifiedTime);
  if (modifiedDelta !== 0) return modifiedDelta;
  const createdDelta = driveTimestamp(right.createdTime) - driveTimestamp(left.createdTime);
  if (createdDelta !== 0) return createdDelta;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function driveTimestamp(value: string | undefined): number {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

async function createFile(
  config: GDriveSyncConfig,
  name: string,
  content: string,
  t: SyncErrorTranslator,
): Promise<StoragePutResult> {
  // Multipart upload: metadata (name + parents) + JSON body.
  const boundary = 'deepseek_pp_sync';
  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({ name, parents: ['appDataFolder'] }) +
    `\r\n--${boundary}\r\n` +
    'Content-Type: application/json; charset=utf-8\r\n\r\n' +
    content +
    `\r\n--${boundary}--`;
  const res = await authedFetch(
    cacheKey(config),
    requireRefreshToken(config, t),
    TOKEN_URL,
    refreshParams(config),
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,createdTime,modifiedTime,version,md5Checksum,headRevisionId',
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
    t,
  );
  if (!res.ok)
    throw new Error(t('background.sync.gdriveUploadFailed', { name, status: res.status }));
  return { etag: await extractDriveResponseEtag(res) };
}

async function updateFile(
  config: GDriveSyncConfig,
  fileId: string,
  name: string,
  content: string,
  t: SyncErrorTranslator,
  expectedEtag?: string | null,
): Promise<StoragePutResult> {
  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (
    typeof expectedEtag === 'string' &&
    expectedEtag.length > 0 &&
    !expectedEtag.startsWith(SYNTHETIC_GDRIVE_ETAG_PREFIX)
  ) {
    requestHeaders['If-Match'] = expectedEtag;
  }
  const res = await authedFetch(
    cacheKey(config),
    requireRefreshToken(config, t),
    TOKEN_URL,
    refreshParams(config),
    `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,name,createdTime,modifiedTime,version,md5Checksum,headRevisionId`,
    {
      method: 'PATCH',
      headers: requestHeaders,
      body: content,
    },
    t,
  );
  if (res.status === 412) {
    throw new StoragePreconditionFailedError(name, expectedEtag ?? null);
  }
  if (!res.ok)
    throw new Error(t('background.sync.gdriveUploadFailed', { name, status: res.status }));
  return { etag: await extractDriveResponseEtag(res) };
}

async function extractDriveResponseEtag(res: Response): Promise<string | null> {
  const headerEtag = normalizeEtag(res.headers.get('etag'));
  if (headerEtag) return headerEtag;
  try {
    const meta = (await res.json()) as Partial<DriveFileMeta>;
    if (meta && typeof meta.id === 'string') {
      return buildDriveMetaEtag({
        id: meta.id,
        name: typeof meta.name === 'string' ? meta.name : '',
        createdTime: meta.createdTime,
        modifiedTime: meta.modifiedTime,
        version: meta.version,
        md5Checksum: meta.md5Checksum,
        headRevisionId: meta.headRevisionId,
      });
    }
  } catch {
    // Ignore non-JSON or empty response bodies.
  }
  return null;
}

function requireRefreshToken(config: GDriveSyncConfig, t: SyncErrorTranslator): string {
  if (!config.refreshToken) {
    throw new Error(t('background.sync.gdriveMissingAuthorization'));
  }
  return config.refreshToken;
}

export function createGDriveBackend(
  config: GDriveSyncConfig,
  t: SyncErrorTranslator = defaultSyncErrorTranslator,
): StorageBackend {
  return {
    async test(): Promise<void> {
      requireRefreshToken(config, t);
      // A successful appDataFolder list == credentials + token are valid.
      const params = new URLSearchParams({
        spaces: 'appDataFolder',
        pageSize: '1',
        fields: 'files(id)',
      });
      const res = await authedFetch(
        cacheKey(config),
        requireRefreshToken(config, t),
        TOKEN_URL,
        refreshParams(config),
        `${API_BASE}/files?${params.toString()}`,
        { method: 'GET' },
        t,
      );
      if (res.status === 401) throw new Error(t('background.sync.gdriveAuthorizationExpired'));
      if (!res.ok)
        throw new Error(t('background.sync.gdriveConnectFailed', { status: res.status }));
    },

    async ensureStore(): Promise<void> {
      // appDataFolder is implicit — nothing to create.
    },

    async get(key: string): Promise<string | null> {
      const result = await this.getWithMeta!(key);
      return result ? result.content : null;
    },

    async getWithMeta(key: string): Promise<StorageReadWithMetaResult | null> {
      const meta = await findFileMeta(config, key, t);
      if (!meta) return null;
      const res = await authedFetch(
        cacheKey(config),
        requireRefreshToken(config, t),
        TOKEN_URL,
        refreshParams(config),
        `${API_BASE}/files/${meta.id}?alt=media`,
        { method: 'GET' },
        t,
      );
      if (res.status === 404) return null;
      if (!res.ok)
        throw new Error(t('background.sync.gdriveDownloadFailed', { key, status: res.status }));
      return {
        content: await res.text(),
        etag: normalizeEtag(res.headers.get('etag')) ?? buildDriveMetaEtag(meta),
      };
    },

    async put(key: string, content: string): Promise<void> {
      await this.putConditional!(key, content);
    },

    async putConditional(
      key: string,
      content: string,
      options?: StorageConditionalPutOptions,
    ): Promise<StoragePutResult> {
      const meta = await findFileMeta(config, key, t);
      if (options?.expectedEtag === null) {
        if (meta) {
          throw new StoragePreconditionFailedError(key, null);
        }
        return createFile(config, key, content, t);
      }
      if (typeof options?.expectedEtag === 'string' && options.expectedEtag.length > 0) {
        if (!meta) {
          throw new StoragePreconditionFailedError(key, options.expectedEtag);
        }
        const observedMetaEtag = buildDriveMetaEtag(meta);
        if (
          options.expectedEtag.startsWith(SYNTHETIC_GDRIVE_ETAG_PREFIX) &&
          observedMetaEtag !== null &&
          observedMetaEtag !== options.expectedEtag
        ) {
          throw new StoragePreconditionFailedError(key, options.expectedEtag);
        }
        return updateFile(config, meta.id, key, content, t, options.expectedEtag);
      }
      if (meta) {
        return updateFile(config, meta.id, key, content, t);
      }
      return createFile(config, key, content, t);
    },
  };
}
