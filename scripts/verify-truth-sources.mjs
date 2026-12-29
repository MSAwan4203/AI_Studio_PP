#!/usr/bin/env node
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, normalize, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(process.cwd());
const ARCHIVES_ROOT = resolve(REPO_ROOT, 'docs/archives');
const RELEASES_ROOT = resolve(REPO_ROOT, 'docs/releases');

/**
 * Primary truth-source documents where BOTH Markdown links and inline
 * backticked repository paths are strictly verified against disk.
 */
const STRICT_BACKTICK_PATH_DOCS = new Set([
  'AGENTS.md',
  'docs/archives/README.md',
  'docs/refactor-current-architecture.md',
  'docs/decisions/custom-css-theme-policy.md',
  'docs/ci-cd.md',
]);

/**
 * Upstream DeepSeek++ drift markers prohibited in AGENTS.md and active docs
 * (outside docs/archives/ and docs/releases/).
 */
const FORBIDDEN_DRIFT_MARKERS = [
  'chat.deepseek.com',
  '/Users/zcl/code/deepseek-pp',
  'entrypoints/main-world.content.ts',
  'docs/archives/deepseek-pp-reliability-compatibility-refactor',
];

const REPO_ROOT_PATH_PREFIXES = [
  'docs/',
  'core/',
  'entrypoints/',
  'packages/',
  'scripts/',
  'tests/',
  '.github/',
];

const REPO_ROOT_EXACT_FILES = new Set([
  'AGENTS.md',
  'README.md',
  'NOTICE',
  'package.json',
  'wxt.config.ts',
]);

const errors = [];
let filesChecked = 0;
let linksChecked = 0;
let inlinePathsChecked = 0;

async function main() {
  await verifyNoSecondaryInstructionFile();

  const activeDocs = await collectActiveDocs();
  const linkCheckFiles = ['AGENTS.md', 'docs/archives/README.md', ...activeDocs];
  const uniqueLinkCheckFiles = [...new Set(linkCheckFiles)].sort();

  for (const relFile of uniqueLinkCheckFiles) {
    const absFile = resolve(REPO_ROOT, relFile);
    if (!(await pathExists(absFile))) {
      errors.push(`${relFile}: expected truth-source document is missing`);
      continue;
    }

    const content = await readFile(absFile, 'utf8');
    filesChecked += 1;

    await checkMarkdownLinks(relFile, absFile, content);

    if (STRICT_BACKTICK_PATH_DOCS.has(relFile)) {
      await checkBacktickedPaths(relFile, absFile, content);
    }

    if (!isArchivedOrReleaseDoc(relFile)) {
      checkDriftMarkers(relFile, content);
    }
  }

  await verifyArchiveIndexCompleteness();

  if (errors.length > 0) {
    console.error('Truth-source documentation verification failed:');
    for (const err of errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `Truth-source verification passed (${filesChecked} docs, ${linksChecked} relative links, ${inlinePathsChecked} inline repo paths checked)`,
  );
}

async function verifyNoSecondaryInstructionFile() {
  if (await pathExists(resolve(REPO_ROOT, 'CLAUDE.md'))) {
    errors.push(
      'CLAUDE.md: root CLAUDE.md is forbidden; AGENTS.md is the sole project instruction truth source',
    );
  }
}

async function collectActiveDocs() {
  const docsDir = resolve(REPO_ROOT, 'docs');
  if (!(await pathExists(docsDir))) return [];

  const results = [];
  for await (const absPath of walkMarkdown(docsDir)) {
    const relPath = toPosix(relative(REPO_ROOT, absPath));
    if (relPath === 'docs/archives/README.md') continue;
    if (isArchivedOrReleaseDoc(relPath)) continue;
    results.push(relPath);
  }
  return results;
}

function isArchivedOrReleaseDoc(relPath) {
  return relPath.startsWith('docs/archives/') || relPath.startsWith('docs/releases/');
}

async function* walkMarkdown(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === ARCHIVES_ROOT || full === RELEASES_ROOT) continue;
      yield* walkMarkdown(full);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      yield full;
    }
  }
}

async function checkMarkdownLinks(relFile, absFile, content) {
  const lines = content.split(/\r?\n/);
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const regex = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    for (const match of line.matchAll(regex)) {
      const rawTarget = match[1].trim();
      if (isIgnoredLinkTarget(rawTarget)) continue;

      const cleanTarget = stripUrlSuffixes(rawTarget);
      if (!cleanTarget) continue;

      linksChecked += 1;
      const resolvedTarget = resolve(dirname(absFile), cleanTarget);
      if (!(await pathExists(resolvedTarget))) {
        errors.push(`${relFile}:${i + 1}: broken relative link "${rawTarget}"`);
      }
    }
  }
}

async function checkBacktickedPaths(relFile, absFile, content) {
  const lines = content.split(/\r?\n/);
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const regex = /`([^`\n]+)`/g;
    for (const match of line.matchAll(regex)) {
      const token = match[1].trim();
      if (!looksLikeRepoPath(token)) continue;

      const clean = stripUrlSuffixes(token).replace(/:L?\d+(?:-L?\d+)?$/, '');
      if (!clean || /[*<>{}$]/.test(clean)) continue;
      if (
        clean === 'docs/analysis/' ||
        clean === 'docs/plan/' ||
        clean === 'docs/progress/MASTER.md'
      ) {
        // Allowed as forward-looking spec-driven template path names in AGENTS.md Spec-Driven Tracking.
        if (relFile === 'AGENTS.md' && line.includes('future spec-driven run')) continue;
      }

      inlinePathsChecked += 1;
      const candidate =
        clean.startsWith('./') || clean.startsWith('../')
          ? resolve(dirname(absFile), clean)
          : resolve(REPO_ROOT, clean);

      if (!(await pathExists(candidate))) {
        errors.push(`${relFile}:${i + 1}: missing repository path \`${token}\``);
      }
    }
  }
}

function checkDriftMarkers(relFile, content) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const marker of FORBIDDEN_DRIFT_MARKERS) {
      if (line.includes(marker)) {
        errors.push(`${relFile}:${i + 1}: forbidden unarchived upstream drift marker "${marker}"`);
      }
    }
  }
}

async function verifyArchiveIndexCompleteness() {
  const readmePath = resolve(ARCHIVES_ROOT, 'README.md');
  if (!(await pathExists(readmePath))) return;

  const readmeContent = await readFile(readmePath, 'utf8');
  const entries = await readdir(ARCHIVES_ROOT, { withFileTypes: true });
  const archiveDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const dirName of archiveDirs) {
    const expectedLinkPrefix = `${dirName}/`;
    if (!readmeContent.includes(expectedLinkPrefix)) {
      errors.push(
        `docs/archives/README.md: existing archive directory "${dirName}/" is not indexed`,
      );
    }
  }
}

function isIgnoredLinkTarget(target) {
  return (
    target.startsWith('#') ||
    target.startsWith('http://') ||
    target.startsWith('https://') ||
    target.startsWith('mailto:') ||
    target.startsWith('tel:') ||
    target.startsWith('data:')
  );
}

function stripUrlSuffixes(target) {
  return target.split('#')[0].split('?')[0];
}

function looksLikeRepoPath(token) {
  if (!token || /\s/.test(token)) return false;
  if (token.startsWith('http://') || token.startsWith('https://')) return false;
  if (token.startsWith('dist/')) return false;
  if (/[*<>{}$]/.test(token)) return false;

  const normalized = normalize(token).replaceAll('\\', '/');
  if (REPO_ROOT_EXACT_FILES.has(normalized)) return true;
  if (token.startsWith('./') || token.startsWith('../')) return true;
  return REPO_ROOT_PATH_PREFIXES.some((prefix) => token.startsWith(prefix));
}

function toPosix(p) {
  return p.replaceAll('\\', '/');
}

async function pathExists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

await main();
