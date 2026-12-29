import type { WebdavSyncConfig } from '../types';
import {
  StoragePreconditionFailedError,
  type StorageConditionalPutOptions,
  type StoragePutResult,
  type StorageReadWithMetaResult,
} from './storage-backend';

function normalizeEtag(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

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
  const result = await webdavGetWithMeta(config, file);
  return result ? result.content : null;
}

export async function webdavGetWithMeta(
  config: WebdavSyncConfig,
  file: string,
): Promise<StorageReadWithMetaResult | null> {
  const url = buildUrl(config, file);
  const res = await fetch(url, {
    method: 'GET',
    headers: headers(config),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`下载 ${file} 失败 (HTTP ${res.status})`);
  return {
    content: await res.text(),
    etag: normalizeEtag(res.headers.get('etag')),
  };
}

export async function webdavPut(
  config: WebdavSyncConfig,
  file: string,
  content: string,
): Promise<void> {
  await webdavPutConditional(config, file, content);
}

export async function webdavPutConditional(
  config: WebdavSyncConfig,
  file: string,
  content: string,
  options?: StorageConditionalPutOptions,
): Promise<StoragePutResult> {
  const url = buildUrl(config, file);
  const extraHeaders: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (options?.expectedEtag === null) {
    extraHeaders['If-None-Match'] = '*';
  } else if (typeof options?.expectedEtag === 'string' && options.expectedEtag.length > 0) {
    extraHeaders['If-Match'] = options.expectedEtag;
  }
  const res = await fetch(url, {
    method: 'PUT',
    headers: headers(config, extraHeaders),
    body: content,
  });
  if (res.status === 412) {
    throw new StoragePreconditionFailedError(file, options?.expectedEtag ?? null);
  }
  if (!res.ok) throw new Error(`上传 ${file} 失败 (HTTP ${res.status})`);
  return {
    etag: normalizeEtag(res.headers.get('etag')),
  };
}
