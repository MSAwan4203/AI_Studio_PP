import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildHealthPayload, handleAuthenticatedApiRoute, sendJson } from './api-routes';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import { LocalMcpManager } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';

export interface RunningLocalBackend {
  server: http.Server;
  config: LocalBackendConfig;
  mcpManager: LocalMcpManager;
  close(): Promise<void>;
}

export async function startLocalBackendServer(
  overrideConfig?: Partial<LocalBackendConfig>,
): Promise<RunningLocalBackend> {
  const baseConfig = loadLocalBackendConfig();
  const config: LocalBackendConfig = { ...baseConfig, ...overrideConfig };
  const mcpManager = new LocalMcpManager(config.shellRoot);
  await mcpManager.loadFromFile(config.mcpServersFile);
  const activeStreams = new Map<string, AbortController>();

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res, config, mcpManager, activeStreams).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: error instanceof Error ? error.message : 'Internal server error.',
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const close = () =>
    new Promise<void>((resolve) => {
      for (const controller of activeStreams.values()) {
        controller.abort();
      }
      activeStreams.clear();
      mcpManager.shutdownAll();
      server.close(() => resolve());
    });

  return { server, config, mcpManager, close };
}

async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: LocalBackendConfig,
  mcpManager: LocalMcpManager,
  activeStreams: Map<string, AbortController>,
): Promise<void> {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowedOrigin = resolveAllowedCorsOrigin(originHeader, config.allowedExtensionIds);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  } else if (originHeader) {
    sendJson(res, 403, {
      ok: false,
      error: 'Origin is not permitted to access the local backend.',
    });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url ?? '/', `http://${config.host}:${config.port}`);
  const pathname = parsedUrl.pathname;

  // Minimal liveness check so the extension can distinguish offline vs unauthorized.
  if (req.method === 'GET' && pathname === '/api/health') {
    const authorized = verifyBearerToken(req.headers.authorization, config.authToken);
    sendJson(res, 200, buildHealthPayload(authorized));
    return;
  }

  // Every other route requires valid Bearer authentication.
  if (!verifyBearerToken(req.headers.authorization, config.authToken)) {
    sendJson(res, 401, {
      ok: false,
      error:
        'Unauthorized. Copy the pairing token from the local backend terminal into Settings > Local Backend.',
    });
    return;
  }

  const handled = await handleAuthenticatedApiRoute(req, res, pathname, {
    config,
    mcpManager,
    activeStreams,
  });
  if (handled) return;

  sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${req.method} ${pathname}` });
}

export function isMainModuleUrl(importMetaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  if (/^[A-Za-z]:[\\/]/.test(argv1)) {
    const normalized = path.win32.resolve(argv1).replace(/\\/g, '/');
    const encoded = normalized
      .split('/')
      .map((segment, index) => (index === 0 ? segment : encodeURIComponent(segment)))
      .join('/');
    return importMetaUrl === `file:///${encoded}`;
  }
  return importMetaUrl === pathToFileURL(path.resolve(argv1)).href;
}

export interface LocalBackendStartupOptions {
  printToken: boolean;
  tokenFile: string | null;
}

export function maskPairingToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return '[REDACTED]';
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function parseStartupCliOptions(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): LocalBackendStartupOptions {
  let printToken = false;
  let tokenFile = (env.AISTUDIO_BACKEND_TOKEN_FILE ?? '').trim() || null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--print-token') {
      printToken = true;
      continue;
    }
    if (arg === '--token-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--token-file requires a file path argument.');
      }
      tokenFile = next.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith('--token-file=')) {
      const value = arg.slice('--token-file='.length).trim();
      if (!value) {
        throw new Error('--token-file requires a non-empty file path.');
      }
      tokenFile = value;
    }
  }

  return { printToken, tokenFile };
}

export function writePairingTokenFile(filePath: string, token: string): string {
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  fs.writeFileSync(resolved, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(resolved, 0o600);
  return resolved;
}

export function formatStartupBanner(
  config: LocalBackendConfig,
  options: { printToken?: boolean; tokenFilePath?: string | null } = {},
): string[] {
  const sourceLabel = config.authTokenGenerated
    ? 'generated for this session'
    : 'from AISTUDIO_BACKEND_TOKEN';

  const tokenLine = options.printToken
    ? `  Pairing token:  ${config.authToken} (${sourceLabel}; --print-token enabled, do not share)`
    : `  Pairing token:  ${maskPairingToken(config.authToken)} (${sourceLabel}; pass --print-token or --token-file <path> to reveal)`;

  const lines = [
    '',
    'AI Studio++ Local Backend running',
    `  URL:            http://${config.host}:${config.port}`,
    `  Workspace root: ${config.shellRoot}`,
    `  Gemini API key: ${config.geminiApiKeyConfigured ? 'loaded from GEMINI_API_KEY' : 'NOT SET (set GEMINI_API_KEY in .env)'}`,
    tokenLine,
  ];

  if (options.tokenFilePath) {
    lines.push(`  Token file:     ${options.tokenFilePath} (mode 0600)`);
  }

  lines.push('');
  return lines;
}

const isMainModule = isMainModuleUrl(import.meta.url, process.argv[1]);
if (isMainModule) {
  let startupOptions: LocalBackendStartupOptions;
  try {
    startupOptions = parseStartupCliOptions(process.argv.slice(2));
  } catch (error) {
    console.error(
      '[AI Studio++ Backend] Invalid startup option:',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  }

  void startLocalBackendServer()
    .then((running) => {
      const { config } = running;
      const tokenFilePath = startupOptions.tokenFile
        ? writePairingTokenFile(startupOptions.tokenFile, config.authToken)
        : null;

      for (const line of formatStartupBanner(config, {
        printToken: startupOptions.printToken,
        tokenFilePath,
      })) {
        console.log(line);
      }

      const handleShutdown = () => {
        void running.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', handleShutdown);
      process.once('SIGTERM', handleShutdown);
    })
    .catch((error) => {
      console.error('[AI Studio++ Backend] Failed to start:', error);
      process.exit(1);
    });
}
