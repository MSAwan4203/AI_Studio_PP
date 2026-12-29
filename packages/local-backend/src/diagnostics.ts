const DEFAULT_MAX_MESSAGE_LENGTH = 240;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g, '[REDACTED]'],
  [/\b(?:sntrys|sntryu)_[A-Za-z0-9._-]{8,}\b/g, '[REDACTED]'],
  [/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,})\b/g, '[REDACTED]'],
  [
    /\b(authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)\s*([:=])\s*([^\s,;'"&]+)/gi,
    '$1$2[REDACTED]',
  ],
  [/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):([^/\s@]+)@/gi, '$1:[REDACTED]@'],
];

export type BackendDiagnosticContext = Record<string, string | number | boolean | undefined>;

function extractRawErrorText(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
    return error.message ? `${name}${error.message}` : error.name || 'Error';
  }
  if (typeof error === 'string') return error;
  if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
    return String(error);
  }
  if (error === null) return 'null';
  if (error === undefined) return 'unknown error';
  if (
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return Object.prototype.toString.call(error);
}

export function sanitizeBackendErrorMessage(
  error: unknown,
  maxLength = DEFAULT_MAX_MESSAGE_LENGTH,
): string {
  let text = extractRawErrorText(error).replace(/\s+/g, ' ').trim();
  if (!text) return 'unknown error';

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

export function formatBackendDiagnostic(
  scope: string,
  operation: string,
  error: unknown,
  context?: BackendDiagnosticContext,
): string {
  const contextEntries = context
    ? Object.entries(context)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => `${key}=${sanitizeBackendErrorMessage(String(value), 80)}`)
    : [];
  const contextSegment = contextEntries.length > 0 ? ` (${contextEntries.join(', ')})` : '';
  const message = sanitizeBackendErrorMessage(error);
  return `[AI Studio++ Backend][${scope}] ${operation}${contextSegment}: ${message}`;
}

export function logBackendWarning(
  scope: string,
  operation: string,
  error: unknown,
  context?: BackendDiagnosticContext,
): void {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(formatBackendDiagnostic(scope, operation, error, context));
  }
}

export function logBackendDebug(
  scope: string,
  operation: string,
  error: unknown,
  context?: BackendDiagnosticContext,
): void {
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug(formatBackendDiagnostic(scope, operation, error, context));
  }
}
