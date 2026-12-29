import { describe, expect, it } from 'vitest';
import { buildAutomationToolContinuationPrompt } from '../core/automation/runner';
import type { ToolExecutionRecord } from '../core/types';

const SUCCESS_EXECUTION: ToolExecutionRecord = {
  name: 'web_search',
  provider: {
    kind: 'local',
    id: 'web',
    displayName: 'DeepSeek++ Web Search',
    transport: 'in_process',
  },
  result: {
    ok: true,
    summary: 'Search completed with 1 results',
    detail: 'One result',
    output: [{ title: 'Result', url: 'https://example.com' }],
  },
};

describe('automation model prompts', () => {
  it('localizes automation continuation prompts and preserves tool_results tags', () => {
    const english = buildAutomationToolContinuationPrompt([SUCCESS_EXECUTION], 'en');
    const chinese = buildAutomationToolContinuationPrompt([SUCCESS_EXECUTION], 'zh-CN');

    expect(english).toContain('MCP tool results just executed for the automation');
    expect(english).toContain('<tool_results>');
    expect(english).toContain('</tool_results>');
    expect(chinese).toContain('以下是自动化任务刚刚执行的 MCP 工具结果');
    expect(chinese).toContain('<tool_results>');
  });
});
