import path from 'node:path';

/**
 * Shared sensitive-file policy for the local backend and Shell Native Host.
 *
 * Centralizes detection of files whose contents must never be sent to remote
 * LLMs without explicit user egress consent. Both `packages/local-backend`
 * and `packages/shell-host` import this module so denial and redaction behave
 * identically across every local file-read surface.
 */

// Filenames that are always blocked, regardless of directory.
export const SENSITIVE_FILENAMES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  '.aistudio-mcp-servers.json',
]);

// Filename prefixes that are always blocked.
export const SENSITIVE_FILENAME_PREFIXES = ['.env.'];

// Directory name components that are always blocked when they appear anywhere
// in a path.
export const SENSITIVE_DIRECTORY_NAMES = new Set(['.git', '.ssh', '.aws', '.gnupg']);

// File extensions that are always blocked.
export const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx']);

// Default config filename that may be customized via .aistudioignore.
export const DEFAULT_AISTUDIO_IGNORE_FILENAME = '.aistudioignore';

/**
 * Returns true when `fileName` (basename only) matches a sensitive-file pattern.
 */
export function isSensitiveFilename(fileName: string): boolean {
  if (SENSITIVE_FILENAMES.has(fileName)) return true;
  for (const prefix of SENSITIVE_FILENAME_PREFIXES) {
    if (fileName.startsWith(prefix)) return true;
  }
  const ext = path.extname(fileName).toLowerCase();
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

/**
 * Returns true when any path segment of `filePath` matches a sensitive
 * directory name.
 */
export function hasSensitiveDirectory(filePath: string): boolean {
  const segments = filePath.split(/[/\\]/);
  for (const segment of segments) {
    if (SENSITIVE_DIRECTORY_NAMES.has(segment)) return true;
  }
  return false;
}

/**
 * Returns true when `filePath` should be hard-blocked from all local file reads.
 *
 * Checks the basename against `SENSITIVE_FILENAMES`/`SENSITIVE_FILENAME_PREFIXES`
 * /`SENSITIVE_EXTENSIONS` and every path segment against `SENSITIVE_DIRECTORY_NAMES`.
 * Custom ignore entries from `.aistudioignore` are not consulted here; callers
 * that need ignore-file support should pass an additional matcher.
 */
export function isBlockedPath(filePath: string): boolean {
  const base = path.basename(filePath);
  if (isSensitiveFilename(base)) return true;
  if (hasSensitiveDirectory(filePath)) return true;
  return false;
}

/**
 * Redacts common secret patterns from `text` before it leaves the tool layer.
 *
 * Replaces values matching known sensitive environment keys, bearer tokens,
 * private key blocks, and common API key prefixes with masked placeholders.
 * Returns `{ redacted, hasRedactions }` so callers can surface a summary.
 */
export function redactSecrets(text: string): { redacted: string; hasRedactions: boolean } {
  let redacted = text;
  let hasRedactions = false;

  const patterns: Array<[RegExp, string]> = [
    // Sensitive env var assignments: KEY=value
    [
      /(GEMINI_API_KEY|GOOGLE_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|AISTUDIO_BACKEND_TOKEN|ANTHROPIC_API_KEY|AZURE_OPENAI_API_KEY|COHERE_API_KEY|HUGGINGFACE_TOKEN)\s*=\s*[^\s]+/gi,
      '$1=***REDACTED***',
    ],
    // Bearer tokens
    [/Bearer\s+[A-Za-z0-9\-_=.]+/gi, 'Bearer ***REDACTED***'],
    // PEM private key blocks
    [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,
      '-----BEGIN REDACTED PRIVATE KEY-----\n***REDACTED***\n-----END REDACTED PRIVATE KEY-----',
    ],
    // Generic API key patterns: sk-..., AIza..., etc.
    [
      /(api[_-]?key|apikey|access[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9\-_.]{8,}/gi,
      '$1=***REDACTED***',
    ],
  ];

  for (const [pattern, replacement] of patterns) {
    const next = redacted.replace(pattern, replacement);
    if (next !== redacted) {
      hasRedactions = true;
      redacted = next;
    }
  }

  return { redacted, hasRedactions };
}
