import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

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

const FIREFOX_PERMISSIONS = [
  'storage',
  'alarms',
  'nativeMessaging',
  'contextMenus',
  'identity',
];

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
  const isFirefox = browser === 'firefox';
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
  modules: ['@wxt-dev/module-react'],
  outDir: 'dist',
  vite: () => ({
    plugins: [
      tailwindcss(),
      {
        name: 'aistudio-pp-ascii-js',
        enforce: 'post',
        generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
          for (const item of Object.values(bundle)) {
            if (item.type === 'chunk' && typeof item.code === 'string') {
              item.code = item.code.replace(/[^\x00-\x7f]/g, (ch) => {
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
