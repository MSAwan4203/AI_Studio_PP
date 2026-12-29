import { describe, expect, it, vi } from 'vitest';
import { createArtifactToolDescriptors } from '../core/artifact';
import { createToolCallFromInvocation, createToolInvocationCatalog } from '../core/tool';
import { INCOMPLETE_TOOL_CALL_ERROR_CODE } from '../core/tool/execution-error';
import { ToolProviderRegistry, type RuntimeToolProvider } from '../core/tool/provider-registry';
import { createRuntimeToolRuntime } from '../core/tool/runtime';

describe('runtime incomplete tool call rejection', () => {
  const descriptors = createArtifactToolDescriptors('en');

  it('never sends an incomplete terminal call to a tool provider', async () => {
    const descriptor = descriptors[0];
    const providerExecute = vi.fn();
    const provider: RuntimeToolProvider = {
      registration: { kind: descriptor.provider.kind, id: descriptor.provider.id },
      listTools: async () => [descriptor],
      execute: providerExecute,
    };
    const runtime = createRuntimeToolRuntime(new ToolProviderRegistry([provider]));
    const catalog = createToolInvocationCatalog([descriptor]);
    const failure = createToolCallFromInvocation(
      descriptor.invocationName,
      {},
      `<${descriptor.invocationName}>{"filename":"unfinished.html"`,
      catalog,
      {
        parseError: {
          code: INCOMPLETE_TOOL_CALL_ERROR_CODE,
          message: `Tool call ended before the closing tag </${descriptor.invocationName}>.`,
          retryable: false,
          details: { invocationName: descriptor.invocationName },
        },
      },
    );
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
      },
    });

    try {
      await expect(
        runtime.executeToolCall(
          failure,
          {
            kind: 'trusted',
            trigger: 'agent_run',
            requestId: 'request-unclosed',
          },
          'en',
        ),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'tool_call_incomplete' },
      });
      expect(providerExecute).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
