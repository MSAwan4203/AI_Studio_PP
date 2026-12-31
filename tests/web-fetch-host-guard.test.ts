import { describe, expect, it } from 'vitest';
import { isBlockedFetchHost } from '../core/tool/web-search';

function hostOf(url: string): URL {
  return new URL(url);
}

describe('web_fetch SSRF host guard', () => {
  it.each([
    ['http://127.0.0.1/', true],
    ['http://127.0.0.1:8080/secret', true],
    ['http://0.0.0.0/', true],
    ['http://localhost/', true],
    ['http://localhost:3000/', true],
    ['http://[::1]/', true],
    ['http://[fe80::1]/', true],
    ['http://10.0.0.1/', true],
    ['http://10.255.255.255/', true],
    ['http://172.16.0.1/', true],
    ['http://172.31.255.255/', true],
    ['http://192.168.0.1/', true],
    ['http://192.168.255.255/', true],
    ['http://169.254.0.1/', true],
    ['http://169.254.169.254/latest/meta-data/', true],
    ['http://example.com/', false],
    ['https://www.bing.com/search?q=test', false],
    ['http://aistudio.google.com/', false],
    ['https://accounts.google.com/o/oauth2/v2/auth', false],
  ])('blocks %s: %s', (url, blocked) => {
    expect(isBlockedFetchHost(hostOf(url))).toBe(blocked);
  });

  it('treats unknown public hostnames as allowed', () => {
    expect(isBlockedFetchHost(hostOf('https://unknown.example.test/path'))).toBe(false);
  });

  it('rejects non-HTTP schemes as not a host issue (scheme is checked separately)', () => {
    // The host guard only inspects the host; non-http schemes are rejected
    // earlier by the scheme whitelist in performWebFetch.
    expect(isBlockedFetchHost(hostOf('file:///etc/passwd'))).toBe(false);
    expect(isBlockedFetchHost(hostOf('data:text/html,<script>'))).toBe(false);
  });
});
