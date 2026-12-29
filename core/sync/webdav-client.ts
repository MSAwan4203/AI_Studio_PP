import type { WebdavSyncConfig } from '../types';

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

export async function webdavList(config: WebdavSyncConfig): Promise<string[]> {
  const url = buildUrl(config) + '/';
  const res = await fetch(url, {
    method: 'PROPFIND',
    headers: headers(config, { Depth: '1' }),
  });
  if (res.status === 404) return [];
  if (res.status !== 207 && !res.ok) {
    throw new Error(`列出远程目录失败 (HTTP ${res.status})`);
  }
  const xml = await res.text();
  return parseWebdavPropfindFiles(xml, url);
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

function parseWebdavPropfindFiles(xml: string, directoryUrl: string): string[] {
  const dirPathname = normalizePathname(new URL(directoryUrl).pathname);
  const files = new Set<string>();
  const responsePattern =
    /<(?:[a-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?response>/gi;

  for (const match of xml.matchAll(responsePattern)) {
    const block = match[1];
    if (
      /<(?:[a-z0-9_-]+:)?resourcetype\b[^>]*>[\s\S]*?<(?:[a-z0-9_-]+:)?collection\b/i.test(block)
    ) {
      continue;
    }
    const hrefMatch = /<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i.exec(
      block,
    );
    if (!hrefMatch) continue;
    const rawHref = unescapeXmlEntities(hrefMatch[1].trim());
    if (!rawHref) continue;

    let entryPathname: string;
    try {
      entryPathname = normalizePathname(new URL(rawHref, directoryUrl).pathname);
    } catch {
      continue;
    }

    if (entryPathname === dirPathname) continue;
    const prefix = dirPathname === '/' ? '/' : `${dirPathname}/`;
    if (!entryPathname.startsWith(prefix)) continue;

    const relative = entryPathname.slice(prefix.length);
    if (!relative || relative.includes('/')) continue;
    files.add(relative);
  }

  return Array.from(files);
}

function normalizePathname(pathname: string): string {
  const decoded = safeDecodeURIComponent(pathname);
  const trimmed = decoded.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function unescapeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}
