#!/usr/bin/env node
// Extension bundle budget guardrail for background, content scripts, and sandbox entrypoints.
//
// Enforces raw and gzip byte caps across Chrome, Edge, and Firefox MV3 builds
// and exits non-zero if any required entrypoint is missing or exceeds its cap.

import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, posix, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const policy = JSON.parse(
  readFileSync(resolve(rootDir, 'scripts/bundled-skill-package-policy.json'), 'utf8'),
);

const RED_LINE_RAW = policy.budget.backgroundRawBytesMax;
const RED_LINE_GZIP = policy.budget.backgroundGzipBytesMax;

const CONTENT_SCRIPT_BUDGETS = Object.freeze({
  'content-scripts/content.js': { raw: 220_000, gzip: 68_000 },
  'content-scripts/floating-chat.js': { raw: 25_000, gzip: 9_000 },
});
const DEFAULT_CONTENT_SCRIPT_BUDGET = Object.freeze({ raw: 220_000, gzip: 68_000 });

const SANDBOX_BUDGETS = Object.freeze({
  'sandbox-offscreen': {
    html: 'sandbox-offscreen.html',
    raw: 25_000,
    gzip: 10_000,
  },
  'sandbox-runner': {
    html: 'sandbox-runner.html',
    raw: 35_000,
    gzip: 14_000,
  },
});

const browserArgIndex = process.argv.indexOf('--browser');
const requestedBrowsers =
  browserArgIndex >= 0 ? [process.argv[browserArgIndex + 1]] : ['chrome', 'edge', 'firefox'];

if (requestedBrowsers.some((browser) => !browser)) {
  throw new Error('Usage: pi-bundle-budget.mjs [--browser chrome|edge|firefox]');
}

const failures = [];
const reports = [];

for (const browser of requestedBrowsers) {
  reports.push(verifyBrowserBuild(browser));
}

console.log(
  JSON.stringify(
    {
      redLine: { raw: RED_LINE_RAW, gzip: RED_LINE_GZIP },
      contentScriptBudgets: CONTENT_SCRIPT_BUDGETS,
      sandboxBudgets: Object.fromEntries(
        Object.entries(SANDBOX_BUDGETS).map(([name, spec]) => [
          name,
          { raw: spec.raw, gzip: spec.gzip },
        ]),
      ),
      browsers: reports,
    },
    null,
    2,
  ),
);

if (failures.length > 0) {
  console.error('Bundle budget check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Bundle budget check passed');

function verifyBrowserBuild(browser) {
  const buildDir = resolve(rootDir, 'dist', `${browser}-mv3`);
  const report = {
    browser,
    bundles: {},
  };

  if (!existsSync(buildDir)) {
    failures.push(
      `${browser}-mv3 build output is missing at ${buildDir}; run the browser build first`,
    );
    return report;
  }

  // 1. background.js (red-line cap from bundled-skill-package-policy.json)
  const backgroundPath = join(buildDir, 'background.js');
  if (!existsSync(backgroundPath)) {
    failures.push(`${browser}-mv3 build is missing background.js`);
  } else {
    const metric = measureFiles(buildDir, ['background.js']);
    report.bundles['background.js'] = metric;
    assertBudget(browser, 'background.js', metric, { raw: RED_LINE_RAW, gzip: RED_LINE_GZIP });
  }

  // 2. content-scripts/*.js
  const contentDir = join(buildDir, 'content-scripts');
  const contentScripts = existsSync(contentDir)
    ? readdirSync(contentDir)
        .filter((file) => file.endsWith('.js'))
        .sort()
        .map((file) => `content-scripts/${file}`)
    : [];
  if (contentScripts.length === 0) {
    failures.push(`${browser}-mv3 build has no content-scripts/*.js bundles to measure`);
  }
  for (const bundle of contentScripts) {
    const metric = measureFiles(buildDir, [bundle]);
    const budget = CONTENT_SCRIPT_BUDGETS[bundle] ?? DEFAULT_CONTENT_SCRIPT_BUDGET;
    report.bundles[bundle] = metric;
    assertBudget(browser, bundle, metric, budget);
  }

  // 3. sandbox-offscreen and sandbox-runner static module graphs
  for (const [name, spec] of Object.entries(SANDBOX_BUDGETS)) {
    const htmlPath = join(buildDir, spec.html);
    if (!existsSync(htmlPath)) {
      failures.push(`${browser}-mv3 build is missing ${spec.html}`);
      continue;
    }
    try {
      const entryFiles = readHtmlEntryFiles(buildDir, spec.html);
      const graph = collectStaticModuleGraph(buildDir, entryFiles);
      const metric = measureFiles(buildDir, graph);
      report.bundles[name] = metric;
      assertBudget(browser, name, metric, { raw: spec.raw, gzip: spec.gzip });
    } catch (error) {
      failures.push(
        `${browser} ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return report;
}

function readHtmlEntryFiles(buildDir, htmlFile) {
  const html = readFileSync(join(buildDir, htmlFile), 'utf8');
  const files = new Set();
  for (const match of html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+\.js)"/g)) {
    files.add(match[1].replace(/^\//, ''));
  }
  if (files.size === 0) {
    throw new Error(`${htmlFile} does not reference a JavaScript entry.`);
  }
  return [...files];
}

function collectStaticModuleGraph(buildDir, entryFiles) {
  const pending = [...entryFiles];
  const files = new Set();
  while (pending.length > 0) {
    const file = pending.pop();
    if (!file || files.has(file)) continue;
    const absolutePath = join(buildDir, file);
    if (!existsSync(absolutePath)) {
      throw new Error(`Missing module ${file}.`);
    }
    files.add(file);
    const source = readFileSync(absolutePath, 'utf8');
    for (const match of source.matchAll(/\bimport(?:[^"'()]*?from)?["']([^"']+)["']/g)) {
      if (!match[1].startsWith('.')) continue;
      const imported = posix.normalize(posix.join(posix.dirname(file), match[1]));
      pending.push(imported);
    }
  }
  return [...files];
}

function measureFiles(buildDir, files) {
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const content = readFileSync(join(buildDir, file));
    raw += content.byteLength;
    gzip += gzipSync(content, { level: 9 }).byteLength;
  }
  return { raw, gzip, files: [...files].map((file) => basename(file)).sort() };
}

function assertBudget(browser, label, actual, budget) {
  if (actual.raw > budget.raw || actual.gzip > budget.gzip) {
    failures.push(
      `${browser} ${label} exceeds budget: raw ${actual.raw}/${budget.raw}, ` +
        `gzip ${actual.gzip}/${budget.gzip}`,
    );
  }
}
