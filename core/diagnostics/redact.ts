/**
 * Secret and payload redaction utilities for diagnostic logs.
 *
 * Every diagnostic entry passes through these helpers before being stored in
 * browser storage or exported to disk so credentials, authorization headers,
 * pairing tokens, API keys, and raw chat/file payloads are never leaked.
 */

const MAX_SOURCE_CHARS = 80;
const MAX_MESSAGE_CHARS = 500;
const MAX_DETAILS_CHARS = 1000;

const REDACTED = '[REDACTED]';

const SECRET_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  // Authorization headers (Bearer / Basic / Token)
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  // Known provider API keys & personal access tokens
  [
    /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sntrys_[A-Za-z0-9._-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[0-9A-Za-z._-]{16,}|cf_[A-Za-z0-9_-]{16,})\b/g,
    REDACTED,
  ],
  // JSON / key-value secret fields: "apiKey": "...", token=..., Authorization: ...
  [
    /("(?:authorization|api[_-]?key|pairing[_-]?token|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token|cookie|set-cookie|x-api-key|x-preview-token)"\s*:\s*")([^"]*)(")/gi,
    `$1${REDACTED}$3`,
  ],
  [
    /\b(authorization|api[_-]?key|pairing[_-]?token|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token|cookie|set-cookie|x-api-key|x-preview-token)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi,
    `$1$2${REDACTED}`,
  ],
  // Base64 data URLs (raw file/image payloads)
  [/data:[a-zA-Z0-9.+/-]+;base64,[A-Za-z0-9+/=]{16,}/g, `data:${REDACTED}`],
];

export function redactDiagnosticText(value: string, maxChars = MAX_DETAILS_CHARS): string {
  let sanitized = value.replace(/[\r\n]+/g, ' ').trim();
  for (const [pattern, replacement] of SECRET_REPLACEMENTS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  if (sanitized.length > maxChars) {
    return `${sanitized.slice(0, Math.max(0, maxChars - 3))}...`;
  }
  return sanitized;
}

export function sanitizeDiagnosticSource(source: string): string {
  const cleaned = redactDiagnosticText(source, MAX_SOURCE_CHARS);
  return cleaned || 'unknown';
}

export function sanitizeDiagnosticMessage(message: string): string {
  const cleaned = redactDiagnosticText(message, MAX_MESSAGE_CHARS);
  return cleaned || '(empty)';
}

export function sanitizeDiagnosticDetails(details: string | undefined): string | undefined {
  if (typeof details !== 'string') return undefined;
  const cleaned = redactDiagnosticText(details, MAX_DETAILS_CHARS);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function formatDiagnosticError(error: unknown, maxChars = MAX_DETAILS_CHARS): string {
  const raw =
    error instanceof Error
      ? error.name && error.name !== 'Error'
        ? `${error.name}: ${error.message}`
        : error.message
      : typeof error === 'string'
        ? error
        : String(error);
  return redactDiagnosticText(raw, maxChars);
}
