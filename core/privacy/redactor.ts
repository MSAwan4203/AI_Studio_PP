export const REDACTED_SECRET = '[REDACTED_SECRET]';
export const REDACTED_PII = '[REDACTED_PII]';
export const REDACTED_VALUE = '[REDACTED]';

const PRIVATE_KEY_BEGIN_MARKER = '-----BEGIN ';
const PRIVATE_KEY_SUFFIX = 'PRIVATE KEY-----';
const PRIVATE_KEY_END_MARKER = '-----END ';

const BEARER_TOKEN_RE = /\b(Bearer)[ \t]+(?!\[REDACTED_SECRET\])([A-Za-z0-9._~+/=-]{6,512})/gi;
const BASIC_AUTH_RE = /\b(Basic)[ \t]+(?!\[REDACTED_SECRET\])([A-Za-z0-9+/=]{6,512})/gi;
const COOKIE_HEADER_LINE_RE =
  /^([ \t]*(?:set-)?cookie[ \t]*:[ \t]*)(?!\[REDACTED_SECRET\])([^\r\n]{1,2048})$/gim;
const COOKIE_JSON_RE =
  /(["'](?:set-)?cookie["'][ \t]*:[ \t]*")(?!\[REDACTED_SECRET\])([^"\r\n]{1,2048})(")/gi;
const AUTHORIZATION_TEXT_RE =
  /(["']?authorization["']?[ \t]*[:=][ \t]*["']?)(?!Bearer[ \t]+\[REDACTED_SECRET\]|Basic[ \t]+\[REDACTED_SECRET\]|\[REDACTED_SECRET\])([^\s\r\n"',;][^\r\n"',;]{5,511})/gi;
const URL_BASIC_AUTH_RE = /\b(https?:\/\/)([^\s/@:?#]{1,128}:[^\s/@?#]{1,256})@/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,512}\.eyJ[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{8,512}\b/g;

const API_KEY_PATTERNS: readonly RegExp[] = [
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,255}|github_pat_[A-Za-z0-9_]{16,255})\b/g,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,255}\b/g,
  /\b(?:pk|rk)_(?:live|test)_[A-Za-z0-9]{16,255}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,128}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,255}\b/g,
  /\bsntrys_[A-Za-z0-9_=-]{16,255}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,255}\b/g,
  /\bnpm_[A-Za-z0-9]{20,255}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{16,128}\b/g,
  /\bhf_[A-Za-z0-9]{20,255}\b/g,
];

const SENSITIVE_KV_RE =
  /(["']?)\b(api[_-]?key|apikey|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|csrf[_-]?token|private[_-]?key|password|passwd|passcode|secret|token)\1([ \t]*[:=][ \t]*)(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s,;'"&)}\]]{1,512}))/gi;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g;
const FORMATTED_CREDIT_CARD_RE =
  /(?<![A-Za-z0-9-])(?:\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}|\d{4}[ -]\d{6}[ -]\d{5})(?![A-Za-z0-9-])/g;
const COMPACT_CREDIT_CARD_RE = /(?<![A-Za-z0-9])\d{13,19}(?![A-Za-z0-9])/g;
const PHONE_US_INTL_RE =
  /(?<![A-Za-z0-9.])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![A-Za-z0-9.])/g;
const PHONE_E164_GROUPED_RE =
  /(?<![A-Za-z0-9.])\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}(?![A-Za-z0-9.])/g;

const ALREADY_REDACTED_VALUES = new Set([REDACTED_SECRET, REDACTED_PII, REDACTED_VALUE]);

const UNQUOTED_LITERAL_VALUES = new Set(['null', 'true', 'false', 'undefined']);

const NON_SECRET_KEY_NAMES = new Set([
  'maxtokens',
  'max_tokens',
  'tokencount',
  'token_count',
  'tokenspeed',
  'token_speed',
  'tokenspersecond',
  'tokens_per_second',
  'prompttokens',
  'prompt_tokens',
  'completiontokens',
  'completion_tokens',
  'totaltokens',
  'total_tokens',
  'inputtokens',
  'input_tokens',
  'outputtokens',
  'output_tokens',
  'cachedtokens',
  'cached_tokens',
  'reasoningtokens',
  'reasoning_tokens',
  'tokens',
  'tokenizer',
  'passwordlength',
  'password_length',
  'hasheaders',
  'hasenv',
]);

const EXACT_SECRET_KEY_NAMES = new Set([
  'password',
  'passwd',
  'pwd',
  'passcode',
  'secret',
  'secrets',
  'token',
  'apikey',
  'api_key',
  'x_api_key',
  'authorization',
  'proxy_authorization',
  'cookie',
  'cookies',
  'set_cookie',
  'private_key',
  'privatekey',
  'client_secret',
  'access_token',
  'refresh_token',
  'id_token',
  'auth_token',
  'bearer_token',
  'session_token',
  'csrf_token',
  'credential',
  'credentials',
  'bearer',
  'otp',
  'cvv',
  'cvc',
  'session_id',
]);

const EXACT_PII_KEY_NAMES = new Set([
  'email',
  'email_address',
  'phone',
  'phone_number',
  'mobile',
  'telephone',
  'credit_card',
  'card_number',
  'ssn',
  'social_security_number',
]);

const SENSITIVE_QUERY_PARAM_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'auth_token',
  'api_key',
  'apikey',
  'key',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'authorization',
  'bearer',
  'sig',
  'signature',
  'session',
  'session_id',
  'jwt',
  'credential',
  'credentials',
]);

const SENSITIVE_CLI_FLAGS = new Set([
  'token',
  'api-key',
  'apikey',
  'password',
  'passwd',
  'passcode',
  'secret',
  'client-secret',
  'access-token',
  'refresh-token',
  'auth-token',
  'id-token',
  'bearer-token',
  'auth',
  'authorization',
  'bearer',
  'key',
  'private-key',
  'cookie',
  'credentials',
  'credential',
  'pat',
  'jwt',
]);

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
]);

function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function classifyObjectKey(key: string): 'secret' | 'pii' | null {
  const normalized = normalizeKey(key);
  if (!normalized || NON_SECRET_KEY_NAMES.has(normalized)) return null;
  if (EXACT_SECRET_KEY_NAMES.has(normalized)) return 'secret';
  if (EXACT_PII_KEY_NAMES.has(normalized)) return 'pii';

  if (
    normalized.endsWith('_password') ||
    normalized.endsWith('_passwd') ||
    normalized.endsWith('_passcode') ||
    normalized.endsWith('_secret') ||
    normalized.endsWith('_api_key') ||
    normalized.endsWith('_apikey') ||
    normalized.endsWith('_private_key') ||
    normalized.endsWith('_token') ||
    normalized.endsWith('_cookie') ||
    normalized.endsWith('_credential') ||
    normalized.endsWith('_credentials')
  ) {
    return 'secret';
  }

  return null;
}

function redactPrivateKeyBlocks(input: string): string {
  if (!input.includes(PRIVATE_KEY_BEGIN_MARKER)) return input;
  let output = '';
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf(PRIVATE_KEY_BEGIN_MARKER, cursor);
    if (start === -1) {
      output += input.slice(cursor);
      break;
    }
    const headerEnd = input.indexOf(PRIVATE_KEY_SUFFIX, start + PRIVATE_KEY_BEGIN_MARKER.length);
    if (headerEnd === -1 || headerEnd - start > 80) {
      output += input.slice(cursor, start + PRIVATE_KEY_BEGIN_MARKER.length);
      cursor = start + PRIVATE_KEY_BEGIN_MARKER.length;
      continue;
    }
    const endStart = input.indexOf(PRIVATE_KEY_END_MARKER, headerEnd + PRIVATE_KEY_SUFFIX.length);
    if (endStart === -1) {
      output += input.slice(cursor, start + PRIVATE_KEY_BEGIN_MARKER.length);
      cursor = start + PRIVATE_KEY_BEGIN_MARKER.length;
      continue;
    }
    const endSuffix = input.indexOf(PRIVATE_KEY_SUFFIX, endStart + PRIVATE_KEY_END_MARKER.length);
    if (endSuffix === -1 || endSuffix - endStart > 80) {
      output += input.slice(cursor, start + PRIVATE_KEY_BEGIN_MARKER.length);
      cursor = start + PRIVATE_KEY_BEGIN_MARKER.length;
      continue;
    }
    output += input.slice(cursor, start);
    output += REDACTED_SECRET;
    cursor = endSuffix + PRIVATE_KEY_SUFFIX.length;
  }
  return output;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function hasCardPrefix(digits: string): boolean {
  if (digits.startsWith('4')) return true;
  if (digits.startsWith('34') || digits.startsWith('37')) return true;
  if (digits.startsWith('6011') || digits.startsWith('65')) return true;
  const two = Number(digits.slice(0, 2));
  if (two >= 51 && two <= 55) return true;
  const four = Number(digits.slice(0, 4));
  if (four >= 2221 && four <= 2720) return true;
  return false;
}

export function redactText(input: string): string {
  if (!input) return input;

  let text = redactPrivateKeyBlocks(input);

  text = text.replace(BEARER_TOKEN_RE, (_match, scheme: string) => `${scheme} ${REDACTED_SECRET}`);
  text = text.replace(BASIC_AUTH_RE, (_match, scheme: string) => `${scheme} ${REDACTED_SECRET}`);
  text = text.replace(
    COOKIE_HEADER_LINE_RE,
    (_match, prefix: string) => `${prefix}${REDACTED_SECRET}`,
  );
  text = text.replace(
    COOKIE_JSON_RE,
    (_match, prefix: string, _val: string, suffix: string) =>
      `${prefix}${REDACTED_SECRET}${suffix}`,
  );
  text = text.replace(
    AUTHORIZATION_TEXT_RE,
    (_match, prefix: string) => `${prefix}${REDACTED_SECRET}`,
  );
  text = text.replace(
    URL_BASIC_AUTH_RE,
    (_match, scheme: string) => `${scheme}${REDACTED_SECRET}@`,
  );
  text = text.replace(JWT_RE, REDACTED_SECRET);

  for (const pattern of API_KEY_PATTERNS) {
    text = text.replace(pattern, REDACTED_SECRET);
  }

  text = text.replace(
    SENSITIVE_KV_RE,
    (
      match,
      keyQuote: string,
      key: string,
      separator: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      unquoted: string | undefined,
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
      if (!value || ALREADY_REDACTED_VALUES.has(value)) return match;
      if (unquoted !== undefined && UNQUOTED_LITERAL_VALUES.has(unquoted.toLowerCase())) {
        return match;
      }
      if (doubleQuoted !== undefined) {
        return `${keyQuote}${key}${keyQuote}${separator}"${REDACTED_SECRET}"`;
      }
      if (singleQuoted !== undefined) {
        return `${keyQuote}${key}${keyQuote}${separator}'${REDACTED_SECRET}'`;
      }
      return `${keyQuote}${key}${keyQuote}${separator}${REDACTED_SECRET}`;
    },
  );

  text = text.replace(EMAIL_RE, REDACTED_PII);
  text = text.replace(FORMATTED_CREDIT_CARD_RE, REDACTED_PII);
  text = text.replace(COMPACT_CREDIT_CARD_RE, (match) => {
    if (hasCardPrefix(match) && passesLuhn(match)) {
      return REDACTED_PII;
    }
    return match;
  });
  text = text.replace(PHONE_US_INTL_RE, REDACTED_PII);
  text = text.replace(PHONE_E164_GROUPED_RE, REDACTED_PII);

  return text;
}

function redactValueInternal(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }
  if (Array.isArray(value)) {
    ancestors.add(value);
    const cloned = value.map((item) => redactValueInternal(item, ancestors));
    ancestors.delete(value);
    return cloned;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }

  ancestors.add(value);
  const result: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    const classification = classifyObjectKey(key);
    if (classification !== null && typeof entryValue === 'string') {
      if (entryValue.length === 0 || ALREADY_REDACTED_VALUES.has(entryValue)) {
        result[key] = entryValue;
      } else {
        result[key] = classification === 'secret' ? REDACTED_SECRET : REDACTED_PII;
      }
      continue;
    }
    result[key] = redactValueInternal(entryValue, ancestors);
  }
  ancestors.delete(value);
  return result;
}

export function redactValue<T>(value: T): T {
  return redactValueInternal(value, new Set<object>()) as T;
}

export function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
  return redactValueInternal(record, new Set<object>()) as Record<string, unknown>;
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return redactText(rawUrl);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return redactText(rawUrl);
  }

  parsed.username = '';
  parsed.password = '';

  const keys = [...parsed.searchParams.keys()];
  for (const key of keys) {
    const normalized = normalizeKey(key);
    const isSensitiveKey =
      SENSITIVE_QUERY_PARAM_KEYS.has(normalized) || classifyObjectKey(key) === 'secret';
    const values = parsed.searchParams.getAll(key);
    if (isSensitiveKey) {
      parsed.searchParams.delete(key);
      for (const value of values) {
        parsed.searchParams.append(key, value.length > 0 ? REDACTED_SECRET : '');
      }
    } else {
      let changed = false;
      const redactedValues = values.map((value) => {
        const next = redactText(value);
        if (next !== value) changed = true;
        return next;
      });
      if (changed) {
        parsed.searchParams.delete(key);
        for (const value of redactedValues) {
          parsed.searchParams.append(key, value);
        }
      }
    }
  }

  return parsed.toString();
}

function normalizeFlagName(flag: string): string {
  return flag.replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
}

function redactHeaderArgValue(headerValue: string): string {
  const colonIdx = headerValue.indexOf(':');
  if (colonIdx === -1) {
    return redactText(headerValue);
  }
  const headerName = headerValue.slice(0, colonIdx).trim();
  const normalizedName = headerName.toLowerCase();
  if (SENSITIVE_HEADER_NAMES.has(normalizedName)) {
    const rest = headerValue.slice(colonIdx + 1).trim();
    const bearerMatch = /^(Bearer|Basic)\s+.+$/i.exec(rest);
    if (bearerMatch) {
      return `${headerName}: ${bearerMatch[1]} ${REDACTED_SECRET}`;
    }
    return `${headerName}: ${REDACTED_SECRET}`;
  }
  return redactText(headerValue);
}

function redactSingleArgValue(arg: string): string {
  if (/^https?:\/\//i.test(arg)) {
    return redactUrl(arg);
  }
  return redactText(arg);
}

export function redactCliArgs(args: readonly string[]): string[] {
  const result: string[] = [];
  let expectSecretValue = false;
  let expectHeaderValue = false;

  for (const arg of args) {
    if (expectSecretValue) {
      result.push(arg.length > 0 ? REDACTED_SECRET : arg);
      expectSecretValue = false;
      continue;
    }
    if (expectHeaderValue) {
      result.push(redactHeaderArgValue(arg));
      expectHeaderValue = false;
      continue;
    }

    if (arg.startsWith('-')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const flagPart = arg.slice(0, eqIdx);
        const valuePart = arg.slice(eqIdx + 1);
        const flagName = normalizeFlagName(flagPart);
        if (SENSITIVE_CLI_FLAGS.has(flagName)) {
          result.push(`${flagPart}=${valuePart.length > 0 ? REDACTED_SECRET : ''}`);
          continue;
        }
        if (flagName === 'header' || flagPart === '-H') {
          result.push(`${flagPart}=${redactHeaderArgValue(valuePart)}`);
          continue;
        }
        result.push(`${flagPart}=${redactSingleArgValue(valuePart)}`);
        continue;
      }

      const flagName = normalizeFlagName(arg);
      if (SENSITIVE_CLI_FLAGS.has(flagName)) {
        result.push(arg);
        expectSecretValue = true;
        continue;
      }
      if (flagName === 'header' || arg === '-H') {
        result.push(arg);
        expectHeaderValue = true;
        continue;
      }
      result.push(arg);
      continue;
    }

    result.push(redactSingleArgValue(arg));
  }

  return result;
}
