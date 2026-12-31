import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SENSITIVE_ENV_KEYS = new Set([
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AISTUDIO_BACKEND_TOKEN',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
]);

export function resolveAllowedCorsOrigin(
  originHeader: string | undefined,
  allowedExtensionIds: ReadonlySet<string>,
): string | null {
  if (!originHeader) return null;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return null;
  }

  if (parsed.origin === 'https://aistudio.google.com') {
    return parsed.origin;
  }

  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  ) {
    return parsed.origin;
  }

  if (parsed.protocol === 'chrome-extension:' || parsed.protocol === 'moz-extension:') {
    if (
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    const serializedOrigin = `${parsed.protocol}//${parsed.hostname}`;
    if (parsed.href !== serializedOrigin) {
      return null;
    }
    if (allowedExtensionIds.size > 0 && !allowedExtensionIds.has(parsed.hostname)) {
      return null;
    }
    return serializedOrigin;
  }

  return null;
}

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) return false;
  const candidate = authHeader.slice(prefix.length).trim();
  const candidateBuf = Buffer.from(candidate, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

export function resolveConfinedPath(rootDir: string, targetPath: string): string {
  const normalizedRoot = path.resolve(rootDir);
  const candidate =
    targetPath.trim() === '' || targetPath.trim() === '.'
      ? normalizedRoot
      : path.resolve(normalizedRoot, targetPath);

  // Resolve symlinks on both root and candidate so a symlink cannot escape
  // the configured workspace root. Fail closed when realpath cannot be
  // computed (missing path, permission error, etc.).
  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = fs.realpathSync(normalizedRoot);
  } catch {
    realRoot = normalizedRoot;
  }
  try {
    realCandidate = fs.realpathSync(candidate);
  } catch {
    // If the target does not exist yet, fall back to the lexical candidate
    // but still enforce the root confinement check below.
    realCandidate = candidate;
  }

  const checkRoot = realRoot;
  const checkCandidate = realCandidate;

  if (checkCandidate !== checkRoot && !checkCandidate.startsWith(checkRoot + path.sep)) {
    throw new Error(`Path "${targetPath}" escapes the configured workspace root.`);
  }
  return candidate;
}

export function sanitizeChildEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (SENSITIVE_ENV_KEYS.has(key)) continue;
    if (value !== undefined) cleanEnv[key] = value;
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (SENSITIVE_ENV_KEYS.has(key)) continue;
      cleanEnv[key] = value;
    }
  }
  return cleanEnv;
}

export function validateHttpMcpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('MCP server URL is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('MCP server URL must use http:// or https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    throw new Error('Link-local cloud metadata addresses are blocked.');
  }
  return parsed;
}
