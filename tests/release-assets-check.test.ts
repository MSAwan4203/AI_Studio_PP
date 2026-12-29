import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error scripts/release-assets-check.mjs is an untyped Node ESM script
import * as releaseAssetsCheck from '../scripts/release-assets-check.mjs';

const { validateReleaseNotesContent, validateWhatsNewVersionSource } = releaseAssetsCheck;

describe('release-assets-check release content guards', () => {
  it('accepts the current 1.14.0 release notes and WHATS_NEW_VERSION', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const releaseNotes = readFileSync(`docs/releases/${pkg.version}.md`, 'utf8');
    const whatsNewSource = readFileSync('core/whats-new.ts', 'utf8');

    expect(validateReleaseNotesContent(releaseNotes, pkg.version)).toEqual([]);
    expect(validateWhatsNewVersionSource(whatsNewSource, pkg.version)).toEqual([]);
  });

  it('allows valid mentions of deepseek-pp-shell-host in release notes', () => {
    const notes = ['## AI Studio++ 1.14.0', '', 'Publishes `deepseek-pp-shell-host` to npm.'].join(
      '\n',
    );

    expect(validateReleaseNotesContent(notes, '1.14.0')).toEqual([]);
  });

  it('rejects release notes with legacy ## DeepSeek++ heading or branding', () => {
    const legacyHeading = ['## DeepSeek++ 1.14.0', '', 'Release notes body.'].join('\n');

    const headingErrors = validateReleaseNotesContent(legacyHeading, '1.14.0');
    expect(headingErrors).toContain(
      'docs/releases/1.14.0.md must contain heading "## AI Studio++ 1.14.0"',
    );
    expect(headingErrors).toContain(
      'docs/releases/1.14.0.md must not contain legacy DeepSeek++ branding',
    );

    const bodyBranding = ['## AI Studio++ 1.14.0', '', 'Mentions DeepSeek++ in body copy.'].join(
      '\n',
    );

    expect(validateReleaseNotesContent(bodyBranding, '1.14.0')).toEqual([
      'docs/releases/1.14.0.md must not contain legacy DeepSeek++ branding',
    ]);
  });

  it('rejects missing or mismatched WHATS_NEW_VERSION exports', () => {
    expect(
      validateWhatsNewVersionSource("export const WHATS_NEW_VERSION = '1.13.0';", '1.14.0'),
    ).toEqual(['core/whats-new.ts WHATS_NEW_VERSION 1.13.0 does not match 1.14.0']);

    expect(validateWhatsNewVersionSource('export const WHATS_NEW_ITEMS = [];', '1.14.0')).toEqual([
      'core/whats-new.ts must export WHATS_NEW_VERSION string literal',
    ]);
  });
});
