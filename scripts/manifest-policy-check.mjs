#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const failures = [];
const packageJson = readJson('package.json');

const targets = [
  {
    browser: 'chrome',
    manifestPath: 'dist/chrome-mv3/manifest.json',
    permissions: [
      'storage',
      'alarms',
      'nativeMessaging',
      'contextMenus',
      'offscreen',
      'debugger',
      'tabs',
      'identity',
      'sidePanel',
    ],
  },
  {
    browser: 'edge',
    manifestPath: 'dist/edge-mv3/manifest.json',
    permissions: [
      'storage',
      'alarms',
      'nativeMessaging',
      'contextMenus',
      'offscreen',
      'debugger',
      'tabs',
      'identity',
      'sidePanel',
    ],
  },
  {
    browser: 'firefox',
    manifestPath: 'dist/firefox-mv3/manifest.json',
    permissions: ['storage', 'alarms', 'nativeMessaging', 'contextMenus', 'identity'],
  },
];

const expectedHostPermissions = [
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
const expectedOptionalHostPermissions = ['http://*/*', 'https://*/*'];
const expectedLocalizedManifest = {
  default_locale: 'en',
  name: '__MSG_extension_name__',
  description: '__MSG_extension_description__',
  actionTitle: '__MSG_extension_action_title__',
};
const expectedExtensionCsp = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";
const expectedSandboxCsp = [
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
const expectedFirefoxId = 'aistudio-pp@local.extension';
const expectedFirefoxDataCategories = ['websiteContent', 'personalCommunications'];

for (const target of targets) {
  const manifest = readJson(
    target.manifestPath,
    `Run npm run build:all before npm run verify:manifest-policy.`,
  );
  if (!manifest) continue;

  assertEqual(manifest.manifest_version, 3, `${target.browser}: manifest_version`);
  assertEqual(
    manifest.version,
    packageJson.version,
    `${target.browser}: manifest version must match package.json`,
  );
  assertEqual(
    manifest.default_locale,
    expectedLocalizedManifest.default_locale,
    `${target.browser}: default_locale`,
  );
  assertEqual(manifest.name, expectedLocalizedManifest.name, `${target.browser}: localized name`);
  assertEqual(
    manifest.description,
    expectedLocalizedManifest.description,
    `${target.browser}: localized description`,
  );
  assertSetEqual(manifest.permissions, target.permissions, `${target.browser}: permissions`);
  assertSetEqual(
    manifest.host_permissions,
    expectedHostPermissions,
    `${target.browser}: host_permissions`,
  );
  assertSetEqual(
    manifest.optional_host_permissions,
    expectedOptionalHostPermissions,
    `${target.browser}: optional_host_permissions`,
  );

  if (target.permissions.includes('sidePanel')) {
    assertEqual(
      manifest.side_panel?.default_path,
      'sidepanel.html',
      `${target.browser}: side_panel.default_path`,
    );
    assertEqual(
      manifest.action?.default_title,
      expectedLocalizedManifest.actionTitle,
      `${target.browser}: action.default_title`,
    );
    assert(
      !manifest.browser_specific_settings,
      `${target.browser}: browser_specific_settings must be omitted`,
    );
  } else {
    assert(!manifest.side_panel, `${target.browser}: side_panel must be omitted`);
    // Firefox: the toolbar action is the explicit sidebar entry point
    // (background action-click opens the sidebar; no extra permission).
    assertEqual(
      manifest.action?.default_title,
      expectedLocalizedManifest.actionTitle,
      `${target.browser}: action.default_title`,
    );
    assertEqual(
      manifest.browser_specific_settings?.gecko?.id,
      expectedFirefoxId,
      `${target.browser}: stable Firefox extension id`,
    );
    assertSetEqual(
      manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required,
      expectedFirefoxDataCategories,
      `${target.browser}: Firefox data collection categories`,
    );
  }

  const webResources = manifest.web_accessible_resources ?? [];
  assertEqual(webResources.length, 1, `${target.browser}: web-accessible resource group count`);
  const globalResources = webResources.find(
    (entry) => Array.isArray(entry.resources) && entry.resources.includes('sidepanel.html'),
  );
  assertSetEqual(
    globalResources?.resources,
    ['sidepanel.html', 'icon/128.png'],
    `${target.browser}: global floating-chat resources`,
  );
  assertSetEqual(
    globalResources?.matches,
    ['<all_urls>'],
    `${target.browser}: global floating-chat resource matches`,
  );
  assertSetEqual(
    manifest.sandbox?.pages,
    ['sandbox-runner.html'],
    `${target.browser}: sandbox pages`,
  );
  assertEqual(
    manifest.content_security_policy?.extension_pages,
    expectedExtensionCsp,
    `${target.browser}: extension CSP`,
  );
  assertEqual(
    manifest.content_security_policy?.sandbox,
    expectedSandboxCsp,
    `${target.browser}: sandbox CSP`,
  );
  assertFileExists(
    target.manifestPath.replace('manifest.json', 'pyodide/pyodide.mjs'),
    `${target.browser}: Pyodide module asset must be bundled`,
  );
  assertFileExists(
    target.manifestPath.replace('manifest.json', 'pyodide/pyodide.asm.wasm'),
    `${target.browser}: Pyodide wasm asset must be bundled`,
  );
  assertFileExists(
    target.manifestPath.replace('manifest.json', 'pyodide/python_stdlib.zip'),
    `${target.browser}: Pyodide stdlib asset must be bundled`,
  );
}

const background = readText('entrypoints/background.ts');
const nativeTransport = readText('core/mcp/transports/native.ts');
const browserControlConnection = readText('core/browser-control/cdp.ts');
const browserControlService = readText('core/browser-control/service.ts');
const syncIdentityPort = readText('core/sync/identity-port.ts');
const wxtConfig = readText('wxt.config.ts');
const privacyPolicy = readText('docs/chrome-web-store/privacy-policy.md');
const submission = readText('docs/chrome-web-store/submission.md');
const storeDocs = [
  {
    path: 'docs/chrome-web-store/listing.md',
    content: readText('docs/chrome-web-store/listing.md'),
  },
  { path: 'docs/chrome-web-store/privacy-policy.md', content: privacyPolicy },
  { path: 'docs/chrome-web-store/submission.md', content: submission },
  { path: 'docs/chrome-web-store/README.md', content: readText('docs/chrome-web-store/README.md') },
];

assertIncludes(background, 'chrome.alarms.create', 'alarms permission must create a Chrome alarm');
assertIncludes(
  background,
  'chrome.alarms.onAlarm.addListener',
  'alarms permission must listen for alarm wakeups',
);
assertIncludes(
  nativeTransport,
  'chrome.runtime.connectNative',
  'nativeMessaging permission must use connectNative',
);
assertIncludes(
  background,
  'chrome.contextMenus.create',
  'contextMenus permission must create menu items',
);
assertIncludes(
  background,
  'chrome.contextMenus.onClicked.addListener',
  'contextMenus permission must handle clicks',
);
assertIncludes(
  background,
  'chrome.offscreen.createDocument',
  'offscreen permission must create an offscreen document',
);
assertIncludes(background, 'chrome.sidePanel', 'sidePanel permission must use the side panel API');
assertIncludes(
  browserControlConnection,
  'chromeApi.debugger',
  'debugger permission must use the debugger API',
);
assertIncludes(browserControlService, 'chromeApi.tabs', 'tabs permission must use the tabs API');
assertIncludes(
  browserControlService,
  'chromeApi.tabGroups',
  'tabGroups API must be optional browser-control metadata',
);
assertIncludes(
  wxtConfig,
  "'identity'",
  'identity permission must be declared for cloud sync OAuth',
);
assertIncludes(
  syncIdentityPort,
  'identity.launchWebAuthFlow',
  'identity permission must be tied to user-approved cloud sync OAuth',
);
assertIncludes(
  wxtConfig,
  'web_accessible_resources',
  'web accessible resources must be declared in manifest config',
);
assertIncludes(wxtConfig, "default_locale: 'en'", 'manifest config must declare default locale');
assertIncludes(wxtConfig, '__MSG_extension_name__', 'manifest config must use localized name');
assertIncludes(
  wxtConfig,
  '__MSG_extension_description__',
  'manifest config must use localized description',
);
assertIncludes(
  wxtConfig,
  '__MSG_extension_action_title__',
  'manifest config must use localized action title',
);
assertIncludes(
  background,
  'action.onClicked.addListener',
  'Firefox action click must open the sidebar',
);
assertIncludes(
  background,
  'sidebarAction.open',
  'Firefox action click must call sidebarAction.open',
);
assertIncludes(
  wxtConfig,
  'copyPyodideAssets',
  'manifest build must bundle Pyodide assets for browser Python sandbox',
);
assertIncludes(
  wxtConfig,
  'copyBundledSkillAssets',
  'manifest build must bundle on-demand Skill resources',
);
assertIncludes(
  wxtConfig,
  "'build:done'",
  'large extension assets must be copied once after WXT entrypoint builds finish',
);

for (const permission of [
  'storage',
  'alarms',
  'contextMenus',
  'nativeMessaging',
  'offscreen',
  'debugger',
  'tabs',
  'identity',
  'sidePanel',
]) {
  assertIncludes(privacyPolicy, `\`${permission}\``, `privacy policy must document ${permission}`);
  assertIncludes(
    submission,
    `#### \`${permission}\``,
    `Chrome Web Store submission notes must justify ${permission}`,
  );
}

const zhPolicyHeading = '# AI Studio++ \u9690\u79c1\u653f\u7b56';
const zhPolicyIndex = privacyPolicy.indexOf(zhPolicyHeading);
assert(zhPolicyIndex > 0, 'privacy policy must include both English and Chinese sections');
const privacyPolicyEn = zhPolicyIndex > 0 ? privacyPolicy.slice(0, zhPolicyIndex) : privacyPolicy;
const privacyPolicyZh = zhPolicyIndex > 0 ? privacyPolicy.slice(zhPolicyIndex) : '';

for (const hostPermission of expectedHostPermissions) {
  assertIncludes(
    privacyPolicyEn,
    `\`${hostPermission}\``,
    `English privacy policy must document ${hostPermission}`,
  );
  assertIncludes(
    privacyPolicyZh,
    `\`${hostPermission}\``,
    `Chinese privacy policy must document ${hostPermission}`,
  );
  assertIncludes(
    submission,
    hostPermission,
    `Chrome Web Store submission notes must justify ${hostPermission}`,
  );
}

assertIncludes(
  privacyPolicyEn,
  '127.0.0.1:3456',
  'English privacy policy must disclose the default local companion backend loopback address (127.0.0.1:3456)',
);
assertMatches(
  privacyPolicyEn,
  /local\s+(?:node\.js\s+)?companion\s+backend/i,
  'English privacy policy must disclose the local companion backend',
);
assertMatches(
  privacyPolicyEn,
  /pairing\s+token/i,
  'English privacy policy must disclose the local companion backend pairing token',
);

assertIncludes(
  privacyPolicyZh,
  '127.0.0.1:3456',
  'Chinese privacy policy must disclose the default local companion backend loopback address (127.0.0.1:3456)',
);
assertIncludes(
  privacyPolicyZh,
  '\u4f34\u4fa3\u540e\u7aef',
  'Chinese privacy policy must disclose the local companion backend',
);
assertIncludes(
  privacyPolicyZh,
  '\u914d\u5bf9\u4ee4\u724c',
  'Chinese privacy policy must disclose the local companion backend pairing token',
);

assertIncludes(
  submission,
  '127.0.0.1:3456',
  'Chrome Web Store submission notes must disclose the default local companion backend loopback address (127.0.0.1:3456)',
);
assertMatches(
  submission,
  /local\s+(?:node\.js\s+)?companion\s+backend/i,
  'Chrome Web Store submission notes must disclose the local companion backend',
);
assertMatches(
  submission,
  /pairing\s+token/i,
  'Chrome Web Store submission notes must disclose the local companion backend pairing token',
);

assertIncludes(
  privacyPolicyEn,
  'To Bing (`cn.bing.com` or `www.bing.com`), when the user invokes the built-in web search tool',
  'privacy policy must disclose the English Bing search data transfer',
);
assertIncludes(
  privacyPolicyZh,
  '\u5c06\u641c\u7d22\u67e5\u8be2\u53d1\u9001\u5230 Bing\uff08`cn.bing.com` \u6216 `www.bing.com`\uff09',
  'privacy policy must disclose the Chinese Bing search data transfer',
);

for (const doc of storeDocs) {
  assertNotIncludes(
    doc.content,
    '<your-github-repo-url>',
    `${doc.path} must not contain <your-github-repo-url> placeholders`,
  );
  assertNotMatches(
    doc.content,
    /deepseek/i,
    `${doc.path} must not contain legacy DeepSeek references`,
  );
}

const requiredStoreAssets = [
  { path: 'assets/chrome-web-store-icon-128.png', width: 128, height: 128 },
  { path: 'assets/chrome-web-store-promo-small-440x280.png', width: 440, height: 280 },
  {
    path: 'docs/chrome-web-store/assets/screenshot-inline-tools-1280x800.png',
    width: 1280,
    height: 800,
  },
];

for (const asset of requiredStoreAssets) {
  assertPngDimensions(asset.path, asset.width, asset.height);
}

if (failures.length > 0) {
  console.error('Manifest policy check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Manifest policy check passed');

function readJson(relativePath, missingHint) {
  try {
    return JSON.parse(readText(relativePath));
  } catch (error) {
    failures.push(`${relativePath}: ${error.message}${missingHint ? ` ${missingHint}` : ''}`);
    return null;
  }
}

function assertFileExists(relativePath, message) {
  try {
    readFileSync(resolve(root, relativePath));
  } catch {
    failures.push(message);
  }
}

function assertPngDimensions(relativePath, expectedWidth, expectedHeight) {
  let buffer;
  try {
    buffer = readFileSync(resolve(root, relativePath));
  } catch {
    failures.push(`required store asset is missing: ${relativePath}`);
    return;
  }

  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (
    buffer.length < 24 ||
    pngSignature.some((byte, index) => buffer[index] !== byte) ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    failures.push(`store asset is not a valid PNG: ${relativePath}`);
    return;
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width !== expectedWidth || height !== expectedHeight) {
    failures.push(
      `store asset ${relativePath} must be ${expectedWidth}x${expectedHeight} PNG, got ${width}x${height}`,
    );
  }
}

function readText(relativePath) {
  return readFileSync(resolve(root, relativePath), 'utf8');
}

function assert(condition, message) {
  if (!condition) failures.push(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) failures.push(`${message}: expected ${expected}, got ${actual}`);
}

function assertIncludes(text, fragment, message) {
  if (!text.includes(fragment)) failures.push(message);
}

function assertNotIncludes(text, fragment, message) {
  if (text.includes(fragment)) failures.push(message);
}

function assertMatches(text, pattern, message) {
  if (!pattern.test(text)) failures.push(message);
}

function assertNotMatches(text, pattern, message) {
  if (pattern.test(text)) failures.push(message);
}

function assertSetEqual(actual, expected, message) {
  if (!Array.isArray(actual)) {
    failures.push(`${message}: expected array`);
    return;
  }
  const actualSorted = [...actual].sort();
  const expectedSorted = [...expected].sort();
  if (JSON.stringify(actualSorted) !== JSON.stringify(expectedSorted)) {
    failures.push(
      `${message}: expected ${expectedSorted.join(', ')}, got ${actualSorted.join(', ')}`,
    );
  }
}
