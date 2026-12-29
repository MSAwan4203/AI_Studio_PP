import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const CHROMIUM_BROWSERS = new Set(['chrome', 'edge']);

const PYODIDE_ASSET_FILES = [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json',
] as const;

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

function copyPyodideAssets(outDir: string): void {
  const sourceDir = resolve('node_modules/pyodide');
  const targetDir = join(outDir, 'pyodide');
  mkdirSync(targetDir, { recursive: true });
  for (const file of PYODIDE_ASSET_FILES) {
    copyFileSync(join(sourceDir, file), join(targetDir, file));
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

function copyLicenseAndNotices(outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  copyFileSync(resolve('LICENSE'), join(outDir, 'LICENSE'));
  copyFileSync(resolve('NOTICE'), join(outDir, 'NOTICE'));
  execFileSync(
    process.execPath,
    [
      resolve('scripts/generate-third-party-notices.mjs'),
      '--out',
      join(outDir, 'THIRD_PARTY_NOTICES.txt'),
    ],
    { stdio: 'inherit' },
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
      copyLicenseAndNotices(wxt.config.outDir);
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
