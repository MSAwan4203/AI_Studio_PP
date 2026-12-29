import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildHealthPayload, handleAuthenticatedApiRoute, sendJson } from './api-routes';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import {
  backendLogger,
  registerProcessLifecycleHandlers,
  resolveRequestId,
  serializeError,
  type StructuredLogger,
} from './logger';
import { LocalMcpManager } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';

export interface RunningLocalBackend {
  server: http.Server;
  config: LocalBackendConfig;
  mcpManager: LocalMcpManager;
  logger: StructuredLogger;
  close(): Promise<void>;
}

export interface StartLocalBackendOptions {
  logger?: StructuredLogger;
}

function safePathname(req: IncomingMessage, host: string, port: number): string {
  try {
    return new URL(req.url ?? '/', `http://${host}:${port}`).pathname;
  } catch {
    return req.url ?? '/';
  }
}

export async function startLocalBackendServer(
  overrideConfig?: Partial<LocalBackendConfig>,
  options?: StartLocalBackendOptions,
): Promise<RunningLocalBackend> {
  const baseConfig = loadLocalBackendConfig();
  const config: LocalBackendConfig = { ...baseConfig, ...overrideConfig };
  const logger = options?.logger ?? backendLogger;
  logger.registerSecret(config.authToken);
  const mcpManager = new LocalMcpManager(config.shellRoot);
  await mcpManager.loadFromFile(config.mcpServersFile);
  const activeStreams = new Map<string, AbortController>();

  const server = http.createServer((req, res) => {
    const requestId = resolveRequestId(req);
    res.setHeader('X-Request-Id', requestId);
    const route = safePathname(req, config.host, config.port);
    void handleHttpRequest(req, res, config, mcpManager, activeStreams, requestId, logger).catch(
      (error) => {
        logger.error(
          'server',
          'Unhandled HTTP request error',
          {
            method: req.method ?? 'UNKNOWN',
            route,
            statusCode: 500,
            error: serializeError(error),
          },
          requestId,
        );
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

  const close = () =>
    new Promise<void>((resolve) => {
      for (const controller of activeStreams.values()) {
        controller.abort();
      }
      activeStreams.clear();
      mcpManager.shutdownAll();
      server.close(() => resolve());
    });

  return { server, config, mcpManager, logger, close };
}

async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: LocalBackendConfig,
  mcpManager: LocalMcpManager,
  activeStreams: Map<string, AbortController>,
  requestId: string,
  logger: StructuredLogger,
): Promise<void> {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowedOrigin = resolveAllowedCorsOrigin(originHeader, config.allowedExtensionIds);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Request-Id');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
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
    requestId,
    logger,
    component: 'server',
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
      const { config, logger } = running;
      logger.info('server', 'AI Studio++ Local Backend running', {
        url: `http://${config.host}:${config.port}`,
        shellRoot: config.shellRoot,
        geminiApiKeyConfigured: config.geminiApiKeyConfigured,
        authTokenSource: config.authTokenGenerated ? 'generated' : 'env',
      });

      registerProcessLifecycleHandlers({
        component: 'server',
        logger,
        shutdown: () => running.close(),
      });
    })
    .catch((error) => {
      backendLogger.fatal('server', 'Failed to start local backend server', {
        error: serializeError(error),
      });
      process.exit(1);
    });
}
