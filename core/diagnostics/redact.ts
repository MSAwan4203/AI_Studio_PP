/**
 * Centralized secret redaction for diagnostic log entries.
 *
 * Deterministic, synchronous, and zero-dependency: masks credentials, API keys,
 * Bearer/Basic tokens, JWTs, high-entropy pairing tokens, URL query secrets,
 * private key blocks, and sensitive key-value assignments before storage and
 * defensively at export time.
 */

export const REDACTED_PLACEHOLDER = '[REDACTED]';

/**
 * Sensitive environment variable keys aligned with
 * `packages/local-backend/src/security.ts` (`SENSITIVE_ENV_KEYS`).
 */
export const SENSITIVE_ENV_KEY_NAMES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AISTUDIO_BACKEND_TOKEN',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
] as const;

const SENSITIVE_KV_NAMES = [
  ...SENSITIVE_ENV_KEY_NAMES,
  'api_key',
  'apikey',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'auth_token',
  'authtoken',
  'pairing_token',
  'pairingtoken',
  'client_secret',
  'clientsecret',
  'password',
  'passwd',
  'secret',
  'x-api-key',
  'authorization',
  'cookie',
  'set-cookie',
];

const PRIVATE_KEY_BLOCK_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const URL_QUERY_SECRET_PATTERN =
  /([?&](?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|pairing[_-]?token|token|secret|password|passwd|auth|key|client[_-]?secret|sig|signature)=)([^&#\s"']+)/gi;

const BEARER_OR_BASIC_PATTERN = /\b(Bearer|Basic)(\s+)(?!\[REDACTED\])([A-Za-z0-9._~+/=-]{6,})/gi;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const KNOWN_API_KEY_PATTERNS: readonly RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bya29\.[0-9A-Za-z_-]{20,}\b/g,
  /\bGOCSPX-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bhf_[A-Za-z0-9]{20,}\b/g,
];

const SENSITIVE_KV_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_-])(["']?(?:${SENSITIVE_KV_NAMES.join('|')})["']?\\s*[:=]\\s*)(?:"([^"\\r\\n]*)"|'([^'\\r\\n]*)'|([^\\s,;}"'&\\r\\n]+))`,
  'gi',
);

const STANDALONE_TOKEN_PATTERN = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{32,})(?![A-Za-z0-9_-])/g;

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = value.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isLikelyHighEntropyToken(candidate: string): boolean {
  if (candidate.length < 32) return false;

  // Hex secrets (e.g. 48-char randomBytes(24).toString('hex') pairing tokens).
  if (/^[0-9a-fA-F]{32,}$/.test(candidate)) {
    const hasDigit = /[0-9]/.test(candidate);
    const hasHexLetter = /[a-fA-F]/.test(candidate);
    return hasDigit && hasHexLetter && shannonEntropy(candidate) >= 3.0;
  }

  // Base64url / alphanumeric high-entropy tokens.
  const hasDigit = /[0-9]/.test(candidate);
  const hasLower = /[a-z]/.test(candidate);
  const hasUpper = /[A-Z]/.test(candidate);
  const hasSymbol = /[_-]/.test(candidate);
  const classCount = Number(hasDigit) + Number(hasLower) + Number(hasUpper) + Number(hasSymbol);
  if (!hasDigit || classCount < 3) return false;
  return shannonEntropy(candidate) >= 3.8;
}

function isAlreadyRedactedValue(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed === REDACTED_PLACEHOLDER ||
    /^Bearer\s+\[REDACTED\]$/i.test(trimmed) ||
    /^Basic\s+\[REDACTED\]$/i.test(trimmed)
  );
}

/**
 * Redacts known secret patterns from a diagnostic log string.
 */
export function redactDiagnosticText(input: string): string {
  if (!input) return input;

  let text = input;

  // 1. Private key blocks (complete or truncated).
  text = text.replace(PRIVATE_KEY_BLOCK_PATTERN, REDACTED_PLACEHOLDER);

  // 2. URL query string secrets.
  text = text.replace(URL_QUERY_SECRET_PATTERN, (match, prefix: string, value: string) => {
    if (isAlreadyRedactedValue(value)) return match;
    return `${prefix}${REDACTED_PLACEHOLDER}`;
  });

  // 3. Bearer / Basic credentials.
  text = text.replace(BEARER_OR_BASIC_PATTERN, `$1$2${REDACTED_PLACEHOLDER}`);

  // 4. JWTs.
  text = text.replace(JWT_PATTERN, REDACTED_PLACEHOLDER);

  // 5. Known API key prefixes.
  for (const pattern of KNOWN_API_KEY_PATTERNS) {
    text = text.replace(pattern, REDACTED_PLACEHOLDER);
  }

  // 6. Sensitive environment variables and key-value assignments.
  text = text.replace(
    SENSITIVE_KV_PATTERN,
    (
      match,
      prefix: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
      offset: number,
      fullString: string,
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? bare ?? '';
      if (!value || isAlreadyRedactedValue(value)) return match;
      if (
        bare !== undefined &&
        /^(?:Bearer|Basic)$/i.test(bare) &&
        fullString
          .slice(offset + match.length)
          .trimStart()
          .startsWith(REDACTED_PLACEHOLDER)
      ) {
        return match;
      }
      if (doubleQuoted !== undefined) return `${prefix}"${REDACTED_PLACEHOLDER}"`;
      if (singleQuoted !== undefined) return `${prefix}'${REDACTED_PLACEHOLDER}'`;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
    },
  );

  // 7. High-entropy standalone pairing/secret tokens.
  text = text.replace(STANDALONE_TOKEN_PATTERN, (match) =>
    isLikelyHighEntropyToken(match) ? REDACTED_PLACEHOLDER : match,
  );

  return text;
}

export function redactDiagnosticEntry<T extends { message: string; details?: string }>(
  entry: T,
): T {
  const redactedMessage = redactDiagnosticText(entry.message);
  if (entry.details === undefined) {
    return {
      ...entry,
      message: redactedMessage,
    };
  }
  return {
    ...entry,
    message: redactedMessage,
    details: redactDiagnosticText(entry.details),
  };
}
