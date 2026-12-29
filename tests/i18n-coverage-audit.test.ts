import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractEnglishUiStringsFromSource,
  isUserFacingEnglishString,
  runAudit,
  // @ts-expect-error -- scripts/i18n-coverage-audit.mjs is an untyped ESM Node script
} from '../scripts/i18n-coverage-audit.mjs';

const tempDirs: string[] = [];

function createTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'i18n-audit-test-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'entrypoints'), { recursive: true });
  mkdirSync(join(dir, 'core/aistudio'), { recursive: true });
  mkdirSync(join(dir, 'packages/local-backend/src'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('i18n-coverage-audit AST English UI detection', () => {
  it('flags hardcoded English strings in JSX text, visible JSX attributes, and DOM assignments with exact line numbers', () => {
    const tsxSource = [
      'export function Demo({ loading }: { loading: boolean }) {',
      '  return (',
      '    <button title="Save changes" aria-label="Submit form" className="btn-primary flex-row">',
      '      Save profile',
      '      {loading ? "Loading..." : t("common.done")}',
      '    </button>',
      '  );',
      '}',
    ].join('\n');

    const hits = extractEnglishUiStringsFromSource(tsxSource, 'entrypoints/sidepanel/Demo.tsx');
    expect(hits).toEqual([
      { line: 3, text: 'Save changes', context: 'JSXAttribute:title' },
      { line: 3, text: 'Submit form', context: 'JSXAttribute:aria-label' },
      { line: 4, text: 'Save profile', context: 'JSXText' },
      { line: 5, text: 'Loading...', context: 'JSXExpression' },
    ]);

    const domSource = [
      'export function render(el: HTMLElement, style: HTMLStyleElement) {',
      '  style.textContent = ".btn { color: red; font-weight: bold; }";',
      '  el.textContent = "Backend connected";',
      '  el.setAttribute("placeholder", "Enter API token");',
      '  el.setAttribute("data-testid", "backend-status");',
      '  el.addEventListener("click", () => console.log("Connected to server"));',
      '}',
    ].join('\n');

    const domHits = extractEnglishUiStringsFromSource(domSource, 'core/aistudio/demo.ts');
    expect(domHits).toEqual([
      { line: 3, text: 'Backend connected', context: 'DOM:textContent' },
      { line: 4, text: 'Enter API token', context: 'setAttribute:placeholder' },
    ]);
  });

  it('ignores CSS classes, URLs, file paths, DOM selectors, and technical identifiers', () => {
    expect(isUserFacingEnglishString('https://aistudio.google.com/app')).toBe(false);
    expect(isUserFacingEnglishString('./relative/path.ts')).toBe(false);
    expect(isUserFacingEnglishString('.ais-context-bar')).toBe(false);
    expect(isUserFacingEnglishString('#chat-input')).toBe(false);
    expect(isUserFacingEnglishString('auto-inject-btn')).toBe(false);
    expect(isUserFacingEnglishString('LOCAL_BACKEND_STATUS')).toBe(false);
    expect(isUserFacingEnglishString('autoInjectEnabled')).toBe(false);
    expect(isUserFacingEnglishString('sidepanel.chat.title')).toBe(false);
    expect(isUserFacingEnglishString('v1.14.0')).toBe(false);
    expect(isUserFacingEnglishString('Save changes')).toBe(true);
    expect(isUserFacingEnglishString('Retry')).toBe(true);
  });

  it('fails with exact file and line when synthetic hardcoded English is added to entrypoints, core/aistudio, or packages/local-backend', () => {
    const dir = createTempProject();
    writeFileSync(
      join(dir, 'entrypoints/Sample.tsx'),
      'export const Sample = () => <div>Hardcoded JSX Copy</div>;\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'core/aistudio/sample.ts'),
      'export function setStatus(el: HTMLElement) {\n  el.textContent = "Hardcoded AI Studio Copy";\n}\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'packages/local-backend/src/sample.ts'),
      'export function setLabel(el: HTMLElement) {\n  el.textContent = "Hardcoded Backend Copy";\n}\n',
      'utf8',
    );

    const result = runAudit({
      root: dir,
      skipDeterministicKeyChecks: true,
      pathAllowlist: new Map(),
      lineAllowlist: [],
      englishBaselineAllowlist: [],
      scanTargets: ['entrypoints', 'core/aistudio', 'packages/local-backend'],
      astEnglishScanTargets: ['entrypoints', 'core/aistudio', 'packages/local-backend'],
    });

    expect(result.englishOffenders).toEqual([
      { path: 'entrypoints/Sample.tsx', line: 1, context: 'JSXText', text: 'Hardcoded JSX Copy' },
      {
        path: 'core/aistudio/sample.ts',
        line: 2,
        context: 'DOM:textContent',
        text: 'Hardcoded AI Studio Copy',
      },
      {
        path: 'packages/local-backend/src/sample.ts',
        line: 2,
        context: 'DOM:textContent',
        text: 'Hardcoded Backend Copy',
      },
    ]);
    expect(result.failures.length).toBeGreaterThan(0);
  });

  it('fails when either a Han or English allowlist entry becomes stale', () => {
    const dir = createTempProject();
    writeFileSync(
      join(dir, 'entrypoints/Clean.tsx'),
      'export const Clean = () => <div>{t("clean.label")}</div>;\n',
      'utf8',
    );

    const result = runAudit({
      root: dir,
      skipDeterministicKeyChecks: true,
      pathAllowlist: new Map(),
      lineAllowlist: [
        {
          path: 'entrypoints/Clean.tsx',
          includes: '已移除的中文',
          reason: 'stale Han rule test',
        },
      ],
      englishBaselineAllowlist: [
        {
          path: 'entrypoints/Clean.tsx',
          reason: 'stale English rule test',
          texts: ['Removed English Label'],
        },
      ],
      scanTargets: ['entrypoints'],
      astEnglishScanTargets: ['entrypoints'],
    });

    expect(result.failures).toContain(
      'allowlisted line fragment is stale: entrypoints/Clean.tsx :: 已移除的中文',
    );
    expect(result.failures).toContain(
      'stale English allowlist entry: entrypoints/Clean.tsx :: Removed English Label',
    );
  });
});
