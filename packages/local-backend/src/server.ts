import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadLocalBackendConfig, type LocalBackendConfig } from './config';
import {
  executeUnifiedLocalTool,
  listAllLocalTools,
  runGeminiInteractionStream,
  SUPPORTED_GEMINI_MODELS,
  type GeminiStreamRequest,
} from './gemini-service';
import { LocalMcpManager, MCP_READONLY_PRESETS } from './mcp-manager';
import { resolveAllowedCorsOrigin, verifyBearerToken } from './security';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const activeStreams = new Map<string, AbortController>();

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

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res, config, mcpManager).catch((error) => {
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

  const close = () => new Promise<void>((resolve) => {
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
): Promise<void> {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const allowedOrigin = resolveAllowedCorsOrigin(originHeader, config.allowedExtensionIds);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  } else if (originHeader) {
    sendJson(res, 403, { ok: false, error: 'Origin is not permitted to access the local backend.' });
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
    sendJson(res, 200, {
      ok: true,
      service: 'aistudio-plus-local-backend',
      version: '1.0.0',
      authorized,
      geminiApiKeyConfigured: authorized ? Boolean((process.env.GEMINI_API_KEY ?? '').trim()) : undefined,
    });
    return;
  }

  // Every other route requires valid Bearer authentication.
  if (!verifyBearerToken(req.headers.authorization, config.authToken)) {
    sendJson(res, 401, {
      ok: false,
      error: 'Unauthorized. Copy the pairing token from the local backend terminal into Settings > Local Backend.',
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    const mcpServers = mcpManager.listServers();
    const tools = listAllLocalTools(mcpManager);
    sendJson(res, 200, {
      ok: true,
      service: 'aistudio-plus-local-backend',
      version: '1.0.0',
      host: config.host,
      port: config.port,
      shellRoot: config.shellRoot,
      geminiApiKeyConfigured: Boolean((process.env.GEMINI_API_KEY ?? '').trim()),
      defaultModel: 'gemini-helium',
      models: SUPPORTED_GEMINI_MODELS,
      mcpServers,
      toolCount: tools.length,
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/tools') {
    sendJson(res, 200, {
      ok: true,
      tools: listAllLocalTools(mcpManager),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/tools/execute') {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const args = (body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments))
      ? (body.arguments as Record<string, unknown>)
      : {};
    const approved = body.approved === true;
    if (!name) {
      sendJson(res, 400, { ok: false, error: 'Tool "name" is required.' });
      return;
    }
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const result = await executeUnifiedLocalTool(
      config.shellRoot,
      mcpManager,
      name,
      args,
      { approved, signal: controller.signal },
    );
    sendJson(res, 200, { ok: true, result });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/presets') {
    sendJson(res, 200, { ok: true, presets: MCP_READONLY_PRESETS });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/sync/workspace-snapshot') {
    sendJson(res, 200, {
      ok: true,
      snapshot: {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        mcpServers: mcpManager.exportRedactedConfigs(),
      },
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/sync/workspace-restore') {
    const body = await readJsonBody(req);
    const rawServers = Array.isArray(body.mcpServers) ? body.mcpServers.slice(0, 50) : null;
    if (!rawServers) {
      sendJson(res, 400, { ok: false, error: 'Snapshot must include an "mcpServers" array.' });
      return;
    }
    let restoredCount = 0;
    for (const item of rawServers) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      await mcpManager.addServer({
        id: obj.id,
        name: obj.name,
        transport: obj.transport,
        enabled: obj.enabled !== false,
        readOnly: obj.readOnly !== false,
        requireApproval: obj.readOnly === false ? true : false,
        command: obj.command,
        args: obj.args,
        url: obj.url,
      });
      restoredCount += 1;
    }
    sendJson(res, 200, { ok: true, restoredCount, servers: mcpManager.listServers() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/servers') {
    sendJson(res, 200, { ok: true, servers: mcpManager.listServers() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/mcp/servers') {
    const body = await readJsonBody(req);
    const server = await mcpManager.addServer(body);
    sendJson(res, 201, { ok: true, server });
    return;
  }

  const refreshMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/refresh$/);
  if (req.method === 'POST' && refreshMatch) {
    const serverId = decodeURIComponent(refreshMatch[1]!);
    const server = await mcpManager.refreshServer(serverId);
    sendJson(res, 200, { ok: true, server });
    return;
  }

  const deleteMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)$/);
  if (req.method === 'DELETE' && deleteMatch) {
    const serverId = decodeURIComponent(deleteMatch[1]!);
    const removed = mcpManager.removeServer(serverId);
    sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { ok: false, error: 'MCP server not found.' });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/chat/abort') {
    const body = await readJsonBody(req);
    const requestId = typeof body.requestId === 'string' ? body.requestId : '';
    const controller = activeStreams.get(requestId);
    if (controller) {
      controller.abort();
      activeStreams.delete(requestId);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/chat/stream') {
    const body = await readJsonBody(req);
    const requestId = typeof body.requestId === 'string' && body.requestId.trim()
      ? body.requestId.trim()
      : `req_${Date.now()}`;
    const messages = Array.isArray(body.messages)
      ? body.messages
        .filter((item): item is { role: 'user' | 'assistant'; content: string } => (
          Boolean(item)
          && typeof item === 'object'
          && ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'assistant')
          && typeof (item as { content?: unknown }).content === 'string'
        ))
      : [];

    const streamRequest: GeminiStreamRequest = {
      messages,
      systemInstruction: typeof body.systemInstruction === 'string' ? body.systemInstruction : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      thinkingLevel: typeof body.thinkingLevel === 'string' ? body.thinkingLevel : undefined,
      enableLocalTools: body.enableLocalTools !== false,
      approvedCalls: Array.isArray(body.approvedCalls)
        ? (body.approvedCalls as GeminiStreamRequest['approvedCalls'])
        : undefined,
      priorToolResults: Array.isArray(body.priorToolResults)
        ? (body.priorToolResults as GeminiStreamRequest['priorToolResults'])
        : undefined,
    };

    const controller = new AbortController();
    activeStreams.set(requestId, controller);
    req.on('close', () => {
      controller.abort();
      activeStreams.delete(requestId);
    });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const emit = (event: string, data: Record<string, unknown>) => {
      if (res.writableEnded || controller.signal.aborted) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    emit('ready', { requestId });

    try {
      await runGeminiInteractionStream(streamRequest, {
        shellRoot: config.shellRoot,
        mcpManager,
        emitter: { emit },
        signal: controller.signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit('error', { error: message });
    } finally {
      activeStreams.delete(requestId);
      if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${req.method} ${pathname}` });
}

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('Request payload exceeds maximum allowed size (2MB).');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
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
      console.log(`  Gemini API key: ${config.geminiApiKeyConfigured ? 'loaded from GEMINI_API_KEY' : 'NOT SET (set GEMINI_API_KEY in .env)'}`);
      console.log(`  Pairing token:  ${config.authToken}${config.authTokenGenerated ? ' (generated for this session)' : ' (from AISTUDIO_BACKEND_TOKEN)'}`);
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
