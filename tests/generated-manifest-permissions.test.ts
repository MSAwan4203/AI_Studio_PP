import { describe, expect, it } from 'vitest';
import type { ConfigEnv, TargetBrowser } from 'wxt';
import {
  FIREFOX_DATA_COLLECTION_REQUIRED,
  FIREFOX_EXTENSION_ID,
  FIREFOX_STRICT_MIN_VERSION,
} from '../packages/shell-host/lib/browser-identity.mjs';
import { createManifest } from '../wxt.config';

const CHROMIUM_PERMISSIONS = [
  'storage',
  'alarms',
  'nativeMessaging',
  'contextMenus',
  'offscreen',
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

  it('emits sandbox keys for Chrome and Edge while omitting them for Firefox', () => {
    for (const browser of ['chrome', 'edge'] as const) {
      const manifest = createManifest(createBuildEnvironment(browser));
      expect('sandbox' in manifest ? manifest.sandbox : undefined).toEqual({
        pages: ['sandbox-runner.html'],
      });
      expect(manifest.content_security_policy.sandbox).toBeTruthy();
      expect(manifest.content_security_policy.extension_pages).toBeTruthy();
    }

    const firefoxManifest = createManifest(createBuildEnvironment('firefox'));
    expect('sandbox' in firefoxManifest).toBe(false);
    expect('sandbox' in firefoxManifest.content_security_policy).toBe(false);
    expect(firefoxManifest.content_security_policy.extension_pages).toBeTruthy();
    expect(
      'browser_specific_settings' in firefoxManifest
        ? firefoxManifest.browser_specific_settings
        : undefined,
    ).toEqual({
      gecko: {
        id: FIREFOX_EXTENSION_ID,
        strict_min_version: FIREFOX_STRICT_MIN_VERSION,
        data_collection_permissions: {
          required: [...FIREFOX_DATA_COLLECTION_REQUIRED],
        },
      },
    });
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
