import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readFirebaseAppletConfig,
  renderDashboardHtml,
  renderOAuthCallbackHtml,
  startPreviewServer,
  type RunningPreviewServer,
} from '../packages/local-backend/src/preview-server';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const EGRESS_SCRIPT = resolve(REPO_ROOT, 'scripts/egress-policy-check.mjs');

describe('Preview server OAuth config and zero-CDN console', () => {
  const tempDirs: string[] = [];
  const servers: RunningPreviewServer[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when neither env vars nor local firebase-applet-config.json are present', () => {
    const dir = makeTempDir('aistudio-oauth-empty-');
    expect(readFirebaseAppletConfig(dir, {})).toBeNull();
  });

  it('loads user-supplied OAuth client ID from environment variables with precedence over local file', () => {
    const dir = makeTempDir('aistudio-oauth-env-');
    writeFileSync(
      join(dir, 'firebase-applet-config.json'),
      JSON.stringify({ oAuthClientId: 'file-client-id.apps.googleusercontent.com' }),
      'utf8',
    );

    const fromEnv = readFirebaseAppletConfig(dir, {
      AISTUDIO_GDRIVE_OAUTH_CLIENT_ID: 'env-client-id.apps.googleusercontent.com',
      AISTUDIO_GDRIVE_OAUTH_REDIRECT_URI: 'http://127.0.0.1:3000/oauth/gdrive/callback',
    });
    expect(fromEnv).toEqual({
      clientId: 'env-client-id.apps.googleusercontent.com',
      authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      redirectPath: '/oauth/gdrive/callback',
      redirectUri: 'http://127.0.0.1:3000/oauth/gdrive/callback',
    });

    const fromFile = readFirebaseAppletConfig(dir, {});
    expect(fromFile).toEqual({
      clientId: 'file-client-id.apps.googleusercontent.com',
      authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      redirectPath: '/oauth/gdrive/callback',
    });
  });

  it('renders Workspace Console HTML and OAuth callback HTML with zero Google Fonts or gstatic CDN references', () => {
    const dashboardHtml = renderDashboardHtml('test-token');
    expect(dashboardHtml).not.toContain('fonts.googleapis.com');
    expect(dashboardHtml).not.toContain('fonts.gstatic.com');
    expect(dashboardHtml).not.toContain('www.gstatic.com');
    expect(dashboardHtml).toContain('https://www.googleapis.com/auth/drive.appdata');
    expect(dashboardHtml).toContain('https://accounts.google.com/o/oauth2/v2/auth');

    const callbackHtml = renderOAuthCallbackHtml();
    expect(callbackHtml).not.toContain('fonts.googleapis.com');
    expect(callbackHtml).not.toContain('fonts.gstatic.com');
    expect(callbackHtml).not.toContain('www.gstatic.com');
    expect(callbackHtml).toContain('aistudio-gdrive-oauth-callback');
  });

  it('serves configured: false when unconfigured and configured: true when user OAuth config is provided', async () => {
    const unconfiguredDir = makeTempDir('aistudio-preview-unconfigured-');
    const srv1 = await startPreviewServer({
      cwd: unconfiguredDir,
      host: '127.0.0.1',
      port: 0,
      env: {},
      registerSignalHandlers: false,
    });
    servers.push(srv1);

    const res1 = await fetch(`http://127.0.0.1:${srv1.port}/api/gdrive/config`, {
      headers: { 'X-Preview-Token': srv1.previewSessionToken },
    });
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as Record<string, unknown>;
    expect(data1.ok).toBe(true);
    expect(data1.configured).toBe(false);
    expect(data1.oauthConfig).toBeNull();
    expect(data1.scope).toBe('https://www.googleapis.com/auth/drive.appdata');
    expect(typeof data1.setupHint).toBe('string');

    const callbackRes = await fetch(`http://127.0.0.1:${srv1.port}/oauth/gdrive/callback`);
    expect(callbackRes.status).toBe(200);
    const callbackBody = await callbackRes.text();
    expect(callbackBody).toContain('aistudio-gdrive-oauth-callback');

    const configuredDir = makeTempDir('aistudio-preview-configured-');
    const srv2 = await startPreviewServer({
      cwd: configuredDir,
      host: '127.0.0.1',
      port: 0,
      env: { AISTUDIO_GDRIVE_OAUTH_CLIENT_ID: 'user-test-client.apps.googleusercontent.com' },
      registerSignalHandlers: false,
    });
    servers.push(srv2);

    const res2 = await fetch(`http://127.0.0.1:${srv2.port}/api/gdrive/config`, {
      headers: { 'X-Preview-Token': srv2.previewSessionToken },
    });
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as {
      ok: boolean;
      configured: boolean;
      scope: string;
      oauthConfig: { clientId: string; authEndpoint: string; redirectPath: string };
    };
    expect(data2.ok).toBe(true);
    expect(data2.configured).toBe(true);
    expect(data2.scope).toBe('https://www.googleapis.com/auth/drive.appdata');
    expect(data2.oauthConfig.clientId).toBe('user-test-client.apps.googleusercontent.com');
    expect(data2.oauthConfig.authEndpoint).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(data2.oauthConfig.redirectPath).toBe('/oauth/gdrive/callback');
  });
});

describe('scripts/egress-policy-check.mjs', () => {
  const tempRepos: string[] = [];

  function createFixtureRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'aistudio-egress-fixture-'));
    tempRepos.push(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, '.gitignore'), 'firebase-applet-config.json\n', 'utf8');
    writeFileSync(
      join(dir, 'firebase-applet-config.example.json'),
      JSON.stringify({ oAuthClientId: '', apiKey: '' }, null, 2),
      'utf8',
    );
    mkdirSync(join(dir, 'core'), { recursive: true });
    writeFileSync(
      join(dir, 'core/ok.ts'),
      'export const allowed = "https://accounts.google.com/o/oauth2/v2/auth";\nexport const local = "http://127.0.0.1:3456";\n',
      'utf8',
    );
    mkdirSync(join(dir, 'docs/chrome-web-store'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/chrome-web-store/privacy-policy.md'),
      'web_fetch api.github.com raw.githubusercontent.com d.officecli.ai github.com/iOfficeAI/OfficeCLI/releases/latest/download\n',
      'utf8',
    );
    return dir;
  }

  afterEach(() => {
    while (tempRepos.length > 0) {
      const dir = tempRepos.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes on the clean repository', () => {
    const out = execFileSync(process.execPath, [EGRESS_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(out).toContain('Egress policy check passed');
  });

  it('exits non-zero when an unallowlisted external URL is introduced', () => {
    const dir = createFixtureRepo();
    writeFileSync(
      join(dir, 'core/undisclosed.ts'),
      'export const leak = "https://telemetry.undisclosed-host.invalid/collect";\n',
      'utf8',
    );

    let failed = false;
    let stderr = '';
    try {
      execFileSync(process.execPath, [EGRESS_SCRIPT, '--root', dir], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      failed = true;
      stderr = String((error as { stderr?: string }).stderr ?? '');
    }
    expect(failed).toBe(true);
    expect(stderr).toContain('telemetry.undisclosed-host.invalid');
  });

  it('exits non-zero when firebase-applet-config.json is committed/tracked in git', () => {
    const dir = createFixtureRepo();
    writeFileSync(
      join(dir, 'firebase-applet-config.json'),
      JSON.stringify({ oAuthClientId: 'fake-client-id' }),
      'utf8',
    );
    execFileSync('git', ['add', '-f', 'firebase-applet-config.json'], { cwd: dir });

    let failed = false;
    let stderr = '';
    try {
      execFileSync(process.execPath, [EGRESS_SCRIPT, '--root', dir], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      failed = true;
      stderr = String((error as { stderr?: string }).stderr ?? '');
    }
    expect(failed).toBe(true);
    expect(stderr).toContain('firebase-applet-config.json is tracked in git');
  });
});
