import type { WebdavSyncConfig } from '../types';
import type { StorageListEntry } from './storage-backend';

const PROPFIND_LIST_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<D:propfind xmlns:D="DAV:"><D:prop><D:getlastmodified/><D:resourcetype/></D:prop></D:propfind>';

function buildUrl(config: WebdavSyncConfig, file?: string): string {
  const base = config.url.replace(/\/+$/, '');
  const path = config.remotePath.replace(/^\/+|\/+$/g, '');
  if (file) return `${base}/${path}/${file}`;
  return `${base}/${path}`;
}

function headers(config: WebdavSyncConfig, extra?: Record<string, string>): Record<string, string> {
  return {
    Authorization: 'Basic ' + toBase64Utf8(`${config.username}:${config.password}`),
    ...extra,
  };
}

/**
 * UTF-8-safe base64 for the Basic auth header. `btoa` throws on non-Latin-1
 * characters (e.g. CJK credentials), breaking WebDAV sync entirely (M9).
 */
function toBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function webdavTest(config: WebdavSyncConfig): Promise<void> {
  const url = config.url.replace(/\/+$/, '') + '/';
  const res = await fetch(url, {
    method: 'PROPFIND',
    headers: headers(config, { Depth: '0' }),
  });
  if (res.status === 401) throw new Error('认证失败，请检查用户名和密码');
  if (res.status === 403) throw new Error('访问被拒绝');
  if (res.status === 404) throw new Error('服务器地址不存在');
  if (res.status !== 207 && !res.ok) throw new Error(`连接失败 (HTTP ${res.status})`);
}

export async function webdavMkcol(config: WebdavSyncConfig): Promise<void> {
  const url = buildUrl(config) + '/';
  const res = await fetch(url, {
    method: 'MKCOL',
    headers: headers(config),
  });
  if (res.status === 405 || res.status === 301 || res.ok) return;
  if (res.status === 409)
    throw new Error(`无法创建远程目录，请确认父目录存在: ${config.remotePath}`);
  throw new Error(`创建远程目录失败 (HTTP ${res.status})`);
}

export async function webdavGet(config: WebdavSyncConfig, file: string): Promise<string | null> {
  const url = buildUrl(config, file);
  const res = await fetch(url, {
    method: 'GET',
    headers: headers(config),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`下载 ${file} 失败 (HTTP ${res.status})`);
  return res.text();
}

export async function webdavPut(
  config: WebdavSyncConfig,
  file: string,
  content: string,
): Promise<void> {
  const url = buildUrl(config, file);
  const res = await fetch(url, {
    method: 'PUT',
    headers: headers(config, { 'Content-Type': 'application/json; charset=utf-8' }),
    body: content,
  });
  if (!res.ok) throw new Error(`上传 ${file} 失败 (HTTP ${res.status})`);
}

export async function webdavList(
  config: WebdavSyncConfig,
  prefix?: string,
): Promise<StorageListEntry[]> {
  const collectionUrl = buildUrl(config) + '/';
  const res = await fetch(collectionUrl, {
    method: 'PROPFIND',
    headers: headers(config, {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    }),
    body: PROPFIND_LIST_BODY,
  });
  if (res.status === 404) return [];
  if (res.status !== 207 && !res.ok) throw new Error(`列出远程目录失败 (HTTP ${res.status})`);

  const xml = await res.text();
  return parseWebdavPropfindEntries(xml, collectionUrl, prefix);
}

export async function webdavDelete(config: WebdavSyncConfig, file: string): Promise<void> {
  const url = buildUrl(config, file);
  const res = await fetch(url, {
    method: 'DELETE',
    headers: headers(config),
  });
  if (res.status === 404) return;
  if (!res.ok) throw new Error(`删除 ${file} 失败 (HTTP ${res.status})`);
}

function parseWebdavPropfindEntries(
  xml: string,
  collectionUrl: string,
  prefix?: string,
): StorageListEntry[] {
  const collectionPath = normalizePathname(new URL(collectionUrl).pathname);
  const entries = new Map<string, StorageListEntry>();
  const responsePattern =
    /<(?:[a-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?response>/gi;

  let match = responsePattern.exec(xml);
  while (match !== null) {
    const block = match[1];
    match = responsePattern.exec(xml);
    if (isWebdavCollectionBlock(block)) continue;

    const hrefMatch = /<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i.exec(
      block,
    );
    if (!hrefMatch) continue;

    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    if (!rawHref || rawHref.endsWith('/')) continue;

    const key = extractWebdavChildKey(rawHref, collectionUrl, collectionPath);
    if (!key) continue;
    if (prefix && !key.startsWith(prefix)) continue;

    const modifiedMatch =
      /<(?:[a-z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?getlastmodified>/i.exec(
        block,
      );
    const parsedModified = modifiedMatch
      ? Date.parse(decodeXmlEntities(modifiedMatch[1].trim()))
      : Number.NaN;
    const modifiedAt = Number.isFinite(parsedModified) ? parsedModified : undefined;

    const existing = entries.get(key);
    if (!existing || (modifiedAt ?? 0) > (existing.modifiedAt ?? 0)) {
      entries.set(key, modifiedAt !== undefined ? { key, modifiedAt } : { key });
    }
  }

  return Array.from(entries.values());
}

function isWebdavCollectionBlock(block: string): boolean {
  const resourceTypeMatch =
    /<(?:[a-z0-9_-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?resourcetype>/i.exec(
      block,
    );
  if (!resourceTypeMatch) return false;
  return /<(?:[a-z0-9_-]+:)?collection\b/i.test(resourceTypeMatch[1]);
}

function extractWebdavChildKey(
  rawHref: string,
  collectionUrl: string,
  collectionPath: string,
): string | null {
  let pathname: string;
  try {
    pathname = new URL(rawHref, collectionUrl).pathname;
  } catch {
    return null;
  }

  const normalized = normalizePathname(pathname);
  if (normalized === collectionPath) return null;

  const prefixPath = collectionPath === '/' ? '/' : `${collectionPath}/`;
  if (normalized.startsWith(prefixPath)) {
    const relative = normalized.slice(prefixPath.length);
    if (!relative || relative.includes('/')) return null;
    return safeDecodeURIComponent(relative);
  }

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  return safeDecodeURIComponent(segments[segments.length - 1]);
}

function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed.length === 0 ? '/' : trimmed;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}
