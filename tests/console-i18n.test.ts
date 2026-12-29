import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { handleAuthenticatedApiRoute } from '../packages/local-backend/src/api-routes';
import {
  CONSOLE_EN_MESSAGES,
  CONSOLE_MESSAGES,
  CONSOLE_ZH_CN_MESSAGES,
  localizeLocalTools,
  localizeMcpPresets,
  normalizeConsoleLocale,
  serializeConsoleDictionariesForScript,
  translateConsole,
  type ConsoleLocale,
} from '../packages/local-backend/src/console-i18n';
import { LocalMcpManager, MCP_READONLY_PRESETS } from '../packages/local-backend/src/mcp-manager';
import { renderDashboardHtml } from '../packages/local-backend/src/preview-server';
import {
  LOCAL_SHELL_TOOLS,
  type LocalToolDefinition,
} from '../packages/local-backend/src/shell-service';

function extractPlaceholders(text: string): string[] {
  return Array.from(text.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]!).sort();
}

describe('console-i18n dictionaries and helpers', () => {
  it('maintains exact key and placeholder parity between en and zh-CN', () => {
    const enKeys = Object.keys(CONSOLE_EN_MESSAGES).sort();
    const zhKeys = Object.keys(CONSOLE_ZH_CN_MESSAGES).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(150);

    for (const key of enKeys) {
      const enVal = CONSOLE_EN_MESSAGES[key as keyof typeof CONSOLE_EN_MESSAGES];
      const zhVal = CONSOLE_ZH_CN_MESSAGES[key as keyof typeof CONSOLE_ZH_CN_MESSAGES];
      expect(typeof enVal).toBe('string');
      expect(typeof zhVal).toBe('string');
      if (key !== 'sidebar.footer.adaptedSuffix') {
        expect(enVal.trim().length, `en key "${key}" should be non-empty`).toBeGreaterThan(0);
      }
      expect(zhVal.trim().length, `zh-CN key "${key}" should be non-empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal), `placeholder mismatch for key "${key}"`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });

  it('normalizes browser locale strings to zh-CN or en', () => {
    expect(normalizeConsoleLocale('zh')).toBe('zh-CN');
    expect(normalizeConsoleLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeConsoleLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeConsoleLocale('zh-TW')).toBe('zh-CN');
    expect(normalizeConsoleLocale('ZH-cn')).toBe('zh-CN');
    expect(normalizeConsoleLocale('en')).toBe('en');
    expect(normalizeConsoleLocale('en-US')).toBe('en');
    expect(normalizeConsoleLocale('fr-FR')).toBe('en');
    expect(normalizeConsoleLocale('')).toBe('en');
    expect(normalizeConsoleLocale(null)).toBe('en');
    expect(normalizeConsoleLocale(undefined)).toBe('en');
  });

  it('translates keys with parameter interpolation and falls back safely', () => {
    expect(translateConsole('en', 'overview.kpi.backendMeta', { port: 3000 })).toBe(
      'Port 3000 · Local Node.js',
    );
    expect(translateConsole('zh-CN', 'overview.kpi.backendMeta', { port: 3000 })).toBe(
      '端口 3000 · 本地 Node.js',
    );
    // Missing key falls back to key name
    expect(translateConsole('zh-CN', 'nonexistent.missing.key')).toBe('nonexistent.missing.key');
    // Unknown locale falls back to English
    expect(translateConsole('fr' as ConsoleLocale, 'topbar.refreshStatus')).toBe('Refresh Status');
    // Missing interpolation parameter preserves placeholder token
    expect(translateConsole('en', 'overview.kpi.toolsMeta', {})).toBe(
      '{count} MCP server(s) attached',
    );
  });

  it('localizes MCP_READONLY_PRESETS while preserving machine-readable identifiers', () => {
    const localizedZh = localizeMcpPresets(MCP_READONLY_PRESETS, 'zh-CN');
    expect(localizedZh).toHaveLength(MCP_READONLY_PRESETS.length);

    for (let i = 0; i < MCP_READONLY_PRESETS.length; i++) {
      const orig = MCP_READONLY_PRESETS[i]!;
      const zh = localizedZh[i]!;
      expect(zh.id).toBe(orig.id);
      expect(zh.name).toBe(orig.name);
      expect(zh.transport).toBe(orig.transport);
      expect(zh.url).toBe(orig.url);
      expect(zh.readOnly).toBe(true);
      expect(zh.requireApproval).toBe(false);
      expect(zh.label).not.toBe(orig.label);
      expect(zh.description).not.toBe(orig.description);
      if (orig.headerPlaceholder) {
        expect(zh.headerPlaceholder).toBeDefined();
        expect(zh.headerPlaceholder).not.toBe(orig.headerPlaceholder);
      }
    }
  });

  it('localizes LOCAL_SHELL_TOOLS and parameter descriptions while leaving MCP tools intact', () => {
    const mockMcpTool: LocalToolDefinition = {
      name: 'mcp_github_list_issues',
      description: 'List issues from GitHub MCP server',
      provider: 'local-mcp',
      serverId: 'srv-1',
      risk: 'read',
      requiresApproval: false,
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository slug' },
        },
        required: ['repo'],
      },
    };

    const localizedZh = localizeLocalTools([...LOCAL_SHELL_TOOLS, mockMcpTool], 'zh-CN');
    expect(localizedZh).toHaveLength(LOCAL_SHELL_TOOLS.length + 1);

    for (let i = 0; i < LOCAL_SHELL_TOOLS.length; i++) {
      const orig = LOCAL_SHELL_TOOLS[i]!;
      const zh = localizedZh[i]!;
      expect(zh.name).toBe(orig.name);
      expect(zh.provider).toBe('local-shell');
      expect(zh.risk).toBe(orig.risk);
      expect(zh.requiresApproval).toBe(orig.requiresApproval);
      expect(zh.parameters.required).toEqual(orig.parameters.required);
      expect(zh.description).not.toBe(orig.description);
      for (const paramName of Object.keys(orig.parameters.properties)) {
        expect(zh.parameters.properties[paramName]!.type).toBe(
          orig.parameters.properties[paramName]!.type,
        );
        expect(zh.parameters.properties[paramName]!.description).not.toBe(
          orig.parameters.properties[paramName]!.description,
        );
      }
    }

    // Non-shell MCP tools are passed through untouched
    expect(localizedZh[LOCAL_SHELL_TOOLS.length]).toEqual(mockMcpTool);
  });

  it('serializes dictionaries safely for inline script tags', () => {
    const serialized = serializeConsoleDictionariesForScript();
    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<');
    expect(serialized).not.toContain('>');
    const parsed = JSON.parse(serialized) as typeof CONSOLE_MESSAGES;
    expect(Object.keys(parsed)).toEqual(['en', 'zh-CN']);
    expect(parsed['zh-CN']['doc.title']).toBe(CONSOLE_ZH_CN_MESSAGES['doc.title']);
  });
});

describe('API route ?lang= resolution for presets and tools', () => {
  function createMockResponse() {
    let statusCode = 0;
    let body = '';
    const res = {
      writeHead(code: number) {
        statusCode = code;
        return this;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
        return this;
      },
    } as unknown as ServerResponse;

    return {
      res,
      getResult: () => ({
        statusCode,
        json: body ? (JSON.parse(body) as Record<string, unknown>) : null,
      }),
    };
  }

  function createMockGet(url: string): IncomingMessage {
    const stream = Readable.from([]) as unknown as IncomingMessage;
    stream.method = 'GET';
    stream.url = url;
    return stream;
  }

  it('returns English by default and Simplified Chinese when ?lang=zh-CN is requested', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'aistudio-pp-i18n-route-test-'));
    const mcpManager = new LocalMcpManager(tempDir);
    const activeStreams = new Map<string, AbortController>();
    const config = {
      host: '127.0.0.1' as const,
      port: 3000,
      authToken: 'test-token',
      authTokenGenerated: false,
      shellRoot: tempDir,
      mcpServersFile: join(tempDir, 'mcp-servers.json'),
      allowedExtensionIds: new Set<string>(),
      geminiApiKeyConfigured: false,
    };

    try {
      const presetsDefaultMock = createMockResponse();
      await handleAuthenticatedApiRoute(
        createMockGet('/api/mcp/presets'),
        presetsDefaultMock.res,
        '/api/mcp/presets',
        { config, mcpManager, activeStreams },
      );
      const presetsDefault = presetsDefaultMock.getResult().json as {
        ok: boolean;
        presets: Array<{ id: string; label: string }>;
      };
      expect(presetsDefault.ok).toBe(true);
      expect(presetsDefault.presets[0]!.id).toBe('github-readonly');
      expect(presetsDefault.presets[0]!.label).toBe('GitHub (Read-Only)');

      const presetsZhMock = createMockResponse();
      await handleAuthenticatedApiRoute(
        createMockGet('/api/mcp/presets?lang=zh-CN'),
        presetsZhMock.res,
        '/api/mcp/presets',
        { config, mcpManager, activeStreams },
      );
      const presetsZh = presetsZhMock.getResult().json as {
        ok: boolean;
        presets: Array<{ id: string; label: string }>;
      };
      expect(presetsZh.ok).toBe(true);
      expect(presetsZh.presets[0]!.id).toBe('github-readonly');
      expect(presetsZh.presets[0]!.label).toBe('GitHub（只读）');

      const toolsDefaultMock = createMockResponse();
      await handleAuthenticatedApiRoute(
        createMockGet('/api/tools'),
        toolsDefaultMock.res,
        '/api/tools',
        { config, mcpManager, activeStreams },
      );
      const toolsDefault = toolsDefaultMock.getResult().json as {
        ok: boolean;
        tools: LocalToolDefinition[];
      };
      expect(toolsDefault.ok).toBe(true);
      expect(toolsDefault.tools[0]!.name).toBe('local_workspace_list');
      expect(toolsDefault.tools[0]!.description).toBe(LOCAL_SHELL_TOOLS[0]!.description);

      const toolsZhMock = createMockResponse();
      await handleAuthenticatedApiRoute(
        createMockGet('/api/tools?lang=zh-CN'),
        toolsZhMock.res,
        '/api/tools',
        { config, mcpManager, activeStreams },
      );
      const toolsZh = toolsZhMock.getResult().json as {
        ok: boolean;
        tools: LocalToolDefinition[];
      };
      expect(toolsZh.ok).toBe(true);
      expect(toolsZh.tools[0]!.name).toBe('local_workspace_list');
      expect(toolsZh.tools[0]!.description).toBe(
        CONSOLE_ZH_CN_MESSAGES['tool.local_workspace_list.description'],
      );
      expect(toolsZh.tools[0]!.parameters.properties.dir!.description).toBe(
        CONSOLE_ZH_CN_MESSAGES['tool.local_workspace_list.param.dir'],
      );
    } finally {
      mcpManager.shutdownAll();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('renderDashboardHtml i18n integrity', () => {
  it('embeds language toggle, valid data-i18n keys, and avoids innerHTML', () => {
    const html = renderDashboardHtml('test-preview-token');
    expect(html).toContain('id="lang-toggle"');
    expect(html).toContain('data-lang="en"');
    expect(html).toContain('data-lang="zh-CN"');
    expect(html).toContain('function applyLocale(');
    expect(html).not.toContain('.innerHTML');

    const attrRegex = /data-i18n(?:-(?:placeholder|aria-label))?="([^"]+)"/g;
    const referencedKeys = Array.from(html.matchAll(attrRegex), (m) => m[1]!);
    expect(referencedKeys.length).toBeGreaterThan(80);
    for (const key of referencedKeys) {
      expect(
        Object.prototype.hasOwnProperty.call(CONSOLE_EN_MESSAGES, key),
        `HTML references unknown i18n key "${key}"`,
      ).toBe(true);
      expect(
        Object.prototype.hasOwnProperty.call(CONSOLE_ZH_CN_MESSAGES, key),
        `zh-CN dictionary missing HTML i18n key "${key}"`,
      ).toBe(true);
    }
  });
});
