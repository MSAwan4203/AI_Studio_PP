#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const root = resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const version = packageJson.version;

if (typeof version !== 'string' || version.length === 0) {
  throw new Error('package.json version is required');
}

const distDir = resolve(root, 'dist');
const output = resolve(distDir, `aistudio-plus-plus-${version}-sources.zip`);

execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'ignore' });

// Generated build/zip outputs under dist/ are excluded from the source archive and dirty-tree check
// because they are produced earlier in ci:quality (build:all, zip:chrome/edge/firefox).
const status = execFileSync('git', ['status', '--porcelain', '--', '.', ':(exclude)dist'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
if (status && process.env.CI === 'true') {
  throw new Error('Source package requires a clean git tree in CI');
}
if (status) {
  console.warn('Source package uses git archive HEAD; uncommitted changes are not included.');
}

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
