import { describe, expect, it } from 'vitest';
import { normalizeMcpToolDescriptor, type McpServerConfig } from '../core/mcp';

describe('MCP tool descriptor normalization contract', () => {
  it('preserves an MCP JSON Schema object in additionalProperties', () => {
    const descriptor = normalizeMcpToolDescriptor(mcpServerFixture(), {
      name: 'lookup_labels',
      inputSchema: {
        type: 'object',
        additionalProperties: { type: 'string' },
      },
    });

    expect(descriptor.name).toBe('lookup_labels');
    expect(descriptor.inputSchema).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: { type: 'string' },
    });
  });
});

function mcpServerFixture(): McpServerConfig {
  return {
    version: 1,
    id: 'schema-contract',
    displayName: 'Schema Contract',
    enabled: true,
    transport: { kind: 'streamable_http', url: 'https://example.test/mcp' },
    headers: [],
    secrets: [],
    timeouts: { connectMs: 5_000, requestMs: 60_000, discoveryMs: 10_000 },
    limits: { maxResultBytes: 128_000, maxToolCount: 16 },
    allowlist: { mode: 'all', toolNames: [] },
    execution: { mode: 'auto', enabled: true },
    status: 'ready',
    lastConnectedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };
}
