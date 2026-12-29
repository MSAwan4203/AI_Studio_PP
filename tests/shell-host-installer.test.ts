import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// @ts-ignore - .mjs files have no type declarations; tested via runtime only
import {
  createWrapper,
  detectLogFile,
  escapeShellValue,
  getWrapperPath,
  main,
  parseArgs,
  resolveNativeHostLocations,
} from '../packages/shell-host/lib/installer.mjs';

const tempRoots: string[] = [];
const originalEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('installer parseArgs --log-file', () => {
  it('accepts --log-file with a path', () => {
    const args = parseArgs(['install', '--log-file', '/tmp/dpp.log']);
    expect(args.logFile).toBe('/tmp/dpp.log');
  });

  it('throws when --log-file has no value', () => {
    expect(() => parseArgs(['install', '--log-file'])).toThrowError(/requires a path argument/);
  });

  it('defaults logFile to null when --log-file is absent', () => {
    const args = parseArgs(['install', '--skip-officecli']);
    expect(args.logFile).toBeNull();
    expect(args.noLogFile).toBe(false);
  });

  it('accepts --no-log-file and clears any prior --log-file', () => {
    const args = parseArgs(['install', '--log-file', '/tmp/dpp.log', '--no-log-file']);
    expect(args.logFile).toBeNull();
    expect(args.noLogFile).toBe(true);
  });

  it('allows --log-file after --no-log-file to re-enable logging', () => {
    const args = parseArgs(['install', '--no-log-file', '--log-file', '/tmp/dpp.log']);
    expect(args.logFile).toBe('/tmp/dpp.log');
    expect(args.noLogFile).toBe(false);
  });
});

describe('installer createWrapper + detectLogFile round-trip', () => {
  it('preserves a simple path across write and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');
    const logFile = '/tmp/dpp-host.log';

    const wrapperPath = createWrapper(hostPath, logFile);
    expect(existsSync(wrapperPath)).toBe(true);
    expect(detectLogFile(wrapperPath)).toBe(logFile);
  });

  it('preserves a path with spaces across write and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');
    const logFile = '/tmp/my deepseek path/dpp-host.log';

    const wrapperPath = createWrapper(hostPath, logFile);
    expect(detectLogFile(wrapperPath)).toBe(logFile);
  });

  it('preserves a path with single quotes across write and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');
    const logFile = "/tmp/o'reilly/dpp-host.log";

    const wrapperPath = createWrapper(hostPath, logFile);
    expect(detectLogFile(wrapperPath)).toBe(logFile);
  });

  it('preserves a Windows-style path with backslashes across write and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');
    const logFile = 'C:\\Users\\me\\dpp-host.log';

    const wrapperPath = createWrapper(hostPath, logFile);
    expect(detectLogFile(wrapperPath)).toBe(logFile);
  });

  it('preserves a Windows-style path with spaces across write and read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');
    const logFile = 'C:\\Program Files\\dpp-host.log';

    const wrapperPath = createWrapper(hostPath, logFile);
    expect(detectLogFile(wrapperPath)).toBe(logFile);
  });

  it('returns null when no log file is configured', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');

    const wrapperPath = createWrapper(hostPath, null);
    expect(detectLogFile(wrapperPath)).toBeNull();
  });

  it('returns null when the sidecar meta file does not exist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const wrapperPath = join(dir, 'shell-mcp-host');
    expect(detectLogFile(wrapperPath)).toBeNull();
  });

  it('surfaces corrupt log metadata instead of silently disabling logging', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const wrapperPath = join(dir, 'shell-mcp-host');
    writeFileSync(join(dir, 'shell-mcp-host.log-meta'), '{broken', 'utf8');

    expect(() => detectLogFile(wrapperPath)).toThrow('Invalid Shell Host log metadata');
  });

  it('rejects log paths that could inject wrapper commands', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');

    expect(() => createWrapper(hostPath, '/tmp/host.log\nmalicious-command')).toThrow(
      '--log-file must be a single filesystem path without control characters.',
    );
  });
});

describe('installer escapeShellValue', () => {
  it('wraps a simple value in single quotes', () => {
    expect(escapeShellValue('/tmp/dpp.log')).toBe("'/tmp/dpp.log'");
  });

  it('escapes embedded single quotes', () => {
    expect(escapeShellValue("/tmp/o'reilly.log")).toBe("'/tmp/o'\\''reilly.log'");
  });

  it('handles empty string', () => {
    expect(escapeShellValue('')).toBe("''");
  });
});

describe('installer createWrapper backward compatibility', () => {
  it('produces identical wrapper when logFile is null (no env prefix)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dpp-wrapper-'));
    tempRoots.push(dir);
    const hostPath = join(dir, 'shell-mcp-host.mjs');
    writeFileSync(hostPath, '', 'utf8');

    const wrapperPath = createWrapper(hostPath, null);
    const content = readFileSync(wrapperPath, 'utf8');
    expect(content).not.toContain('DPP_LOG_FILE');
  });
});

function createIsolatedHome() {
  const home = mkdtempSync(join(tmpdir(), 'dpp-installer-home-'));
  tempRoots.push(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  return home;
}

function getLocationsForHome(home: string, browser: string) {
  return resolveNativeHostLocations({
    os: platform(),
    browser,
    home,
    localAppData: process.env.LOCALAPPDATA,
  });
}

describe('installer multi-browser runtime and log config preservation', () => {
  it('keeps the shared host runtime on uninstall while another browser manifest exists and removes it on the last uninstall', async () => {
    const home = createIsolatedHome();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await main([
      'install',
      '--browser',
      'chrome',
      '--extension-id',
      'chrome-ext-id',
      '--skip-officecli',
    ]);
    await main(['install', '--browser', 'firefox', '--skip-officecli']);

    const chromeLocations = getLocationsForHome(home, 'chrome');
    const firefoxLocations = getLocationsForHome(home, 'firefox');
    const wrapperPath = getWrapperPath(chromeLocations.hostInstallDir);

    expect(existsSync(chromeLocations.manifestPath)).toBe(true);
    expect(existsSync(firefoxLocations.manifestPath)).toBe(true);
    expect(existsSync(wrapperPath)).toBe(true);

    logSpy.mockClear();
    await main(['uninstall', '--browser', 'chrome']);

    expect(existsSync(chromeLocations.manifestPath)).toBe(false);
    expect(existsSync(firefoxLocations.manifestPath)).toBe(true);
    expect(existsSync(chromeLocations.hostInstallDir)).toBe(true);
    expect(existsSync(wrapperPath)).toBe(true);
    expect(logSpy.mock.calls.flat().join('\n')).toContain('firefox');

    await main(['uninstall', '--browser', 'firefox']);

    expect(existsSync(firefoxLocations.manifestPath)).toBe(false);
    expect(existsSync(chromeLocations.hostInstallDir)).toBe(false);
  });

  it('preserves existing DPP_LOG_FILE when installing another browser without --log-file and clears it with --no-log-file', async () => {
    const home = createIsolatedHome();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const configuredLogFile = join(home, 'dpp-host.log');

    await main([
      'install',
      '--browser',
      'chrome',
      '--extension-id',
      'chrome-ext-id',
      '--log-file',
      configuredLogFile,
      '--skip-officecli',
    ]);

    const { hostInstallDir } = getLocationsForHome(home, 'chrome');
    const wrapperPath = getWrapperPath(hostInstallDir);
    const metaPath = join(hostInstallDir, 'shell-mcp-host.log-meta');

    expect(detectLogFile(wrapperPath)).toBe(configuredLogFile);
    expect(readFileSync(wrapperPath, 'utf8')).toContain('DPP_LOG_FILE');

    logSpy.mockClear();
    await main(['install', '--browser', 'firefox', '--skip-officecli']);

    expect(detectLogFile(wrapperPath)).toBe(configuredLogFile);
    expect(readFileSync(wrapperPath, 'utf8')).toContain('DPP_LOG_FILE');
    expect(logSpy.mock.calls.flat().join('\n')).toContain(`Log file:    ${configuredLogFile}`);

    logSpy.mockClear();
    await main([
      'install',
      '--browser',
      'edge',
      '--extension-id',
      'edge-ext-id',
      '--no-log-file',
      '--skip-officecli',
    ]);

    expect(detectLogFile(wrapperPath)).toBeNull();
    expect(readFileSync(wrapperPath, 'utf8')).not.toContain('DPP_LOG_FILE');
    expect(existsSync(metaPath)).toBe(false);
    expect(logSpy.mock.calls.flat().join('\n')).not.toContain('Log file:');
  });

  it('surfaces corrupt log metadata on install unless --no-log-file or --log-file is explicitly passed', async () => {
    const home = createIsolatedHome();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await main([
      'install',
      '--browser',
      'chrome',
      '--extension-id',
      'chrome-ext-id',
      '--skip-officecli',
    ]);
    const { hostInstallDir } = getLocationsForHome(home, 'chrome');
    const wrapperPath = getWrapperPath(hostInstallDir);
    const metaPath = join(hostInstallDir, 'shell-mcp-host.log-meta');
    writeFileSync(metaPath, '{corrupt', 'utf8');

    await expect(main(['install', '--browser', 'firefox', '--skip-officecli'])).rejects.toThrow(
      'Invalid Shell Host log metadata',
    );

    await main(['install', '--browser', 'firefox', '--no-log-file', '--skip-officecli']);
    expect(detectLogFile(wrapperPath)).toBeNull();
    expect(existsSync(metaPath)).toBe(false);
  });
});
