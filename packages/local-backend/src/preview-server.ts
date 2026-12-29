import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { buildHealthPayload, handleAuthenticatedApiRoute, sendJson } from './api-routes';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import {
  CONSOLE_LOCALE_STORAGE_KEY,
  serializeConsoleDictionariesForScript,
} from './console-i18n';
import { LocalMcpManager } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';
import { isMainModuleUrl } from './server';

const PREVIEW_JSON_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
};

function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function isSameOriginRequest(req: IncomingMessage): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin) return true;
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

function resolvePreviewCors(
  req: IncomingMessage,
  config: LocalBackendConfig,
): { allowedOrigin: string | null; rejected: boolean } {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (!originHeader) {
    return { allowedOrigin: null, rejected: false };
  }
  if (isSameOriginRequest(req)) {
    return { allowedOrigin: originHeader, rejected: false };
  }
  const allowed = resolveAllowedCorsOrigin(originHeader, config.allowedExtensionIds);
  if (allowed) {
    return { allowedOrigin: allowed, rejected: false };
  }
  return { allowedOrigin: null, rejected: true };
}

function isAuthorizedRequest(
  req: IncomingMessage,
  config: LocalBackendConfig,
  previewSessionToken: string,
): boolean {
  if (verifyBearerToken(req.headers.authorization, config.authToken)) {
    return true;
  }
  const headerToken =
    typeof req.headers['x-preview-token'] === 'string' ? req.headers['x-preview-token'].trim() : '';
  if (headerToken && isSameOriginRequest(req) && safeEqual(headerToken, previewSessionToken)) {
    return true;
  }
  return false;
}

function readBuiltManifest(cwd: string): Record<string, unknown> | null {
  const manifestPath = path.resolve(cwd, 'dist/chrome-mv3/manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const GDRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

function readFirebaseAppletConfig(cwd: string): Record<string, string> | null {
  const configPath = path.resolve(cwd, 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
    const authDomain = typeof raw.authDomain === 'string' ? raw.authDomain.trim() : '';
    const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
    const appId = typeof raw.appId === 'string' ? raw.appId.trim() : '';
    if (!apiKey || !authDomain || !projectId || !appId) return null;
    return {
      apiKey,
      authDomain,
      projectId,
      appId,
      storageBucket: typeof raw.storageBucket === 'string' ? raw.storageBucket : '',
      messagingSenderId: typeof raw.messagingSenderId === 'string' ? raw.messagingSenderId : '',
    };
  } catch {
    return null;
  }
}

export function renderDashboardHtml(previewSessionToken: string): string {
  const escapedToken = JSON.stringify(previewSessionToken);
  const serializedMessages = serializeConsoleDictionariesForScript();
  const escapedLocaleStorageKey = JSON.stringify(CONSOLE_LOCALE_STORAGE_KEY);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI Studio++ — Local Workspace &amp; Extension Console</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --canvas: #f8fafc;
      --surface: #ffffff;
      --surface-subtle: #f1f5f9;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --text: #0f172a;
      --text-secondary: #475569;
      --text-muted: #64748b;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --accent-soft: #eff6ff;
      --ok: #16a34a;
      --warn: #d97706;
      --danger: #dc2626;
      --font-display: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      --font-body: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --ease: cubic-bezier(0.16, 1, 0.3, 1);
    }

    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      background: var(--canvas);
      color: var(--text);
      font-family: var(--font-body);
      font-size: 14px;
      line-height: 1.55;
      font-variant-numeric: tabular-nums;
      -webkit-font-smoothing: antialiased;
    }

    .app {
      display: grid;
      grid-template-columns: 256px minmax(0, 1fr);
      min-height: 100vh;
    }

    /* Sidebar Navigation */
    .sidebar {
      background: var(--surface);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      padding: 20px 16px;
      gap: 24px;
      position: sticky;
      top: 0;
      height: 100vh;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 8px;
      font-family: var(--font-display);
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--text);
      white-space: nowrap;
    }

    .brand-mark {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      background: var(--accent);
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .nav {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .nav-btn {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-secondary);
      font-family: var(--font-body);
      font-size: 13px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms var(--ease), color 140ms var(--ease);
    }

    .nav-btn:hover {
      background: var(--surface-subtle);
      color: var(--text);
    }

    .nav-btn.active {
      background: var(--accent-soft);
      color: var(--accent);
      font-weight: 600;
    }

    .nav-count {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-muted);
    }

    .nav-btn.active .nav-count {
      color: var(--accent);
    }

    .sidebar-footer {
      margin-top: auto;
      padding: 14px 10px 0;
      border-top: 1px solid var(--border);
      display: grid;
      gap: 6px;
      font-size: 12px;
      color: var(--text-muted);
    }

    .sidebar-footer-line {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Main Workspace */
    .workspace {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .topbar {
      height: 60px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 0 28px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 24px;
      position: sticky;
      top: 0;
      z-index: 10;
    }

    .breadcrumb {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .breadcrumb-current {
      color: var(--text);
      font-weight: 600;
    }

    .main {
      padding: 28px;
      max-width: 1160px;
      width: 100%;
      display: grid;
      gap: 24px;
    }

    .view {
      display: none;
      gap: 24px;
    }

    .view.active {
      display: grid;
    }

    .page-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
    }

    .page-title {
      margin: 0;
      font-family: var(--font-display);
      font-size: 24px;
      font-weight: 700;
      letter-spacing: -0.025em;
      line-height: 1.2;
      text-wrap: balance;
    }

    .page-desc {
      margin: 6px 0 0;
      color: var(--text-secondary);
      font-size: 14px;
      max-width: 68ch;
    }

    /* KPI Strip (Single elevation, hairline dividers, zero nested cards) */
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
    }

    .kpi-cell {
      padding: 18px 20px;
      display: grid;
      gap: 6px;
      border-right: 1px solid var(--border);
    }

    .kpi-cell:last-child {
      border-right: 0;
    }

    .kpi-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--text-muted);
    }

    .kpi-value {
      font-family: var(--font-display);
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--text);
    }

    .kpi-meta {
      font-size: 12px;
      color: var(--text-secondary);
    }

    .tone-ok { color: var(--ok); }
    .tone-warn { color: var(--warn); }
    .tone-danger { color: var(--danger); }

    /* Clean Single-Elevation Panels */
    .panel-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
      gap: 20px;
      align-items: start;
    }

    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
    }

    .panel-head {
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .panel-title {
      margin: 0;
      font-family: var(--font-display);
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .panel-body {
      padding: 20px;
      display: grid;
      gap: 16px;
    }

    /* Controls & Buttons */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 36px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-family: var(--font-body);
      font-size: 13px;
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: background-color 140ms var(--ease), border-color 140ms var(--ease), color 140ms var(--ease);
    }

    .btn:hover:not(:disabled) {
      background: var(--surface-subtle);
      border-color: var(--border-strong);
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    .btn-danger {
      color: var(--danger);
      border-color: #fecaca;
      background: #fef2f2;
    }

    .btn-danger:hover:not(:disabled) {
      background: #fee2e2;
      border-color: #fca5a5;
    }

    .btn-sm {
      height: 30px;
      padding: 0 10px;
      font-size: 12px;
    }

    .input, .select, .textarea {
      width: 100%;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      color: var(--text);
      font-family: var(--font-body);
      font-size: 13px;
      padding: 8px 12px;
      outline: none;
      transition: border-color 140ms var(--ease), box-shadow 140ms var(--ease);
    }

    .input:focus, .select:focus, .textarea:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
    }

    .textarea {
      resize: vertical;
      min-height: 84px;
      line-height: 1.5;
    }

    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }

    .segmented {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px;
      background: var(--surface-subtle);
      border-radius: 8px;
    }

    .seg-btn {
      border: 0;
      background: transparent;
      color: var(--text-secondary);
      font-family: var(--font-body);
      font-size: 12px;
      font-weight: 500;
      padding: 6px 12px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms var(--ease), color 140ms var(--ease);
    }

    .seg-btn.active {
      background: var(--surface);
      color: var(--text);
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
    }

    /* High-Density SaaS Table */
    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }

    th {
      text-align: left;
      padding: 10px 16px;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      background: var(--canvas);
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }

    td {
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }

    tr:last-child td {
      border-bottom: 0;
    }

    tbody tr:hover {
      background: #fafcff;
    }

    .text-right { text-align: right; }
    .mono { font-family: var(--font-mono); font-size: 12px; }
    .muted { color: var(--text-muted); font-size: 12px; }

    /* Step List & Code Block */
    .step-list {
      display: grid;
      gap: 14px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .step-item {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      gap: 12px;
      align-items: start;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }

    .step-item:last-child {
      padding-bottom: 0;
      border-bottom: 0;
    }

    .step-num {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      background: var(--surface-subtle);
      color: var(--text);
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .step-title {
      font-weight: 600;
      color: var(--text);
      margin-bottom: 3px;
    }

    pre.code {
      margin: 0;
      padding: 12px 14px;
      border-radius: 8px;
      background: var(--canvas);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.55;
      color: var(--text);
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* Notice Banner (clean hairline border, zero thick left bar) */
    .notice {
      padding: 12px 16px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--canvas);
      font-size: 13px;
      color: var(--text-secondary);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    /* Playground Transcript */
    .transcript {
      min-height: 280px;
      max-height: 460px;
      overflow-y: auto;
      padding: 16px;
      background: var(--canvas);
      border: 1px solid var(--border);
      border-radius: 8px;
      display: grid;
      gap: 12px;
      align-content: start;
    }

    .msg {
      padding: 12px 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 13px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .msg.user {
      background: var(--accent-soft);
      border-color: #bfdbfe;
    }

    .msg-meta {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      margin-bottom: 6px;
    }

    .msg-thought {
      margin-bottom: 10px;
      padding: 10px 12px;
      border-radius: 6px;
      background: var(--canvas);
      border: 1px solid var(--border);
      color: var(--text-secondary);
      font-size: 12px;
    }

    .tool-trace {
      margin-top: 10px;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--canvas);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--text-secondary);
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }

    .field {
      display: grid;
      gap: 6px;
    }

    .field label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-secondary);
    }

    .preset-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }

    .preset-btn {
      display: grid;
      gap: 2px;
      text-align: left;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--canvas);
      color: var(--text);
      font-family: var(--font-body);
      cursor: pointer;
      transition: background-color 140ms var(--ease), border-color 140ms var(--ease);
    }

    .preset-btn:hover {
      background: var(--accent-soft);
      border-color: #93c5fd;
    }

    .preset-btn-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text);
    }

    .preset-btn-desc {
      font-size: 11px;
      color: var(--text-muted);
      line-height: 1.3;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .check-card {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--canvas);
      cursor: pointer;
    }

    .check-card input[type="checkbox"] {
      margin-top: 2px;
    }

    .empty-box {
      padding: 28px 16px;
      text-align: center;
      color: var(--text-muted);
      font-size: 13px;
    }

    .toast-bar {
      position: fixed;
      right: 24px;
      bottom: 24px;
      padding: 10px 14px;
      border-radius: 8px;
      background: var(--text);
      color: #ffffff;
      font-size: 13px;
      font-weight: 500;
      box-shadow: 0 10px 24px rgba(15, 23, 42, 0.16);
      opacity: 0;
      pointer-events: none;
      transform: translateY(8px);
      transition: opacity 150ms var(--ease), transform 150ms var(--ease);
    }

    .toast-bar.visible {
      opacity: 1;
      transform: translateY(0);
    }

    /* Official-style Sign in with Google button */
    .gsi-material-button {
      background-color: #ffffff;
      border: 1px solid #747775;
      border-radius: 6px;
      color: #1f1f1f;
      cursor: pointer;
      font-family: 'Roboto', var(--font-body);
      font-size: 14px;
      font-weight: 500;
      height: 40px;
      letter-spacing: 0.25px;
      padding: 0 14px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      transition: background-color 140ms var(--ease), box-shadow 140ms var(--ease);
    }

    .gsi-material-button:hover:not(:disabled) {
      background-color: #f8fafd;
      box-shadow: 0 1px 2px rgba(60, 64, 67, 0.2), 0 1px 3px 1px rgba(60, 64, 67, 0.12);
    }

    .gsi-material-button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .gsi-material-button-icon {
      width: 18px;
      height: 18px;
      flex-shrink: 0;
    }

    /* Confirmation modal for Drive mutations */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.45);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 50;
    }

    .modal-backdrop.open {
      display: flex;
    }

    .modal-card {
      width: 100%;
      max-width: 440px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: 0 20px 44px rgba(15, 23, 42, 0.2);
      overflow: hidden;
    }

    .modal-head {
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
      font-family: var(--font-display);
      font-size: 15px;
      font-weight: 700;
    }

    .modal-body {
      padding: 16px 20px;
      font-size: 13px;
      color: var(--text-secondary);
      line-height: 1.55;
    }

    .modal-actions {
      padding: 12px 20px;
      border-top: 1px solid var(--border);
      background: var(--canvas);
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    @media (max-width: 980px) {
      .app { grid-template-columns: 1fr; }
      .sidebar {
        position: static;
        height: auto;
        border-right: 0;
        border-bottom: 1px solid var(--border);
      }
      .nav { flex-direction: row; overflow-x: auto; }
      .nav-btn { width: auto; }
      .sidebar-footer { display: none; }
      .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .kpi-cell:nth-child(2) { border-right: 0; }
      .kpi-cell:nth-child(1), .kpi-cell:nth-child(2) { border-bottom: 1px solid var(--border); }
      .panel-grid { grid-template-columns: 1fr; }
      .form-grid { grid-template-columns: 1fr; }
      .main { padding: 20px 16px; }
      .topbar { padding: 0 16px; }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; }
    }
  </style>
</head>
<body>
  <div class="app">
    <aside class="sidebar" aria-label="Workspace navigation" data-i18n-aria-label="sidebar.ariaLabel">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">A+</span>
        <span>AI Studio++</span>
      </div>

      <nav class="nav">
        <button type="button" class="nav-btn active" data-view="overview">
          <span data-i18n="sidebar.nav.overview">Overview</span>
        </button>
        <button type="button" class="nav-btn" data-view="autoloop">
          <span data-i18n="sidebar.nav.autoloop">Keyless Auto-Loop</span>
        </button>
        <button type="button" class="nav-btn" data-view="tools">
          <span data-i18n="sidebar.nav.tools">Workspace Tools</span>
          <span id="nav-tools-count" class="nav-count">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="mcp">
          <span data-i18n="sidebar.nav.mcp">MCP Servers</span>
          <span id="nav-mcp-count" class="nav-count">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="gdrive">
          <span data-i18n="sidebar.nav.gdrive">Google Drive Sync</span>
          <span id="nav-gdrive-state" class="nav-count" data-i18n="gdrive.nav.off">Off</span>
        </button>
        <button type="button" class="nav-btn" data-view="playground">
          <span data-i18n="sidebar.nav.playground">Gemini Playground</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-footer-line">
          <span data-i18n="sidebar.footer.backendPort">Backend Port</span>
          <span id="sidebar-port" class="mono">3000</span>
        </div>
        <div class="sidebar-footer-line">
          <span data-i18n="sidebar.footer.targetSite">Target Site</span>
          <span class="mono">aistudio.google.com</span>
        </div>
        <div class="sidebar-footer-line" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--border);font-size:11px;color:var(--text-muted);">
          <span><span data-i18n="sidebar.footer.adaptedPrefix">Apache-2.0 · Adapted from </span><a href="https://github.com/zhu1090093659/deepseek-pp" target="_blank" rel="noopener noreferrer" style="color:var(--text-secondary);text-decoration:underline;">DeepSeek++</a><span data-i18n="sidebar.footer.adaptedSuffix"></span></span>
        </div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb">
          <span>AI Studio++</span>
          <span aria-hidden="true">/</span>
          <span id="breadcrumb-title" class="breadcrumb-current" data-i18n="sidebar.nav.overview">Overview</span>
        </div>
        <div class="row" style="flex-wrap:nowrap;">
          <div id="lang-toggle" class="segmented" role="group" aria-label="Display language" data-i18n-aria-label="topbar.languageAriaLabel">
            <button type="button" class="seg-btn lang-btn active" data-lang="en" aria-pressed="true">EN</button>
            <button type="button" class="seg-btn lang-btn" data-lang="zh-CN" aria-pressed="false">中文</button>
          </div>
          <button type="button" id="refresh-all-btn" class="btn btn-primary" data-i18n="topbar.refreshStatus">Refresh Status</button>
        </div>
      </header>

      <main class="main">
        <!-- VIEW 1: OVERVIEW -->
        <section id="view-overview" class="view active">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="overview.title">Local Backend &amp; Extension Workspace</h1>
              <p class="page-desc" data-i18n="overview.desc">Open Google AI Studio, pick any model, and start chatting. AI Studio++ automatically syncs your memories, skills, and read-only MCPs (GitHub, Sentry, Cloudflare, or custom) without requiring a Gemini API key.</p>
            </div>
          </div>

          <div class="kpi-strip">
            <div class="kpi-cell">
              <span class="kpi-label" data-i18n="overview.kpi.backendLabel">Local Backend</span>
              <span id="kpi-backend" class="kpi-value" data-i18n="overview.kpi.backendChecking">Checking...</span>
              <span id="kpi-backend-meta" class="kpi-meta" data-i18n="overview.kpi.backendWaiting">Waiting for health check</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label" data-i18n="overview.kpi.keylessLabel">Zero-Click Auto Mode</span>
              <span id="kpi-keyless" class="kpi-value tone-ok" data-i18n="overview.kpi.keylessReady">Ready</span>
              <span id="kpi-keyless-meta" class="kpi-meta" data-i18n="overview.kpi.keylessDefaultMeta">Works with any AI Studio model</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label" data-i18n="overview.kpi.toolsLabel">Local &amp; MCP Tools</span>
              <span id="kpi-tools" class="kpi-value">0</span>
              <span id="kpi-tools-meta" class="kpi-meta">0 MCP servers attached</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label" data-i18n="overview.kpi.bundleLabel">Chrome Bundle</span>
              <span id="kpi-bundle" class="kpi-value" data-i18n="overview.kpi.bundleChecking">Checking...</span>
              <span id="kpi-bundle-meta" class="kpi-meta">dist/chrome-mv3</span>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="overview.quickstart.title">Quick Start Guide</h2>
                <button type="button" id="copy-setup-btn" class="btn btn-sm" data-i18n="overview.quickstart.copyBtn">Copy Commands</button>
              </div>
              <div class="panel-body">
                <ol class="step-list">
                  <li class="step-item">
                    <span class="step-num">1</span>
                    <div>
                      <div class="step-title" data-i18n="overview.quickstart.step1Title">Start the local backend on your computer</div>
                      <div class="muted" data-i18n="overview.quickstart.step1Desc">Leave GEMINI_API_KEY blank in .env for 100% keyless mode on aistudio.google.com, or add a key to also enable Side Panel chat.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">2</span>
                    <div>
                      <div class="step-title" data-i18n="overview.quickstart.step2Title">Load the unpacked extension in Chrome or Edge</div>
                      <div class="muted" data-i18n="overview.quickstart.step2Desc">Open chrome://extensions, enable Developer Mode, click Load unpacked, and select dist/chrome-mv3.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">3</span>
                    <div>
                      <div class="step-title" data-i18n="overview.quickstart.step3Title">Pair once, then just open AI Studio &amp; chat</div>
                      <div class="muted" data-i18n="overview.quickstart.step3Desc">Paste your terminal pairing token once under Settings → Local Backend. After that, open aistudio.google.com, choose any model, and start chatting — context sync, read-only MCPs, auto-memory, and reusable skills run automatically.</div>
                    </div>
                  </li>
                </ol>
                <pre id="setup-commands" class="code">cp .env.example .env
npm run backend
npm run build:chrome</pre>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="overview.manifest.title">Extension Manifest Verification</h2>
              </div>
              <div class="panel-body">
                <div id="manifest-details" class="muted" data-i18n="overview.manifest.loading">Loading manifest details...</div>
                <div id="workspace-root-box" class="notice">
                  <span data-i18n="overview.manifest.workspaceRoot">Workspace root</span>
                  <span id="overview-shell-root" class="mono">-</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 2: KEYLESS AUTO-LOOP -->
        <section id="view-autoloop" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="autoloop.title">Zero-Click Auto-Loop, Memories &amp; Skills</h1>
              <p class="page-desc" data-i18n="autoloop.desc">Automatically active on every Google AI Studio chat for any model you select — zero API key required.</p>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="autoloop.auto.title">What Happens Automatically</h2>
              </div>
              <div class="panel-body">
                <ol class="step-list">
                  <li class="step-item">
                    <span class="step-num">1</span>
                    <div>
                      <div class="step-title" data-i18n="autoloop.auto.step1Title">Auto-Synced System Instructions</div>
                      <div class="muted" data-i18n="autoloop.auto.step1Desc">Whenever you open a new chat on aistudio.google.com, AI Studio++ automatically populates System Instructions with your Memories, Active Preset, Skills, and local/MCP tool list (skipping if you typed your own custom instructions).</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">2</span>
                    <div>
                      <div class="step-title" data-i18n="autoloop.auto.step2Title">Hands-Free Read-Only Tools &amp; MCPs</div>
                      <div class="muted" data-i18n="autoloop.auto.step2Desc">Read-only workspace tools and Strict Read-Only MCP servers (GitHub, Sentry, Cloudflare, custom) execute automatically and return results to AI Studio (up to 8 steps). File writes, shell commands, and write-capable MCPs pause for your explicit click on Approve &amp; Send Back.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">3</span>
                    <div>
                      <div class="step-title" data-i18n="autoloop.auto.step3Title">Auto-Saved Memories &amp; Reusable Skills</div>
                      <div class="muted" data-i18n="autoloop.auto.step3Desc">As you chat, the model saves durable preferences and project facts via memory_save and creates reusable slash-command skills via skill_draft_create whenever you ask or establish a repeatable workflow — saved straight to your Side Panel library.</div>
                    </div>
                  </li>
                </ol>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="autoloop.runner.title">Test Keyless Tool Runner Live</h2>
              </div>
              <div class="panel-body">
                <div class="muted" data-i18n="autoloop.runner.desc">Run a real read-only local workspace tool right now (zero Gemini API key required) and preview the exact XML block returned to Google AI Studio.</div>
                <div class="row">
                  <input id="quick-path-input" class="input" value="." placeholder="Relative path inside workspace (e.g. . or packages)" data-i18n-placeholder="autoloop.runner.pathPlaceholder" style="flex:1;" />
                  <button type="button" id="run-list-tool-btn" class="btn btn-primary" data-i18n="autoloop.runner.runBtn">Run Workspace List</button>
                </div>
                <pre id="quick-tool-output" class="code">Click "Run Workspace List" to test keyless local tool execution.</pre>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 3: WORKSPACE TOOLS -->
        <section id="view-tools" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="tools.title">Workspace &amp; MCP Tools</h1>
              <p class="page-desc" data-i18n="tools.desc">All local file, shell, and MCP tools currently exposed to Google AI Studio and the extension side panel.</p>
            </div>
            <div class="row">
              <div class="segmented" role="tablist" aria-label="Filter tools by approval policy" data-i18n-aria-label="tools.filterAriaLabel">
                <button type="button" class="seg-btn active" data-tool-filter="all" data-i18n="tools.filter.all">All</button>
                <button type="button" class="seg-btn" data-tool-filter="readonly" data-i18n="tools.filter.readonly">Read-Only</button>
                <button type="button" class="seg-btn" data-tool-filter="approval" data-i18n="tools.filter.approval">Approval Required</button>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <input id="tool-search-input" class="input" placeholder="Search tools by name or description..." data-i18n-placeholder="tools.searchPlaceholder" style="max-width:340px;" />
              <span id="tools-table-meta" class="muted" data-i18n="tools.table.countInitial">0 tools</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th data-i18n="tools.table.colName">Tool Name</th>
                    <th data-i18n="tools.table.colDesc">Description</th>
                    <th data-i18n="tools.table.colPolicy">Policy</th>
                    <th class="text-right" data-i18n="tools.table.colAction">Action</th>
                  </tr>
                </thead>
                <tbody id="tools-tbody"></tbody>
              </table>
            </div>
          </div>

          <div id="tool-runner-panel" class="panel" style="display:none;">
            <div class="panel-head">
              <h2 id="tool-runner-title" class="panel-title" data-i18n="tools.runner.titleDefault">Run Tool</h2>
              <button type="button" id="close-runner-btn" class="btn btn-sm" data-i18n="tools.runner.closeBtn">Close</button>
            </div>
            <div class="panel-body">
              <div class="field">
                <label for="tool-runner-args" data-i18n="tools.runner.argsLabel">JSON Arguments</label>
                <textarea id="tool-runner-args" class="textarea mono">{}</textarea>
              </div>
              <div class="row" style="justify-content:space-between;">
                <span id="tool-runner-policy" class="muted"></span>
                <button type="button" id="execute-runner-btn" class="btn btn-primary" data-i18n="tools.runner.executeBtn">Execute Tool</button>
              </div>
              <pre id="tool-runner-output" class="code" style="display:none;"></pre>
            </div>
          </div>
        </section>

        <!-- VIEW 4: MCP SERVERS -->
        <section id="view-mcp" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="mcp.title">Read-Only &amp; Custom MCP Servers</h1>
              <p class="page-desc" data-i18n="mcp.desc">Connect GitHub, Sentry, Cloudflare, or any custom HTTP/stdio MCP server. Strict Read-Only Mode blocks all mutating or destructive tools and lets safe read-only queries run automatically.</p>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="mcp.registered.title">Registered Servers</h2>
                <span id="mcp-table-meta" class="muted" data-i18n="mcp.registered.countInitial">0 servers</span>
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th data-i18n="mcp.registered.colServer">Server</th>
                      <th data-i18n="mcp.registered.colMode">Mode &amp; Transport</th>
                      <th data-i18n="mcp.registered.colStatus">Status</th>
                      <th class="text-right" data-i18n="mcp.registered.colActions">Actions</th>
                    </tr>
                  </thead>
                  <tbody id="mcp-tbody"></tbody>
                </table>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="mcp.add.title">Add MCP Server</h2>
              </div>
              <div class="panel-body" style="gap:12px;padding:16px 20px;">
                <div class="field">
                  <label data-i18n="mcp.add.presetsLabel">Quick Read-Only Presets</label>
                  <div id="mcp-presets-grid" class="preset-grid"></div>
                </div>
                <form id="mcp-form" style="display:grid;gap:10px;">
                  <div class="field">
                    <label for="mcp-name" data-i18n="mcp.form.nameLabel">Server Name</label>
                    <input id="mcp-name" class="input" placeholder="e.g. github, sentry, cloudflare" data-i18n-placeholder="mcp.form.namePlaceholder" required />
                  </div>
                  <div class="field">
                    <label for="mcp-transport" data-i18n="mcp.form.transportLabel">Transport</label>
                    <select id="mcp-transport" class="select">
                      <option value="http" data-i18n="mcp.form.transportHttp">http (remote or local JSON-RPC endpoint)</option>
                      <option value="stdio" data-i18n="mcp.form.transportStdio">stdio (local CLI / npx command)</option>
                    </select>
                  </div>
                  <div class="field">
                    <label id="mcp-command-label" for="mcp-command" data-i18n="mcp.form.commandLabelHttp">HTTP MCP Endpoint URL</label>
                    <input id="mcp-command" class="input mono" placeholder="https://api.githubcopilot.com/mcp/" required />
                  </div>
                  <div id="mcp-args-field" class="field" style="display:none;">
                    <label for="mcp-args" data-i18n="mcp.form.argsLabel">Arguments (space-separated, for stdio)</label>
                    <input id="mcp-args" class="input mono" placeholder="-y @modelcontextprotocol/server-filesystem ." />
                  </div>
                  <div id="mcp-auth-field" class="field">
                    <label for="mcp-auth-header" data-i18n="mcp.form.authLabel">Authorization Header (optional, kept local)</label>
                    <input id="mcp-auth-header" type="password" class="input mono" placeholder="Bearer ghp_... (or raw token)" data-i18n-placeholder="mcp.form.authPlaceholder" autocomplete="off" />
                  </div>
                  <div id="mcp-env-field" class="field" style="display:none;">
                    <label for="mcp-env" data-i18n="mcp.form.envLabel">Environment Variables (optional, one KEY=VALUE per line)</label>
                    <textarea id="mcp-env" class="textarea mono" style="min-height:64px;" placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=ghp_..."></textarea>
                  </div>
                  <label class="check-card" for="mcp-readonly">
                    <input id="mcp-readonly" type="checkbox" checked />
                    <div>
                      <div style="font-size:12px;font-weight:600;color:var(--text);" data-i18n="mcp.form.readonlyTitle">Strict Read-Only Mode (Recommended)</div>
                      <div class="muted" data-i18n="mcp.form.readonlyDesc">Fail-closed filter blocks write, edit, create, delete, merge, and deploy tools. Allowed read-only tools execute automatically in AI Studio Auto-Loop.</div>
                    </div>
                  </label>
                  <button type="submit" class="btn btn-primary" data-i18n="mcp.form.submitBtn">Register Server</button>
                </form>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 5: GOOGLE DRIVE AUTO-SYNC -->
        <section id="view-gdrive" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="gdrive.title">Google Drive Auto-Sync</h1>
              <p class="page-desc" data-i18n="gdrive.desc">Automatically back up your AI Studio++ workspace and Read-Only MCP server catalog in a private Google Drive app folder. Secrets and API tokens are stripped locally and never uploaded.</p>
            </div>
          </div>

          <div id="gdrive-signed-out" class="panel">
            <div class="panel-head">
              <h2 class="panel-title" data-i18n="gdrive.signedOut.title">Connect Google Drive</h2>
              <span class="muted" data-i18n="gdrive.signedOut.badge">Private App Data Folder</span>
            </div>
            <div class="panel-body">
              <div style="font-size:14px;color:var(--text-secondary);max-width:66ch;" data-i18n="gdrive.signedOut.intro">
                Sign in with Google to enable automatic cloud backup in your private Google Drive app folder. AI Studio++ only accesses its own hidden app data folder and cannot read, modify, or delete any of your personal Google Drive files.
              </div>
              <div id="gdrive-auth-notice" class="notice" style="display:none;"></div>
              <div class="row">
                <button type="button" id="gdrive-signin-btn" class="gsi-material-button">
                  <span class="gsi-material-button-icon" aria-hidden="true">
                    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style="display:block;width:18px;height:18px;">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                      <path fill="none" d="M0 0h48v48H0z"></path>
                    </svg>
                  </span>
                  <span data-i18n="gdrive.signedOut.signInBtn">Sign in with Google</span>
                </button>
              </div>
              <div class="muted" data-i18n="gdrive.signedOut.sidepanelNote">For extension Memories, Skills, Presets &amp; Projects auto-sync, you can also enable Auto-Sync in the Chrome Side Panel under Settings → Data.</div>
            </div>
          </div>

          <div id="gdrive-signed-in" class="panel-grid" style="display:none;">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="gdrive.signedIn.title">Connected Google Drive Account</h2>
                <button type="button" id="gdrive-signout-btn" class="btn btn-sm" data-i18n="gdrive.signedIn.signOutBtn">Sign Out</button>
              </div>
              <div class="panel-body">
                <div class="notice">
                  <div>
                    <div id="gdrive-user-name" style="font-weight:600;color:var(--text);" data-i18n="gdrive.signedIn.defaultUser">Signed in</div>
                    <div id="gdrive-user-email" class="muted"></div>
                  </div>
                  <span class="tone-ok" style="font-size:12px;font-weight:600;" data-i18n="gdrive.signedIn.connectedBadge">Google Drive Connected</span>
                </div>

                <label class="check-card" for="gdrive-autosync-toggle">
                  <input id="gdrive-autosync-toggle" type="checkbox" checked />
                  <div>
                    <div style="font-size:12px;font-weight:600;color:var(--text);" data-i18n="gdrive.signedIn.autoSyncTitle">Auto-Sync on Workspace Changes</div>
                    <div class="muted" data-i18n="gdrive.signedIn.autoSyncDesc">Automatically uploads secret-redacted MCP server configurations to Google Drive whenever you add or remove servers and every 15 minutes while open.</div>
                  </div>
                </label>

                <div class="row">
                  <button type="button" id="gdrive-sync-now-btn" class="btn btn-primary" data-i18n="gdrive.signedIn.syncNowBtn">Sync Now to Drive</button>
                  <button type="button" id="gdrive-restore-btn" class="btn" data-i18n="gdrive.signedIn.restoreBtn">Restore from Drive</button>
                  <button type="button" id="gdrive-refresh-btn" class="btn" data-i18n="gdrive.signedIn.refreshBtn">Refresh</button>
                  <button type="button" id="gdrive-delete-btn" class="btn btn-danger" style="display:none;" data-i18n="gdrive.signedIn.deleteBtn">Delete Backup</button>
                </div>
                <div id="gdrive-status-notice" class="notice" style="display:none;"></div>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title" data-i18n="gdrive.remote.title">Remote Backup Status</h2>
                <span class="mono muted">appDataFolder</span>
              </div>
              <div class="panel-body">
                <div id="gdrive-remote-state" class="muted" data-i18n="gdrive.remote.checking">Checking Google Drive app folder...</div>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 6: GEMINI PLAYGROUND -->
        <section id="view-playground" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title" data-i18n="playground.title">Local Gemini Playground</h1>
              <p class="page-desc" data-i18n="playground.desc">Optional API mode for testing streaming Gemini responses and native function calling through your local backend.</p>
            </div>
            <div class="row">
              <select id="model-select" class="select" aria-label="Gemini model" data-i18n-aria-label="playground.modelAriaLabel" style="width:auto;"></select>
              <select id="thinking-select" class="select" aria-label="Thinking level" data-i18n-aria-label="playground.thinkingAriaLabel" style="width:auto;">
                <option value="low" data-i18n="playground.thinking.low">Thinking: Low</option>
                <option value="medium" selected data-i18n="playground.thinking.medium">Thinking: Medium</option>
                <option value="high" data-i18n="playground.thinking.high">Thinking: High</option>
              </select>
            </div>
          </div>

          <div id="playground-key-notice" class="notice" style="display:none;">
            <span data-i18n="playground.keyNotice">GEMINI_API_KEY is not set. Keyless Mode on aistudio.google.com still works without a key — add GEMINI_API_KEY to .env only if you want to chat here or in the Side Panel.</span>
          </div>

          <div class="panel">
            <div class="panel-body">
              <div id="messages" class="transcript"></div>
              <div id="approval-container"></div>
              <form id="chat-form" style="display:grid;gap:12px;">
                <textarea id="prompt-input" class="textarea" placeholder="Ask Gemini to inspect files in the workspace or answer a question..." data-i18n-placeholder="playground.promptPlaceholder"></textarea>
                <div class="row" style="justify-content:space-between;">
                  <label class="row muted" style="gap:6px;cursor:pointer;">
                    <input id="tools-toggle" type="checkbox" checked />
                    <span data-i18n="playground.toolsToggle">Enable local workspace &amp; MCP tools</span>
                  </label>
                  <div class="row">
                    <button type="button" id="clear-btn" class="btn" data-i18n="playground.clearBtn">Clear</button>
                    <button type="button" id="stop-btn" class="btn btn-danger" style="display:none;" data-i18n="playground.stopBtn">Stop</button>
                    <button type="submit" id="send-btn" class="btn btn-primary" data-i18n="playground.sendBtn">Send Message</button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </section>
      </main>
    </div>
  </div>

  <div id="confirm-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
    <div class="modal-card">
      <div id="confirm-modal-title" class="modal-head" data-i18n="modal.defaultTitle">Confirm Action</div>
      <div id="confirm-modal-body" class="modal-body"></div>
      <div class="modal-actions">
        <button type="button" id="confirm-modal-cancel" class="btn" data-i18n="modal.cancel">Cancel</button>
        <button type="button" id="confirm-modal-ok" class="btn btn-primary" data-i18n="modal.confirm">Confirm</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast-bar" role="status" aria-live="polite"></div>

  <script>
    const PREVIEW_TOKEN = ${escapedToken};
    const I18N_MESSAGES = ${serializedMessages};
    const LOCALE_STORAGE_KEY = ${escapedLocaleStorageKey};
    const VIEW_TITLE_KEYS = {
      overview: 'sidebar.nav.overview',
      autoloop: 'sidebar.nav.autoloop',
      tools: 'sidebar.nav.tools',
      mcp: 'sidebar.nav.mcp',
      gdrive: 'sidebar.nav.gdrive',
      playground: 'sidebar.nav.playground',
    };

    function normalizeLocale(input) {
      if (typeof input === 'string' && input.trim().toLowerCase().startsWith('zh')) {
        return 'zh-CN';
      }
      return 'en';
    }

    function resolveInitialLocale() {
      try {
        const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
        if (saved === 'en' || saved === 'zh-CN') return saved;
      } catch {}
      const browserLang = (navigator.language || (Array.isArray(navigator.languages) && navigator.languages[0]) || 'en');
      return normalizeLocale(browserLang);
    }

    const state = {
      locale: resolveInitialLocale(),
      activeView: 'overview',
      tools: [],
      toolFilter: 'all',
      toolSearch: '',
      selectedTool: null,
      mcpServers: [],
      mcpPresets: [],
      selectedPresetId: null,
      messages: [],
      streaming: false,
      activeRequestId: null,
      pendingApprovals: [],
      lastStatusData: null,
      lastStatusError: null,
      manifestLoaded: false,
      lastManifest: null,
      quickToolOutputPristine: true,
      gdriveRemoteLoading: false,
    };

    function hasMessage(key) {
      const dict = I18N_MESSAGES[state.locale] || I18N_MESSAGES.en;
      return Object.prototype.hasOwnProperty.call(dict, key)
        || Object.prototype.hasOwnProperty.call(I18N_MESSAGES.en, key);
    }

    function t(key, params) {
      const dict = I18N_MESSAGES[state.locale] || I18N_MESSAGES.en;
      const template = Object.prototype.hasOwnProperty.call(dict, key)
        ? dict[key]
        : (Object.prototype.hasOwnProperty.call(I18N_MESSAGES.en, key) ? I18N_MESSAGES.en[key] : key);
      if (!params) return template;
      return template.replace(/\\{([a-zA-Z0-9_]+)\\}/g, (match, name) => (
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
      ));
    }

    function getLocalizedPreset(preset) {
      const labelKey = 'preset.' + preset.id + '.label';
      const descKey = 'preset.' + preset.id + '.description';
      const headerKey = 'preset.' + preset.id + '.headerPlaceholder';
      return {
        label: hasMessage(labelKey) ? t(labelKey) : preset.label,
        description: hasMessage(descKey) ? t(descKey) : preset.description,
        headerPlaceholder: preset.headerPlaceholder !== undefined
          ? (hasMessage(headerKey) ? t(headerKey) : preset.headerPlaceholder)
          : undefined,
      };
    }

    function getLocalizedToolDescription(tool) {
      if (tool && tool.provider === 'local-shell') {
        const descKey = 'tool.' + tool.name + '.description';
        if (hasMessage(descKey)) return t(descKey);
      }
      return (tool && tool.description) || '-';
    }

    let toastTimer = null;
    function showToast(text) {
      const el = document.getElementById('toast');
      el.textContent = text;
      el.classList.add('visible');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove('visible'), 3000);
    }

    async function apiFetch(url, options = {}) {
      const headers = Object.assign(
        { 'X-Preview-Token': PREVIEW_TOKEN },
        options.headers || {},
      );
      return fetch(url, Object.assign({}, options, { headers }));
    }

    function switchView(viewId) {
      state.activeView = viewId;
      document.getElementById('breadcrumb-title').textContent = t(VIEW_TITLE_KEYS[viewId] || 'sidebar.nav.overview');
      for (const btn of document.querySelectorAll('.nav-btn')) {
        btn.classList.toggle('active', btn.dataset.view === viewId);
      }
      for (const sec of document.querySelectorAll('.view')) {
        sec.classList.toggle('active', sec.id === 'view-' + viewId);
      }
    }

    for (const btn of document.querySelectorAll('.nav-btn')) {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    }

    function syncMcpTransportFields() {
      const transport = document.getElementById('mcp-transport').value;
      const isHttp = transport === 'http';
      document.getElementById('mcp-command-label').textContent = t(
        isHttp ? 'mcp.form.commandLabelHttp' : 'mcp.form.commandLabelStdio',
      );
      document.getElementById('mcp-args-field').style.display = isHttp ? 'none' : 'grid';
      document.getElementById('mcp-env-field').style.display = isHttp ? 'none' : 'grid';
      document.getElementById('mcp-auth-field').style.display = isHttp ? 'grid' : 'none';
      const cmdInput = document.getElementById('mcp-command');
      if (!cmdInput.value) {
        cmdInput.placeholder = isHttp ? 'https://api.githubcopilot.com/mcp/' : 'npx';
      }
    }

    function renderMcpPresets() {
      const grid = document.getElementById('mcp-presets-grid');
      grid.replaceChildren();
      for (const preset of state.mcpPresets) {
        const localized = getLocalizedPreset(preset);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-btn';
        btn.dataset.presetId = preset.id;
        const title = document.createElement('span');
        title.className = 'preset-btn-title';
        title.textContent = localized.label;
        const desc = document.createElement('span');
        desc.className = 'preset-btn-desc';
        desc.textContent = localized.description;
        btn.append(title, desc);
        btn.addEventListener('click', () => {
          const currentLocalized = getLocalizedPreset(preset);
          state.selectedPresetId = preset.id;
          document.getElementById('mcp-name').value = preset.name || '';
          document.getElementById('mcp-transport').value = preset.transport || 'http';
          syncMcpTransportFields();
          document.getElementById('mcp-command').value = preset.transport === 'http'
            ? (preset.url || '')
            : (preset.command || '');
          document.getElementById('mcp-args').value = Array.isArray(preset.args) ? preset.args.join(' ') : '';
          document.getElementById('mcp-readonly').checked = preset.readOnly !== false;
          if (currentLocalized.headerPlaceholder) {
            document.getElementById('mcp-auth-header').placeholder = currentLocalized.headerPlaceholder;
          }
          showToast(t('toast.presetLoaded', { label: currentLocalized.label }));
        });
        grid.appendChild(btn);
      }
      if (state.selectedPresetId) {
        const activePreset = state.mcpPresets.find((p) => p.id === state.selectedPresetId);
        if (activePreset) {
          const localizedActive = getLocalizedPreset(activePreset);
          if (localizedActive.headerPlaceholder) {
            document.getElementById('mcp-auth-header').placeholder = localizedActive.headerPlaceholder;
          }
        }
      }
    }

    function renderStatusKpis() {
      if (state.lastStatusData) {
        const statusData = state.lastStatusData;
        document.getElementById('sidebar-port').textContent = String(statusData.port);
        const kpiBackend = document.getElementById('kpi-backend');
        kpiBackend.textContent = t('overview.kpi.backendOnline');
        kpiBackend.className = 'kpi-value tone-ok';
        document.getElementById('kpi-backend-meta').textContent = t('overview.kpi.backendMeta', { port: statusData.port });

        document.getElementById('kpi-keyless-meta').textContent = t(
          statusData.geminiApiKeyConfigured
            ? 'overview.kpi.keylessWithApiMeta'
            : 'overview.kpi.keylessNoKeyMeta',
        );
        document.getElementById('playground-key-notice').style.display = statusData.geminiApiKeyConfigured
          ? 'none'
          : 'flex';

        document.getElementById('overview-shell-root').textContent = statusData.shellRoot || '-';
        document.getElementById('nav-mcp-count').textContent = String(state.mcpServers.length);
        document.getElementById('kpi-tools-meta').textContent = t('overview.kpi.toolsMeta', { count: state.mcpServers.length });
      } else if (state.lastStatusError) {
        const kpiBackend = document.getElementById('kpi-backend');
        kpiBackend.textContent = t('overview.kpi.backendOffline');
        kpiBackend.className = 'kpi-value tone-danger';
        document.getElementById('kpi-backend-meta').textContent = state.lastStatusError === '__UNREACHABLE__'
          ? t('overview.kpi.backendUnreachable')
          : state.lastStatusError;
      } else {
        document.getElementById('kpi-tools-meta').textContent = t('overview.kpi.toolsMeta', { count: state.mcpServers.length });
      }
    }

    async function loadAll() {
      try {
        const langParam = '?lang=' + encodeURIComponent(state.locale);
        const [statusRes, toolsRes, manifestRes, presetsRes] = await Promise.all([
          apiFetch('/api/status'),
          apiFetch('/api/tools' + langParam),
          apiFetch('/api/manifest'),
          apiFetch('/api/mcp/presets' + langParam),
        ]);
        const statusData = await statusRes.json();
        const toolsData = await toolsRes.json();
        const manifestData = await manifestRes.json();
        const presetsData = await presetsRes.json();

        if (presetsData.ok && Array.isArray(presetsData.presets)) {
          state.mcpPresets = presetsData.presets;
          renderMcpPresets();
        }

        if (statusData.ok) {
          state.lastStatusData = statusData;
          state.lastStatusError = null;
          state.mcpServers = Array.isArray(statusData.mcpServers) ? statusData.mcpServers : [];
          renderStatusKpis();

          const select = document.getElementById('model-select');
          if (select.options.length === 0 && Array.isArray(statusData.models)) {
            for (const m of statusData.models) {
              const modelId = typeof m === 'string' ? m : (m && m.id ? m.id : '');
              if (!modelId) continue;
              const opt = document.createElement('option');
              opt.value = modelId;
              opt.textContent = typeof m === 'string' ? modelId : (m.label || modelId);
              if (modelId === statusData.defaultModel) opt.selected = true;
              select.appendChild(opt);
            }
          }
          renderMcpTable();
        }

        if (toolsData.ok) {
          state.tools = Array.isArray(toolsData.tools) ? toolsData.tools : [];
          document.getElementById('nav-tools-count').textContent = String(state.tools.length);
          document.getElementById('kpi-tools').textContent = String(state.tools.length);
          renderToolsTable();
        }

        state.manifestLoaded = true;
        state.lastManifest = manifestData.ok ? manifestData.manifest : null;
        renderManifest(state.lastManifest);
      } catch (err) {
        state.lastStatusData = null;
        state.lastStatusError = err && err.message ? err.message : '__UNREACHABLE__';
        renderStatusKpis();
      }
    }

    function renderManifest(manifest) {
      const kpiBundle = document.getElementById('kpi-bundle');
      const kpiBundleMeta = document.getElementById('kpi-bundle-meta');
      const details = document.getElementById('manifest-details');
      details.replaceChildren();

      if (!manifest) {
        kpiBundle.textContent = t('overview.kpi.bundleNotBuilt');
        kpiBundle.className = 'kpi-value tone-warn';
        kpiBundleMeta.textContent = t('overview.kpi.bundleNotBuiltMeta');
        details.textContent = t('overview.manifest.notFound');
        return;
      }

      kpiBundle.textContent = t('overview.kpi.bundleBuilt');
      kpiBundle.className = 'kpi-value tone-ok';
      kpiBundleMeta.textContent = t('overview.kpi.bundleBuiltMeta', {
        manifestVersion: manifest.manifest_version,
        version: manifest.version || '1.0.0',
      });

      const lines = [
        [
          t('overview.manifest.versionLabel'),
          t('overview.manifest.versionValue', {
            manifestVersion: manifest.manifest_version,
            version: manifest.version || '',
          }),
        ],
        [
          t('overview.manifest.targetSiteLabel'),
          ((manifest.content_scripts && manifest.content_scripts[0] && manifest.content_scripts[0].matches) || []).join(', '),
        ],
        [
          t('overview.manifest.localHostsLabel'),
          (manifest.host_permissions || []).filter((h) => h.includes('aistudio') || h.includes('127.0.0.1') || h.includes('localhost')).join(' · '),
        ],
      ];

      const list = document.createElement('div');
      list.style.display = 'grid';
      list.style.gap = '10px';
      for (const [label, val] of lines) {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.gap = '12px';
        row.style.paddingBottom = '10px';
        row.style.borderBottom = '1px solid var(--border)';
        const l = document.createElement('span');
        l.className = 'muted';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'mono';
        v.style.textAlign = 'right';
        v.textContent = val || '-';
        row.append(l, v);
        list.appendChild(row);
      }
      details.appendChild(list);
    }

    function renderToolsTable() {
      const tbody = document.getElementById('tools-tbody');
      tbody.replaceChildren();
      const query = state.toolSearch.trim().toLowerCase();
      const filtered = state.tools.filter((tool) => {
        if (state.toolFilter === 'readonly' && tool.requiresApproval) return false;
        if (state.toolFilter === 'approval' && !tool.requiresApproval) return false;
        if (query) {
          const localizedDesc = getLocalizedToolDescription(tool);
          const hay = (tool.name + ' ' + localizedDesc + ' ' + (tool.description || '')).toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      document.getElementById('tools-table-meta').textContent = t('tools.table.countFiltered', {
        filtered: filtered.length,
        total: state.tools.length,
      });

      if (filtered.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.className = 'empty-box';
        td.textContent = t('tools.table.empty');
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      for (const tool of filtered) {
        const tr = document.createElement('tr');

        const tdName = document.createElement('td');
        tdName.className = 'mono';
        tdName.style.fontWeight = '600';
        tdName.textContent = tool.name;

        const tdDesc = document.createElement('td');
        tdDesc.style.color = 'var(--text-secondary)';
        tdDesc.textContent = getLocalizedToolDescription(tool);

        const tdPolicy = document.createElement('td');
        tdPolicy.className = tool.requiresApproval ? 'tone-warn' : 'tone-ok';
        tdPolicy.style.fontSize = '12px';
        tdPolicy.style.fontWeight = '600';
        tdPolicy.style.whiteSpace = 'nowrap';
        tdPolicy.textContent = t(tool.requiresApproval ? 'tools.table.policyApproval' : 'tools.table.policyReadonly');

        const tdAct = document.createElement('td');
        tdAct.className = 'text-right';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm';
        btn.textContent = t('tools.table.runBtn');
        btn.addEventListener('click', () => openToolRunner(tool));
        tdAct.appendChild(btn);

        tr.append(tdName, tdDesc, tdPolicy, tdAct);
        tbody.appendChild(tr);
      }
    }

    function updateToolRunnerLabels() {
      if (!state.selectedTool) return;
      document.getElementById('tool-runner-title').textContent = t('tools.runner.titleWithTool', {
        name: state.selectedTool.name,
      });
      document.getElementById('tool-runner-policy').textContent = t(
        state.selectedTool.requiresApproval
          ? 'tools.runner.policyApproval'
          : 'tools.runner.policyReadonly',
      );
    }

    function openToolRunner(tool) {
      state.selectedTool = tool;
      const panel = document.getElementById('tool-runner-panel');
      panel.style.display = 'block';
      updateToolRunnerLabels();
      const defaultArgs = tool.name === 'local_workspace_list'
        ? { path: '.' }
        : tool.name === 'local_workspace_read'
          ? { path: 'package.json' }
          : {};
      document.getElementById('tool-runner-args').value = JSON.stringify(defaultArgs, null, 2);
      const out = document.getElementById('tool-runner-output');
      out.style.display = 'none';
      out.textContent = '';
    }

    function renderMcpTable() {
      const tbody = document.getElementById('mcp-tbody');
      tbody.replaceChildren();
      document.getElementById('mcp-table-meta').textContent = t('mcp.registered.count', {
        count: state.mcpServers.length,
      });

      if (state.mcpServers.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.className = 'empty-box';
        td.textContent = t('mcp.registered.empty');
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      for (const srv of state.mcpServers) {
        const tr = document.createElement('tr');

        const tdName = document.createElement('td');
        const nameLine = document.createElement('div');
        nameLine.style.fontWeight = '600';
        nameLine.textContent = srv.name;
        const targetLine = document.createElement('div');
        targetLine.className = 'mono muted';
        targetLine.textContent = srv.url || srv.command || srv.id;
        tdName.append(nameLine, targetLine);

        const tdTransport = document.createElement('td');
        const modeLine = document.createElement('div');
        modeLine.style.fontSize = '12px';
        modeLine.style.fontWeight = '600';
        modeLine.className = srv.readOnly ? 'tone-ok' : 'tone-warn';
        modeLine.textContent = t(srv.readOnly ? 'mcp.registered.modeReadonly' : 'mcp.registered.modeApproval');
        const transportLine = document.createElement('div');
        transportLine.className = 'mono muted';
        const authHint = srv.hasHeaders
          ? t('mcp.registered.authHeaderHint')
          : (srv.hasEnv ? t('mcp.registered.envVarsHint') : '');
        transportLine.textContent = srv.transport + authHint;
        tdTransport.append(modeLine, transportLine);

        const tdStatus = document.createElement('td');
        const statusLine = document.createElement('div');
        statusLine.style.fontSize = '12px';
        statusLine.style.fontWeight = '600';
        statusLine.className = srv.connected ? 'tone-ok' : 'tone-warn';
        const toolCount = typeof srv.toolCount === 'number' ? srv.toolCount : 0;
        const blocked = typeof srv.filteredWriteToolCount === 'number' ? srv.filteredWriteToolCount : 0;
        const statusLabel = t(srv.connected ? 'mcp.registered.statusConnected' : 'mcp.registered.statusDisconnected');
        statusLine.textContent = blocked > 0
          ? t('mcp.registered.statusSummaryBlocked', { status: statusLabel, toolCount, blocked })
          : t('mcp.registered.statusSummary', { status: statusLabel, toolCount });
        tdStatus.appendChild(statusLine);
        if (srv.lastError) {
          const errLine = document.createElement('div');
          errLine.className = 'muted';
          errLine.style.color = 'var(--danger)';
          errLine.textContent = srv.lastError;
          tdStatus.appendChild(errLine);
        }

        const tdAct = document.createElement('td');
        tdAct.className = 'text-right';
        const actions = document.createElement('div');
        actions.className = 'row';
        actions.style.justifyContent = 'flex-end';

        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'btn btn-sm';
        refreshBtn.textContent = t('mcp.registered.refreshBtn');
        refreshBtn.onclick = async () => {
          await apiFetch('/api/mcp/servers/' + encodeURIComponent(srv.id) + '/refresh', { method: 'POST' });
          showToast(t('toast.mcpRefreshed', { name: srv.name }));
          await loadAll();
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-sm btn-danger';
        delBtn.textContent = t('mcp.registered.removeBtn');
        delBtn.onclick = async () => {
          await apiFetch('/api/mcp/servers/' + encodeURIComponent(srv.id), { method: 'DELETE' });
          showToast(t('toast.mcpRemoved', { name: srv.name }));
          await loadAll();
          scheduleGdriveAutoSync('mcp_removed');
        };

        actions.append(refreshBtn, delBtn);
        tdAct.appendChild(actions);
        tr.append(tdName, tdTransport, tdStatus, tdAct);
        tbody.appendChild(tr);
      }
    }

    function renderMessages() {
      const container = document.getElementById('messages');
      container.replaceChildren();
      if (state.messages.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-box';
        empty.textContent = t('playground.empty');
        container.appendChild(empty);
        return;
      }
      for (const msg of state.messages) {
        const div = document.createElement('div');
        div.className = 'msg ' + msg.role;
        const meta = document.createElement('div');
        meta.className = 'msg-meta';
        meta.textContent = t(msg.role === 'user' ? 'playground.role.user' : 'playground.role.assistant');
        div.appendChild(meta);

        if (msg.thought) {
          const th = document.createElement('div');
          th.className = 'msg-thought';
          th.textContent = msg.thought;
          div.appendChild(th);
        }

        const body = document.createElement('div');
        body.textContent = msg.content || (msg.streaming ? t('playground.thinking') : '');
        div.appendChild(body);

        if (msg.tools && msg.tools.length > 0) {
          for (const toolEntry of msg.tools) {
            const tb = document.createElement('div');
            tb.className = 'tool-trace';
            tb.textContent = '[' + toolEntry.status + '] ' + toolEntry.name + (toolEntry.summary ? ' — ' + toolEntry.summary : '');
            div.appendChild(tb);
          }
        }
        container.appendChild(div);
      }
      container.scrollTop = container.scrollHeight;
    }

    function renderApprovals() {
      const wrap = document.getElementById('approval-container');
      wrap.replaceChildren();
      if (state.pendingApprovals.length === 0) return;

      const box = document.createElement('div');
      box.className = 'notice';
      const left = document.createElement('div');
      const title = document.createElement('div');
      title.style.fontWeight = '600';
      title.style.color = 'var(--text)';
      title.textContent = t('playground.approvalTitle');
      left.appendChild(title);
      for (const call of state.pendingApprovals) {
        const line = document.createElement('div');
        line.className = 'mono muted';
        line.textContent = call.name + '(' + JSON.stringify(call.arguments || {}) + ')';
        left.appendChild(line);
      }

      const actions = document.createElement('div');
      actions.className = 'row';
      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'btn btn-primary btn-sm';
      approveBtn.textContent = t('playground.approveBtn');
      approveBtn.onclick = () => {
        const calls = state.pendingApprovals.slice();
        state.pendingApprovals = [];
        renderApprovals();
        void startStream(calls);
      };
      const denyBtn = document.createElement('button');
      denyBtn.type = 'button';
      denyBtn.className = 'btn btn-danger btn-sm';
      denyBtn.textContent = t('playground.denyBtn');
      denyBtn.onclick = () => {
        state.pendingApprovals = [];
        renderApprovals();
      };
      actions.append(approveBtn, denyBtn);
      box.append(left, actions);
      wrap.appendChild(box);
    }

    async function startStream(approvedCalls) {
      if (state.streaming) return;
      state.streaming = true;
      const requestId = 'preview_' + Date.now();
      state.activeRequestId = requestId;
      document.getElementById('send-btn').disabled = true;
      document.getElementById('stop-btn').style.display = 'inline-flex';

      const assistantMsg = { role: 'assistant', content: '', thought: '', tools: [], streaming: true };
      state.messages.push(assistantMsg);
      renderMessages();

      try {
        const history = state.messages
          .slice(0, -1)
          .map((m) => ({ role: m.role, content: m.content }));

        const res = await apiFetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            messages: history,
            model: document.getElementById('model-select').value,
            thinkingLevel: document.getElementById('thinking-select').value,
            enableLocalTools: document.getElementById('tools-toggle').checked,
            approvedCalls: approvedCalls && approvedCalls.length ? approvedCalls : undefined,
          }),
        });

        if (!res.ok || !res.body) {
          assistantMsg.content = t('playground.err.requestFailed', { error: await res.text() });
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\\r?\\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              const raw = line.slice(5).trim();
              if (!raw) continue;
              const payload = JSON.parse(raw);
              if ((currentEvent === 'text' || currentEvent === 'delta') && typeof payload.text === 'string') {
                assistantMsg.content += payload.text;
              } else if ((currentEvent === 'reasoning' || currentEvent === 'thought') && typeof payload.text === 'string') {
                assistantMsg.thought += payload.text;
              } else if (currentEvent === 'tool_call' || currentEvent === 'tool_start') {
                assistantMsg.tools.push({ id: payload.callId, name: payload.name, status: 'running', summary: '' });
              } else if (currentEvent === 'tool_result') {
                const entry = assistantMsg.tools.find((item) => item.id === payload.callId);
                const textSummary = typeof payload.summary === 'string' && payload.summary
                  ? payload.summary
                  : (typeof payload.detail === 'string'
                    ? payload.detail.slice(0, 140)
                    : (typeof payload.output === 'string' ? payload.output.slice(0, 140) : (payload.error || '')));
                if (entry) {
                  entry.status = payload.ok ? 'done' : 'error';
                  entry.summary = textSummary;
                } else {
                  assistantMsg.tools.push({ id: payload.callId, name: payload.name || 'tool', status: payload.ok ? 'done' : 'error', summary: textSummary });
                }
              } else if (currentEvent === 'tool_approval_required' || currentEvent === 'approval_required') {
                state.pendingApprovals.push({
                  callId: payload.callId,
                  name: payload.name,
                  arguments: payload.arguments || {},
                });
                renderApprovals();
              } else if (currentEvent === 'error') {
                assistantMsg.content += (assistantMsg.content ? '\\n\\n' : '')
                  + t('playground.err.streamPrefix', { error: payload.error || t('playground.err.unknown') });
              }
              renderMessages();
            }
          }
        }
      } catch (err) {
        assistantMsg.content = t('playground.err.streamError', {
          error: err && err.message ? err.message : String(err),
        });
      } finally {
        assistantMsg.streaming = false;
        state.streaming = false;
        state.activeRequestId = null;
        document.getElementById('send-btn').disabled = false;
        document.getElementById('stop-btn').style.display = 'none';
        renderMessages();
      }
    }

    document.getElementById('refresh-all-btn').addEventListener('click', async () => {
      await loadAll();
      showToast(t('toast.statusRefreshed'));
    });

    document.getElementById('copy-setup-btn').addEventListener('click', async () => {
      const text = document.getElementById('setup-commands').textContent || '';
      await navigator.clipboard.writeText(text);
      showToast(t('toast.copiedCommands'));
    });

    document.getElementById('run-list-tool-btn').addEventListener('click', async () => {
      const targetPath = document.getElementById('quick-path-input').value.trim() || '.';
      const out = document.getElementById('quick-tool-output');
      state.quickToolOutputPristine = false;
      out.textContent = t('autoloop.runner.running');
      const res = await apiFetch('/api/tools/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'local_workspace_list',
          arguments: { path: targetPath },
          approved: false,
        }),
      });
      const data = await res.json();
      if (data.ok && data.result) {
        const r = data.result;
        out.textContent = '<tool_result name="local_workspace_list" status="' + (r.ok ? 'ok' : 'error') + '">\\n'
          + (r.detail || r.summary) + '\\n</tool_result>';
      } else {
        out.textContent = t('autoloop.runner.failed', { error: data.error || t('autoloop.runner.defaultError') });
      }
    });

    for (const seg of document.querySelectorAll('.seg-btn[data-tool-filter]')) {
      seg.addEventListener('click', () => {
        state.toolFilter = seg.dataset.toolFilter;
        for (const s of document.querySelectorAll('.seg-btn[data-tool-filter]')) {
          s.classList.toggle('active', s === seg);
        }
        renderToolsTable();
      });
    }

    document.getElementById('tool-search-input').addEventListener('input', (e) => {
      state.toolSearch = e.target.value;
      renderToolsTable();
    });

    document.getElementById('close-runner-btn').addEventListener('click', () => {
      document.getElementById('tool-runner-panel').style.display = 'none';
      state.selectedTool = null;
    });

    document.getElementById('execute-runner-btn').addEventListener('click', async () => {
      if (!state.selectedTool) return;
      const out = document.getElementById('tool-runner-output');
      let args = {};
      try {
        args = JSON.parse(document.getElementById('tool-runner-args').value || '{}');
      } catch (err) {
        out.style.display = 'block';
        out.textContent = t('tools.runner.invalidJson', { error: err && err.message ? err.message : String(err) });
        return;
      }
      out.style.display = 'block';
      out.textContent = t('tools.runner.executing', { name: state.selectedTool.name });
      const res = await apiFetch('/api/tools/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: state.selectedTool.name,
          arguments: args,
          approved: true,
        }),
      });
      const data = await res.json();
      if (data.ok && data.result) {
        out.textContent = data.result.detail || data.result.summary || t('tools.runner.completed');
      } else {
        out.textContent = t('tools.runner.error', { error: data.error || t('tools.runner.defaultError') });
      }
    });

    document.getElementById('mcp-transport').addEventListener('change', syncMcpTransportFields);

    document.getElementById('mcp-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('mcp-name').value.trim();
      const transport = document.getElementById('mcp-transport').value;
      const commandOrUrl = document.getElementById('mcp-command').value.trim();
      const argsRaw = document.getElementById('mcp-args').value.trim();
      const authHeaderRaw = document.getElementById('mcp-auth-header').value.trim();
      const envRaw = document.getElementById('mcp-env').value.trim();
      const readOnly = document.getElementById('mcp-readonly').checked;

      const headers = {};
      if (transport === 'http' && authHeaderRaw) {
        const colonIdx = authHeaderRaw.indexOf(':');
        if (colonIdx > 0 && !authHeaderRaw.toLowerCase().startsWith('bearer ')) {
          const key = authHeaderRaw.slice(0, colonIdx).trim();
          const val = authHeaderRaw.slice(colonIdx + 1).trim();
          if (key && val) headers[key] = val;
        } else {
          headers.Authorization = authHeaderRaw.toLowerCase().startsWith('bearer ')
            ? authHeaderRaw
            : ('Bearer ' + authHeaderRaw);
        }
      }

      const env = {};
      if (transport === 'stdio' && envRaw) {
        for (const line of envRaw.split(/\\r?\\n/)) {
          const trimmed = line.trim();
          const eq = trimmed.indexOf('=');
          if (eq > 0) {
            const k = trimmed.slice(0, eq).trim();
            const v = trimmed.slice(eq + 1).trim();
            if (k) env[k] = v;
          }
        }
      }

      const payload = transport === 'stdio'
        ? {
            name,
            transport,
            command: commandOrUrl,
            args: argsRaw ? argsRaw.split(/\\s+/) : [],
            env: Object.keys(env).length > 0 ? env : undefined,
            readOnly,
            requireApproval: !readOnly,
          }
        : {
            name,
            transport,
            url: commandOrUrl,
            headers: Object.keys(headers).length > 0 ? headers : undefined,
            readOnly,
            requireApproval: !readOnly,
          };

      const res = await apiFetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.ok) {
        state.selectedPresetId = null;
        document.getElementById('mcp-form').reset();
        document.getElementById('mcp-readonly').checked = true;
        document.getElementById('mcp-auth-header').placeholder = t('mcp.form.authPlaceholder');
        syncMcpTransportFields();
        showToast(t(readOnly ? 'toast.mcpRegisteredReadonly' : 'toast.mcpRegistered', { name }));
        await loadAll();
        scheduleGdriveAutoSync('mcp_added');
      } else {
        showToast(data.error || t('toast.mcpAddFailed'));
      }
    });

    document.getElementById('chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('prompt-input');
      const text = input.value.trim();
      if (!text || state.streaming) return;
      input.value = '';
      state.pendingApprovals = [];
      renderApprovals();
      state.messages.push({ role: 'user', content: text });
      renderMessages();
      void startStream();
    });

    document.getElementById('stop-btn').addEventListener('click', async () => {
      if (!state.activeRequestId) return;
      await apiFetch('/api/chat/abort', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: state.activeRequestId }),
      });
    });

    document.getElementById('clear-btn').addEventListener('click', () => {
      state.messages = [];
      state.pendingApprovals = [];
      renderApprovals();
      renderMessages();
    });

    /* --- Confirmation Modal Helper --- */
    let confirmResolver = null;
    function askConfirm(title, message, confirmLabel, danger) {
      return new Promise((resolve) => {
        confirmResolver = resolve;
        document.getElementById('confirm-modal-title').textContent = title;
        document.getElementById('confirm-modal-body').textContent = message;
        const okBtn = document.getElementById('confirm-modal-ok');
        okBtn.textContent = confirmLabel || t('modal.confirm');
        okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
        document.getElementById('confirm-modal').classList.add('open');
      });
    }
    function closeConfirm(result) {
      document.getElementById('confirm-modal').classList.remove('open');
      if (confirmResolver) {
        const fn = confirmResolver;
        confirmResolver = null;
        fn(result);
      }
    }
    document.getElementById('confirm-modal-cancel').addEventListener('click', () => closeConfirm(false));
    document.getElementById('confirm-modal-ok').addEventListener('click', () => closeConfirm(true));

    /* --- Google Drive Auto-Sync (Firebase Auth, in-memory token cache ONLY) --- */
    const GDRIVE_BACKUP_FILENAME = 'aistudio-pp-workspace-sync.json';
    const GDRIVE_AUTOSYNC_PREF_KEY = 'aistudio_pp_console_gdrive_autosync';
    let gdriveFirebaseConfig = null;
    let gdriveScope = 'https://www.googleapis.com/auth/drive.appdata';
    let gdriveAuthInstance = null;
    let gdriveFirebaseMods = null;
    let gdriveIsSigningIn = false;
    let cachedDriveAccessToken = null;
    let gdriveUser = null;
    let gdriveRemoteFile = null;
    let gdriveAutoSyncTimer = null;
    let gdrivePeriodicTimer = null;

    function isGdriveAutoSyncEnabled() {
      const toggle = document.getElementById('gdrive-autosync-toggle');
      return toggle ? toggle.checked : true;
    }

    function setGdriveAuthNotice(msg) {
      const box = document.getElementById('gdrive-auth-notice');
      if (!msg) {
        box.style.display = 'none';
        box.textContent = '';
      } else {
        box.style.display = 'flex';
        box.textContent = msg;
      }
    }

    function setGdriveStatusNotice(msg) {
      const box = document.getElementById('gdrive-status-notice');
      if (!msg) {
        box.style.display = 'none';
        box.textContent = '';
      } else {
        box.style.display = 'flex';
        box.textContent = msg;
      }
    }

    function updateGdriveUiState() {
      const signedIn = Boolean(gdriveUser && cachedDriveAccessToken);
      document.getElementById('gdrive-signed-out').style.display = signedIn ? 'none' : 'block';
      document.getElementById('gdrive-signed-in').style.display = signedIn ? 'grid' : 'none';
      document.getElementById('nav-gdrive-state').textContent = signedIn
        ? t(isGdriveAutoSyncEnabled() ? 'gdrive.nav.auto' : 'gdrive.nav.on')
        : t('gdrive.nav.off');

      if (signedIn && gdriveUser) {
        document.getElementById('gdrive-user-name').textContent = gdriveUser.displayName || t('gdrive.signedIn.fallbackAccount');
        document.getElementById('gdrive-user-email').textContent = gdriveUser.email || '';
      }
    }

    function renderGdriveRemoteState(loading) {
      state.gdriveRemoteLoading = Boolean(loading);
      const box = document.getElementById('gdrive-remote-state');
      const delBtn = document.getElementById('gdrive-delete-btn');
      box.replaceChildren();
      if (loading) {
        box.textContent = t('gdrive.remote.fetching');
        delBtn.style.display = 'none';
        return;
      }
      if (!gdriveRemoteFile) {
        box.textContent = t('gdrive.remote.empty');
        delBtn.style.display = 'none';
        return;
      }
      delBtn.style.display = 'inline-flex';
      const rows = [
        [t('gdrive.remote.fileLabel'), gdriveRemoteFile.name],
        [t('gdrive.remote.updatedLabel'), gdriveRemoteFile.modifiedTime ? new Date(gdriveRemoteFile.modifiedTime).toLocaleString(state.locale) : '-'],
        [t('gdrive.remote.sizeLabel'), gdriveRemoteFile.size ? t('gdrive.remote.sizeBytes', { size: gdriveRemoteFile.size }) : '-'],
      ];
      const list = document.createElement('div');
      list.style.display = 'grid';
      list.style.gap = '10px';
      for (const [label, val] of rows) {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.gap = '12px';
        row.style.paddingBottom = '8px';
        row.style.borderBottom = '1px solid var(--border)';
        const l = document.createElement('span');
        l.className = 'muted';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'mono';
        v.textContent = val;
        row.append(l, v);
        list.appendChild(row);
      }
      box.appendChild(list);
    }

    async function driveFetch(url, options) {
      if (!cachedDriveAccessToken) {
        throw new Error(t('gdrive.err.sessionExpired'));
      }
      const res = await fetch(url, Object.assign({}, options || {}, {
        headers: Object.assign(
          { Authorization: 'Bearer ' + cachedDriveAccessToken },
          (options && options.headers) || {},
        ),
      }));
      if (res.status === 401) {
        cachedDriveAccessToken = null;
        gdriveUser = null;
        updateGdriveUiState();
        setGdriveAuthNotice(t('gdrive.err.sessionExpiredNotice'));
        throw new Error(t('gdrive.err.sessionExpired401'));
      }
      return res;
    }

    async function refreshGdriveBackupMeta() {
      if (!cachedDriveAccessToken) return;
      renderGdriveRemoteState(true);
      try {
        const params = new URLSearchParams({
          spaces: 'appDataFolder',
          fields: 'files(id,name,modifiedTime,size)',
          q: "name = '" + GDRIVE_BACKUP_FILENAME + "' and trashed = false",
          pageSize: '10',
        });
        const res = await driveFetch('https://www.googleapis.com/drive/v3/files?' + params.toString(), { method: 'GET' });
        if (!res.ok) throw new Error(t('gdrive.err.queryFailed', { status: res.status }));
        const data = await res.json();
        gdriveRemoteFile = Array.isArray(data.files) && data.files.length > 0 ? data.files[0] : null;
        renderGdriveRemoteState(false);
      } catch (err) {
        state.gdriveRemoteLoading = false;
        document.getElementById('gdrive-remote-state').textContent = t('gdrive.err.unableToRead', {
          error: err && err.message ? err.message : String(err),
        });
      }
    }

    async function uploadWorkspaceSnapshotToDrive(isAutomatic) {
      if (!cachedDriveAccessToken) return;
      const snapRes = await apiFetch('/api/sync/workspace-snapshot');
      const snapData = await snapRes.json();
      if (!snapData.ok || !snapData.snapshot) {
        throw new Error(snapData.error || t('gdrive.err.captureFailed'));
      }
      const content = JSON.stringify(snapData.snapshot, null, 2);
      if (gdriveRemoteFile && gdriveRemoteFile.id) {
        const res = await driveFetch(
          'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(gdriveRemoteFile.id) + '?uploadType=media',
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: content,
          },
        );
        if (!res.ok) throw new Error(t('gdrive.err.uploadFailed', { status: res.status }));
      } else {
        const boundary = 'aistudio_pp_drive_sync';
        const body = '--' + boundary + '\\r\\n'
          + 'Content-Type: application/json; charset=UTF-8\\r\\n\\r\\n'
          + JSON.stringify({ name: GDRIVE_BACKUP_FILENAME, parents: ['appDataFolder'] })
          + '\\r\\n--' + boundary + '\\r\\n'
          + 'Content-Type: application/json; charset=utf-8\\r\\n\\r\\n'
          + content
          + '\\r\\n--' + boundary + '--';
        const res = await driveFetch(
          'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
          {
            method: 'POST',
            headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
            body,
          },
        );
        if (!res.ok) throw new Error(t('gdrive.err.createFailed', { status: res.status }));
      }
      await refreshGdriveBackupMeta();
      const label = t(isAutomatic ? 'gdrive.status.autoSynced' : 'gdrive.status.manualSynced');
      setGdriveStatusNotice(t('gdrive.status.syncedAt', { label, time: new Date().toLocaleTimeString(state.locale) }));
      showToast(label);
    }

    function scheduleGdriveAutoSync(reason) {
      if (!cachedDriveAccessToken || !isGdriveAutoSyncEnabled()) return;
      if (gdriveAutoSyncTimer) clearTimeout(gdriveAutoSyncTimer);
      gdriveAutoSyncTimer = setTimeout(() => {
        gdriveAutoSyncTimer = null;
        void uploadWorkspaceSnapshotToDrive(true).catch((err) => {
          setGdriveStatusNotice(t('gdrive.err.autoSyncFailed', {
            reason,
            error: err && err.message ? err.message : String(err),
          }));
        });
      }, 2500);
    }

    async function ensureFirebaseAuthReady() {
      if (gdriveAuthInstance && gdriveFirebaseMods) return true;
      const cfgRes = await apiFetch('/api/gdrive/config');
      const cfgData = await cfgRes.json();
      if (!cfgData.ok || !cfgData.configured || !cfgData.firebaseConfig) {
        setGdriveAuthNotice(t('gdrive.err.notConfigured'));
        return false;
      }
      gdriveFirebaseConfig = cfgData.firebaseConfig;
      gdriveScope = cfgData.scope || 'https://www.googleapis.com/auth/drive.appdata';
      const [appMod, authMod] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
      ]);
      const app = appMod.getApps().length > 0 ? appMod.getApp() : appMod.initializeApp(gdriveFirebaseConfig);
      gdriveAuthInstance = authMod.getAuth(app);
      gdriveFirebaseMods = authMod;
      authMod.onAuthStateChanged(gdriveAuthInstance, (user) => {
        if (!user) {
          cachedDriveAccessToken = null;
          gdriveUser = null;
          gdriveRemoteFile = null;
          updateGdriveUiState();
        } else if (!cachedDriveAccessToken && !gdriveIsSigningIn) {
          cachedDriveAccessToken = null;
          gdriveUser = null;
          updateGdriveUiState();
        }
      });
      return true;
    }

    document.getElementById('gdrive-signin-btn').addEventListener('click', async () => {
      const btn = document.getElementById('gdrive-signin-btn');
      btn.disabled = true;
      setGdriveAuthNotice('');
      try {
        const ready = await ensureFirebaseAuthReady();
        if (!ready) return;
        gdriveIsSigningIn = true;
        const provider = new gdriveFirebaseMods.GoogleAuthProvider();
        provider.addScope(gdriveScope);
        const result = await gdriveFirebaseMods.signInWithPopup(gdriveAuthInstance, provider);
        const credential = gdriveFirebaseMods.GoogleAuthProvider.credentialFromResult(result);
        if (!credential || !credential.accessToken) {
          throw new Error(t('gdrive.err.noAccessToken'));
        }
        cachedDriveAccessToken = credential.accessToken;
        gdriveUser = result.user;
        updateGdriveUiState();
        await refreshGdriveBackupMeta();
        if (gdrivePeriodicTimer) clearInterval(gdrivePeriodicTimer);
        gdrivePeriodicTimer = setInterval(() => {
          if (cachedDriveAccessToken && isGdriveAutoSyncEnabled()) {
            void uploadWorkspaceSnapshotToDrive(true).catch(() => undefined);
          }
        }, 15 * 60 * 1000);
        showToast(t('toast.gdriveConnected'));
      } catch (err) {
        setGdriveAuthNotice(t('gdrive.err.signInBlocked', {
          error: err && err.message ? err.message : String(err),
        }));
      } finally {
        gdriveIsSigningIn = false;
        btn.disabled = false;
      }
    });

    document.getElementById('gdrive-signout-btn').addEventListener('click', async () => {
      if (gdrivePeriodicTimer) {
        clearInterval(gdrivePeriodicTimer);
        gdrivePeriodicTimer = null;
      }
      cachedDriveAccessToken = null;
      gdriveUser = null;
      gdriveRemoteFile = null;
      if (gdriveAuthInstance) {
        await gdriveAuthInstance.signOut().catch(() => undefined);
      }
      updateGdriveUiState();
      showToast(t('toast.gdriveSignedOut'));
    });

    document.getElementById('gdrive-autosync-toggle').addEventListener('change', (e) => {
      try {
        localStorage.setItem(GDRIVE_AUTOSYNC_PREF_KEY, e.target.checked ? '1' : '0');
      } catch {}
      updateGdriveUiState();
      showToast(t(e.target.checked ? 'toast.gdriveAutoSyncEnabled' : 'toast.gdriveAutoSyncPaused'));
    });

    document.getElementById('gdrive-refresh-btn').addEventListener('click', () => {
      void refreshGdriveBackupMeta();
    });

    document.getElementById('gdrive-sync-now-btn').addEventListener('click', async () => {
      const actionMsg = t(
        gdriveRemoteFile ? 'gdrive.confirm.syncOverwrite' : 'gdrive.confirm.syncCreate',
        { filename: GDRIVE_BACKUP_FILENAME },
      );
      const confirmed = await askConfirm(
        t('gdrive.confirm.syncTitle'),
        actionMsg,
        t('gdrive.confirm.syncBtn'),
        false,
      );
      if (!confirmed) return;
      try {
        await uploadWorkspaceSnapshotToDrive(false);
      } catch (err) {
        setGdriveStatusNotice(t('gdrive.err.syncFailed', {
          error: err && err.message ? err.message : String(err),
        }));
      }
    });

    document.getElementById('gdrive-restore-btn').addEventListener('click', async () => {
      if (!gdriveRemoteFile || !gdriveRemoteFile.id) {
        showToast(t('toast.gdriveNoBackup'));
        return;
      }
      try {
        const res = await driveFetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(gdriveRemoteFile.id) + '?alt=media',
          { method: 'GET' },
        );
        if (!res.ok) throw new Error(t('gdrive.err.downloadFailed', { status: res.status }));
        const snapshot = await res.json();
        const servers = Array.isArray(snapshot && snapshot.mcpServers) ? snapshot.mcpServers : [];
        const confirmed = await askConfirm(
          t('gdrive.confirm.restoreTitle'),
          t('gdrive.confirm.restoreBody', { count: servers.length, filename: GDRIVE_BACKUP_FILENAME }),
          t('gdrive.confirm.restoreBtn'),
          false,
        );
        if (!confirmed) return;
        const restoreRes = await apiFetch('/api/sync/workspace-restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mcpServers: servers }),
        });
        const restoreData = await restoreRes.json();
        if (!restoreData.ok) throw new Error(restoreData.error || t('gdrive.err.restoreDefault'));
        setGdriveStatusNotice(t('gdrive.status.restoredCount', { count: restoreData.restoredCount }));
        showToast(t('toast.gdriveRestored'));
        await loadAll();
      } catch (err) {
        setGdriveStatusNotice(t('gdrive.err.restoreFailed', {
          error: err && err.message ? err.message : String(err),
        }));
      }
    });

    document.getElementById('gdrive-delete-btn').addEventListener('click', async () => {
      if (!gdriveRemoteFile || !gdriveRemoteFile.id) return;
      const confirmed = await askConfirm(
        t('gdrive.confirm.deleteTitle'),
        t('gdrive.confirm.deleteBody', { filename: GDRIVE_BACKUP_FILENAME }),
        t('gdrive.confirm.deleteBtn'),
        true,
      );
      if (!confirmed) return;
      try {
        const res = await driveFetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(gdriveRemoteFile.id),
          { method: 'DELETE' },
        );
        if (!res.ok && res.status !== 204) throw new Error(t('gdrive.err.deleteHttpFailed', { status: res.status }));
        gdriveRemoteFile = null;
        renderGdriveRemoteState(false);
        setGdriveStatusNotice(t('gdrive.status.deleted'));
        showToast(t('toast.gdriveDeleted'));
      } catch (err) {
        setGdriveStatusNotice(t('gdrive.err.deleteFailed', {
          error: err && err.message ? err.message : String(err),
        }));
      }
    });

    function applyLocale(locale, persist) {
      const normalized = normalizeLocale(locale);
      state.locale = normalized;
      if (persist !== false) {
        try {
          localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
        } catch {}
      }
      document.documentElement.lang = normalized;
      document.title = t('doc.title');

      for (const el of document.querySelectorAll('[data-i18n]')) {
        const key = el.getAttribute('data-i18n');
        if (key) el.textContent = t(key);
      }
      for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key) el.placeholder = t(key);
      }
      for (const el of document.querySelectorAll('[data-i18n-aria-label]')) {
        const key = el.getAttribute('data-i18n-aria-label');
        if (key) el.setAttribute('aria-label', t(key));
      }

      for (const btn of document.querySelectorAll('.lang-btn')) {
        const active = btn.dataset.lang === normalized;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }

      switchView(state.activeView);
      renderStatusKpis();
      if (state.manifestLoaded) {
        renderManifest(state.lastManifest);
      }
      if (state.quickToolOutputPristine) {
        document.getElementById('quick-tool-output').textContent = t('autoloop.runner.initialOutput');
      }
      syncMcpTransportFields();
      renderMcpPresets();
      renderMcpTable();
      renderToolsTable();
      updateToolRunnerLabels();
      updateGdriveUiState();
      if (gdriveUser && cachedDriveAccessToken) {
        renderGdriveRemoteState(state.gdriveRemoteLoading);
      }
      renderMessages();
      renderApprovals();
    }

    for (const btn of document.querySelectorAll('.lang-btn')) {
      btn.addEventListener('click', () => {
        if (btn.dataset.lang && btn.dataset.lang !== state.locale) {
          applyLocale(btn.dataset.lang, true);
        }
      });
    }

    try {
      const savedPref = localStorage.getItem(GDRIVE_AUTOSYNC_PREF_KEY);
      if (savedPref === '0') {
        document.getElementById('gdrive-autosync-toggle').checked = false;
      }
    } catch {}

    applyLocale(state.locale, false);
    void loadAll();
  </script>
</body>
</html>`;
}

export async function startPreviewServer(): Promise<void> {
  const cwd = process.cwd();
  const baseConfig = loadLocalBackendConfig(cwd);
  const rawPort = Number.parseInt(process.env.PORT ?? '', 10);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;
  const host = (process.env.HOST ?? '').trim() || '0.0.0.0';

  const config: LocalBackendConfig = {
    ...baseConfig,
    port,
  };
  const previewSessionToken = crypto.randomBytes(24).toString('hex');
  const mcpManager = new LocalMcpManager(config.shellRoot);
  await mcpManager.loadFromFile(config.mcpServersFile);
  const activeStreams = new Map<string, AbortController>();

  const server = http.createServer((req, res) => {
    void handleRequest(req, res, {
      cwd,
      host,
      config,
      mcpManager,
      previewSessionToken,
      activeStreams,
    }).catch((error) => {
      if (!res.headersSent) {
        sendJson(
          res,
          500,
          {
            ok: false,
            error: error instanceof Error ? error.message : 'Internal server error.',
          },
          PREVIEW_JSON_HEADERS,
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  console.log(`AI Studio++ dev server listening on http://${host}:${port}`);

  const handleShutdown = () => {
    for (const controller of activeStreams.values()) {
      controller.abort();
    }
    activeStreams.clear();
    mcpManager.shutdownAll();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: {
    cwd: string;
    host: string;
    config: LocalBackendConfig;
    mcpManager: LocalMcpManager;
    previewSessionToken: string;
    activeStreams: Map<string, AbortController>;
  },
): Promise<void> {
  const { cwd, config, mcpManager, previewSessionToken, activeStreams } = ctx;
  const { allowedOrigin, rejected } = resolvePreviewCors(req, config);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Preview-Token');
  } else if (rejected) {
    sendJson(res, 403, { ok: false, error: 'Origin is not permitted.' }, PREVIEW_JSON_HEADERS);
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${config.port}`);
  const pathname = parsedUrl.pathname;

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const html = renderDashboardHtml(previewSessionToken);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(html),
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
    const authorized = isAuthorizedRequest(req, config, previewSessionToken);
    sendJson(res, 200, buildHealthPayload(authorized), PREVIEW_JSON_HEADERS);
    return;
  }

  if (!isAuthorizedRequest(req, config, previewSessionToken)) {
    sendJson(
      res,
      401,
      {
        ok: false,
        error: 'Unauthorized.',
      },
      PREVIEW_JSON_HEADERS,
    );
    return;
  }

  if (req.method === 'GET' && pathname === '/api/manifest') {
    sendJson(res, 200, { ok: true, manifest: readBuiltManifest(cwd) }, PREVIEW_JSON_HEADERS);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/gdrive/config') {
    const firebaseConfig = readFirebaseAppletConfig(cwd);
    sendJson(
      res,
      200,
      {
        ok: true,
        configured: Boolean(firebaseConfig),
        firebaseConfig,
        scope: GDRIVE_APPDATA_SCOPE,
      },
      PREVIEW_JSON_HEADERS,
    );
    return;
  }

  const handled = await handleAuthenticatedApiRoute(req, res, pathname, {
    config,
    mcpManager,
    activeStreams,
    jsonHeaders: PREVIEW_JSON_HEADERS,
  });
  if (handled) return;

  sendJson(
    res,
    404,
    { ok: false, error: `Unknown endpoint: ${req.method} ${pathname}` },
    PREVIEW_JSON_HEADERS,
  );
}

if (isMainModuleUrl(import.meta.url, process.argv[1])) {
  void startPreviewServer().catch((error) => {
    console.error('[AI Studio++ Dev Server] Failed to start:', error);
    process.exit(1);
  });
}
