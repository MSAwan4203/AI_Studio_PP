import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { buildHealthPayload, handleAuthenticatedApiRoute, sendJson } from './api-routes';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import { LocalMcpManager } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';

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

function renderDashboardHtml(previewSessionToken: string): string {
  const escapedToken = JSON.stringify(previewSessionToken);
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
    <aside class="sidebar" aria-label="Workspace navigation">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">A+</span>
        <span>AI Studio++</span>
      </div>

      <nav class="nav">
        <button type="button" class="nav-btn active" data-view="overview">
          <span>Overview</span>
        </button>
        <button type="button" class="nav-btn" data-view="autoloop">
          <span>Keyless Auto-Loop</span>
        </button>
        <button type="button" class="nav-btn" data-view="tools">
          <span>Workspace Tools</span>
          <span id="nav-tools-count" class="nav-count">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="mcp">
          <span>MCP Servers</span>
          <span id="nav-mcp-count" class="nav-count">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="sync">
          <span>Extension Sync</span>
          <span id="nav-sync-state" class="nav-count">Ready</span>
        </button>
        <button type="button" class="nav-btn" data-view="playground">
          <span>Gemini Playground</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-footer-line">
          <span>Backend Port</span>
          <span id="sidebar-port" class="mono">3000</span>
        </div>
        <div class="sidebar-footer-line">
          <span>Target Site</span>
          <span class="mono">aistudio.google.com</span>
        </div>
        <div class="sidebar-footer-line" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--border);font-size:11px;color:var(--text-muted);">
          <span>Apache-2.0 · Adapted from <a href="https://github.com/zhu1090093659/deepseek-pp" target="_blank" rel="noopener noreferrer" style="color:var(--text-secondary);text-decoration:underline;">DeepSeek++</a></span>
        </div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb">
          <span>AI Studio++</span>
          <span aria-hidden="true">/</span>
          <span id="breadcrumb-title" class="breadcrumb-current">Overview</span>
        </div>
        <button type="button" id="refresh-all-btn" class="btn btn-primary">Refresh Status</button>
      </header>

      <main class="main">
        <!-- VIEW 1: OVERVIEW -->
        <section id="view-overview" class="view active">
          <div class="page-head">
            <div>
              <h1 class="page-title">Local Backend &amp; Extension Workspace</h1>
              <p class="page-desc">Open Google AI Studio, pick any model, and start chatting. AI Studio++ automatically syncs your memories, skills, and read-only MCPs (GitHub, Sentry, Cloudflare, or custom) without requiring a Gemini API key.</p>
            </div>
          </div>

          <div class="kpi-strip">
            <div class="kpi-cell">
              <span class="kpi-label">Local Backend</span>
              <span id="kpi-backend" class="kpi-value">Checking...</span>
              <span id="kpi-backend-meta" class="kpi-meta">Waiting for health check</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Zero-Click Auto Mode</span>
              <span id="kpi-keyless" class="kpi-value tone-ok">Ready</span>
              <span id="kpi-keyless-meta" class="kpi-meta">Works with any AI Studio model</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Local &amp; MCP Tools</span>
              <span id="kpi-tools" class="kpi-value">0</span>
              <span id="kpi-tools-meta" class="kpi-meta">0 MCP servers attached</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Chrome Bundle</span>
              <span id="kpi-bundle" class="kpi-value">Checking...</span>
              <span id="kpi-bundle-meta" class="kpi-meta">dist/chrome-mv3</span>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">Quick Start Guide</h2>
                <button type="button" id="copy-setup-btn" class="btn btn-sm">Copy Commands</button>
              </div>
              <div class="panel-body">
                <ol class="step-list">
                  <li class="step-item">
                    <span class="step-num">1</span>
                    <div>
                      <div class="step-title">Start the local backend on your computer</div>
                      <div class="muted">Leave <span class="mono">GEMINI_API_KEY</span> blank in <span class="mono">.env</span> for 100% keyless mode on <span class="mono">aistudio.google.com</span>, or add a key to also enable Side Panel chat.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">2</span>
                    <div>
                      <div class="step-title">Load the unpacked extension in Chrome or Edge</div>
                      <div class="muted">Open <span class="mono">chrome://extensions</span>, enable Developer Mode, click <strong>Load unpacked</strong>, and select <span class="mono">dist/chrome-mv3</span>.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">3</span>
                    <div>
                      <div class="step-title">Pair once, then just open AI Studio &amp; chat</div>
                      <div class="muted">Paste your terminal pairing token once under <strong>Settings &rarr; Local Backend</strong>. After that, open <span class="mono">aistudio.google.com</span>, choose any model, and start chatting — context sync, read-only MCPs, auto-memory, and reusable skills run automatically.</div>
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
                <h2 class="panel-title">Extension Manifest Verification</h2>
              </div>
              <div class="panel-body">
                <div id="manifest-details" class="muted">Loading manifest details...</div>
                <div id="workspace-root-box" class="notice">
                  <span>Workspace root</span>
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
              <h1 class="page-title">Zero-Click Auto-Loop, Memories &amp; Skills</h1>
              <p class="page-desc">Automatically active on every Google AI Studio chat for any model you select — zero API key required.</p>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">What Happens Automatically</h2>
              </div>
              <div class="panel-body">
                <ol class="step-list">
                  <li class="step-item">
                    <span class="step-num">1</span>
                    <div>
                      <div class="step-title">Auto-Synced System Instructions</div>
                      <div class="muted">Whenever you open a new chat on <span class="mono">aistudio.google.com</span>, AI Studio++ automatically populates System Instructions with your Memories, Active Preset, Skills, and local/MCP tool list (skipping if you typed your own custom instructions).</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">2</span>
                    <div>
                      <div class="step-title">Hands-Free Read-Only Tools &amp; MCPs</div>
                      <div class="muted">Read-only workspace tools and <strong>Strict Read-Only</strong> MCP servers (GitHub, Sentry, Cloudflare, custom) execute automatically and return results to AI Studio (up to 8 steps). File writes, shell commands, and write-capable MCPs pause for your explicit click on <strong>Approve &amp; Send Back</strong>.</div>
                    </div>
                  </li>
                  <li class="step-item">
                    <span class="step-num">3</span>
                    <div>
                      <div class="step-title">Auto-Saved Memories &amp; Reusable Skills</div>
                      <div class="muted">As you chat, the model saves durable preferences and project facts via <span class="mono">memory_save</span> and creates reusable slash-command skills via <span class="mono">skill_draft_create</span> whenever you ask or establish a repeatable workflow — saved straight to your Side Panel library.</div>
                    </div>
                  </li>
                </ol>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">Test Keyless Tool Runner Live</h2>
              </div>
              <div class="panel-body">
                <div class="muted">Run a real read-only local workspace tool right now (zero Gemini API key required) and preview the exact XML block returned to Google AI Studio.</div>
                <div class="row">
                  <input id="quick-path-input" class="input" value="." placeholder="Relative path inside workspace (e.g. . or packages)" style="flex:1;" />
                  <button type="button" id="run-list-tool-btn" class="btn btn-primary">Run Workspace List</button>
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
              <h1 class="page-title">Workspace &amp; MCP Tools</h1>
              <p class="page-desc">All local file, shell, and MCP tools currently exposed to Google AI Studio and the extension side panel.</p>
            </div>
            <div class="row">
              <div class="segmented" role="tablist" aria-label="Filter tools by approval policy">
                <button type="button" class="seg-btn active" data-tool-filter="all">All</button>
                <button type="button" class="seg-btn" data-tool-filter="readonly">Read-Only</button>
                <button type="button" class="seg-btn" data-tool-filter="approval">Approval Required</button>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <input id="tool-search-input" class="input" placeholder="Search tools by name or description..." style="max-width:340px;" />
              <span id="tools-table-meta" class="muted">0 tools</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Tool Name</th>
                    <th>Description</th>
                    <th>Policy</th>
                    <th class="text-right">Action</th>
                  </tr>
                </thead>
                <tbody id="tools-tbody"></tbody>
              </table>
            </div>
          </div>

          <div id="tool-runner-panel" class="panel" style="display:none;">
            <div class="panel-head">
              <h2 id="tool-runner-title" class="panel-title">Run Tool</h2>
              <button type="button" id="close-runner-btn" class="btn btn-sm">Close</button>
            </div>
            <div class="panel-body">
              <div class="field">
                <label for="tool-runner-args">JSON Arguments</label>
                <textarea id="tool-runner-args" class="textarea mono">{}</textarea>
              </div>
              <div class="row" style="justify-content:space-between;">
                <span id="tool-runner-policy" class="muted"></span>
                <button type="button" id="execute-runner-btn" class="btn btn-primary">Execute Tool</button>
              </div>
              <pre id="tool-runner-output" class="code" style="display:none;"></pre>
            </div>
          </div>
        </section>

        <!-- VIEW 4: MCP SERVERS -->
        <section id="view-mcp" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title">Read-Only &amp; Custom MCP Servers</h1>
              <p class="page-desc">Connect GitHub, Sentry, Cloudflare, or any custom HTTP/stdio MCP server. Strict Read-Only Mode blocks all mutating or destructive tools and lets safe read-only queries run automatically.</p>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">Registered Servers</h2>
                <span id="mcp-table-meta" class="muted">0 servers</span>
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Server</th>
                      <th>Mode &amp; Transport</th>
                      <th>Status</th>
                      <th class="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody id="mcp-tbody"></tbody>
                </table>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">Add MCP Server</h2>
              </div>
              <div class="panel-body" style="gap:12px;padding:16px 20px;">
                <div class="field">
                  <label>Quick Read-Only Presets</label>
                  <div id="mcp-presets-grid" class="preset-grid"></div>
                </div>
                <form id="mcp-form" style="display:grid;gap:10px;">
                  <div class="field">
                    <label for="mcp-name">Server Name</label>
                    <input id="mcp-name" class="input" placeholder="e.g. github, sentry, cloudflare" required />
                  </div>
                  <div class="field">
                    <label for="mcp-transport">Transport</label>
                    <select id="mcp-transport" class="select">
                      <option value="http">http (remote or local JSON-RPC endpoint)</option>
                      <option value="stdio">stdio (local CLI / npx command)</option>
                    </select>
                  </div>
                  <div class="field">
                    <label id="mcp-command-label" for="mcp-command">HTTP MCP Endpoint URL</label>
                    <input id="mcp-command" class="input mono" placeholder="https://api.githubcopilot.com/mcp/" required />
                  </div>
                  <div id="mcp-args-field" class="field" style="display:none;">
                    <label for="mcp-args">Arguments (space-separated, for stdio)</label>
                    <input id="mcp-args" class="input mono" placeholder="-y @modelcontextprotocol/server-filesystem ." />
                  </div>
                  <div id="mcp-auth-field" class="field">
                    <label for="mcp-auth-header">Authorization Header (optional, kept local)</label>
                    <input id="mcp-auth-header" type="password" class="input mono" placeholder="Bearer ghp_... (or raw token)" autocomplete="off" />
                  </div>
                  <div id="mcp-env-field" class="field" style="display:none;">
                    <label for="mcp-env">Environment Variables (optional, one KEY=VALUE per line)</label>
                    <textarea id="mcp-env" class="textarea mono" style="min-height:64px;" placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=ghp_..."></textarea>
                  </div>
                  <label class="check-card" for="mcp-readonly">
                    <input id="mcp-readonly" type="checkbox" checked />
                    <div>
                      <div style="font-size:12px;font-weight:600;color:var(--text);">Strict Read-Only Mode (Recommended)</div>
                      <div class="muted">Fail-closed filter blocks write, edit, create, delete, merge, and deploy tools. Allowed read-only tools execute automatically in AI Studio Auto-Loop.</div>
                    </div>
                  </label>
                  <button type="submit" class="btn btn-primary">Register Server</button>
                </form>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 5: UNIFIED EXTENSION SYNC & LEGACY IMPORT -->
        <section id="view-sync" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title">Unified Extension Sync</h1>
              <p class="page-desc">Your local Read-Only MCP server catalog now syncs automatically inside the AI Studio++ browser extension&rsquo;s checksummed sync generations across Google Drive, OneDrive, and WebDAV. Local headers and environment secrets never leave this machine.</p>
            </div>
            <div class="row">
              <button type="button" id="sync-refresh-btn" class="btn">Refresh Sync Status</button>
            </div>
          </div>

          <div class="panel-grid">
            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">Extension Sync Bridge</h2>
                <span class="tone-ok" style="font-size:12px;font-weight:600;">Managed by Extension</span>
              </div>
              <div class="panel-body">
                <div style="font-size:14px;color:var(--text-secondary);max-width:66ch;">
                  Standalone Workspace Console Google Drive uploads have been replaced by the extension&rsquo;s unified sync pipeline. When this local backend is paired and running, extension uploads include a secret-redacted <span class="mono">mcp-servers.json</span> file alongside your Memories, Skills, Presets, Projects, and Saved Items.
                </div>
                <div id="sync-bridge-state" class="muted">Checking local MCP snapshot status...</div>
                <div class="notice">
                  <div>
                    <div style="font-weight:600;color:var(--text);margin-bottom:4px;">How to sync across machines</div>
                    <div class="muted">1. Open the AI Studio++ browser Side Panel &rarr; <strong>Settings &rarr; Local Backend</strong> and confirm pairing.</div>
                    <div class="muted">2. Open <strong>Settings &rarr; Data</strong> to upload or download via <strong>Google Drive</strong>, <strong>OneDrive</strong>, or <strong>WebDAV</strong>.</div>
                    <div class="muted">3. Restoring a cloud generation preserves existing local <span class="mono">headers</span> and <span class="mono">env</span> secrets for matching server IDs.</div>
                  </div>
                </div>
              </div>
            </div>

            <div class="panel">
              <div class="panel-head">
                <h2 class="panel-title">One-Time Legacy Backup Import</h2>
                <span class="mono muted">aistudio-pp-workspace-sync.json</span>
              </div>
              <div class="panel-body">
                <div style="font-size:14px;color:var(--text-secondary);max-width:66ch;">
                  Have an older standalone <span class="mono">aistudio-pp-workspace-sync.json</span> backup file? Import it once here to reconcile your local MCP servers (preserving existing local secrets for matching IDs), then run an extension sync upload to move it into your unified cloud generation.
                </div>
                <div class="field">
                  <label class="label" for="legacy-sync-file-input">Legacy Workspace Sync JSON File</label>
                  <input id="legacy-sync-file-input" class="input" type="file" accept=".json,application/json" />
                </div>
                <div class="row">
                  <button type="button" id="legacy-sync-import-btn" class="btn btn-primary">Import Legacy Backup</button>
                </div>
                <div id="legacy-sync-notice" class="notice" style="display:none;"></div>
              </div>
            </div>
          </div>
        </section>

        <!-- VIEW 6: GEMINI PLAYGROUND -->
        <section id="view-playground" class="view">
          <div class="page-head">
            <div>
              <h1 class="page-title">Local Gemini Playground</h1>
              <p class="page-desc">Optional API mode for testing streaming Gemini responses and native function calling through your local backend.</p>
            </div>
            <div class="row">
              <select id="model-select" class="select" aria-label="Gemini model" style="width:auto;"></select>
              <select id="thinking-select" class="select" aria-label="Thinking level" style="width:auto;">
                <option value="low">Thinking: Low</option>
                <option value="medium" selected>Thinking: Medium</option>
                <option value="high">Thinking: High</option>
              </select>
            </div>
          </div>

          <div id="playground-key-notice" class="notice" style="display:none;">
            <span><strong>GEMINI_API_KEY is not set.</strong> Keyless Mode on aistudio.google.com still works without a key — add <span class="mono">GEMINI_API_KEY</span> to <span class="mono">.env</span> only if you want to chat here or in the Side Panel.</span>
          </div>

          <div class="panel">
            <div class="panel-body">
              <div id="messages" class="transcript"></div>
              <div id="approval-container"></div>
              <form id="chat-form" style="display:grid;gap:12px;">
                <textarea id="prompt-input" class="textarea" placeholder="Ask Gemini to inspect files in the workspace or answer a question..."></textarea>
                <div class="row" style="justify-content:space-between;">
                  <label class="row muted" style="gap:6px;cursor:pointer;">
                    <input id="tools-toggle" type="checkbox" checked />
                    <span>Enable local workspace &amp; MCP tools</span>
                  </label>
                  <div class="row">
                    <button type="button" id="clear-btn" class="btn">Clear</button>
                    <button type="button" id="stop-btn" class="btn btn-danger" style="display:none;">Stop</button>
                    <button type="submit" id="send-btn" class="btn btn-primary">Send Message</button>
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
      <div id="confirm-modal-title" class="modal-head">Confirm Action</div>
      <div id="confirm-modal-body" class="modal-body"></div>
      <div class="modal-actions">
        <button type="button" id="confirm-modal-cancel" class="btn">Cancel</button>
        <button type="button" id="confirm-modal-ok" class="btn btn-primary">Confirm</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast-bar" role="status" aria-live="polite"></div>

  <script>
    const PREVIEW_TOKEN = ${escapedToken};
    const VIEW_TITLES = {
      overview: 'Overview',
      autoloop: 'Keyless Auto-Loop',
      tools: 'Workspace Tools',
      mcp: 'MCP Servers',
      sync: 'Extension Sync',
      playground: 'Gemini Playground',
    };

    const state = {
      activeView: 'overview',
      tools: [],
      toolFilter: 'all',
      toolSearch: '',
      selectedTool: null,
      mcpServers: [],
      mcpPresets: [],
      messages: [],
      streaming: false,
      activeRequestId: null,
      pendingApprovals: [],
    };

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
      document.getElementById('breadcrumb-title').textContent = VIEW_TITLES[viewId] || 'Overview';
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
      document.getElementById('mcp-command-label').textContent = isHttp ? 'HTTP MCP Endpoint URL' : 'Local CLI Command';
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
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-btn';
        btn.dataset.presetId = preset.id;
        const title = document.createElement('span');
        title.className = 'preset-btn-title';
        title.textContent = preset.label;
        const desc = document.createElement('span');
        desc.className = 'preset-btn-desc';
        desc.textContent = preset.description;
        btn.append(title, desc);
        btn.addEventListener('click', () => {
          document.getElementById('mcp-name').value = preset.name || '';
          document.getElementById('mcp-transport').value = preset.transport || 'http';
          syncMcpTransportFields();
          document.getElementById('mcp-command').value = preset.transport === 'http'
            ? (preset.url || '')
            : (preset.command || '');
          document.getElementById('mcp-args').value = Array.isArray(preset.args) ? preset.args.join(' ') : '';
          document.getElementById('mcp-readonly').checked = preset.readOnly !== false;
          if (preset.headerPlaceholder) {
            document.getElementById('mcp-auth-header').placeholder = preset.headerPlaceholder;
          }
          showToast('Loaded ' + preset.label + ' preset (Strict Read-Only)');
        });
        grid.appendChild(btn);
      }
    }

    async function loadAll() {
      try {
        const [statusRes, toolsRes, manifestRes, presetsRes] = await Promise.all([
          apiFetch('/api/status'),
          apiFetch('/api/tools'),
          apiFetch('/api/manifest'),
          apiFetch('/api/mcp/presets'),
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
          document.getElementById('sidebar-port').textContent = String(statusData.port);
          const kpiBackend = document.getElementById('kpi-backend');
          kpiBackend.textContent = 'Online';
          kpiBackend.className = 'kpi-value tone-ok';
          document.getElementById('kpi-backend-meta').textContent = 'Port ' + statusData.port + ' · Local Node.js';

          document.getElementById('kpi-keyless-meta').textContent = statusData.geminiApiKeyConfigured
            ? 'Any AI Studio model + Side Panel API'
            : 'Any AI Studio model · No API key needed';
          document.getElementById('playground-key-notice').style.display = statusData.geminiApiKeyConfigured
            ? 'none'
            : 'flex';

          document.getElementById('overview-shell-root').textContent = statusData.shellRoot || '-';
          state.mcpServers = Array.isArray(statusData.mcpServers) ? statusData.mcpServers : [];
          document.getElementById('nav-mcp-count').textContent = String(state.mcpServers.length);
          document.getElementById('kpi-tools-meta').textContent = state.mcpServers.length + ' MCP server(s) attached';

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

        renderManifest(manifestData.ok ? manifestData.manifest : null);
      } catch (err) {
        const kpiBackend = document.getElementById('kpi-backend');
        kpiBackend.textContent = 'Offline';
        kpiBackend.className = 'kpi-value tone-danger';
        document.getElementById('kpi-backend-meta').textContent = err && err.message ? err.message : 'Unable to reach backend';
      }
    }

    function renderManifest(manifest) {
      const kpiBundle = document.getElementById('kpi-bundle');
      const kpiBundleMeta = document.getElementById('kpi-bundle-meta');
      const details = document.getElementById('manifest-details');
      details.replaceChildren();

      if (!manifest) {
        kpiBundle.textContent = 'Not built';
        kpiBundle.className = 'kpi-value tone-warn';
        kpiBundleMeta.textContent = 'Run npm run build:chrome';
        details.textContent = 'No compiled manifest found at dist/chrome-mv3/manifest.json yet.';
        return;
      }

      kpiBundle.textContent = 'Built';
      kpiBundle.className = 'kpi-value tone-ok';
      kpiBundleMeta.textContent = 'MV' + manifest.manifest_version + ' · v' + (manifest.version || '1.0.0');

      const lines = [
        ['Manifest Version', 'Chrome MV' + manifest.manifest_version + ' (v' + (manifest.version || '') + ')'],
        ['Target Site', ((manifest.content_scripts && manifest.content_scripts[0] && manifest.content_scripts[0].matches) || []).join(', ')],
        ['Local Hosts', (manifest.host_permissions || []).filter((h) => h.includes('aistudio') || h.includes('127.0.0.1') || h.includes('localhost')).join(' · ')],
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
          const hay = (tool.name + ' ' + (tool.description || '')).toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      document.getElementById('tools-table-meta').textContent = filtered.length + ' of ' + state.tools.length + ' tools';

      if (filtered.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.className = 'empty-box';
        td.textContent = 'No tools match your current filter.';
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
        tdDesc.textContent = tool.description || '-';

        const tdPolicy = document.createElement('td');
        tdPolicy.className = tool.requiresApproval ? 'tone-warn' : 'tone-ok';
        tdPolicy.style.fontSize = '12px';
        tdPolicy.style.fontWeight = '600';
        tdPolicy.style.whiteSpace = 'nowrap';
        tdPolicy.textContent = tool.requiresApproval ? 'Approval required' : 'Auto read-only';

        const tdAct = document.createElement('td');
        tdAct.className = 'text-right';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm';
        btn.textContent = 'Run';
        btn.addEventListener('click', () => openToolRunner(tool));
        tdAct.appendChild(btn);

        tr.append(tdName, tdDesc, tdPolicy, tdAct);
        tbody.appendChild(tr);
      }
    }

    function openToolRunner(tool) {
      state.selectedTool = tool;
      const panel = document.getElementById('tool-runner-panel');
      panel.style.display = 'block';
      document.getElementById('tool-runner-title').textContent = 'Run Tool · ' + tool.name;
      document.getElementById('tool-runner-policy').textContent = tool.requiresApproval
        ? 'Mutating or shell action — clicking Execute Tool provides explicit approval.'
        : 'Read-only workspace action confined to the workspace root.';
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
      document.getElementById('mcp-table-meta').textContent = state.mcpServers.length + ' server(s)';

      if (state.mcpServers.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.className = 'empty-box';
        td.textContent = 'No MCP servers registered yet. Pick a Read-Only preset (GitHub, Sentry, Cloudflare) or add a custom MCP server on the right.';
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
        modeLine.textContent = srv.readOnly ? 'Strict Read-Only' : 'Approval-Gated';
        const transportLine = document.createElement('div');
        transportLine.className = 'mono muted';
        const authHint = srv.hasHeaders ? ' · auth header' : (srv.hasEnv ? ' · env vars' : '');
        transportLine.textContent = srv.transport + authHint;
        tdTransport.append(modeLine, transportLine);

        const tdStatus = document.createElement('td');
        const statusLine = document.createElement('div');
        statusLine.style.fontSize = '12px';
        statusLine.style.fontWeight = '600';
        statusLine.className = srv.connected ? 'tone-ok' : 'tone-warn';
        const toolCount = typeof srv.toolCount === 'number' ? srv.toolCount : 0;
        const blocked = typeof srv.filteredWriteToolCount === 'number' ? srv.filteredWriteToolCount : 0;
        statusLine.textContent = (srv.connected ? 'Connected' : 'Disconnected') + ' · ' + toolCount + ' tools' + (blocked > 0 ? ' (' + blocked + ' write blocked)' : '');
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
        refreshBtn.textContent = 'Refresh';
        refreshBtn.onclick = async () => {
          await apiFetch('/api/mcp/servers/' + encodeURIComponent(srv.id) + '/refresh', { method: 'POST' });
          showToast('Refreshed MCP server ' + srv.name);
          await loadAll();
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-sm btn-danger';
        delBtn.textContent = 'Remove';
        delBtn.onclick = async () => {
          await apiFetch('/api/mcp/servers/' + encodeURIComponent(srv.id), { method: 'DELETE' });
          showToast('Removed MCP server ' + srv.name);
          await loadAll();
          void refreshExtensionSyncStatus();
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
        empty.textContent = 'No messages yet. Ask Gemini a question or ask it to inspect workspace files.';
        container.appendChild(empty);
        return;
      }
      for (const msg of state.messages) {
        const div = document.createElement('div');
        div.className = 'msg ' + msg.role;
        const meta = document.createElement('div');
        meta.className = 'msg-meta';
        meta.textContent = msg.role === 'user' ? 'You' : 'Gemini';
        div.appendChild(meta);

        if (msg.thought) {
          const th = document.createElement('div');
          th.className = 'msg-thought';
          th.textContent = msg.thought;
          div.appendChild(th);
        }

        const body = document.createElement('div');
        body.textContent = msg.content || (msg.streaming ? 'Thinking...' : '');
        div.appendChild(body);

        if (msg.tools && msg.tools.length > 0) {
          for (const t of msg.tools) {
            const tb = document.createElement('div');
            tb.className = 'tool-trace';
            tb.textContent = '[' + t.status + '] ' + t.name + (t.summary ? ' — ' + t.summary : '');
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
      title.textContent = 'Approval required before running local tool(s)';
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
      approveBtn.textContent = 'Approve & Continue';
      approveBtn.onclick = () => {
        const calls = state.pendingApprovals.slice();
        state.pendingApprovals = [];
        renderApprovals();
        void startStream(calls);
      };
      const denyBtn = document.createElement('button');
      denyBtn.type = 'button';
      denyBtn.className = 'btn btn-danger btn-sm';
      denyBtn.textContent = 'Deny';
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
          assistantMsg.content = 'Request failed: ' + (await res.text());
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
                const entry = assistantMsg.tools.find((t) => t.id === payload.callId);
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
                assistantMsg.content += (assistantMsg.content ? '\\n\\n' : '') + 'Error: ' + (payload.error || 'Unknown error');
              }
              renderMessages();
            }
          }
        }
      } catch (err) {
        assistantMsg.content = 'Stream error: ' + (err && err.message ? err.message : String(err));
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
      showToast('Status refreshed');
    });

    document.getElementById('copy-setup-btn').addEventListener('click', async () => {
      const text = document.getElementById('setup-commands').textContent || '';
      await navigator.clipboard.writeText(text);
      showToast('Copied setup commands');
    });

    document.getElementById('run-list-tool-btn').addEventListener('click', async () => {
      const targetPath = document.getElementById('quick-path-input').value.trim() || '.';
      const out = document.getElementById('quick-tool-output');
      out.textContent = 'Running local_workspace_list...';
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
        out.textContent = 'Error: ' + (data.error || 'Tool execution failed');
      }
    });

    for (const seg of document.querySelectorAll('.seg-btn')) {
      seg.addEventListener('click', () => {
        state.toolFilter = seg.dataset.toolFilter;
        for (const s of document.querySelectorAll('.seg-btn')) {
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
        out.textContent = 'Invalid JSON arguments: ' + (err && err.message ? err.message : String(err));
        return;
      }
      out.style.display = 'block';
      out.textContent = 'Executing ' + state.selectedTool.name + '...';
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
        out.textContent = data.result.detail || data.result.summary || 'Completed';
      } else {
        out.textContent = 'Error: ' + (data.error || 'Failed');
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
        document.getElementById('mcp-form').reset();
        document.getElementById('mcp-readonly').checked = true;
        syncMcpTransportFields();
        showToast('Registered MCP server ' + name + (readOnly ? ' (Strict Read-Only)' : ''));
        await loadAll();
        void refreshExtensionSyncStatus();
      } else {
        showToast(data.error || 'Failed to add MCP server');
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
        okBtn.textContent = confirmLabel || 'Confirm';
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

    /* --- Unified Extension Sync Status & One-Time Legacy Backup Import --- */
    function setLegacySyncNotice(msg) {
      const box = document.getElementById('legacy-sync-notice');
      if (!msg) {
        box.style.display = 'none';
        box.textContent = '';
      } else {
        box.style.display = 'flex';
        box.textContent = msg;
      }
    }

    async function refreshExtensionSyncStatus() {
      const box = document.getElementById('sync-bridge-state');
      const badge = document.getElementById('nav-sync-state');
      if (!box) return;
      try {
        const snapRes = await apiFetch('/api/sync/workspace-snapshot');
        const snapData = await snapRes.json();
        if (!snapRes.ok || !snapData.ok || !snapData.snapshot) {
          throw new Error(snapData.error || 'Could not read local workspace snapshot.');
        }
        const servers = Array.isArray(snapData.snapshot.mcpServers) ? snapData.snapshot.mcpServers : [];
        const localStatusServers = Array.isArray(state.mcpServers) ? state.mcpServers : [];
        const withSecretsCount = localStatusServers.filter((s) => s.hasHeaders || s.hasEnv).length;
        if (badge) badge.textContent = String(servers.length);

        box.replaceChildren();
        const rows = [
          ['Sync Pipeline', 'Unified Extension Sync (core/sync)'],
          ['Redacted MCP Servers Ready', String(servers.length)],
          ['Local Secret-Bearing Servers (Never Uploaded)', String(withSecretsCount)],
          ['Snapshot Checked At', snapData.snapshot.updatedAt ? new Date(snapData.snapshot.updatedAt).toLocaleString() : '-'],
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
      } catch (err) {
        if (badge) badge.textContent = 'Err';
        box.textContent = 'Unable to inspect local sync snapshot: ' + (err && err.message ? err.message : String(err));
      }
    }

    document.getElementById('sync-refresh-btn').addEventListener('click', () => {
      void refreshExtensionSyncStatus();
    });

    document.getElementById('legacy-sync-import-btn').addEventListener('click', async () => {
      setLegacySyncNotice('');
      const input = document.getElementById('legacy-sync-file-input');
      const file = input && input.files && input.files[0];
      if (!file) {
        setLegacySyncNotice('Choose a legacy aistudio-pp-workspace-sync.json file first.');
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const servers = Array.isArray(parsed && parsed.mcpServers) ? parsed.mcpServers : null;
        if (!servers) {
          throw new Error('Legacy backup JSON must contain an "mcpServers" array.');
        }
        const confirmed = await askConfirm(
          'Import Legacy Workspace Backup',
          'Reconcile ' + servers.length + ' MCP server definition(s) from "' + file.name + '"? Existing local headers/env for matching IDs will be preserved; servers not in this file will be removed.',
          'Import Backup',
          false,
        );
        if (!confirmed) return;

        const restoreRes = await apiFetch('/api/sync/workspace-restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mcpServers: servers }),
        });
        const restoreData = await restoreRes.json();
        if (!restoreRes.ok || !restoreData.ok) {
          throw new Error(restoreData.error || 'Legacy backup import failed (HTTP ' + restoreRes.status + ').');
        }
        const preservedCount = Array.isArray(restoreData.preservedSecretServerIds)
          ? restoreData.preservedSecretServerIds.length
          : 0;
        const needingCreds = Array.isArray(restoreData.serversNeedingCredentials)
          ? restoreData.serversNeedingCredentials
          : [];
        let summary = 'Imported ' + restoreData.restoredCount + ' MCP server(s)';
        if (restoreData.removedCount > 0) summary += ', removed ' + restoreData.removedCount;
        if (preservedCount > 0) summary += ', preserved local secrets for ' + preservedCount;
        if (needingCreds.length > 0) summary += '. Servers without local credentials: ' + needingCreds.join(', ');
        else summary += '.';
        setLegacySyncNotice(summary);
        showToast('Imported legacy MCP backup');
        input.value = '';
        await loadAll();
        await refreshExtensionSyncStatus();
      } catch (err) {
        setLegacySyncNotice('Import failed: ' + (err && err.message ? err.message : String(err)));
      }
    });

    syncMcpTransportFields();
    renderMessages();
    void loadAll().then(() => refreshExtensionSyncStatus());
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

void startPreviewServer().catch((error) => {
  console.error('[AI Studio++ Dev Server] Failed to start:', error);
  process.exit(1);
});
