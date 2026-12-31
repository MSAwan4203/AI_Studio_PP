#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const failures = [];
const hanText = /\p{Script=Han}/u;
const scannableExtensions = new Set(['.js', '.jsx', '.json', '.mjs', '.ts', '.tsx']);
const scanTargets = [
  'core',
  'entrypoints',
  'scripts',
  'public/_locales/en',
  'package.json',
  'wxt.config.ts',
];

const pathAllowlist = new Map([
  [
    'core/i18n/resources/en',
    'English locale resources (per-section modules; background bundle imports only its section subset)',
  ],
  [
    'core/mcp/client.ts',
    'MCP low-level tool-result diagnostics remain in the protocol layer; localized MCP UI state is covered separately',
  ],
  [
    'core/mcp/discovery.ts',
    'MCP low-level execution diagnostics remain in the protocol layer; localized MCP UI state is covered separately',
  ],
  [
    'core/skill/github-importer.ts',
    'GitHub Skill import combines source-authored prompt content and diagnostics; surrounding import UI is locale-backed',
  ],
  [
    'core/skill/officecli-official',
    'bundled official OfficeCLI Skill content is source-authored and not locale-projected',
  ],
  [
    'core/skill/spec-driven-develop-official',
    'bundled Spec-Driven Develop Skill content is source-authored and not locale-projected',
  ],
  [
    'core/scenario/store.ts',
    'built-in scenario templates are persisted user-editable prompt data and are guarded from locale mutation',
  ],
  [
    'core/shell/contracts.ts',
    'Shell MCP tool metadata mirrors the native-host contract; sidepanel Shell UI is locale-backed',
  ],
  [
    'core/sync/schema.ts',
    'WebDAV sync schema errors protect persisted user data and are not translated during sync validation',
  ],
  [
    'core/sync/webdav-client.ts',
    'WebDAV transport errors are low-level connection diagnostics; sidepanel sync actions have locale-backed status copy',
  ],
  [
    'scripts/i18n-coverage-audit.mjs',
    'audit allowlist contains Chinese fragments that it is designed to detect elsewhere',
  ],
  ['scripts/mcp-live-mock.mjs', 'mock explicitly validates zh-CN continuation prompt behavior'],
  [
    'scripts/render-product-assets.mjs',
    'offline README and Chrome Web Store image generator intentionally contains fixed zh-CN marketing fixture copy; runtime UI remains locale-backed',
  ],
  [
    'scripts/shell-smoke.mjs',
    'unicode stdout fixture intentionally verifies non-ASCII shell output',
  ],
  [
    'scripts/web-search-smoke.mjs',
    'legacy smoke fixture intentionally simulates zh-CN web-search prompts and output',
  ],
]);

const lineAllowlist = [
  {
    path: 'core/project/title.ts',
    includes: '探索未至之境',
    reason: 'default DeepSeek conversation title suffix detection',
  },
  {
    path: 'core/interceptor/tool-parser.ts',
    includes: '格式错误',
    reason: 'unused legacy DSML summary renderer retained for compatibility',
  },
  {
    path: 'core/interceptor/tool-parser.ts',
    includes: '已调用工具',
    reason: 'unused legacy DSML summary renderer retained for compatibility',
  },
  {
    path: 'scripts/automation-contract-smoke.mjs',
    includes: "['Agent', '任务']",
    reason: 'negative assertion checks README public-doc leakage fragments',
  },
  {
    path: 'scripts/automation-contract-smoke.mjs',
    includes: "['Agent', '任务']",
    reason: 'negative assertion checks README public-doc leakage fragments',
  },
  {
    path: 'core/skill/local-skill-scorer.ts',
    includes: '适用场景',
    reason:
      'scenario-matching regex keywords for applicable scenarios (source-authored matching data, not UI text)',
  },
  {
    path: 'core/skill/local-skill-scorer.ts',
    includes: '不适用场景',
    reason:
      'scenario-matching regex keywords for not-applicable scenarios (source-authored matching data, not UI text)',
  },
  {
    path: 'core/skill/local-importer.ts',
    includes: '适用场景',
    reason:
      'scenario-matching keywords/labels for applicable scenarios injected into the local-skill index card (source-authored matching data, not UI chrome text)',
  },
  {
    path: 'core/skill/local-importer.ts',
    includes: '不适用场景',
    reason:
      'scenario-matching keywords/labels for not-applicable scenarios injected into the local-skill index card (source-authored matching data, not UI chrome text)',
  },
  {
    path: 'core/skill/local-skill-scorer.ts',
    includes: "'财务', '新闻', '报告'",
    reason:
      'generic two-character Chinese stop-words used for weak-query down-weighting (source-authored linguistic scoring data, not UI text)',
  },
];

assertDeterministicKeyChecks();
assertAllowlistTargetsExist();

const files = scanTargets.flatMap((target) => collectFiles(resolve(root, target)));
const offenders = [];
const allowed = [];

for (const absolutePath of files) {
  const relativePath = toProjectPath(absolutePath);
  const text = readFileSync(absolutePath, 'utf8');
  if (!hanText.test(text)) continue;

  const pathReason = getPathAllowlistReason(relativePath);
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!hanText.test(line)) continue;
    if (pathReason) {
      allowed.push({ path: relativePath, line: index + 1, reason: pathReason });
      continue;
    }

    const lineReason = getLineAllowlistReason(relativePath, line);
    if (lineReason) {
      allowed.push({ path: relativePath, line: index + 1, reason: lineReason });
      continue;
    }

    offenders.push({
      path: relativePath,
      line: index + 1,
      text: line.trim(),
    });
  }
}

if (offenders.length > 0) {
  failures.push('Hardcoded Chinese found outside the i18n coverage allowlist:');
  for (const offender of offenders) {
    failures.push(`  ${offender.path}:${offender.line}: ${offender.text}`);
  }
}

if (failures.length > 0) {
  console.error('I18n coverage audit failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

const allowedPaths = new Set(allowed.map((item) => item.path));
console.log(
  `I18n coverage audit passed (${files.length} files scanned, ${allowedPaths.size} allowlisted paths)`,
);

function assertDeterministicKeyChecks() {
  const enResource = readText('core/i18n/resources/en.ts');
  const i18nTest = readText('tests/i18n.test.ts');
  if (!enResource.includes('satisfies LocaleMessages')) {
    failures.push(
      'core/i18n/resources/en.ts must keep the compile-time LocaleMessages parity guard',
    );
  }
  if (!i18nTest.includes('resolves unsupported browser languages to English')) {
    failures.push('tests/i18n.test.ts must keep English-only locale resolution coverage');
  }
}

function assertAllowlistTargetsExist() {
  for (const allowedPath of pathAllowlist.keys()) {
    if (!existsSync(resolve(root, allowedPath))) {
      failures.push(`allowlisted path does not exist: ${allowedPath}`);
    }
  }
  for (const rule of lineAllowlist) {
    const file = readText(rule.path);
    if (!file.includes(rule.includes)) {
      failures.push(`allowlisted line fragment is stale: ${rule.path} :: ${rule.includes}`);
    }
  }
}

function collectFiles(target) {
  const stats = statSync(target);
  if (stats.isFile()) {
    return scannableExtensions.has(extname(target)) ? [target] : [];
  }

  const files = [];
  for (const entry of readdirSync(target)) {
    if (entry === 'node_modules' || entry === '.output' || entry === 'dist') continue;
    const child = join(target, entry);
    const childStats = statSync(child);
    if (childStats.isDirectory()) {
      files.push(...collectFiles(child));
    } else if (scannableExtensions.has(extname(child))) {
      files.push(child);
    }
  }
  return files;
}

function getPathAllowlistReason(relativePath) {
  for (const [allowedPath, reason] of pathAllowlist.entries()) {
    if (relativePath === allowedPath || relativePath.startsWith(`${allowedPath}/`)) return reason;
  }
  return null;
}

function getLineAllowlistReason(relativePath, line) {
  return (
    lineAllowlist.find((rule) => rule.path === relativePath && line.includes(rule.includes))
      ?.reason ?? null
  );
}

function readText(relativePath) {
  return readFileSync(resolve(root, relativePath), 'utf8');
}

function toProjectPath(absolutePath) {
  // Normalize Windows backslashes so paths match the forward-slash allowlist keys.
  return relative(root, absolutePath).split(/[\\/]/).join('/');
}
