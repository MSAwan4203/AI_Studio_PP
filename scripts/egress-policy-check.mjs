#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const SCAN_ROOTS = ['core', 'entrypoints', 'packages', 'scripts', 'wxt.config.ts'];

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.output', '.wxt', '.git', 'tests', 'docs']);

const IGNORED_RELATIVE_FILES = new Set(['scripts/egress-policy-check.mjs']);

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.css',
  '.json',
]);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

const NON_EGRESS_HOSTS = new Set([
  'example.com',
  'www.w3.org', // SVG/XML namespace URIs (e.g., http://www.w3.org/2000/svg)
]);

/**
 * Explicit allowlist of external hosts permitted in repository source files.
 * Every active external host must be disclosed in docs/chrome-web-store/privacy-policy.md.
 */
export const ALLOWED_EXTERNAL_HOSTS = new Set([
  // Google AI Studio web app & official Gemini API
  'aistudio.google.com',
  'generativelanguage.googleapis.com',

  // Google Drive OAuth & AppData API (user-configured)
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',

  // Microsoft OneDrive OAuth & Graph API (user-configured)
  'login.microsoftonline.com',
  'graph.microsoft.com',

  // Built-in Bing web search tool
  'cn.bing.com',
  'www.bing.com',

  // GitHub Skill Importer, OfficeCLI GitHub releases, and project links
  'api.github.com',
  'raw.githubusercontent.com',
  'github.com',

  // Optional OfficeCLI installer mirror (Shell Native Host)
  'd.officecli.ai',

  // User-configured OpenAI-compatible multimodal endpoint default
  'api.openai.com',

  // DeepSeek compatibility contracts & token estimator reference
  'chat.deepseek.com',
  'api.deepseek.com',
  'api-docs.deepseek.com',

  // Optional user-selectable MCP server catalog presets
  'api.githubcopilot.com',
  'docs.mcp.cloudflare.com',
  'mcp.sentry.dev',
]);

const FORBIDDEN_CDN_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.gstatic.com'];

function isLocalOrPlaceholderHost(hostname) {
  const lower = hostname.toLowerCase();
  if (LOCAL_HOSTS.has(lower) || NON_EGRESS_HOSTS.has(lower)) return true;
  if (lower.endsWith('.example.com') || lower.endsWith('.localhost')) return true;
  if (lower === '*' || lower.includes('${') || lower.includes('*')) return true;
  return false;
}

function collectSourceFiles(rootDir) {
  const files = [];
  const walk = (targetPath) => {
    if (!existsSync(targetPath)) return;
    const st = statSync(targetPath);
    if (st.isDirectory()) {
      for (const entry of readdirSync(targetPath)) {
        if (IGNORED_DIRS.has(entry)) continue;
        walk(resolve(targetPath, entry));
      }
      return;
    }
    const relPath = relative(rootDir, targetPath).replaceAll('\\', '/');
    if (IGNORED_RELATIVE_FILES.has(relPath)) return;
    const dotIdx = relPath.lastIndexOf('.');
    const ext = dotIdx >= 0 ? relPath.slice(dotIdx).toLowerCase() : '';
    if (!SOURCE_EXTENSIONS.has(ext)) return;
    files.push({ absPath: targetPath, relPath });
  };

  for (const entry of SCAN_ROOTS) {
    walk(resolve(rootDir, entry));
  }
  return files;
}

function isTrackedByGit(rootDir, relPath) {
  try {
    const out = execFileSync('git', ['ls-files', '--', relPath], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out.length > 0;
  } catch {
    return null;
  }
}

function isIgnoredByGit(rootDir, relPath) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', relPath], {
      cwd: rootDir,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function extractUrls(content) {
  const results = [];
  const urlPattern = /https?:\/\/[^\s"'`)<>\\\u3000-\u303F\uFF00-\uFFEF]+/g;
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const match of line.matchAll(urlPattern)) {
      const cleaned = match[0].replace(/[.,;:!?)\]]+$/, '');
      if (cleaned.includes('${') || /^https?:\/\/?$/i.test(cleaned)) continue;
      try {
        const parsed = new URL(cleaned);
        if (!parsed.hostname) continue;
        results.push({
          line: i + 1,
          url: cleaned,
          hostname: parsed.hostname.toLowerCase(),
        });
      } catch {
        // Skip malformed template fragments such as https://*/*
      }
    }
  }
  return results;
}

export function runEgressPolicyCheck(rootDir) {
  const failures = [];

  // 1. Ensure firebase-applet-config.json is never committed or unignored
  const trackedFirebase = isTrackedByGit(rootDir, 'firebase-applet-config.json');
  if (trackedFirebase === true) {
    failures.push(
      'firebase-applet-config.json is tracked in git; remove it from source control and keep it local-only.',
    );
  } else if (
    trackedFirebase === null &&
    existsSync(resolve(rootDir, 'firebase-applet-config.json'))
  ) {
    failures.push(
      'firebase-applet-config.json exists in a non-git directory; remove committed credentials.',
    );
  }

  const gitignorePath = resolve(rootDir, '.gitignore');
  if (existsSync(gitignorePath)) {
    const gitignore = readFileSync(gitignorePath, 'utf8');
    if (!/^\s*firebase-applet-config\.json\s*$/m.test(gitignore)) {
      failures.push('.gitignore must ignore firebase-applet-config.json.');
    }
  } else {
    failures.push('.gitignore is missing.');
  }

  if (existsSync(resolve(rootDir, 'firebase-applet-config.json')) && trackedFirebase === false) {
    if (!isIgnoredByGit(rootDir, 'firebase-applet-config.json')) {
      failures.push('firebase-applet-config.json exists on disk and is not ignored by git.');
    }
  }

  const exampleConfigPath = resolve(rootDir, 'firebase-applet-config.example.json');
  if (!existsSync(exampleConfigPath)) {
    failures.push('firebase-applet-config.example.json template is missing.');
  } else {
    try {
      const exampleJson = JSON.parse(readFileSync(exampleConfigPath, 'utf8'));
      for (const [key, value] of Object.entries(exampleJson)) {
        if (typeof value === 'string' && value.trim().length > 0) {
          failures.push(
            `firebase-applet-config.example.json must not contain non-empty credential values (found non-empty "${key}").`,
          );
        }
      }
    } catch (error) {
      failures.push(`firebase-applet-config.example.json is not valid JSON: ${error.message}`);
    }
  }

  // 2. Scan source files for unallowlisted external hosts and forbidden CDN hosts
  const files = collectSourceFiles(rootDir);
  for (const file of files) {
    const content = readFileSync(file.absPath, 'utf8');
    const urls = extractUrls(content);
    for (const entry of urls) {
      if (isLocalOrPlaceholderHost(entry.hostname)) continue;
      if (FORBIDDEN_CDN_HOSTS.includes(entry.hostname)) {
        failures.push(
          `${file.relPath}:${entry.line}: forbidden CDN host "${entry.hostname}" (${entry.url})`,
        );
        continue;
      }
      if (!ALLOWED_EXTERNAL_HOSTS.has(entry.hostname)) {
        failures.push(
          `${file.relPath}:${entry.line}: undisclosed external host "${entry.hostname}" (${entry.url}). ` +
            'Update docs/chrome-web-store/privacy-policy.md and scripts/egress-policy-check.mjs if intentional.',
        );
      }
    }
  }

  // 3. Verify privacy policy discloses required active tool hosts (English & Chinese)
  const privacyPolicyPath = resolve(rootDir, 'docs/chrome-web-store/privacy-policy.md');
  if (existsSync(privacyPolicyPath)) {
    const policy = readFileSync(privacyPolicyPath, 'utf8');
    const requiredDisclosures = [
      'web_fetch',
      'api.github.com',
      'raw.githubusercontent.com',
      'd.officecli.ai',
      'github.com/iOfficeAI/OfficeCLI/releases/latest/download',
    ];
    for (const fragment of requiredDisclosures) {
      if (!policy.includes(fragment)) {
        failures.push(`docs/chrome-web-store/privacy-policy.md must disclose "${fragment}".`);
      }
    }
  }

  return { ok: failures.length === 0, failures, scannedFileCount: files.length };
}

function parseRootArg(argv) {
  const idx = argv.indexOf('--root');
  if (idx >= 0 && argv[idx + 1]) {
    return resolve(argv[idx + 1]);
  }
  return resolve(import.meta.dirname, '..');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  const rootDir = parseRootArg(process.argv.slice(2));
  const result = runEgressPolicyCheck(rootDir);
  if (!result.ok) {
    console.error('Egress policy check failed:');
    for (const failure of result.failures) {
      console.error(`- ${failure}`);
    }
    process.exit(1);
  }
  console.log(`Egress policy check passed (${result.scannedFileCount} source files scanned)`);
}
