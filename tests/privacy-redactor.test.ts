import { describe, expect, it } from 'vitest';
import {
  REDACTED_PII,
  REDACTED_SECRET,
  redactCliArgs,
  redactRecord,
  redactText,
  redactUrl,
  redactValue,
} from '../core/privacy/redactor';

describe('shared secret and PII redactor', () => {
  it('redacts Bearer and Basic authorization headers and standalone tokens', () => {
    const input = [
      'Authorization: Bearer ghp_1234567890abcdef1234567890abcdef',
      'Proxy-Authorization: Basic dXNlcjpwYXNzMTIzNDU2',
      'authorization: CustomSecretToken123456',
    ].join('\n');

    const redacted = redactText(input);
    expect(redacted).not.toContain('ghp_1234567890abcdef1234567890abcdef');
    expect(redacted).not.toContain('dXNlcjpwYXNzMTIzNDU2');
    expect(redacted).not.toContain('CustomSecretToken123456');
    expect(redacted).toContain(`Bearer ${REDACTED_SECRET}`);
    expect(redacted).toContain(`Basic ${REDACTED_SECRET}`);
  });

  it('redacts API keys, JWTs, Basic auth URLs, cookies, and private key blocks', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const pem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAnFakePrivateKeyMaterialLine1',
      'MIIEowIBAAKCAQEAnFakePrivateKeyMaterialLine2',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const input = [
      `openai=sk-proj-1234567890abcdefghij123456`,
      `google=AIzaSyA1234567890abcdefghijklmnop`,
      `aws=AKIAIOSFODNN7EXAMPLE`,
      `sentry=sntrys_abcdef1234567890abcdef123456`,
      `jwt=${jwt}`,
      `url=https://admin:hunter2@internal.example.com/api`,
      'Cookie: session_id=abc123; csrftoken=xyz987',
      'Set-Cookie: sid=supersecretcookie; HttpOnly; Secure',
      pem,
    ].join('\n');

    const redacted = redactText(input);
    expect(redacted).not.toContain('sk-proj-1234567890abcdefghij123456');
    expect(redacted).not.toContain('AIzaSyA1234567890abcdefghijklmnop');
    expect(redacted).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(redacted).not.toContain('sntrys_abcdef1234567890abcdef123456');
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain('admin:hunter2');
    expect(redacted).not.toContain('session_id=abc123');
    expect(redacted).not.toContain('supersecretcookie');
    expect(redacted).not.toContain('MIIEowIBAAKCAQEAnFakePrivateKeyMaterialLine1');
    expect(redacted).toContain(`https://${REDACTED_SECRET}@internal.example.com/api`);
    expect(redacted).toContain(`Cookie: ${REDACTED_SECRET}`);
    expect(redacted).toContain(`Set-Cookie: ${REDACTED_SECRET}`);
  });

  it('redacts sensitive key-value pairs in plain text and JSON strings', () => {
    const input =
      'password=my-secret-pass apiKey="my-api-key-val" {"token": "tok_998877", "secret": "s3cr3t"}';
    const redacted = redactText(input);

    expect(redacted).not.toContain('my-secret-pass');
    expect(redacted).not.toContain('my-api-key-val');
    expect(redacted).not.toContain('tok_998877');
    expect(redacted).not.toContain('s3cr3t');
    expect(redacted).toContain(`password=${REDACTED_SECRET}`);
    expect(redacted).toContain(`apiKey="${REDACTED_SECRET}"`);
    expect(redacted).toContain(`"token": "${REDACTED_SECRET}"`);
    expect(redacted).toContain(`"secret": "${REDACTED_SECRET}"`);
  });

  it('redacts email addresses, credit card numbers, and phone numbers without breaking timestamps or versions', () => {
    const input = [
      'Contact alice.smith@example.com or +1 (415) 555-2671',
      'Card: 4111-1111-1111-1111 or compact 4111111111111111',
      'Metadata: version=1.14.0 host=127.0.0.1 date=2026-12-28 ts=1735459200000',
    ].join('\n');

    const redacted = redactText(input);
    expect(redacted).not.toContain('alice.smith@example.com');
    expect(redacted).not.toContain('415');
    expect(redacted).not.toContain('4111-1111-1111-1111');
    expect(redacted).not.toContain('4111111111111111');
    expect(redacted).toContain(REDACTED_PII);
    expect(redacted).toContain('version=1.14.0');
    expect(redacted).toContain('host=127.0.0.1');
    expect(redacted).toContain('date=2026-12-28');
    expect(redacted).toContain('ts=1735459200000');
  });

  it('redacts nested objects and arrays without mutating the original input', () => {
    const original = {
      password: 'plain-password',
      apiKey: 'plain-api-key',
      authorization: 'Bearer live-token-value',
      maxTokens: 4096,
      tokenCount: 128,
      user: {
        name: 'Alice',
        email: 'alice@example.com',
        phoneNumber: '415-555-0199',
      },
      items: [
        { secret: 'nested-secret', note: 'reach bob@example.org' },
        'Authorization: Bearer inline_secret_123456',
      ],
    };
    const snapshotBefore = JSON.stringify(original);

    const redacted = redactRecord(original);

    expect(JSON.stringify(original)).toBe(snapshotBefore);
    expect(redacted.password).toBe(REDACTED_SECRET);
    expect(redacted.apiKey).toBe(REDACTED_SECRET);
    expect(redacted.authorization).toBe(REDACTED_SECRET);
    expect(redacted.maxTokens).toBe(4096);
    expect(redacted.tokenCount).toBe(128);
    expect((redacted.user as Record<string, unknown>).name).toBe('Alice');
    expect((redacted.user as Record<string, unknown>).email).toBe(REDACTED_PII);
    expect((redacted.user as Record<string, unknown>).phoneNumber).toBe(REDACTED_PII);
    const items = redacted.items as Array<unknown>;
    expect((items[0] as Record<string, unknown>).secret).toBe(REDACTED_SECRET);
    expect((items[0] as Record<string, unknown>).note).toBe(`reach ${REDACTED_PII}`);
    expect(items[1]).toBe(`Authorization: Bearer ${REDACTED_SECRET}`);
  });

  it('handles circular references safely', () => {
    const obj: Record<string, unknown> = { token: 'top-secret' };
    obj.self = obj;
    const redacted = redactValue(obj);
    expect(redacted.token).toBe(REDACTED_SECRET);
    expect(redacted.self).toBe('[Circular]');
  });

  it('redacts URLs and CLI args while preserving non-secret parameters and flags', () => {
    const redactedUrl = redactUrl(
      'https://user:pass123@api.example.com/mcp?api_key=secret123&mode=readonly&token=tok999',
    );
    const parsed = new URL(redactedUrl);
    expect(parsed.username).toBe('');
    expect(parsed.password).toBe('');
    expect(parsed.searchParams.get('mode')).toBe('readonly');
    expect(parsed.searchParams.get('api_key')).toBe(REDACTED_SECRET);
    expect(parsed.searchParams.get('token')).toBe(REDACTED_SECRET);
    expect(redactedUrl).not.toContain('pass123');
    expect(redactedUrl).not.toContain('secret123');
    expect(redactedUrl).not.toContain('tok999');

    const args = [
      '-y',
      '@modelcontextprotocol/server-example',
      '--read-only',
      '--token',
      'ghp_1234567890abcdef1234567890abcdef',
      '--api-key=sk-1234567890abcdefghij123456',
      '--header',
      'Authorization: Bearer sntrys_1234567890abcdef123456',
      '-H',
      'Accept: application/json',
      'https://alice:hunter2@mcp.example.com/sse?secret=xyz',
    ];
    const argsBefore = [...args];
    const redactedArgs = redactCliArgs(args);

    expect(args).toEqual(argsBefore);
    expect(redactedArgs).toEqual([
      '-y',
      '@modelcontextprotocol/server-example',
      '--read-only',
      '--token',
      REDACTED_SECRET,
      `--api-key=${REDACTED_SECRET}`,
      '--header',
      `Authorization: Bearer ${REDACTED_SECRET}`,
      '-H',
      'Accept: application/json',
      `https://mcp.example.com/sse?secret=${encodeURIComponent(REDACTED_SECRET)}`,
    ]);
  });

  it('stays fast on 16 KB strings including unclosed private key headers', () => {
    const big = `-----BEGIN RSA PRIVATE KEY-----\n${'a'.repeat(16_000)} Bearer secret_token_123456`;
    const start = performance.now();
    const redacted = redactText(big);
    const elapsedMs = performance.now() - start;

    expect(redacted).not.toContain('secret_token_123456');
    expect(redacted).toContain(`Bearer ${REDACTED_SECRET}`);
    expect(elapsedMs).toBeLessThan(200);
  });
});
