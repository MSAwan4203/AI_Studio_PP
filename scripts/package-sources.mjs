#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const DISALLOWED_BINARY_PATTERN = /\.(?:wasm|so|dll|exe|node)$/i;

const root = resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const version = packageJson.version;

if (typeof version !== 'string' || version.length === 0) {
  throw new Error('package.json version is required');
}

const distDir = resolve(root, 'dist');
const output = resolve(distDir, `aistudio-plus-plus-${version}-sources.zip`);

execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'ignore' });

const status = execFileSync(
  'git',
  ['status', '--porcelain', '--', '.', ':(exclude)dist'],
  { cwd: root, encoding: 'utf8' },
).trim();
if (status && process.env.CI === 'true') {
  throw new Error('Source package requires a clean git tree in CI');
}
if (status) {
  console.warn('Source package uses git archive HEAD; uncommitted changes are not included.');
}

verifySourceBuildDocInHead();
verifyNoDisallowedPublicBinaries();

mkdirSync(distDir, { recursive: true });
rmSync(output, { force: true });
execFileSync(
  'git',
  ['archive', '--format=zip', '--output', output, 'HEAD', '--', '.', ':(exclude)dist'],
  {
    cwd: root,
    stdio: 'inherit',
  },
);

console.log(`Created ${output}`);

function verifySourceBuildDocInHead() {
  const trackedDoc = execFileSync(
    'git',
    ['ls-tree', '--name-only', 'HEAD', '--', 'SOURCE_BUILD.md'],
    { cwd: root, encoding: 'utf8' },
  ).trim();
  if (trackedDoc !== 'SOURCE_BUILD.md') {
    throw new Error(
      'Source package requires SOURCE_BUILD.md to be committed in git HEAD for Mozilla AMO source review.',
    );
  }
}

function verifyNoDisallowedPublicBinaries() {
  const headPublicFiles = execFileSync(
    'git',
    ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'public'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);
  const workingTreePublicFiles = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'public'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);

  const publicFiles = [...new Set([...headPublicFiles, ...workingTreePublicFiles])].sort();
  const disallowed = publicFiles.filter((file) => DISALLOWED_BINARY_PATTERN.test(file));
  if (disallowed.length > 0) {
    throw new Error(
      `Disallowed undocumented binary asset(s) found under public/ without declared provenance: ${disallowed.join(', ')}`,
    );
  }
}
