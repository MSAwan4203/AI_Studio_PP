#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const shellHostDir = resolve(root, 'packages/shell-host');
const shellHostPkgPath = resolve(shellHostDir, 'package.json');
const rootLicensePath = resolve(root, 'LICENSE');
const rootNoticePath = resolve(root, 'NOTICE');
const expectedRepoSlug = 'MSAwan4203/AI_Studio_PP';
const expectedPackageName = '@aistudio-plus-plus/shell-host';
const expectedBinName = 'aistudio-shell-host';
const expectedBinPath = 'bin/aistudio-shell-host.mjs';

const failures = [];

const pkg = JSON.parse(readFileSync(shellHostPkgPath, 'utf8'));

if (typeof pkg.name !== 'string' || !pkg.name.startsWith('@') || !pkg.name.includes('/')) {
  failures.push(
    `packages/shell-host/package.json name must be a scoped package name; got ${JSON.stringify(pkg.name)}`,
  );
} else if (pkg.name !== expectedPackageName) {
  failures.push(
    `packages/shell-host/package.json name expected ${expectedPackageName}; got ${pkg.name}`,
  );
}

if (pkg.publishConfig?.access !== 'public') {
  failures.push(
    `packages/shell-host/package.json publishConfig.access must be "public"; got ${JSON.stringify(pkg.publishConfig?.access)}`,
  );
}

if (pkg.license !== 'Apache-2.0') {
  failures.push(
    `packages/shell-host/package.json license must be "Apache-2.0"; got ${JSON.stringify(pkg.license)}`,
  );
}

if (pkg.bin?.[expectedBinName] !== expectedBinPath) {
  failures.push(
    `packages/shell-host/package.json bin.${expectedBinName} must point to ${expectedBinPath}`,
  );
}

if (pkg.bin && Object.prototype.hasOwnProperty.call(pkg.bin, 'deepseek-pp-shell-host')) {
  failures.push(
    'packages/shell-host/package.json must not expose legacy bin "deepseek-pp-shell-host"',
  );
}

const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
if (typeof repoUrl !== 'string' || !repoUrl.includes(expectedRepoSlug)) {
  failures.push(
    `packages/shell-host/package.json repository must point to ${expectedRepoSlug}; got ${JSON.stringify(pkg.repository)}`,
  );
}

if (typeof pkg.homepage !== 'string' || !pkg.homepage.includes(expectedRepoSlug)) {
  failures.push(
    `packages/shell-host/package.json homepage must point to ${expectedRepoSlug}; got ${JSON.stringify(pkg.homepage)}`,
  );
}

const bugsUrl = typeof pkg.bugs === 'string' ? pkg.bugs : pkg.bugs?.url;
if (typeof bugsUrl !== 'string' || !bugsUrl.includes(expectedRepoSlug)) {
  failures.push(
    `packages/shell-host/package.json bugs must point to ${expectedRepoSlug}; got ${JSON.stringify(pkg.bugs)}`,
  );
}

const authorName = typeof pkg.author === 'string' ? pkg.author.trim() : pkg.author?.name?.trim?.();
if (!authorName) {
  failures.push('packages/shell-host/package.json author must be set');
}

if (!Array.isArray(pkg.files) || !pkg.files.includes('LICENSE') || !pkg.files.includes('NOTICE')) {
  failures.push('packages/shell-host/package.json files array must include "LICENSE" and "NOTICE"');
}

if (typeof pkg.scripts?.prepack !== 'string' || !pkg.scripts.prepack.trim()) {
  failures.push('packages/shell-host/package.json scripts.prepack must be defined');
}

if (typeof pkg.scripts?.postpack !== 'string' || !pkg.scripts.postpack.trim()) {
  failures.push('packages/shell-host/package.json scripts.postpack must be defined');
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const rawPackOutput = execFileSync(
  npm,
  ['pack', '--dry-run', '--json', '--workspace', 'packages/shell-host'],
  { cwd: root, encoding: 'utf8' },
);

const packResult = parseNpmPackJson(rawPackOutput);
if (!packResult) {
  failures.push(
    `Unable to parse JSON output from npm pack --dry-run --json: ${rawPackOutput.slice(0, 300)}`,
  );
} else {
  if (packResult.name !== pkg.name) {
    failures.push(`npm pack name ${packResult.name} does not match manifest name ${pkg.name}`);
  }
  if (packResult.version !== pkg.version) {
    failures.push(
      `npm pack version ${packResult.version} does not match manifest version ${pkg.version}`,
    );
  }

  const filesByPath = new Map((packResult.files ?? []).map((entry) => [entry.path, entry]));
  for (const requiredFile of ['LICENSE', 'NOTICE', expectedBinPath, 'package.json', 'README.md']) {
    if (!filesByPath.has(requiredFile)) {
      failures.push(`npm pack tarball is missing required file: ${requiredFile}`);
    }
  }

  const rootLicenseSize = readFileSync(rootLicensePath).byteLength;
  const rootNoticeSize = readFileSync(rootNoticePath).byteLength;
  const packedLicense = filesByPath.get('LICENSE');
  const packedNotice = filesByPath.get('NOTICE');

  if (packedLicense && packedLicense.size !== rootLicenseSize) {
    failures.push(
      `Packed LICENSE size (${packedLicense.size}) does not match root LICENSE (${rootLicenseSize})`,
    );
  }
  if (packedNotice && packedNotice.size !== rootNoticeSize) {
    failures.push(
      `Packed NOTICE size (${packedNotice.size}) does not match root NOTICE (${rootNoticeSize})`,
    );
  }
}

for (const transientNotice of ['LICENSE', 'NOTICE']) {
  const transientPath = resolve(shellHostDir, transientNotice);
  if (existsSync(transientPath)) {
    failures.push(`postpack did not remove transient copy: packages/shell-host/${transientNotice}`);
  }
}

if (failures.length > 0) {
  console.error('Shell host tarball audit failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(
  `Shell host tarball audit passed: ${packResult.name}@${packResult.version} (${packResult.files.length} files, LICENSE + NOTICE verified)`,
);

function parseNpmPackJson(stdout) {
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1));
    return Array.isArray(parsed) && parsed.length > 0 ? parsed[0] : null;
  } catch {
    return null;
  }
}
