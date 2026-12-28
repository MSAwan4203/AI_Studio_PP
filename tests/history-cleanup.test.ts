import { describe, expect, it } from 'vitest';
import { stripToolCallsFromHistory } from '../core/interceptor/history-cleanup';
import { augmentRequestBody } from '../core/interceptor/request-augmentation';
import { createArtifactToolDescriptors } from '../core/artifact';
import { createDefaultToolDescriptors } from '../core/tool';

describe('history cleanup', () => {
  it('restores the exact no-argument Skill command without exposing instructions', () => {
    const augmented = augmentRequestBody(JSON.stringify({
      prompt: '/shell',
      parent_message_id: null,
      thinking_enabled: false,
    }), {
      memories: [],
      skills: [{
        name: 'shell',
        instructions: 'Private Shell Skill instructions.',
        memoryEnabled: false,
      }],
      activePreset: null,
      modelType: null,
      toolDescriptors: [],
      messageCount: 0,
      locale: 'en',
    });
    const storedPrompt = JSON.parse(augmented?.body ?? '{}').prompt;
    const json = {
      data: {
        biz_data: {
          chat_messages: [{
            message_id: 0,
            message_role: 'user',
            content: storedPrompt,
          }],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: createDefaultToolDescriptors(),
      onToolCallsRestored: () => undefined,
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe('/shell');
  });

  it('adds assistant message anchors to restored tool-call records', () => {
    const records: unknown[] = [];
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 10,
              message_role: 'user',
              content: 'Save this',
            },
            {
              message_id: 11,
              message_role: 'assistant',
              parent_message_id: 10,
              content: [
                'Saved.',
                '<memory_save>',
                '{"type":"topic","name":"anchor","content":"ok","tags":[]}',
                '</memory_save>',
              ].join('\n'),
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: createDefaultToolDescriptors(),
      onToolCallsRestored: (next) => records.push(...next),
    });

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      metadata: {
        messageId: 11,
        parentMessageId: 10,
        assistantMessageIndex: 0,
        role: 'assistant',
      },
    });
  });

  it('preserves user-authored task_complete examples in restored history', () => {
    const content = '<task_complete>{"summary":"保留原始示例。","artifacts":[]}</task_complete>';
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 41,
              message_role: 'user',
              content,
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: createDefaultToolDescriptors(),
      onToolCallsRestored: () => undefined,
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe(content);
  });

  it('preserves non-inline-agent assistant task_complete examples in restored history', () => {
    const content = 'Example: <task_complete>{"summary":"保留原始示例。","artifacts":[]}</task_complete>';
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 42,
              message_role: 'assistant',
              parent_message_id: 41,
              content,
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: createDefaultToolDescriptors(),
      onToolCallsRestored: () => undefined,
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe(content);
  });

  it('does not parse or pass huge artifact payloads back through restore records', () => {
    const records: any[] = [];
    const html = '<!doctype html><html><body>' + 'x'.repeat(250_000) + '</body></html>';
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 20,
              message_role: 'assistant',
              content: [
                'Created < draft.',
                '<artifact_create>',
                JSON.stringify({
                  filename: 'demo.html',
                  content: html,
                  mimeType: 'text/html',
                }),
                '</artifact_create>',
              ].join('\n'),
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: [
        ...createDefaultToolDescriptors(),
        ...createArtifactToolDescriptors(),
      ],
      onToolCallsRestored: (next) => records.push(...next),
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe('Created < draft.');
    expect(records).toHaveLength(1);
    expect(records[0].content).toBe('Created < draft.');
    expect(records[0].calls[0].name).toBe('artifact_create');
    expect(records[0].calls[0].raw).toBe('<artifact_create>\n...[restore payload omitted]\n</artifact_create>');
    expect(records[0].calls[0].payload).toEqual({});
  });

  it('strips an unclosed huge artifact payload from restored history without creating a tool card', () => {
    const records: unknown[] = [];
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 21,
              message_role: 'assistant',
              content: [
                '正在生成演示文稿。',
                '<artifact_create>',
                '{"filename":"demo.pptx","content":"',
                'A'.repeat(250_000),
              ].join('\n'),
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: [
        ...createDefaultToolDescriptors(),
        ...createArtifactToolDescriptors(),
      ],
      onToolCallsRestored: (next) => records.push(...next),
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe('正在生成演示文稿。');
    expect(records).toEqual([]);
  });

  it('strips an unclosed whitespace-padded artifact across history fragments', () => {
    const records: unknown[] = [];
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 22,
              message_role: 'assistant',
              fragments: [
                { content: '正在生成演示文稿。\n< artifact' },
                { content: '_create >{"filename":"demo.pptx","content":"' },
                { content: 'A'.repeat(250_000) },
              ],
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: [
        ...createDefaultToolDescriptors(),
        ...createArtifactToolDescriptors(),
      ],
      onToolCallsRestored: (next) => records.push(...next),
    });

    const fragments = json.data.biz_data.chat_messages[0].fragments;
    expect(fragments.map((fragment: { content: string }) => fragment.content).join('')).toBe('正在生成演示文稿。');
    expect(records).toEqual([]);
  });

  it('restores and strips a completed artifact whose tags cross history fragments', () => {
    const records: any[] = [];
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 23,
              message_role: 'assistant',
              fragments: [
                { content: 'Before <artifact_' },
                { content: 'create>{"filename":"demo.txt","content":"ok"}</artifact_' },
                { content: 'create> after' },
              ],
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: [
        ...createDefaultToolDescriptors(),
        ...createArtifactToolDescriptors(),
      ],
      onToolCallsRestored: (next) => records.push(...next),
    });

    const fragments = json.data.biz_data.chat_messages[0].fragments;
    expect(fragments.map((fragment: { content: string }) => fragment.content).join('')).toBe('Before  after');
    expect(records).toHaveLength(1);
    expect(records[0].calls[0]).toMatchObject({
      name: 'artifact_create',
      payload: { filename: 'demo.txt', content: 'ok' },
    });
  });

  it('strips huge legacy DSML blocks without parsing their payload content', () => {
    const records: any[] = [];
    const json = {
      data: {
        biz_data: {
          chat_messages: [
            {
              message_id: 30,
              message_role: 'assistant',
              content: [
                'Saved.',
                '<｜DSML｜tool_calls>',
                '<｜DSML｜invoke name="memory_save">',
                '<｜DSML｜parameter name="name" string="true">',
                'n'.repeat(130_000),
                '</｜DSML｜parameter>',
                '</｜DSML｜invoke>',
                '</｜DSML｜tool_calls>',
              ].join(''),
            },
          ],
        },
      },
    };

    stripToolCallsFromHistory(json, {
      toolDescriptors: createDefaultToolDescriptors(),
      onToolCallsRestored: (next) => records.push(...next),
    });

    expect(json.data.biz_data.chat_messages[0].content).toBe('Saved.');
    expect(records).toHaveLength(1);
    expect(records[0].calls[0].name).toBe('memory_save');
    expect(records[0].calls[0].raw).toBe('<memory_save>\n...[restore payload omitted]\n</memory_save>');
    expect(records[0].calls[0].payload).toEqual({});
  });
});
