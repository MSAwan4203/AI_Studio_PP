#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';

const DEFAULT_ROOT = resolve(import.meta.dirname, '..');
const LICENSE_FILE_PATTERN = /^(?:licen[cs]e|copying|notice)(?:\.(?:txt|md|markdown))?$/i;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function compareCodePoint(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
}

function extractPackageName(lockfilePath, pkg) {
  if (typeof pkg.name === 'string' && pkg.name.trim().length > 0) {
    return pkg.name.trim();
  }
  const marker = 'node_modules/';
  const lastIdx = lockfilePath.lastIndexOf(marker);
  if (lastIdx >= 0) {
    return lockfilePath.slice(lastIdx + marker.length);
  }
  return lockfilePath;
}

export function collectRuntimeLockfileEntries(lockfile) {
  if (
    !lockfile ||
    typeof lockfile !== 'object' ||
    !lockfile.packages ||
    typeof lockfile.packages !== 'object'
  ) {
    throw new Error('package-lock.json is missing a valid "packages" object');
  }

  const missingLicenses = [];
  const npmRuntimePackages = [];
  const workspaceEntries = [];
  const allRuntimeEntries = [];

  const entries = Object.entries(lockfile.packages).sort(([a], [b]) => compareCodePoint(a, b));
  for (const [lockfilePath, pkg] of entries) {
    if (!pkg || typeof pkg !== 'object') continue;
    if (pkg.dev || pkg.devOptional) continue;

    if (pkg.link === true) {
      const targetPath = typeof pkg.resolved === 'string' ? pkg.resolved : '';
      const targetPkg = targetPath ? lockfile.packages[targetPath] : null;
      const targetLicense = typeof targetPkg?.license === 'string' ? targetPkg.license.trim() : '';
      if (!targetPkg || !targetLicense) {
        missingLicenses.push(`${lockfilePath} (workspace link -> ${targetPath || '<unresolved>'})`);
      }
      continue;
    }

    const license = typeof pkg.license === 'string' ? pkg.license.trim() : '';
    if (!license) {
      missingLicenses.push(lockfilePath || '<root>');
      continue;
    }

    const record = {
      lockfilePath,
      name: extractPackageName(lockfilePath, pkg),
      version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
      license,
      optional: Boolean(pkg.optional),
      resolved: typeof pkg.resolved === 'string' ? pkg.resolved : '',
    };

    allRuntimeEntries.push(record);
    if (lockfilePath.startsWith('node_modules/')) {
      npmRuntimePackages.push(record);
    } else {
      workspaceEntries.push(record);
    }
  }

  if (missingLicenses.length > 0) {
    throw new Error(
      `Runtime lockfile entries missing SPDX license metadata (${missingLicenses.length}): ${missingLicenses.join(', ')}`,
    );
  }

  npmRuntimePackages.sort(
    (left, right) =>
      compareCodePoint(left.name, right.name) ||
      compareCodePoint(left.version, right.version) ||
      compareCodePoint(left.lockfilePath, right.lockfilePath),
  );

  return {
    allRuntimeEntries,
    npmRuntimePackages,
    workspaceEntries,
  };
}

export function validateVendoredSkills(rootDir, manifest) {
  if (!manifest || !Array.isArray(manifest.vendoredSkills)) {
    throw new Error('third-party-attribution-manifest.json must declare a vendoredSkills array');
  }

  const skillBaseDir = resolve(rootDir, 'core/skill');
  const discoveredDirs = existsSync(skillBaseDir)
    ? readdirSync(skillBaseDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith('-official'))
        .map((entry) => `core/skill/${entry.name}`)
        .sort(compareCodePoint)
    : [];

  const manifestByPath = new Map();
  for (const skill of manifest.vendoredSkills) {
    if (!skill || typeof skill.path !== 'string' || !skill.path.trim()) {
      throw new Error(
        'Every vendoredSkills entry in third-party-attribution-manifest.json must specify a non-empty path',
      );
    }
    const normalizedPath = skill.path.replace(/\\/g, '/').replace(/\/+$/, '');
    manifestByPath.set(normalizedPath, skill);
  }

  const missingFromManifest = discoveredDirs.filter((dir) => !manifestByPath.has(dir));
  if (missingFromManifest.length > 0) {
    throw new Error(
      `Vendored skill directories missing from scripts/third-party-attribution-manifest.json: ${missingFromManifest.join(', ')}`,
    );
  }

  const resolvedSkills = [];
  const sortedSkills = [...manifest.vendoredSkills].sort((left, right) =>
    compareCodePoint(left.path, right.path),
  );

  for (const skill of sortedSkills) {
    const skillDir = resolve(rootDir, skill.path);
    if (!existsSync(skillDir) || !statSync(skillDir).isDirectory()) {
      throw new Error(`Manifest vendored skill directory does not exist: ${skill.path}`);
    }
    if (typeof skill.license !== 'string' || !skill.license.trim()) {
      throw new Error(`Manifest vendored skill ${skill.path} is missing a license field`);
    }
    if (typeof skill.licenseFile !== 'string' || !skill.licenseFile.trim()) {
      throw new Error(`Manifest vendored skill ${skill.path} is missing licenseFile`);
    }
    if (typeof skill.noticeFile !== 'string' || !skill.noticeFile.trim()) {
      throw new Error(`Manifest vendored skill ${skill.path} is missing noticeFile`);
    }

    const licensePath = resolve(rootDir, skill.licenseFile);
    const noticePath = resolve(rootDir, skill.noticeFile);
    if (!existsSync(licensePath) || statSync(licensePath).size === 0) {
      throw new Error(`Vendored skill license file is missing or empty: ${skill.licenseFile}`);
    }
    if (!existsSync(noticePath) || statSync(noticePath).size === 0) {
      throw new Error(`Vendored skill notice file is missing or empty: ${skill.noticeFile}`);
    }

    resolvedSkills.push({
      ...skill,
      licenseContent: normalizeNewlines(readFileSync(licensePath, 'utf8')),
      noticeContent: normalizeNewlines(readFileSync(noticePath, 'utf8')),
    });
  }

  return resolvedSkills;
}

function readInstalledPackageDetails(rootDir, lockfilePath) {
  const pkgDir = resolve(rootDir, lockfilePath);
  if (!existsSync(pkgDir) || !statSync(pkgDir).isDirectory()) {
    return {
      installed: false,
      homepage: '',
      repository: '',
      author: '',
      licenseFiles: [],
    };
  }

  let homepage = '';
  let repository = '';
  let author = '';
  const pkgJsonPath = resolve(pkgDir, 'package.json');
  if (existsSync(pkgJsonPath)) {
    try {
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      if (typeof pkgJson.homepage === 'string') homepage = pkgJson.homepage.trim();
      if (typeof pkgJson.repository === 'string') {
        repository = pkgJson.repository.trim();
      } else if (pkgJson.repository && typeof pkgJson.repository.url === 'string') {
        repository = pkgJson.repository.url.trim();
      }
      if (typeof pkgJson.author === 'string') {
        author = pkgJson.author.trim();
      } else if (pkgJson.author && typeof pkgJson.author.name === 'string') {
        author = pkgJson.author.name.trim();
      }
    } catch {
      // Ignore malformed third-party package.json metadata; lockfile metadata remains authoritative.
    }
  }

  const licenseFiles = readdirSync(pkgDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareCodePoint)
    .map((fileName) => {
      const fullPath = resolve(pkgDir, fileName);
      const raw = readFileSync(fullPath);
      const decoded = utf8Decoder.decode(raw);
      return {
        fileName,
        content: normalizeNewlines(decoded),
      };
    });

  return {
    installed: true,
    homepage,
    repository,
    author,
    licenseFiles,
  };
}

function loadFullLicenseText(rootDir, manifest, spdxId) {
  const relPath = manifest?.licenseTexts?.[spdxId];
  if (!relPath) {
    throw new Error(`Manifest does not define licenseTexts[${JSON.stringify(spdxId)}]`);
  }
  const fullPath = resolve(rootDir, relPath);
  if (!existsSync(fullPath) || statSync(fullPath).size === 0) {
    throw new Error(`License text file for ${spdxId} is missing or empty: ${relPath}`);
  }
  return normalizeNewlines(readFileSync(fullPath, 'utf8'));
}

export function buildThirdPartyNoticesContent({
  rootDir = DEFAULT_ROOT,
  lockfilePath = resolve(rootDir, 'package-lock.json'),
  manifestPath = resolve(rootDir, 'scripts/third-party-attribution-manifest.json'),
} = {}) {
  const rootPkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
  const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  if (manifest?.schemaVersion !== 1) {
    throw new Error('third-party-attribution-manifest.json must use schemaVersion 1');
  }

  const { allRuntimeEntries, npmRuntimePackages, workspaceEntries } =
    collectRuntimeLockfileEntries(lockfile);
  const vendoredSkills = validateVendoredSkills(rootDir, manifest);

  const licenseBreakdown = new Map();
  for (const pkg of npmRuntimePackages) {
    licenseBreakdown.set(pkg.license, (licenseBreakdown.get(pkg.license) || 0) + 1);
  }
  const sortedLicenseBreakdown = [...licenseBreakdown.entries()].sort(([a], [b]) =>
    compareCodePoint(a, b),
  );

  const lines = [];
  const separator = '='.repeat(78);
  const subSeparator = '-'.repeat(78);

  lines.push('AI STUDIO++ THIRD-PARTY SOFTWARE NOTICES AND INFORMATION');
  lines.push(separator);
  lines.push('');
  lines.push(`Project: ${rootPkg.name} v${rootPkg.version}`);
  lines.push(`Project License: ${rootPkg.license}`);
  lines.push(`Runtime npm packages inventoried: ${npmRuntimePackages.length}`);
  lines.push(`Workspace packages inventoried: ${workspaceEntries.length}`);
  lines.push(`Vendored third-party skill trees: ${vendoredSkills.length}`);
  lines.push('');
  lines.push('Runtime npm License Summary:');
  for (const [spdx, count] of sortedLicenseBreakdown) {
    lines.push(`  - ${spdx}: ${count}`);
  }
  lines.push('');
  if (manifest.upstreamDerivative) {
    lines.push('Upstream Derivative Attribution:');
    lines.push(`  AI Studio++ is adapted and rebuilt from ${manifest.upstreamDerivative.name}`);
    lines.push(`  Repository: ${manifest.upstreamDerivative.repository}`);
    lines.push(`  License: ${manifest.upstreamDerivative.license}`);
    lines.push('');
  }

  // Section 1: MPL-2.0 Disclosures & Source-Code Availability (Pyodide)
  const pyodidePkg = npmRuntimePackages.find((pkg) => pkg.name === 'pyodide');
  const pyodideOverride = manifest.packageOverrides?.pyodide;
  if (!pyodidePkg) {
    throw new Error('Expected runtime dependency "pyodide" in package-lock.json');
  }
  if (!pyodideOverride) {
    throw new Error(
      'Expected packageOverrides.pyodide in scripts/third-party-attribution-manifest.json',
    );
  }

  lines.push(separator);
  lines.push('SECTION 1: MPL-2.0 DISCLOSURES AND SOURCE-CODE AVAILABILITY (PYODIDE)');
  lines.push(separator);
  lines.push('');
  lines.push(`Component: ${pyodidePkg.name}@${pyodidePkg.version}`);
  lines.push(`License: ${pyodidePkg.license}`);
  lines.push(`Homepage: ${pyodideOverride.homepage}`);
  lines.push(`Repository: ${pyodideOverride.repository}`);
  lines.push(`npm Package: ${pyodideOverride.npmUrl}/v/${pyodidePkg.version}`);
  lines.push('');
  lines.push('Source-Code Availability Instructions (MPL-2.0 Sections 3.1 & 3.2):');
  for (const instruction of pyodideOverride.sourceAvailabilityInstructions) {
    lines.push(instruction.replace(/\{version\}/g, pyodidePkg.version));
  }

  if (pyodideOverride.bundledAssetsPolicy) {
    const policyPath = resolve(rootDir, pyodideOverride.bundledAssetsPolicy);
    if (existsSync(policyPath)) {
      const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
      if (Array.isArray(policy.assets) && policy.assets.length > 0) {
        lines.push('');
        lines.push('Bundled Pyodide Runtime Assets:');
        const sortedAssets = [...policy.assets].sort((a, b) => compareCodePoint(a.file, b.file));
        for (const asset of sortedAssets) {
          lines.push(`  - pyodide/${asset.file} (${asset.bytes} bytes, sha256=${asset.sha256})`);
        }
      }
    }
  }

  const mpl20Text = loadFullLicenseText(
    rootDir,
    manifest,
    pyodideOverride.includeFullLicenseText || 'MPL-2.0',
  );
  lines.push('');
  lines.push(subSeparator);
  lines.push('FULL TEXT OF MOZILLA PUBLIC LICENSE VERSION 2.0 (MPL-2.0)');
  lines.push(subSeparator);
  lines.push('');
  lines.push(mpl20Text);
  lines.push('');

  // Section 2: Vendored Third-Party Skill Attributions
  lines.push(separator);
  lines.push('SECTION 2: VENDORED THIRD-PARTY SKILL ATTRIBUTIONS');
  lines.push(separator);
  lines.push('');

  for (const skill of vendoredSkills) {
    lines.push(subSeparator);
    lines.push(`Skill Tree: ${skill.name}`);
    lines.push(`Path: ${skill.path}`);
    lines.push(`Upstream: ${skill.upstream}`);
    lines.push(`License: ${skill.license}`);
    if (skill.notes) {
      lines.push(`Notes: ${skill.notes}`);
    }
    lines.push('');
    lines.push(`--- ${skill.noticeFile} ---`);
    lines.push(skill.noticeContent);
    lines.push('');
    lines.push(`--- ${skill.licenseFile} ---`);
    lines.push(skill.licenseContent);
    lines.push('');
  }

  // Section 3: Runtime npm Dependencies
  lines.push(separator);
  lines.push('SECTION 3: RUNTIME NPM DEPENDENCIES');
  lines.push(separator);
  lines.push('');

  for (const pkg of npmRuntimePackages) {
    const details = readInstalledPackageDetails(rootDir, pkg.lockfilePath);
    const override = manifest.packageOverrides?.[pkg.name];
    const homepage = override?.homepage || details.homepage;
    const repository = override?.repository || details.repository;

    lines.push(subSeparator);
    lines.push(`Package: ${pkg.name}@${pkg.version}`);
    lines.push(`License: ${pkg.license}`);
    lines.push(`Lockfile Path: ${pkg.lockfilePath}`);
    if (homepage) lines.push(`Homepage: ${homepage}`);
    if (repository) lines.push(`Repository: ${repository}`);
    if (details.author) lines.push(`Author: ${details.author}`);
    if (!details.installed && pkg.optional) {
      lines.push('Status: Optional platform-specific dependency (not installed on build host).');
    }

    if (details.licenseFiles.length > 0) {
      for (const licFile of details.licenseFiles) {
        lines.push('');
        lines.push(`--- ${licFile.fileName} ---`);
        lines.push(licFile.content);
      }
    } else if (override?.includeFullLicenseText) {
      lines.push('');
      lines.push(
        `License text: See Section 1 above for the full ${override.includeFullLicenseText} license text and source-code availability instructions.`,
      );
    } else {
      lines.push('');
      lines.push(
        `License text: Declared as ${pkg.license} in package-lock.json (no standalone LICENSE file shipped in package tarball).`,
      );
    }
    lines.push('');
  }

  const content = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  // Verify output is valid UTF-8
  utf8Decoder.decode(Buffer.from(content, 'utf8'));

  return {
    content,
    summary: {
      totalRuntimeLockfileEntries: allRuntimeEntries.length,
      npmRuntimePackageCount: npmRuntimePackages.length,
      workspacePackageCount: workspaceEntries.length,
      vendoredSkillCount: vendoredSkills.length,
      pyodideVersion: pyodidePkg.version,
    },
  };
}

export function generateThirdPartyNotices({
  rootDir = DEFAULT_ROOT,
  outputPath,
  lockfilePath = resolve(rootDir, 'package-lock.json'),
  manifestPath = resolve(rootDir, 'scripts/third-party-attribution-manifest.json'),
} = {}) {
  const { content, summary } = buildThirdPartyNoticesContent({
    rootDir,
    lockfilePath,
    manifestPath,
  });

  if (outputPath) {
    const resolvedOut = resolve(rootDir, outputPath);
    mkdirSync(dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, content, 'utf8');
    return {
      outputPath: resolvedOut,
      bytes: Buffer.byteLength(content, 'utf8'),
      summary,
    };
  }

  return {
    outputPath: null,
    bytes: Buffer.byteLength(content, 'utf8'),
    content,
    summary,
  };
}

function parseCliArgs(argv) {
  let out = null;
  let rootDir = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' || arg === '-o') {
      out = argv[++i];
    } else if (arg === '--root') {
      rootDir = resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { out, rootDir };
}

const isMainModule =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMainModule) {
  const { out, rootDir } = parseCliArgs(process.argv.slice(2));
  const result = generateThirdPartyNotices({
    rootDir,
    outputPath: out,
  });
  if (result.outputPath) {
    console.log(
      `Generated ${result.outputPath} (${result.bytes} bytes, ${result.summary.npmRuntimePackageCount} runtime npm packages, ${result.summary.vendoredSkillCount} vendored skills)`,
    );
  } else {
    process.stdout.write(result.content);
  }
}
