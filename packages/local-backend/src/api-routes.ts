import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LocalBackendConfig } from './config';
import {
  formatDiagnosticError,
  inspectShellHostLogStatus,
  sanitizeDiagnosticDetails,
  type LocalBackendDiagnosticBuffer,
} from './diagnostics';
import {
  executeUnifiedLocalTool,
  listAllLocalTools,
  runGeminiInteractionStream,
  SUPPORTED_GEMINI_MODELS,
  type GeminiStreamRequest,
} from './gemini-service';
import { LocalMcpManager, MCP_READONLY_PRESETS } from './mcp-manager';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface ApiRouteContext {
  config: LocalBackendConfig;
  mcpManager: LocalMcpManager;
  activeStreams: Map<string, AbortController>;
  diagnostics?: LocalBackendDiagnosticBuffer;
  jsonHeaders?: Record<string, string>;
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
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

export function buildHealthPayload(authorized: boolean): Record<string, unknown> {
  return {
    ok: true,
    service: 'aistudio-plus-local-backend',
    version: '1.0.0',
    authorized,
    geminiApiKeyConfigured: authorized
      ? Boolean((process.env.GEMINI_API_KEY ?? '').trim())
      : undefined,
  };
}

export async function handleAuthenticatedApiRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  ctx: ApiRouteContext,
): Promise<boolean> {
  const { config, mcpManager, activeStreams, diagnostics, jsonHeaders } = ctx;

  if (req.method === 'GET' && pathname === '/api/diagnostics') {
    const mcpServers = mcpManager.listServers().map((server) => ({
      id: server.id,
      name: server.name,
      transport: server.transport,
      enabled: server.enabled,
      connected: server.connected,
      toolCount: server.toolCount,
      lastError: server.lastError ? (sanitizeDiagnosticDetails(server.lastError) ?? null) : null,
    }));
    sendJson(
      res,
      200,
      {
        ok: true,
        service: 'aistudio-plus-local-backend',
        version: '1.0.0',
        collectedAt: new Date().toISOString(),
        uptimeSec: Math.floor(process.uptime()),
        nodeVersion: process.version,
        platform: process.platform,
        entries: diagnostics ? diagnostics.snapshot() : [],
        mcpServers,
        shellHostLogs: inspectShellHostLogStatus(),
      },
      jsonHeaders,
    );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    const mcpServers = mcpManager.listServers();
    const tools = listAllLocalTools(mcpManager);
    sendJson(
      res,
      200,
      {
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
      },
      jsonHeaders,
    );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/tools') {
    sendJson(
      res,
      200,
      {
        ok: true,
        tools: listAllLocalTools(mcpManager),
      },
      jsonHeaders,
    );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tools/execute') {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const args =
      body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {};
    const approved = body.approved === true;
    if (!name) {
      sendJson(res, 400, { ok: false, error: 'Tool "name" is required.' }, jsonHeaders);
      return true;
    }
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const result = await executeUnifiedLocalTool(config.shellRoot, mcpManager, name, args, {
      approved,
      signal: controller.signal,
    });
    diagnostics?.record({
      level: result.ok ? 'info' : 'warn',
      source: 'local-tool',
      message: `tool ${result.ok ? 'ok' : 'failed'}: ${name}`,
      details: `provider=${result.provider} durationMs=${result.durationMs} summary=${result.summary}`,
    });
    sendJson(res, 200, { ok: true, result }, jsonHeaders);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/presets') {
    sendJson(res, 200, { ok: true, presets: MCP_READONLY_PRESETS }, jsonHeaders);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/sync/workspace-snapshot') {
    sendJson(
      res,
      200,
      {
        ok: true,
        snapshot: {
          schemaVersion: 1,
          updatedAt: new Date().toISOString(),
          mcpServers: mcpManager.exportRedactedConfigs(),
        },
      },
      jsonHeaders,
    );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sync/workspace-restore') {
    const body = await readJsonBody(req);
    const rawServers = Array.isArray(body.mcpServers) ? body.mcpServers.slice(0, 50) : null;
    if (!rawServers) {
      sendJson(
        res,
        400,
        { ok: false, error: 'Snapshot must include an "mcpServers" array.' },
        jsonHeaders,
      );
      return true;
    }
    let restoredCount = 0;
    for (const item of rawServers) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      // Never accept untrusted secrets from cloud snapshot; preserve existing local secrets if same id exists
      const safeInput = {
        id: obj.id,
        name: obj.name,
        transport: obj.transport,
        enabled: obj.enabled !== false,
        readOnly: obj.readOnly !== false,
        requireApproval: obj.readOnly === false ? true : false,
        command: obj.command,
        args: obj.args,
        url: obj.url,
      };
      await mcpManager.addServer(safeInput);
      restoredCount += 1;
    }
    sendJson(res, 200, { ok: true, restoredCount, servers: mcpManager.listServers() }, jsonHeaders);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/servers') {
    sendJson(res, 200, { ok: true, servers: mcpManager.listServers() }, jsonHeaders);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mcp/servers') {
    const body = await readJsonBody(req);
    const server = await mcpManager.addServer(body);
    sendJson(res, 201, { ok: true, server }, jsonHeaders);
    return true;
  }

  const refreshMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/refresh$/);
  if (req.method === 'POST' && refreshMatch) {
    const serverId = decodeURIComponent(refreshMatch[1]!);
    const server = await mcpManager.refreshServer(serverId);
    sendJson(res, 200, { ok: true, server }, jsonHeaders);
    return true;
  }

  const deleteMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)$/);
  if (req.method === 'DELETE' && deleteMatch) {
    const serverId = decodeURIComponent(deleteMatch[1]!);
    const removed = await mcpManager.removeServer(serverId);
    sendJson(
      res,
      removed ? 200 : 404,
      removed ? { ok: true } : { ok: false, error: 'MCP server not found.' },
      jsonHeaders,
    );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/chat/abort') {
    const body = await readJsonBody(req);
    const requestId = typeof body.requestId === 'string' ? body.requestId : '';
    const controller = activeStreams.get(requestId);
    if (controller) {
      controller.abort();
      activeStreams.delete(requestId);
    }
    sendJson(res, 200, { ok: true }, jsonHeaders);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/chat/stream') {
    const body = await readJsonBody(req);
    const requestId =
      typeof body.requestId === 'string' && body.requestId.trim()
        ? body.requestId.trim()
        : `req_${Date.now()}`;
    const messages = Array.isArray(body.messages)
      ? body.messages.filter(
          (item): item is { role: 'user' | 'assistant'; content: string } =>
            Boolean(item) &&
            typeof item === 'object' &&
            ((item as { role?: unknown }).role === 'user' ||
              (item as { role?: unknown }).role === 'assistant') &&
            typeof (item as { content?: unknown }).content === 'string',
        )
      : [];

    const streamRequest: GeminiStreamRequest = {
      messages,
      systemInstruction:
        typeof body.systemInstruction === 'string' ? body.systemInstruction : undefined,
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
      diagnostics?.record({
        level: 'error',
        source: 'local-chat',
        message: 'Chat stream failed',
        details: formatDiagnosticError(error),
      });
      emit('error', { error: message });
    } finally {
      activeStreams.delete(requestId);
      if (!res.writableEnded) {
        res.end();
      }
    }
    return true;
  }

  return false;
}
