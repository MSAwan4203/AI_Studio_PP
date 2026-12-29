import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const CHROMIUM_BROWSERS = new Set(['chrome', 'edge']);

interface PyodidePackagePolicy {
  assets?: Array<{ file?: unknown }>;
}

function readPyodideAssetAllowlist(policyPath: string): string[] {
  let raw: string;
  try {
    raw = readFileSync(policyPath, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read Pyodide package policy at ${policyPath}: ${detail}`);
  }

  let policy: PyodidePackagePolicy;
  try {
    policy = JSON.parse(raw) as PyodidePackagePolicy;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in Pyodide package policy at ${policyPath}: ${detail}`);
  }

  if (!policy || !Array.isArray(policy.assets) || policy.assets.length === 0) {
    throw new Error(
      `Pyodide package policy at ${policyPath} must define a non-empty assets array.`,
    );
  }

  const files: string[] = [];
  const seen = new Set<string>();
  for (const entry of policy.assets) {
    const file = entry?.file;
    if (
      typeof file !== 'string' ||
      file.length === 0 ||
      file.includes('/') ||
      file.includes('\\') ||
      file === '.' ||
      file === '..'
    ) {
      throw new Error(
        `Invalid flat Pyodide asset filename in ${policyPath}: ${JSON.stringify(file)}`,
      );
    }
    if (seen.has(file)) {
      throw new Error(`Duplicate Pyodide asset filename "${file}" in ${policyPath}.`);
    }
    seen.add(file);
    files.push(file);
  }

  return files;
}

function collectRelativeFiles(dir: string, baseDir = dir): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRelativeFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      files.push(fullPath.slice(baseDir.length + 1).replace(/\\/g, '/'));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

export function copyPyodideAssets(
  outDir: string,
  options: { sourceDir?: string; policyPath?: string } = {},
): void {
  const sourceDir = options.sourceDir ?? resolve('node_modules/pyodide');
  const policyPath = options.policyPath ?? resolve('scripts/pyodide-package-policy.json');
  const assetFiles = readPyodideAssetAllowlist(policyPath);

  for (const file of assetFiles) {
    const sourcePath = join(sourceDir, file);
    try {
      const stats = statSync(sourcePath);
      if (!stats.isFile()) {
        throw new Error('path is not a regular file');
      }
      accessSync(sourcePath, constants.R_OK);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Missing or unreadable required Pyodide runtime asset "${file}" at ${sourcePath}: ${detail}`,
      );
    }
  }

  const targetDir = join(outDir, 'pyodide');
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const file of assetFiles) {
    const destPath = join(targetDir, file);
    copyFileSync(join(sourceDir, file), destPath);
    chmodSync(destPath, 0o644);
  }
}

function copyBundledSkillAssets(outDir: string): void {
  const groups: Record<string, string[]> = {
    officecli: collectRelativeFiles(resolve('core/skill/officecli-official')).filter(
      (filePath) => /^skills\/[^/]+\/SKILL\.md$/.test(filePath) || filePath === 'styles/INDEX.md',
    ),
    'spec-driven-develop': collectRelativeFiles(
      resolve('core/skill/spec-driven-develop-official'),
    ).filter((filePath) => /\.(?:md|py|sh|js)$/.test(filePath)),
  };
  const sourceRoots: Record<string, string> = {
    officecli: resolve('core/skill/officecli-official'),
    'spec-driven-develop': resolve('core/skill/spec-driven-develop-official'),
  };
  const targetRoot = join(outDir, 'bundled-skills');
  mkdirSync(targetRoot, { recursive: true });
  for (const [group, paths] of Object.entries(groups)) {
    for (const relPath of paths) {
      const dest = join(targetRoot, group, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(sourceRoots[group], relPath), dest);
    }
  }
  writeFileSync(
    join(targetRoot, 'catalog.json'),
    `${JSON.stringify({ schemaVersion: 1, groups }, null, 2)}\n`,
    'utf8',
  );
}

const CHROMIUM_PERMISSIONS = [
  'storage',
  'alarms',
  'nativeMessaging',
  'contextMenus',
  'offscreen',
  'debugger',
  'tabs',
  'identity',
  'sidePanel',
];

const FIREFOX_PERMISSIONS = ['storage', 'alarms', 'nativeMessaging', 'contextMenus', 'identity'];

const HOST_PERMISSIONS = [
  '*://aistudio.google.com/*',
  'http://127.0.0.1/*',
  'http://localhost/*',
  '*://cn.bing.com/*',
  '*://www.bing.com/*',
  'https://accounts.google.com/*',
  'https://oauth2.googleapis.com/*',
  'https://www.googleapis.com/*',
  'https://login.microsoftonline.com/*',
  'https://graph.microsoft.com/*',
];

const EXTENSION_CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";
const SANDBOX_CSP = [
  'sandbox allow-scripts',
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  'worker-src blob:',
  "child-src 'self' blob: data:",
  "frame-src 'self' blob: data:",
  "connect-src 'self' blob:",
  "img-src 'self' blob: data:",
  "style-src 'self' 'unsafe-inline'",
  "media-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "object-src 'none'",
].join('; ');

export function createManifest({ browser }: { browser?: string } = {}) {
  const isChromium = CHROMIUM_BROWSERS.has(browser ?? 'chrome');
  const isFirefox = !isChromium;
  return {
    default_locale: 'en',
    name: '__MSG_extension_name__',
    description: '__MSG_extension_description__',
    permissions: isFirefox ? FIREFOX_PERMISSIONS : CHROMIUM_PERMISSIONS,
    host_permissions: HOST_PERMISSIONS,
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    action: {
      default_title: '__MSG_extension_action_title__',
    },
    ...(isFirefox
      ? {
          sidebar_action: {
            default_panel: 'sidepanel.html',
            default_title: '__MSG_extension_action_title__',
          },
          browser_specific_settings: {
            gecko: {
              id: 'aistudio-pp@local.extension',
              data_collection_permissions: {
                required: ['websiteContent', 'personalCommunications'],
              },
            },
          },
        }
      : {
          side_panel: {
            default_path: 'sidepanel.html',
          },
        }),
    web_accessible_resources: [
      {
        resources: ['sidepanel.html', 'icon/128.png'],
        matches: ['<all_urls>'],
      },
    ],
    sandbox: {
      pages: ['sandbox-runner.html'],
    },
    content_security_policy: {
      extension_pages: EXTENSION_CSP,
      sandbox: SANDBOX_CSP,
    },
  };
}

export default defineConfig({
  targetBrowsers: ['chrome', 'edge', 'firefox'],
  modules: ['@wxt-dev/module-react'],
  outDir: 'dist',
  hooks: {
    'build:done': (wxt) => {
      copyPyodideAssets(wxt.config.outDir);
      copyBundledSkillAssets(wxt.config.outDir);
    },
  },
  vite: () => ({
    plugins: [
      tailwindcss(),
      {
        name: 'aistudio-pp-ascii-js',
        enforce: 'post',
        generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
          for (const item of Object.values(bundle)) {
            if (item.type === 'chunk' && typeof item.code === 'string') {
              item.code = item.code.replace(/[\u0080-\uffff]/g, (ch) => {
                return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
              });
            }
          }
        },
      },
    ],
  }),
  manifest: ({ browser }) => createManifest({ browser }),
});
