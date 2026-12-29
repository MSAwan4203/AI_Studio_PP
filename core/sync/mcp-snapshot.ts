export interface RedactedMcpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  readOnly: boolean;
  requireApproval?: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
}

export interface McpServersSyncPayload {
  schemaVersion: 1;
  updatedAt: string;
  mcpServers: RedactedMcpServerConfig[];
}

export const MCP_SERVERS_SYNC_SCHEMA_VERSION = 1 as const;
export const MAX_SYNCED_MCP_SERVERS = 50;

/**
 * Validates and sanitizes a single redacted MCP server entry.
 * Explicitly strips any `headers` or `env` fields so secrets never enter or leave cloud sync.
 */
export function sanitizeRedactedMcpServerConfig(
  value: unknown,
  path = 'mcpServers',
): RedactedMcpServerConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const transport = raw.transport === 'stdio' || raw.transport === 'http' ? raw.transport : null;

  if (!id) throw new Error(`${path}.id is required`);
  if (!name) throw new Error(`${path}.name is required`);
  if (!transport) throw new Error(`${path}.transport must be "stdio" or "http"`);

  const enabled = raw.enabled !== false;
  const readOnly = raw.readOnly !== false;
  const requireApproval =
    typeof raw.requireApproval === 'boolean' ? raw.requireApproval : !readOnly;

  if (transport === 'stdio') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : '';
    if (!command) throw new Error(`${path}.command is required for stdio transport`);
    const args = Array.isArray(raw.args)
      ? raw.args.filter((item): item is string => typeof item === 'string')
      : [];
    const cwd =
      typeof raw.cwd === 'string' && raw.cwd.trim().length > 0 ? raw.cwd.trim() : undefined;
    return {
      id,
      name,
      transport,
      enabled,
      readOnly,
      requireApproval,
      command,
      args,
      ...(cwd ? { cwd } : {}),
    };
  }

  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) throw new Error(`${path}.url is required for http transport`);
  return {
    id,
    name,
    transport,
    enabled,
    readOnly,
    requireApproval,
    url,
  };
}

export function decodeMcpServersSyncPayload(
  value: unknown,
  path = 'mcp-servers.json',
): McpServersSyncPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== MCP_SERVERS_SYNC_SCHEMA_VERSION) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }
  if (!Array.isArray(raw.mcpServers)) {
    throw new Error(`${path}.mcpServers must be an array`);
  }
  if (raw.mcpServers.length > MAX_SYNCED_MCP_SERVERS) {
    throw new Error(`${path}.mcpServers exceeds maximum of ${MAX_SYNCED_MCP_SERVERS} entries`);
  }
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.trim().length > 0
      ? raw.updatedAt.trim()
      : new Date(0).toISOString();

  const seenIds = new Set<string>();
  const mcpServers = raw.mcpServers.map((entry, index) => {
    const sanitized = sanitizeRedactedMcpServerConfig(entry, `${path}.mcpServers[${index}]`);
    if (seenIds.has(sanitized.id)) {
      throw new Error(`${path}.mcpServers[${index}].id is duplicated: ${sanitized.id}`);
    }
    seenIds.add(sanitized.id);
    return sanitized;
  });

  return {
    schemaVersion: MCP_SERVERS_SYNC_SCHEMA_VERSION,
    updatedAt,
    mcpServers,
  };
}
