#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const version = packageJson.version;
const distDir = resolve(root, 'dist');
const failures = [];
const bundledSkillPolicyEntry = 'scripts/bundled-skill-package-policy.json';
const bundledSkillPolicy = readBundledSkillPolicy(resolve(root, bundledSkillPolicyEntry));
const bundledSkillSourceRoots = {
  officecli: resolve(root, 'core/skill/officecli-official'),
  'spec-driven-develop': resolve(root, 'core/skill/spec-driven-develop-official'),
};
const bundledSkillGroups = {
  officecli: collectFiles(bundledSkillSourceRoots.officecli).filter(
    (path) => /^skills\/[^/]+\/SKILL\.md$/.test(path) || path === 'styles/INDEX.md',
  ),
  'spec-driven-develop': collectFiles(bundledSkillSourceRoots['spec-driven-develop']).filter(
    (path) => /\.(?:md|py|sh|js)$/.test(path),
  ),
};

const extensionZips = ['chrome', 'edge', 'firefox'].map((browser) => ({
  browser,
  path: resolve(distDir, `aistudio-plus-plus-${version}-${browser}.zip`),
}));
const sourceZip = resolve(distDir, `aistudio-plus-plus-${version}-sources.zip`);

for (const zip of extensionZips) {
  assertFile(zip.path, `${zip.browser} zip`);
  if (!existsSync(zip.path)) continue;

  assertSingleExtensionManifest(zip.browser, zip.path);
  const manifest = readZipJson(zip.path, 'manifest.json');
  if (!manifest) continue;
  if (zip.browser !== 'firefox' && manifest.minimum_chrome_version !== '116') {
    failures.push(
      `${zip.browser} zip minimum_chrome_version ${manifest.minimum_chrome_version ?? '<missing>'} must be '116'`,
    );
  }
  if (manifest.version !== version) {
    failures.push(
      `${zip.browser} zip manifest version ${manifest.version} does not match ${version}`,
    );
  }
  if (manifest.name !== '__MSG_extension_name__') {
    failures.push(`${zip.browser} zip manifest name mismatch: ${manifest.name}`);
  }
  if (manifest.default_locale !== 'en') {
    failures.push(`${zip.browser} zip default_locale mismatch: ${manifest.default_locale}`);
  }
  assertZipContains(zip.path, 'background.js', `${zip.browser} zip must contain background.js`);
  assertZipContains(
    zip.path,
    '_locales/en/messages.json',
    `${zip.browser} zip must contain English locale messages`,
  );
  inspectBundledSkillPackage(zip.browser, zip.path);
  assertZipDoesNotContain(
    zip.path,
    'wxt.svg',
    `${zip.browser} zip must not contain unreferenced wxt.svg`,
  );
  assertZipDoesNotContain(
    zip.path,
    'logo.png',
    `${zip.browser} zip must not contain unreferenced logo.png`,
  );
}

assertFile(sourceZip, 'source zip');
if (existsSync(sourceZip)) {
  const sourcePackage = readZipJson(sourceZip, 'package.json');
  const sourceLock = readZipJson(sourceZip, 'package-lock.json');
  const sourceShellPackage = readZipJson(sourceZip, 'packages/shell-host/package.json');
  assertVersion(sourcePackage?.version, version, 'source zip package.json');
  assertVersion(sourceLock?.version, version, 'source zip package-lock.json');
  assertVersion(
    sourceLock?.packages?.['']?.version,
    version,
    'source zip package-lock root package',
  );
  assertVersion(sourceShellPackage?.version, version, 'source zip Shell Host package');
  assertVersion(
    sourceLock?.packages?.['packages/shell-host']?.version,
    version,
    'source zip package-lock Shell Host package',
  );
  assertZipContains(sourceZip, 'package.json', 'source zip must contain package.json');
  assertZipContains(sourceZip, 'wxt.config.ts', 'source zip must contain wxt.config.ts');
  assertZipContains(
    sourceZip,
    `docs/releases/${version}.md`,
    `source zip must contain docs/releases/${version}.md`,
  );
  assertZipContains(
    sourceZip,
    bundledSkillPolicyEntry,
    `source zip must contain ${bundledSkillPolicyEntry}`,
  );
  assertZipContains(
    sourceZip,
    '.github/workflows/release.yml',
    'source zip must contain release workflow',
  );
  assertZipDoesNotContain(sourceZip, 'node_modules/', 'source zip must not contain node_modules');
  assertZipDoesNotContain(sourceZip, 'dist/', 'source zip must not contain dist');
  assertZipDoesNotContain(
    sourceZip,
    'bundled-skills/',
    'source zip must not duplicate generated bundled Skill assets',
  );
  console.log(`Pyodide source payload count: 0`);
}

if (failures.length > 0) {
  console.error('Release asset check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Release asset check passed');

function assertFile(file, label) {
  if (!existsSync(file)) {
    failures.push(`${label} is missing: ${file}`);
    return;
  }
  if (statSync(file).size === 0) {
    failures.push(`${label} is empty: ${file}`);
  }
}

function assertVersion(actual, expected, label) {
  if (actual !== expected) {
    failures.push(`${label} version ${actual ?? '<missing>'} does not match ${expected}`);
  }
}

function readZipJson(zipFile, entry) {
  try {
    return JSON.parse(execFileSync('unzip', ['-p', zipFile, entry], { encoding: 'utf8' }));
  } catch (error) {
    failures.push(`${zipFile}: cannot read ${entry}: ${error.message}`);
    return null;
  }
}

function readZipListing(zipFile) {
  return execFileSync('unzip', ['-Z1', zipFile], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

function assertZipContains(zipFile, entry, message) {
  const listing = readZipListing(zipFile);
  if (!listing.includes(entry)) failures.push(message);
}

function assertZipDoesNotContain(zipFile, entry, message) {
  const listing = readZipListing(zipFile);
  if (listing.some((item) => item === entry || item.startsWith(entry))) failures.push(message);
}

function assertSingleExtensionManifest(browser, zipFile) {
  const manifestEntries = readZipListing(zipFile)
    .filter((entry) => entry.split('/').at(-1) === 'manifest.json')
    .sort(comparePaths);
  assertExactEntries(
    manifestEntries,
    ['manifest.json'],
    `${browser} zip Chrome Web Store manifest files`,
  );
}

function inspectBundledSkillPackage(browser, zipFile) {
  const buildDir = resolve(distDir, `${browser}-mv3/bundled-skills`);
  const buildCatalogPath = resolve(buildDir, 'catalog.json');
  if (!existsSync(buildCatalogPath)) {
    failures.push(`${browser} build bundled Skill catalog is missing: ${buildCatalogPath}`);
    return;
  }

  const expectedPayloadEntries = Object.entries(bundledSkillGroups)
    .flatMap(([group, paths]) => paths.map((path) => `${group}/${path}`))
    .sort(comparePaths);
  const expectedBuildEntries = ['catalog.json', ...expectedPayloadEntries].sort(comparePaths);
  assertExactEntries(
    collectFiles(buildDir),
    expectedBuildEntries,
    `${browser} build bundled Skill assets`,
  );

  const buildCatalog = JSON.parse(readFileSync(buildCatalogPath, 'utf8'));
  assertBundledSkillCatalog(buildCatalog, `${browser} build bundled Skill catalog`);

  const zipEntries = readZipListing(zipFile)
    .filter((entry) => entry.startsWith('bundled-skills/') && !entry.endsWith('/'))
    .map((entry) => entry.slice('bundled-skills/'.length))
    .sort(comparePaths);
  assertExactEntries(zipEntries, expectedBuildEntries, `${browser} zip bundled Skill assets`);
  const zipCatalog = readZipJson(zipFile, 'bundled-skills/catalog.json');
  if (zipCatalog) assertBundledSkillCatalog(zipCatalog, `${browser} zip bundled Skill catalog`);

  let rawBytes = 0;
  for (const [group, paths] of Object.entries(bundledSkillGroups)) {
    for (const path of paths) {
      const relativePath = `${group}/${path}`;
      const source = readFileSync(resolve(bundledSkillSourceRoots[group], path));
      const built = readFileSync(resolve(buildDir, relativePath));
      const zipped = readZipEntry(zipFile, `bundled-skills/${relativePath}`);
      rawBytes += built.byteLength;
      if (!source.equals(built)) {
        failures.push(`${browser} build bundled Skill asset changed bytes: ${relativePath}`);
      }
      if (zipped && !source.equals(zipped)) {
        failures.push(`${browser} zip bundled Skill asset changed bytes: ${relativePath}`);
      }
    }
  }

  if (expectedPayloadEntries.length !== bundledSkillPolicy.budget.assetCount) {
    failures.push(
      `${browser} bundled Skill count ${expectedPayloadEntries.length} does not match ${bundledSkillPolicy.budget.assetCount}`,
    );
  }
  if (rawBytes !== bundledSkillPolicy.budget.assetRawBytes) {
    failures.push(
      `${browser} bundled Skill bytes ${rawBytes} do not match ${bundledSkillPolicy.budget.assetRawBytes}`,
    );
  }
  console.log(
    `[bundled-skills:${browser}] count=${expectedPayloadEntries.length} rawBytes=${rawBytes}`,
  );
}

function assertBundledSkillCatalog(catalog, label) {
  if (catalog?.schemaVersion !== 1 || !catalog.groups) {
    failures.push(`${label} must use schemaVersion 1`);
    return;
  }
  for (const [group, expectedPaths] of Object.entries(bundledSkillGroups)) {
    assertExactEntries(catalog.groups[group] ?? [], expectedPaths, `${label} ${group}`);
  }
  const unexpectedGroups = Object.keys(catalog.groups).filter(
    (group) => !(group in bundledSkillGroups),
  );
  if (unexpectedGroups.length > 0) {
    failures.push(`${label} has unexpected groups: ${unexpectedGroups.join(', ')}`);
  }
}

function readBundledSkillPolicy(file) {
  const policy = JSON.parse(readFileSync(file, 'utf8'));
  if (
    policy?.schemaVersion !== 1 ||
    !policy.budget ||
    !Number.isInteger(policy.budget.assetCount) ||
    !Number.isInteger(policy.budget.assetRawBytes)
  ) {
    throw new Error(`${file}: invalid bundled Skill package policy`);
  }
  return policy;
}

function readZipEntry(zipFile, entry) {
  try {
    return execFileSync('unzip', ['-p', zipFile, entry], { maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    failures.push(`${zipFile}: cannot read ${entry}: ${error.message}`);
    return null;
  }
}

function readZipMetrics(zipFile) {
  return execFileSync('unzip', ['-v', zipFile], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 8 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[2]))
    .map((parts) => ({
      rawBytes: Number(parts[0]),
      compressedBytes: Number(parts[2]),
      name: parts.slice(7).join(' '),
    }));
}

function collectFiles(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectFiles(resolve(directory, entry.name), path));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files.sort(comparePaths);
}

function comparePaths(left, right) {
  return left.localeCompare(right);
}

function assertExactEntries(actual, expected, label) {
  if (
    actual.length === expected.length &&
    actual.every((entry, index) => entry === expected[index])
  )
    return;
  failures.push(
    `${label} mismatch: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
}

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex');
}
