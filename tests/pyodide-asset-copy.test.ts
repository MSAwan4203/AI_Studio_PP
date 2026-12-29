import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyPyodideAssets } from '../wxt.config';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('copyPyodideAssets', () => {
  it('copies the exact allowlisted files from scripts/pyodide-package-policy.json and cleans stale files', () => {
    const policyPath = resolve('scripts/pyodide-package-policy.json');
    const policy = JSON.parse(readFileSync(policyPath, 'utf8')) as {
      assets: Array<{ file: string }>;
    };
    const expectedFiles = policy.assets.map((asset) => asset.file).sort();

    const sourceDir = createTempDir('pyodide-src-');
    for (const file of expectedFiles) {
      writeFileSync(join(sourceDir, file), `payload:${file}`, 'utf8');
    }
    // Extra unallowlisted file in sourceDir must not be copied.
    writeFileSync(join(sourceDir, 'extra.whl'), 'should-not-copy', 'utf8');

    const outDir = createTempDir('pyodide-out-');
    const targetDir = join(outDir, 'pyodide');
    mkdirSync(join(targetDir, 'stale-subdir'), { recursive: true });
    writeFileSync(join(targetDir, 'stale.txt'), 'old', 'utf8');
    writeFileSync(join(targetDir, 'stale-subdir', 'nested.txt'), 'old', 'utf8');

    copyPyodideAssets(outDir, { sourceDir, policyPath });

    const entries = readdirSync(targetDir, { withFileTypes: true });
    expect(entries.every((entry) => entry.isFile())).toBe(true);
    expect(entries.map((entry) => entry.name).sort()).toEqual(expectedFiles);
    for (const file of expectedFiles) {
      expect(readFileSync(join(targetDir, file), 'utf8')).toBe(`payload:${file}`);
    }
  });

  it('fails immediately with a clear error when a required Pyodide asset is missing', () => {
    const sourceDir = createTempDir('pyodide-src-missing-');
    const outDir = createTempDir('pyodide-out-missing-');
    const policyPath = resolve('scripts/pyodide-package-policy.json');

    expect(() => copyPyodideAssets(outDir, { sourceDir, policyPath })).toThrow(
      /Missing or unreadable required Pyodide runtime asset "pyodide\.mjs"/,
    );
  });

  it('fails immediately with a clear error when a required Pyodide asset is unreadable', () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;

    const policyPath = resolve('scripts/pyodide-package-policy.json');
    const policy = JSON.parse(readFileSync(policyPath, 'utf8')) as {
      assets: Array<{ file: string }>;
    };
    const sourceDir = createTempDir('pyodide-src-unreadable-');
    const outDir = createTempDir('pyodide-out-unreadable-');
    for (const { file } of policy.assets) {
      writeFileSync(join(sourceDir, file), 'data', 'utf8');
    }
    const unreadableFile = join(sourceDir, 'pyodide.asm.wasm');
    chmodSync(unreadableFile, 0o000);

    try {
      expect(() => copyPyodideAssets(outDir, { sourceDir, policyPath })).toThrow(
        /Missing or unreadable required Pyodide runtime asset "pyodide\.asm\.wasm"/,
      );
    } finally {
      chmodSync(unreadableFile, 0o644);
    }
  });
});
