import path from 'node:path';

/**
 * Shared sensitive-file policy for the Shell Native Host.
 *
 * Mirrors `packages/local-backend/src/sensitive-file-policy.ts` so denial and
 * redaction behave identically across both local file-read surfaces.
 */

export const SENSITIVE_FILENAMES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  '.aistudio-mcp-servers.json',
]);

export const SENSITIVE_FILENAME_PREFIXES = ['.env.'];

export const SENSITIVE_DIRECTORY_NAMES = new Set(['.git', '.ssh', '.aws', '.gnupg']);

export const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx']);

export function isSensitiveFilename(fileName) {
  if (SENSITIVE_FILENAMES.has(fileName)) return true;
  for (const prefix of SENSITIVE_FILENAME_PREFIXES) {
    if (fileName.startsWith(prefix)) return true;
  }
  const ext = path.extname(fileName).toLowerCase();
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

export function hasSensitiveDirectory(filePath) {
  const segments = filePath.split(/[/\\]/);
  for (const segment of segments) {
    if (SENSITIVE_DIRECTORY_NAMES.has(segment)) return true;
  }
  return false;
}

export function isBlockedPath(filePath) {
  const base = path.basename(filePath);
  if (isSensitiveFilename(base)) return true;
  if (hasSensitiveDirectory(filePath)) return true;
  return false;
}

export function redactSecrets(text) {
  let redacted = text;
  let hasRedactions = false;

  const patterns = [
    [
      /(GEMINI_API_KEY|GOOGLE_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|AISTUDIO_BACKEND_TOKEN|ANTHROPIC_API_KEY|AZURE_OPENAI_API_KEY|COHERE_API_KEY|HUGGINGFACE_TOKEN)\s*=\s*[^\s]+/gi,
      '$1=***REDACTED***',
    ],
    [/Bearer\s+[A-Za-z0-9\-_=.]+/gi, 'Bearer ***REDACTED***'],
    [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,
      '-----BEGIN REDACTED PRIVATE KEY-----\n***REDACTED***\n-----END REDACTED PRIVATE KEY-----',
    ],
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
