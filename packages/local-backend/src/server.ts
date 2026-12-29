import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildHealthPayload, handleAuthenticatedApiRoute, sendJson } from './api-routes';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import {
  createLocalBackendDiagnosticBuffer,
  formatDiagnosticError,
  type LocalBackendDiagnosticBuffer,
} from './diagnostics';
import { LocalMcpManager } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';

export interface RunningLocalBackend {
  server: http.Server;
  config: LocalBackendConfig;
  mcpManager: LocalMcpManager;
  diagnostics: LocalBackendDiagnosticBuffer;
  close(): Promise<void>;
}

export async function startLocalBackendServer(
  overrideConfig?: Partial<LocalBackendConfig>,
): Promise<RunningLocalBackend> {
  const baseConfig = loadLocalBackendConfig();
  const config: LocalBackendConfig = { ...baseConfig, ...overrideConfig };
  const diagnostics = createLocalBackendDiagnosticBuffer();
  const mcpManager = new LocalMcpManager(config.shellRoot, {
    onDiagnostic: (event) => diagnostics.record(event),
  });
  await mcpManager.loadFromFile(config.mcpServersFile);
  const activeStreams = new Map<string, AbortController>();

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res, config, mcpManager, activeStreams, diagnostics).catch(
      (error) => {
        diagnostics.record({
          level: 'error',
          source: 'http-server',
          message: `Unhandled request error: ${req.method ?? 'UNKNOWN'} ${req.url ?? '/'}`,
          details: formatDiagnosticError(error),
        });
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: error instanceof Error ? error.message : 'Internal server error.',
          });
        } else if (!res.writableEnded) {
          res.end();
        }
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const close = async () => {
    for (const controller of activeStreams.values()) {
      controller.abort();
    }
    activeStreams.clear();
    mcpManager.shutdownAll();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await mcpManager.flushPersistence();
  };

  return { server, config, mcpManager, diagnostics, close };
}

async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: LocalBackendConfig,
  mcpManager: LocalMcpManager,
  activeStreams: Map<string, AbortController>,
  diagnostics: LocalBackendDiagnosticBuffer,
): Promise<void> {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowedOrigin = resolveAllowedCorsOrigin(originHeader, config.allowedExtensionIds);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  } else if (originHeader) {
    diagnostics.record({
      level: 'warn',
      source: 'http-auth',
      message: 'Rejected disallowed CORS origin',
      details: `${req.method ?? 'UNKNOWN'} ${req.url ?? '/'}`,
    });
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
    diagnostics.record({
      level: 'warn',
      source: 'http-auth',
      message: `Unauthorized request to ${pathname}`,
    });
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
    diagnostics,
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

const isMainModule = isMainModuleUrl(import.meta.url, process.argv[1]);
if (isMainModule) {
  void startLocalBackendServer()
    .then((running) => {
      const { config } = running;
      console.log('');
      console.log('AI Studio++ Local Backend running');
      console.log(`  URL:            http://${config.host}:${config.port}`);
      console.log(`  Workspace root: ${config.shellRoot}`);
      console.log(
        `  Gemini API key: ${config.geminiApiKeyConfigured ? 'loaded from GEMINI_API_KEY' : 'NOT SET (set GEMINI_API_KEY in .env)'}`,
      );
      console.log(
        `  Pairing token:  ${config.authToken}${config.authTokenGenerated ? ' (generated for this session)' : ' (from AISTUDIO_BACKEND_TOKEN)'}`,
      );
      console.log('');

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
