import {
  diagnosticLogBuffer,
  type DiagnosticLogBuffer,
  type DiagnosticLogLevel,
} from './log-buffer';

export interface CaughtErrorOptions {
  level?: DiagnosticLogLevel;
  details?: string;
  buffer?: DiagnosticLogBuffer;
}

export interface BestEffortErrorOptions {
  details?: string;
}

const DEFAULT_MAX_MESSAGE_LENGTH = 240;
const DEFAULT_MAX_DETAILS_LENGTH = 160;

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

function extractRawErrorText(input: unknown): string {
  if (input instanceof Error) {
    const name = input.name && input.name !== 'Error' ? `${input.name}: ` : '';
    return input.message ? `${name}${input.message}` : input.name || 'Error';
  }
  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') {
    return String(input);
  }
  if (input === null) return 'null';
  if (input === undefined) return 'unknown error';
  if (
    typeof input === 'object' &&
    'message' in input &&
    typeof (input as { message?: unknown }).message === 'string'
  ) {
    return (input as { message: string }).message;
  }
  return Object.prototype.toString.call(input);
}

export function sanitizeDiagnosticMessage(
  input: unknown,
  maxLength = DEFAULT_MAX_MESSAGE_LENGTH,
): string {
  let text = extractRawErrorText(input).replace(/\s+/g, ' ').trim();
  if (!text) return 'unknown error';

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

export function recordCaughtError(
  source: string,
  operation: string,
  error: unknown,
  options: CaughtErrorOptions = {},
): void {
  const sanitizedError = sanitizeDiagnosticMessage(error, DEFAULT_MAX_MESSAGE_LENGTH);
  const sanitizedDetails = options.details
    ? sanitizeDiagnosticMessage(options.details, DEFAULT_MAX_DETAILS_LENGTH)
    : undefined;
  const message = sanitizeDiagnosticMessage(
    `${operation}: ${sanitizedError}`,
    DEFAULT_MAX_MESSAGE_LENGTH + 80,
  );
  const buffer = options.buffer ?? diagnosticLogBuffer;
  buffer.record({
    level: options.level ?? 'warn',
    source,
    message,
    ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
  });

  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    const suffix = sanitizedDetails ? ` (${sanitizedDetails})` : '';
    console.warn(`[${source}] ${operation} failed: ${sanitizedError}${suffix}`);
  }
}

export function ignoreBestEffortError(
  source: string,
  operation: string,
  error: unknown,
  options: BestEffortErrorOptions = {},
): void {
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    const sanitizedError = sanitizeDiagnosticMessage(error, DEFAULT_MAX_MESSAGE_LENGTH);
    const suffix = options.details
      ? ` (${sanitizeDiagnosticMessage(options.details, DEFAULT_MAX_DETAILS_LENGTH)})`
      : '';
    console.debug(`[${source}] ${operation} (best-effort): ${sanitizedError}${suffix}`);
  }
}
