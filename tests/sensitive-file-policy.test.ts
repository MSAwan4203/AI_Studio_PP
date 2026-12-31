import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isBlockedPath,
  isSensitiveFilename,
  hasSensitiveDirectory,
  redactSecrets,
  SENSITIVE_FILENAMES,
  SENSITIVE_EXTENSIONS,
} from '../packages/local-backend/src/sensitive-file-policy';
import { resolveConfinedPath } from '../packages/local-backend/src/security';

describe('sensitive file policy - isSensitiveFilename', () => {
  it('blocks exact sensitive filenames', () => {
    for (const name of SENSITIVE_FILENAMES) {
      expect(isSensitiveFilename(name)).toBe(true);
    }
  });

  it('blocks .env.* prefixed files', () => {
    expect(isSensitiveFilename('.env.local')).toBe(true);
    expect(isSensitiveFilename('.env.production')).toBe(true);
    expect(isSensitiveFilename('.env.development')).toBe(true);
  });

  it('does not block .envrc or similar non-prefixed files', () => {
    expect(isSensitiveFilename('.envrc')).toBe(false);
    expect(isSensitiveFilename('env.txt')).toBe(false);
  });

  it('blocks private key extensions', () => {
    for (const ext of SENSITIVE_EXTENSIONS) {
      expect(isSensitiveFilename(`id${ext}`)).toBe(true);
      expect(isSensitiveFilename(`server${ext}`)).toBe(true);
    }
  });

  it('allows normal source files', () => {
    expect(isSensitiveFilename('index.ts')).toBe(false);
    expect(isSensitiveFilename('package.json')).toBe(false);
    expect(isSensitiveFilename('README.md')).toBe(false);
  });
});

describe('sensitive file policy - hasSensitiveDirectory', () => {
  it('detects sensitive directory segments', () => {
    expect(hasSensitiveDirectory('/home/user/.ssh/id_rsa')).toBe(true);
    expect(hasSensitiveDirectory('/home/user/.aws/credentials')).toBe(true);
    expect(hasSensitiveDirectory('/home/user/.gnupg/pubring.kbx')).toBe(true);
    expect(hasSensitiveDirectory('/home/user/project/.git/config')).toBe(true);
  });

  it('does not match non-sensitive directories', () => {
    expect(hasSensitiveDirectory('/home/user/project/src/index.ts')).toBe(false);
    expect(hasSensitiveDirectory('/home/user/.config/app/settings.json')).toBe(false);
  });
});

describe('sensitive file policy - isBlockedPath', () => {
  it('blocks sensitive filenames anywhere in path', () => {
    expect(isBlockedPath('/home/user/.env')).toBe(true);
    expect(isBlockedPath('/home/user/project/.env.local')).toBe(true);
    expect(isBlockedPath('/home/user/.aistudio-mcp-servers.json')).toBe(true);
  });

  it('blocks private key files', () => {
    expect(isBlockedPath('/home/user/.ssh/id_rsa')).toBe(true);
    expect(isBlockedPath('/home/user/project/server.pem')).toBe(true);
    expect(isBlockedPath('/home/user/keys/key.key')).toBe(true);
  });

  it('blocks sensitive directory paths', () => {
    expect(isBlockedPath('/home/user/.ssh/config')).toBe(true);
    expect(isBlockedPath('/home/user/project/.git/HEAD')).toBe(true);
    expect(isBlockedPath('/home/user/.aws/credentials')).toBe(true);
  });

  it('allows normal workspace files', () => {
    expect(isBlockedPath('/home/user/project/src/index.ts')).toBe(false);
    expect(isBlockedPath('/home/user/project/package.json')).toBe(false);
    expect(isBlockedPath('/home/user/project/README.md')).toBe(false);
  });
});

describe('sensitive file policy - redactSecrets', () => {
  it('redacts sensitive env var assignments', () => {
    const { redacted, hasRedactions } = redactSecrets('GEMINI_API_KEY=abc123secret');
    expect(hasRedactions).toBe(true);
    expect(redacted).toContain('GEMINI_API_KEY=***REDACTED***');
    expect(redacted).not.toContain('abc123secret');
  });

  it('redacts bearer tokens', () => {
    const { redacted, hasRedactions } = redactSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiIs');
    expect(hasRedactions).toBe(true);
    expect(redacted).toContain('Bearer ***REDACTED***');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiIs');
  });

  it('redacts PEM private key blocks', () => {
    const pem =
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC...\n-----END PRIVATE KEY-----';
    const { redacted, hasRedactions } = redactSecrets(pem);
    expect(hasRedactions).toBe(true);
    expect(redacted).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC');
    expect(redacted).toContain('-----BEGIN REDACTED PRIVATE KEY-----');
    expect(redacted).toContain('***REDACTED***');
    expect(redacted).toContain('-----END REDACTED PRIVATE KEY-----');
  });

  it('redacts generic API key patterns', () => {
    const { redacted, hasRedactions } = redactSecrets('api_key=sk-1234567890abcdef');
    expect(hasRedactions).toBe(true);
    expect(redacted).toContain('api_key=***REDACTED***');
    expect(redacted).not.toContain('sk-1234567890abcdef');
  });

  it('returns unchanged text when no secrets present', () => {
    const { redacted, hasRedactions } = redactSecrets('const x = 42; console.log("hello");');
    expect(hasRedactions).toBe(false);
    expect(redacted).toBe('const x = 42; console.log("hello");');
  });

  it('handles empty string', () => {
    const { redacted, hasRedactions } = redactSecrets('');
    expect(hasRedactions).toBe(false);
    expect(redacted).toBe('');
  });
});

describe('security - resolveConfinedPath with symlink protection', () => {
  const testRoot = join(tmpdir(), `aistudio-symlink-test-${Date.now()}`);
  const insideDir = join(testRoot, 'inside');
  const outsideFile = join(tmpdir(), `outside-secret-${Date.now()}.txt`);

  beforeAll(() => {
    rmSync(testRoot, { recursive: true, force: true });
    rmSync(outsideFile, { force: true });
    writeFileSync(outsideFile, 'secret content');
    mkdtempSync(testRoot);
    mkdirSync(insideDir, { recursive: true });
    writeFileSync(join(insideDir, 'allowed.txt'), 'allowed content');
  });

  afterAll(() => {
    rmSync(testRoot, { recursive: true, force: true });
    rmSync(outsideFile, { force: true });
  });

  it('allows reading files inside the root', () => {
    const resolved = resolveConfinedPath(testRoot, 'inside/allowed.txt');
    expect(resolved).toContain('inside');
    expect(resolved).toContain('allowed.txt');
  });

  it('blocks path traversal outside root', () => {
    expect(() => resolveConfinedPath(testRoot, '../outside-secret.txt')).toThrow(
      /escapes the configured workspace root/,
    );
  });

  it('blocks symlink escape via realpath resolution', () => {
    const linkPath = join(testRoot, 'escape-link');
    let symlinkSupported = false;
    try {
      require('node:fs').symlinkSync(tmpdir(), linkPath);
      symlinkSupported = true;
    } catch {
      // Symlinks not supported (e.g. Windows without developer mode)
    }
    if (!symlinkSupported) return;
    try {
      expect(() => resolveConfinedPath(testRoot, 'escape-link/outside-secret.txt')).toThrow(
        /escapes the configured workspace root/,
      );
    } finally {
      try {
        require('node:fs').unlinkSync(linkPath);
      } catch {
        // ignore
      }
    }
  });
});
