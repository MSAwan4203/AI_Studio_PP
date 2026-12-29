import { readFileSync } from 'node:fs';
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import {
  authorizeRuntimeMessage,
  BACKGROUND_RUNTIME_PATHNAMES,
  createCrashReportRuntimeContext,
  createExtensionRuntimeMessageContext,
  createRuntimeBoundaryErrorResponse,
  createRuntimeMessageContext,
  decodeRuntimeMessageEnvelope,
  DEEPSEEK_CONTENT_RUNTIME_COMMANDS,
  refreshDeepSeekContentRuntimeContext,
  RUNTIME_BOUNDARY_ERROR_CODES,
  type RuntimeMessageSenderLike,
} from '../core/messaging/runtime-boundary';
import { parseTypeScriptSource, walkSourceAst } from './helpers/typescript-source';

const POLICY = {
  runtimeId: 'runtime-contract',
  extensionOrigin: 'chrome-extension://runtime-contract/',
  deepSeekOrigin: 'https://chat.deepseek.com',
  aistudioOrigin: 'https://aistudio.google.com',
} as const;

const EXTENSION_SENDER: RuntimeMessageSenderLike = {
  id: POLICY.runtimeId,
  url: 'chrome-extension://runtime-contract/sidepanel.html',
  origin: 'chrome-extension://runtime-contract',
  documentId: 'extension-document-1',
  documentLifecycle: 'active',
};

const DEEPSEEK_SENDER: RuntimeMessageSenderLike = {
  id: POLICY.runtimeId,
  url: 'https://chat.deepseek.com/a/chat/s/session-contract',
  origin: 'https://chat.deepseek.com',
  frameId: 0,
  documentId: 'deepseek-document-1',
  documentLifecycle: 'active',
  tab: {
    id: 17,
    url: 'https://chat.deepseek.com/a/chat/s/session-contract',
  },
};

const AISTUDIO_SENDER: RuntimeMessageSenderLike = {
  id: POLICY.runtimeId,
  url: 'https://aistudio.google.com/prompts/aistudio-session-1',
  origin: 'https://aistudio.google.com',
  frameId: 0,
  documentId: 'aistudio-document-1',
  documentLifecycle: 'active',
  tab: {
    id: 17,
    url: 'https://aistudio.google.com/prompts/aistudio-session-1',
  },
};

describe('runtime sender and envelope boundary', () => {
  it('preserves a legal extension sender and browser-owned document context', () => {
    expect(createRuntimeMessageContext(EXTENSION_SENDER, POLICY)).toEqual({
      runtimeId: POLICY.runtimeId,
      surface: 'extension_context',
      senderUrl: 'chrome-extension://runtime-contract/sidepanel.html',
      senderOrigin: 'chrome-extension://runtime-contract',
      tabId: undefined,
      tabUrl: undefined,
      frameId: undefined,
      documentId: 'extension-document-1',
      documentLifecycle: 'active',
      documentSessionId: 'extension-document-1',
    });
    expect(createExtensionRuntimeMessageContext(EXTENSION_SENDER, POLICY).surface).toBe(
      'extension_context',
    );
    expect(() => createExtensionRuntimeMessageContext(DEEPSEEK_SENDER, POLICY)).toThrow(
      'not an extension context',
    );
    expect(() =>
      createExtensionRuntimeMessageContext(EXTENSION_SENDER, {
        ...POLICY,
        allowedPathnames: BACKGROUND_RUNTIME_PATHNAMES,
      }),
    ).toThrow('path is not authorized');
    expect(
      createExtensionRuntimeMessageContext(
        {
          ...EXTENSION_SENDER,
          url: 'moz-extension://runtime-contract/_generated_background_page.html',
          origin: 'moz-extension://runtime-contract',
        },
        {
          runtimeId: POLICY.runtimeId,
          extensionOrigin: 'moz-extension://runtime-contract/',
          allowedPathnames: BACKGROUND_RUNTIME_PATHNAMES,
        },
      ).senderUrl,
    ).toBe('moz-extension://runtime-contract/_generated_background_page.html');
  });

  it('preserves a legal DeepSeek top-frame sender and derives its route session', () => {
    expect(createRuntimeMessageContext(DEEPSEEK_SENDER, POLICY)).toEqual({
      runtimeId: POLICY.runtimeId,
      surface: 'deepseek_content',
      senderUrl: 'https://chat.deepseek.com/a/chat/s/session-contract',
      senderOrigin: 'https://chat.deepseek.com',
      tabId: 17,
      tabUrl: 'https://chat.deepseek.com/a/chat/s/session-contract',
      frameId: 0,
      documentId: 'deepseek-document-1',
      documentLifecycle: 'active',
      documentSessionId: 'deepseek-document-1',
      chatSessionId: 'session-contract',
    });
  });

  it('uses the browser-owned current tab route across a same-origin DeepSeek SPA navigation', () => {
    const context = createRuntimeMessageContext(
      {
        ...DEEPSEEK_SENDER,
        url: 'https://chat.deepseek.com/',
        tab: {
          id: 17,
          url: 'https://chat.deepseek.com/a/chat/s/new-session',
        },
      },
      POLICY,
    );

    expect(context).toMatchObject({
      surface: 'deepseek_content',
      senderUrl: 'https://chat.deepseek.com/',
      tabUrl: 'https://chat.deepseek.com/a/chat/s/new-session',
      documentSessionId: 'deepseek-document-1',
      chatSessionId: 'new-session',
    });
  });

  it('creates an AI Studio content context from an aistudio.google.com top-frame sender', () => {
    const context = createRuntimeMessageContext(AISTUDIO_SENDER, POLICY);

    expect(context).toMatchObject({
      runtimeId: POLICY.runtimeId,
      surface: 'aistudio_content',
      senderUrl: 'https://aistudio.google.com/prompts/aistudio-session-1',
      senderOrigin: 'https://aistudio.google.com',
      tabId: 17,
      tabUrl: 'https://aistudio.google.com/prompts/aistudio-session-1',
      frameId: 0,
      documentId: 'aistudio-document-1',
      documentLifecycle: 'active',
      documentSessionId: 'aistudio-document-1',
      chatSessionId: 'aistudio-session-1',
    });
  });

  it('derives the AI Studio session id from the browser-owned tab URL', () => {
    const context = createRuntimeMessageContext(
      {
        ...AISTUDIO_SENDER,
        url: 'https://aistudio.google.com/',
        tab: {
          id: 17,
          url: 'https://aistudio.google.com/prompts/tab-session-2',
        },
      },
      POLICY,
    );

    expect(context.surface).toBe('aistudio_content');
    expect(context.chatSessionId).toBe('tab-session-2');
    expect(context.tabUrl).toBe('https://aistudio.google.com/prompts/tab-session-2');
  });

  it('rejects an AI Studio sender with a missing or non-matching tab URL', () => {
    expect(() =>
      createRuntimeMessageContext({ ...AISTUDIO_SENDER, tab: { id: 17 } }, POLICY),
    ).toThrow();
    expect(() =>
      createRuntimeMessageContext(
        {
          ...AISTUDIO_SENDER,
          tab: { id: 17, url: 'https://example.test/prompts/x' },
        },
        POLICY,
      ),
    ).toThrow();
  });

  it('rejects an AI Studio sender from another origin even with aistudio path', () => {
    expect(() =>
      createRuntimeMessageContext(
        {
          ...AISTUDIO_SENDER,
          origin: 'https://example.test',
          url: 'https://example.test/prompts/aistudio-session-1',
        },
        POLICY,
      ),
    ).toThrow();
  });

  it('authorizes COMPOSE_AISTUDIO_CONTEXT from an AI Studio content context', () => {
    const context = createRuntimeMessageContext(AISTUDIO_SENDER, POLICY);
    expect(() =>
      authorizeRuntimeMessage({ type: 'COMPOSE_AISTUDIO_CONTEXT' }, context),
    ).not.toThrow();
  });

  it('rejects unauthorized commands from an AI Studio content context', () => {
    const context = createRuntimeMessageContext(AISTUDIO_SENDER, POLICY);
    expect(() => authorizeRuntimeMessage({ type: 'GET_SYNC_CONFIG' }, context)).toThrow(
      'not authorized for DeepSeek content',
    );
  });

  it('refreshes a stale sender tab snapshot from the current browser tab before grant binding', () => {
    const staleContext = createRuntimeMessageContext(
      {
        ...DEEPSEEK_SENDER,
        url: 'https://chat.deepseek.com/',
        tab: {
          id: 17,
          url: 'https://chat.deepseek.com/',
        },
      },
      POLICY,
    );

    const context = refreshDeepSeekContentRuntimeContext(
      staleContext,
      {
        id: 17,
        url: 'https://chat.deepseek.com/a/chat/s/live-session',
      },
      POLICY,
    );

    expect(context).toMatchObject({
      senderUrl: 'https://chat.deepseek.com/',
      documentSessionId: 'deepseek-document-1',
      tabUrl: 'https://chat.deepseek.com/a/chat/s/live-session',
      chatSessionId: 'live-session',
    });
  });

  it.each([
    ['another tab', { id: 18, url: 'https://chat.deepseek.com/a/chat/s/live-session' }],
    ['another origin', { id: 17, url: 'https://example.test/a/chat/s/live-session' }],
    ['missing URL', { id: 17 }],
  ])('rejects a refreshed browser tab from %s', (_name, tab) => {
    const context = createRuntimeMessageContext(DEEPSEEK_SENDER, POLICY);
    expect(() => refreshDeepSeekContentRuntimeContext(context, tab, POLICY)).toThrow();
  });

  it('accepts a missing Firefox frameId only with matching top-level tab evidence', () => {
    const context = createRuntimeMessageContext({ ...DEEPSEEK_SENDER, frameId: undefined }, POLICY);
    expect(context.frameId).toBe(0);
    expect(() =>
      createRuntimeMessageContext(
        {
          ...DEEPSEEK_SENDER,
          frameId: undefined,
          tab: { id: 17 },
        },
        POLICY,
      ),
    ).toThrow('no top-level frame evidence');
  });

  it.each([
    ['other extension id', { ...EXTENSION_SENDER, id: 'other-extension' }],
    ['native application', { ...EXTENSION_SENDER, nativeApplication: 'native-host' }],
    ['inactive document', { ...EXTENSION_SENDER, documentLifecycle: 'cached' }],
    ['origin mismatch', { ...EXTENSION_SENDER, origin: 'chrome-extension://other-extension' }],
    ['invalid document id', { ...EXTENSION_SENDER, documentId: '' }],
    ['invalid extension tab id', { ...EXTENSION_SENDER, tab: { id: -1 } }],
    [
      'web origin',
      {
        ...EXTENSION_SENDER,
        url: 'https://example.test/sidepanel.html',
        origin: 'https://example.test',
      },
    ],
    ['DeepSeek child frame', { ...DEEPSEEK_SENDER, frameId: 2 }],
    [
      'DeepSeek non-DeepSeek tab',
      { ...DEEPSEEK_SENDER, tab: { id: 17, url: 'https://example.test/a/chat/s/other' } },
    ],
  ] as const)('rejects unauthorized sender context: %s', (_name, sender) => {
    expect(() => createRuntimeMessageContext(sender, POLICY)).toThrow();
  });

  it.each([null, [], 'GET_MEMORIES', {}, { type: '' }, { type: 7 }])(
    'rejects malformed runtime envelope: %j',
    (message) => {
      expect(() => decodeRuntimeMessageEnvelope(message)).toThrow(
        'Runtime message must be a plain object with a non-empty type.',
      );
    },
  );

  it('authorizes only the frozen content command surface before routing', () => {
    const extensionContext = createRuntimeMessageContext(EXTENSION_SENDER, POLICY);
    const contentContext = createRuntimeMessageContext(DEEPSEEK_SENDER, POLICY);
    expect(DEEPSEEK_CONTENT_RUNTIME_COMMANDS.size).toBe(32);
    expect(() => authorizeRuntimeMessage({ type: 'GET_MEMORIES' }, contentContext)).not.toThrow();
    expect(() =>
      authorizeRuntimeMessage({ type: 'REPORT_RUNTIME_CRASH' }, contentContext),
    ).not.toThrow();
    expect(() => authorizeRuntimeMessage({ type: 'GET_SYNC_CONFIG' }, contentContext)).toThrow(
      'not authorized for DeepSeek content',
    );
    expect(() =>
      authorizeRuntimeMessage({ type: 'GET_SYNC_CONFIG' }, extensionContext),
    ).not.toThrow();
  });

  it('allows REPORT_RUNTIME_CRASH from floating-chat web origins without granting privileged commands', () => {
    const floatingChatSender: RuntimeMessageSenderLike = {
      id: POLICY.runtimeId,
      url: 'https://example.com/article?token=secret',
      origin: 'https://example.com',
      frameId: 0,
      documentId: 'floating-doc-1',
      documentLifecycle: 'active',
      tab: { id: 42, url: 'https://example.com/article?token=secret' },
    };

    // Standard context still rejects arbitrary web origins.
    expect(() => createRuntimeMessageContext(floatingChatSender, POLICY)).toThrow();

    // Narrow crash-only context accepts active http/https tab senders from this extension.
    const crashContext = createCrashReportRuntimeContext(floatingChatSender, POLICY);
    expect(crashContext.surface).toBe('content_crash_only');
    expect(() =>
      authorizeRuntimeMessage({ type: 'REPORT_RUNTIME_CRASH' }, crashContext),
    ).not.toThrow();

    // No other command is authorized on content_crash_only.
    expect(() => authorizeRuntimeMessage({ type: 'GET_MEMORIES' }, crashContext)).toThrow(
      'not authorized for crash-report-only content',
    );
    expect(() => authorizeRuntimeMessage({ type: 'EXPORT_DIAGNOSTIC_LOGS' }, crashContext)).toThrow(
      'not authorized for crash-report-only content',
    );
    expect(() => authorizeRuntimeMessage({ type: 'EXECUTE_TOOL_CALL' }, crashContext)).toThrow(
      'not authorized for crash-report-only content',
    );

    // Rejects invalid senders even for crash reports.
    expect(() =>
      createCrashReportRuntimeContext({ ...floatingChatSender, id: 'other-ext' }, POLICY),
    ).toThrow();
    expect(() =>
      createCrashReportRuntimeContext({ ...floatingChatSender, tab: undefined }, POLICY),
    ).toThrow();
    expect(() =>
      createCrashReportRuntimeContext(
        { ...floatingChatSender, url: 'file:///etc/passwd', origin: undefined },
        POLICY,
      ),
    ).toThrow();
  });

  it('authorizes every command literal emitted by content producers', () => {
    const producerFiles = ['entrypoints/content.ts'];
    const produced = new Set(producerFiles.flatMap(extractContentRuntimeCommands));

    for (const command of produced) {
      expect(DEEPSEEK_CONTENT_RUNTIME_COMMANDS.has(command), `missing ${command}`).toBe(true);
    }
  });

  it('returns a non-retryable ToolResult-shaped boundary rejection for execution commands', () => {
    const context = createRuntimeMessageContext(DEEPSEEK_SENDER, POLICY);
    let error: unknown;
    try {
      authorizeRuntimeMessage({ type: 'GET_SYNC_CONFIG' }, context);
    } catch (caught) {
      error = caught;
    }
    expect(createRuntimeBoundaryErrorResponse(error, { type: 'EXECUTE_TOOL_CALL' })).toEqual({
      ok: false,
      summary: 'Runtime request rejected',
      detail: 'Runtime command GET_SYNC_CONFIG is not authorized for DeepSeek content.',
      error: {
        code: RUNTIME_BOUNDARY_ERROR_CODES.unauthorizedSender,
        message: 'Runtime command GET_SYNC_CONFIG is not authorized for DeepSeek content.',
        retryable: false,
      },
    });
  });

  it('gates background and offscreen dispatch before their privileged handlers', () => {
    const background = readFileSync('entrypoints/background.ts', 'utf8');
    const offscreen = readFileSync('entrypoints/sandbox-offscreen/main.ts', 'utf8');

    expectInOrder(background, [
      'decodeRuntimeMessageEnvelope(message)',
      'createRuntimeMessageContext(sender',
      'authorizeRuntimeMessage(envelope, context)',
      'handleMessage(envelope, currentContext)',
    ]);
    expect(offscreen).toContain('createExtensionRuntimeMessageContext(port.sender ?? {}');
  });
});

function expectInOrder(source: string, fragments: Array<string | RegExp>): void {
  let previous = -1;
  for (const fragment of fragments) {
    const index = typeof fragment === 'string' ? source.indexOf(fragment) : source.search(fragment);
    expect(index, `missing ${String(fragment)}`).toBeGreaterThan(previous);
    previous = index;
  }
}

function extractContentRuntimeCommands(path: string): string[] {
  const source = readFileSync(path, 'utf8');
  const program = parseTypeScriptSource(path, source);
  const commands: string[] = [];

  walkSourceAst(program, (node) => {
    if (t.isCallExpression(node) && isContentRuntimeSend(node.callee)) {
      const [message] = node.arguments;
      if (t.isObjectExpression(message)) {
        for (const property of message.properties) {
          if (
            t.isObjectProperty(property) &&
            !property.computed &&
            t.isIdentifier(property.key, { name: 'type' }) &&
            t.isStringLiteral(property.value)
          ) {
            commands.push(property.value.value);
          }
        }
      }
    }
  });
  return commands;
}

function isContentRuntimeSend(expression: t.CallExpression['callee']): boolean {
  if (t.isIdentifier(expression)) {
    return (
      expression.name === 'sendRuntimeMessage' ||
      expression.name === 'sendRuntimeMessageStrict' ||
      expression.name === 'sendMessage'
    );
  }
  return (
    t.isMemberExpression(expression) &&
    !expression.computed &&
    t.isIdentifier(expression.property, { name: 'sendMessage' }) &&
    t.isMemberExpression(expression.object) &&
    !expression.object.computed &&
    t.isIdentifier(expression.object.property, { name: 'runtime' }) &&
    t.isIdentifier(expression.object.object, { name: 'chrome' })
  );
}
