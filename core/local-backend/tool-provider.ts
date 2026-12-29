import {
  translate as translateBackground,
  type LocaleMessageKey,
  type MessageParams,
  type SupportedLocale,
} from '../i18n/background';
import type { RuntimeToolProvider } from '../tool/provider-registry';
import type { JsonValue, ToolDescriptor, ToolResult } from '../tool/types';
import { executeLocalBackendTool, listLocalBackendTools } from './client';
import { getLocalBackendConfig } from './config';
import { localizeLocalBackendError } from './error-i18n';

export const LOCAL_BACKEND_TOOL_PROVIDER_ID = 'local-backend';

export interface LocalBackendToolProviderOptions {
  translate?: (locale: SupportedLocale, key: LocaleMessageKey, params?: MessageParams) => string;
}

export function createLocalBackendToolProvider(
  options?: LocalBackendToolProviderOptions,
): RuntimeToolProvider {
  const translate =
    options?.translate ?? ((locale, key, params) => translateBackground(locale, key, params));
  return {
    registration: { kind: 'local', id: LOCAL_BACKEND_TOOL_PROVIDER_ID },
    async listTools(context): Promise<ToolDescriptor[]> {
      const config = await getLocalBackendConfig();
      if (!config.enableLocalTools || !config.pairingToken) return [];
      const tools = await listLocalBackendTools(config);
      return tools.map(
        (tool): ToolDescriptor => ({
          id: `${LOCAL_BACKEND_TOOL_PROVIDER_ID}:${tool.name}`,
          provider: {
            kind: 'local',
            id: LOCAL_BACKEND_TOOL_PROVIDER_ID,
            displayName:
              tool.provider === 'local-mcp'
                ? translate(context.locale, 'tool.localBackend.mcpProviderName')
                : translate(context.locale, 'tool.localBackend.shellProviderName'),
            transport: 'in_process',
          },
          name: tool.name,
          invocationName: tool.name,
          title: tool.name,
          description: tool.description,
          inputSchema: {
            type: 'object',
            properties: Object.fromEntries(
              Object.entries(tool.parameters.properties).map(([key, prop]) => [
                key,
                { type: prop.type, description: prop.description },
              ]),
            ),
            required: tool.parameters.required ?? [],
          },
          execution: {
            enabled: true,
            mode: 'auto',
            risk: tool.risk === 'read' ? 'low' : tool.risk === 'write' ? 'medium' : 'high',
            timeoutMs: 30_000,
            maxResultBytes: 64 * 1024,
          },
        }),
      );
    },
    async execute(call, _authorizedDescriptor, context): Promise<ToolResult> {
      const config = await getLocalBackendConfig();
      const startedAt = Date.now();
      const args =
        call.payload && typeof call.payload === 'object' && !Array.isArray(call.payload)
          ? (call.payload as Record<string, unknown>)
          : {};
      try {
        const result = await executeLocalBackendTool(
          config,
          {
            name: call.name,
            arguments: args,
            approved: true,
          },
          context.signal,
        );
        return {
          ok: result.ok,
          name: result.name,
          summary: result.summary,
          detail: result.detail,
          output: (result.output ?? undefined) as JsonValue | undefined,
          truncated: result.truncated,
          startedAt,
          completedAt: Date.now(),
          durationMs: result.durationMs,
        };
      } catch (error) {
        const message = localizeLocalBackendError(error, (key, params) =>
          translate(context.locale, key, params),
        );
        return {
          ok: false,
          name: call.name,
          summary: translate(context.locale, 'tool.localBackend.toolFailed'),
          detail: message,
          startedAt,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
          error: {
            code: 'local_backend_tool_error',
            message,
            retryable: true,
          },
        };
      }
    },
  };
}
