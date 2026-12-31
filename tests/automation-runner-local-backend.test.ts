import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationRunnerRequest } from '../core/automation/types';
import type { LocalBackendClientConfig } from '../core/local-backend/config';
import type { LocalBackendChatStreamResult } from '../core/local-backend/client';
import { AutomationExecutionStoppedError } from '../core/automation/execution';
import {
  runLocalBackendAutomation,
  type LocalBackendAutomationOptions,
} from '../core/automation/runner';
import type { ToolResult } from '../core/types';

const streamMock = vi.hoisted(() => vi.fn());

vi.mock('../core/local-backend/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/local-backend/client')>();
  return {
    ...actual,
    streamLocalBackendChat: streamMock,
  };
});

const config: LocalBackendClientConfig = {
  baseUrl: 'http://127.0.0.1:3456',
  pairingToken: 'test-token',
  model: 'gemini-helium',
  thinkingLevel: 'medium',
  enableLocalTools: true,
};

function createExecution(controller: AbortController) {
  return {
    runId: 'run-1',
    automationId: 'automation-1',
    deadlineAt: Date.now() + 60_000,
    attempt: 1,
    signal: controller.signal,
    createIdempotencyKey: (scope: string) => `automation:run-1:${scope}`,
    assertActive: () => {
      if (controller.signal.aborted) {
        throw new AutomationExecutionStoppedError('cancelled', 'Automation run was cancelled.');
      }
    },
  };
}

function createRequest(overrides: Partial<AutomationRunnerRequest> = {}): AutomationRunnerRequest {
  return {
    runId: 'run-1',
    automationId: 'automation-1',
    deadlineAt: Date.now() + 60_000,
    prompt: 'Say hello.',
    trigger: 'manual',
    chatSessionId: null,
    parentMessageId: null,
    promptOptions: {
      modelType: null,
      searchEnabled: false,
      thinkingEnabled: false,
      refFileIds: [],
    },
    requestedAt: Date.now(),
    ...overrides,
  };
}

function createOptions(
  controller: AbortController,
  executeToolCall?: (
    call: unknown,
    toolExecution: { signal?: AbortSignal; idempotencyKey: string },
  ) => Promise<ToolResult>,
): LocalBackendAutomationOptions {
  return {
    config,
    systemInstruction: 'You are a helpful assistant.',
    executeToolCall,
    execution: createExecution(controller),
  };
}

describe('runLocalBackendAutomation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('completes successfully with streamed text and no tools', async () => {
    const controller = new AbortController();
    streamMock.mockResolvedValue({
      fullText: 'Hello from local backend.',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [],
    } as LocalBackendChatStreamResult);

    const result = await runLocalBackendAutomation(createRequest(), createOptions(controller));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.assistantText).toBe('Hello from local backend.');
      expect(result.toolExecutions).toBeUndefined();
    }
    expect(streamMock).toHaveBeenCalledTimes(1);
  });

  it('executes read-only tools automatically', async () => {
    const controller = new AbortController();
    const executeToolCall = vi.fn(async () => ({
      ok: true,
      summary: 'echo result',
      name: 'mcp_echo',
    }));
    streamMock.mockResolvedValueOnce({
      fullText: 'Calling tool.',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [
        {
          callId: 'call-1',
          name: 'mcp_echo',
          provider: 'local-shell',
          arguments: { text: 'hi' },
          risk: 'read',
        },
      ],
    } as LocalBackendChatStreamResult);

    const result = await runLocalBackendAutomation(
      createRequest(),
      createOptions(controller, executeToolCall),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(executeToolCall).toHaveBeenCalledTimes(1);
      expect(result.toolExecutions).toHaveLength(1);
      expect(result.toolExecutions?.[0].result.ok).toBe(true);
    }
  });

  it('skips write and exec tools with approval required error', async () => {
    const controller = new AbortController();
    const executeToolCall = vi.fn(async () => ({
      ok: true,
      summary: 'read result',
      name: 'mcp_read',
    }));
    streamMock.mockResolvedValueOnce({
      fullText: 'I need a tool.',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [
        {
          callId: 'call-1',
          name: 'shell_exec',
          provider: 'local-shell',
          arguments: { command: 'rm -rf /' },
          risk: 'exec',
        },
        {
          callId: 'call-2',
          name: 'mcp_write',
          provider: 'local-mcp',
          arguments: { key: 'value' },
          risk: 'write',
        },
        {
          callId: 'call-3',
          name: 'mcp_read',
          provider: 'local-mcp',
          arguments: { path: '/foo' },
          risk: 'read',
        },
      ],
    } as LocalBackendChatStreamResult);
    streamMock.mockResolvedValue({
      fullText: 'Done.',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [],
    } as LocalBackendChatStreamResult);

    const result = await runLocalBackendAutomation(
      createRequest(),
      createOptions(controller, executeToolCall),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      // Only the read-only tool (mcp_read) is auto-executed; write/exec are skipped
      expect(executeToolCall).toHaveBeenCalledTimes(1);
      const executions = result.toolExecutions ?? [];
      const readExec = executions.find((e) => e.name === 'mcp_read');
      expect(readExec).not.toBeUndefined();
      if (readExec) {
        expect(readExec.result.ok).toBe(true);
      }
      expect(executions).toHaveLength(3);
      const writeExec = executions.filter(
        (e) => e.result.error?.code === 'local_backend_tool_approval_required',
      );
      expect(writeExec).toHaveLength(2);
      const read = executions.filter((e) => e.result.ok === true);
      expect(read).toHaveLength(1);
    }
  });

  it('propagates abort signal to the stream', async () => {
    const controller = new AbortController();
    streamMock.mockResolvedValue({
      fullText: '',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [],
    } as LocalBackendChatStreamResult);

    controller.abort();
    await expect(
      runLocalBackendAutomation(createRequest(), createOptions(controller)),
    ).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('returns a failure when the stream errors', async () => {
    const controller = new AbortController();
    streamMock.mockRejectedValue(new Error('backend connection lost'));

    const result = await runLocalBackendAutomation(createRequest(), createOptions(controller));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('local_backend_run_failed');
      expect(result.error.message).toBe('backend connection lost');
      expect(result.error.phase).toBe('runner');
      expect(result.error.retryable).toBe(false);
    }
  });

  it('stops after the tool continuation limit', async () => {
    const controller = new AbortController();
    const executeToolCall = vi.fn(async () => ({
      ok: true,
      summary: 'done',
      name: 'mcp_echo',
    }));
    streamMock.mockResolvedValue({
      fullText: 'More tools.',
      fullReasoning: '',
      model: 'gemini-helium',
      pendingApprovals: [
        {
          callId: 'call-1',
          name: 'mcp_echo',
          provider: 'local-shell',
          arguments: {},
          risk: 'read',
        },
      ],
    } as LocalBackendChatStreamResult);

    const result = await runLocalBackendAutomation(
      createRequest(),
      createOptions(controller, executeToolCall),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(streamMock).toHaveBeenCalledTimes(3);
      expect(executeToolCall).toHaveBeenCalledTimes(3);
    }
  });
});
