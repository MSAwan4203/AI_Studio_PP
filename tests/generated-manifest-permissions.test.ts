import { describe, expect, it } from 'vitest';
import type { ConfigEnv, TargetBrowser } from 'wxt';
import { createManifest } from '../wxt.config';

const CHROMIUM_PERMISSIONS = [
  'storage',
  'alarms',
  'nativeMessaging',
  'contextMenus',
  'debugger',
  'tabs',
  'identity',
  'sidePanel',
];

const FIREFOX_PERMISSIONS = ['storage', 'alarms', 'nativeMessaging', 'contextMenus', 'identity'];

describe('generated PC browser manifest permissions', () => {
  it('keeps Chrome and Edge unchanged while granting Firefox cloud-sync identity', () => {
    expect(manifestPermissions('chrome')).toEqual(CHROMIUM_PERMISSIONS);
    expect(manifestPermissions('edge')).toEqual(CHROMIUM_PERMISSIONS);
    expect(manifestPermissions('firefox')).toEqual(FIREFOX_PERMISSIONS);
  });

  it('does not infer or declare downloads for any supported browser', () => {
    for (const browser of ['chrome', 'edge', 'firefox'] as const) {
      expect(manifestPermissions(browser)).not.toContain('downloads');
    }
  });

  it('declares Chromium version floor and store metadata for Chrome and Edge but not Firefox', () => {
    for (const browser of ['chrome', 'edge'] as const) {
      const manifest = createManifest(createBuildEnvironment(browser));
      expect(manifest.minimum_chrome_version).toBe('116');
      expect(manifest.homepage_url).toBe('https://aistudio.google.com');
      expect(manifest.author).toBe('AI Studio++');
    }
    const firefox = createManifest(createBuildEnvironment('firefox'));
    expect(firefox.minimum_chrome_version).toBeUndefined();
    expect(firefox.homepage_url).toBe('https://aistudio.google.com');
    expect(firefox.author).toBe('AI Studio++');
  });
});

function manifestPermissions(browser: TargetBrowser): string[] {
  return createManifest(createBuildEnvironment(browser)).permissions ?? [];
}

function createBuildEnvironment(browser: TargetBrowser): ConfigEnv {
  return {
    mode: 'production',
    command: 'build',
    browser,
    manifestVersion: 3,
  };
}
