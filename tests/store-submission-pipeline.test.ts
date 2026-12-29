import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');

function readText(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), 'utf8');
}

function readPngDimensions(relativePath: string): { width: number; height: number } {
  const buf = readFileSync(resolve(root, relativePath));
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('multi-store submission pipeline contract', () => {
  it('defines Chrome, Firefox AMO, Edge Add-ons submit scripts and verify:firefox-amo in package.json', () => {
    const pkg = JSON.parse(readText('package.json')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    expect(pkg.devDependencies['addons-linter']).toBeTruthy();
    expect(pkg.scripts['submit:firefox:dry']).toContain('wxt submit --dry-run');
    expect(pkg.scripts['submit:firefox:dry']).toContain('--firefox-zip');
    expect(pkg.scripts['submit:firefox:dry']).toContain('--firefox-sources-zip');
    expect(pkg.scripts['submit:firefox']).toContain('wxt submit');
    expect(pkg.scripts['submit:firefox']).toContain('--firefox-zip');
    expect(pkg.scripts['submit:firefox']).toContain('--firefox-sources-zip');
    expect(pkg.scripts['submit:edge:dry']).toContain('wxt submit --dry-run');
    expect(pkg.scripts['submit:edge:dry']).toContain('--edge-zip');
    expect(pkg.scripts['submit:edge']).toContain('wxt submit');
    expect(pkg.scripts['submit:edge']).toContain('--edge-zip');
    expect(pkg.scripts['verify:firefox-amo']).toContain('addons-linter');
    expect(pkg.scripts['ci:quality']).toContain('npm run verify:firefox-amo');
  });

  it('configures unified store-publish.yml workflow with safe defaults and per-channel secret gates', () => {
    const workflow = readText('.github/workflows/store-publish.yml');
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain('channels:');
    expect(workflow).toContain('- all');
    expect(workflow).toContain('- chrome');
    expect(workflow).toContain('- firefox');
    expect(workflow).toContain('- edge');
    expect(workflow).toMatch(/dry_run:[\s\S]*?default:\s*true/);
    expect(workflow).toMatch(/submit_review:[\s\S]*?default:\s*false/);
    expect(workflow).toContain('npm run ci:quality');
    expect(workflow).toContain('fail-fast: false');
    expect(workflow).toContain('AMO_JWT_ISSUER');
    expect(workflow).toContain('AMO_JWT_SECRET');
    expect(workflow).toContain('EDGE_PRODUCT_ID');
    expect(workflow).toContain('EDGE_CLIENT_ID');
    expect(workflow).toContain('EDGE_API_KEY');
    expect(workflow).toContain('--firefox-sources-zip');
    expect(workflow).toContain('--edge-zip');
  });

  it('keeps chrome-web-store.yml as a thin compatibility wrapper', () => {
    const wrapper = readText('.github/workflows/chrome-web-store.yml');
    expect(wrapper).toContain('uses: ./.github/workflows/store-publish.yml');
    expect(wrapper).toContain('channels: chrome');
  });

  it('organizes shared and per-channel docs and verified store images under docs/stores/', () => {
    expect(existsSync(resolve(root, 'docs/chrome-web-store'))).toBe(false);
    for (const docPath of [
      'docs/stores/README.md',
      'docs/stores/shared/listing.md',
      'docs/stores/shared/privacy-policy.md',
      'docs/stores/chrome/submission.md',
      'docs/stores/firefox-amo/submission.md',
      'docs/stores/edge-addons/listing.md',
      'docs/stores/edge-addons/submission.md',
    ]) {
      expect(existsSync(resolve(root, docPath))).toBe(true);
    }

    const firefoxRunbook = readText('docs/stores/firefox-amo/submission.md');
    expect(firefoxRunbook).toContain('zip:sources');
    expect(firefoxRunbook).toContain('npm ci');
    expect(firefoxRunbook).toContain('npm run build:firefox');

    expect(readPngDimensions('docs/stores/edge-addons/assets/logo-300x300.png')).toEqual({
      width: 300,
      height: 300,
    });
    expect(readPngDimensions('docs/stores/edge-addons/assets/small-promo-440x280.png')).toEqual({
      width: 440,
      height: 280,
    });
    expect(readPngDimensions('docs/stores/firefox-amo/assets/icon-128.png')).toEqual({
      width: 128,
      height: 128,
    });
    expect(readPngDimensions('docs/stores/chrome/assets/small-promo.png')).toEqual({
      width: 440,
      height: 280,
    });
  });
});
