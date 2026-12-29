import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import {
  buildThirdPartyNoticesContent,
  collectRuntimeLockfileEntries,
  validateVendoredSkills,
} from '../scripts/generate-third-party-notices.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

describe('third-party notices generator', () => {
  it('produces deterministic, valid UTF-8 output covering all runtime lockfile entries, MPL-2.0 pyodide disclosures, and vendored skills', () => {
    const first = buildThirdPartyNoticesContent({ rootDir: REPO_ROOT });
    const second = buildThirdPartyNoticesContent({ rootDir: REPO_ROOT });

    expect(first.content).toBe(second.content);
    expect(first.summary.npmRuntimePackageCount).toBeGreaterThan(0);
    expect(first.summary.vendoredSkillCount).toBe(2);

    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.from(first.content, 'utf8'),
    );
    expect(decoded).toBe(first.content);

    // MPL-2.0 full text & Pyodide source-availability instructions
    expect(first.content).toContain('Mozilla Public License Version 2.0');
    expect(first.content).toContain('3.1. Distribution of Source Form');
    expect(first.content).toContain('3.2. Distribution of Executable Form');
    expect(first.content).toContain(`pyodide ${first.summary.pyodideVersion}`);
    expect(first.content).toContain('https://github.com/pyodide/pyodide');

    // Vendored skills
    expect(first.content).toContain('Path: core/skill/officecli-official');
    expect(first.content).toContain('Path: core/skill/spec-driven-develop-official');

    // Runtime lockfile packages appear in deterministic alphabetical order
    const packageHeaders = [...first.content.matchAll(/^Package: (.+)$/gm)].map(
      (match) => match[1],
    );
    expect(packageHeaders.length).toBe(first.summary.npmRuntimePackageCount);
    const sortedHeaders = [...packageHeaders].sort((a, b) => {
      const [nameA, verA] = a.split(/@(?=[^@]+$)/);
      const [nameB, verB] = b.split(/@(?=[^@]+$)/);
      if (nameA !== nameB) return nameA < nameB ? -1 : 1;
      if (verA !== verB) return verA < verB ? -1 : 1;
      return 0;
    });
    expect(packageHeaders).toEqual(sortedHeaders);
  });

  it('fails if any runtime dependency in package-lock.json lacks SPDX license metadata', () => {
    const lockfile = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package-lock.json'), 'utf8'));
    const mutated = structuredClone(lockfile);
    mutated.packages['node_modules/fake-unlicensed-pkg'] = {
      version: '1.0.0',
      resolved: 'https://registry.npmjs.org/fake-unlicensed-pkg/-/fake-unlicensed-pkg-1.0.0.tgz',
    };

    expect(() => collectRuntimeLockfileEntries(mutated)).toThrow(
      /missing SPDX license metadata.*node_modules\/fake-unlicensed-pkg/,
    );
  });

  it('fails if a vendored skill directory is missing from third-party-attribution-manifest.json', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'aistudio-notices-test-'));
    try {
      mkdirSync(join(tempRoot, 'core/skill/officecli-official'), { recursive: true });
      mkdirSync(join(tempRoot, 'core/skill/unlisted-skill-official'), { recursive: true });
      writeFileSync(join(tempRoot, 'core/skill/officecli-official/LICENSE'), 'Apache-2.0\n');
      writeFileSync(join(tempRoot, 'core/skill/officecli-official/NOTICE'), 'OfficeCLI\n');

      const manifest = {
        schemaVersion: 1,
        vendoredSkills: [
          {
            id: 'officecli-official',
            name: 'OfficeCLI Official Skills',
            path: 'core/skill/officecli-official',
            upstream: 'https://github.com/iOfficeAI/OfficeCLI',
            license: 'Apache-2.0',
            licenseFile: 'core/skill/officecli-official/LICENSE',
            noticeFile: 'core/skill/officecli-official/NOTICE',
          },
        ],
      };

      expect(() => validateVendoredSkills(tempRoot, manifest)).toThrow(
        /missing from scripts\/third-party-attribution-manifest\.json.*core\/skill\/unlisted-skill-official/,
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
