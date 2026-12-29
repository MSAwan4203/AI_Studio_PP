import type { ToolCall, ToolDescriptor, ToolError } from '../../types';
import {
  createToolCallFromInvocation,
  createToolInvocationCatalog,
  getToolCloseTag,
  getToolOpenTag,
  type ToolInvocationCatalog,
} from '../../tool';
import { INCOMPLETE_TOOL_CALL_ERROR_CODE } from '../../tool/execution-error';
import {
  findFirstXmlToolTag,
  getPartialXmlToolTagTailLength,
} from '../../tool/xml-tags';
import {
  LEGACY_TOOL_CALLS_CLOSE_TAG,
  LEGACY_TOOL_CALLS_OPEN_TAG,
} from '../../interceptor/tool-parser';

export interface InlineStreamingToolTextAccumulator {
  append(chunk: string): string;
  flush(): string;
}

export interface InlineStreamingToolCallEvent {
  completed: ToolCall[];
  failed: ToolCall[];
}

export interface InlineStreamingToolCallParser {
  append(chunk: string): InlineStreamingToolCallEvent;
  flush(): InlineStreamingToolCallEvent;
}

export function createInlineStreamingToolTextAccumulator(
  descriptors: readonly ToolDescriptor[],
): InlineStreamingToolTextAccumulator {
  const catalog = createToolInvocationCatalog(descriptors);
  const xmlTargets = new Map<string, { key: string; openTag: string; closeTag: string }>();
  const targets = catalog.invocationNames.map((name) => {
    const entry = {
      key: `xml:${name}`,
      openTag: getToolOpenTag(name),
      closeTag: getToolCloseTag(name),
    };
    xmlTargets.set(name, entry);
    return entry;
  });
  targets.push({
    key: 'legacy:dsml-tool-calls',
    openTag: LEGACY_TOOL_CALLS_OPEN_TAG,
    closeTag: LEGACY_TOOL_CALLS_CLOSE_TAG,
  });

  const targetByOpenTag = new Map(targets.map((entry) => [entry.openTag, entry]));
  const xmlNames = new Set(xmlTargets.keys());
  const openPrefixes = createPrefixSet(targets.map((entry) => entry.openTag));
  const maxOpenPrefix = Math.max(0, ...targets.map((entry) => entry.openTag.length - 1));
  const closePrefixes = new Map(targets.map((entry) => [entry.key, createPrefixSet([entry.closeTag])]));

  let state: 'NORMAL' | 'SUPPRESSING' = 'NORMAL';
  let currentTarget: { key: string; name?: string; closeTag: string } | null = null;
  let pendingNormal = '';
  let pendingSuppressed = '';
  let visibleText = '';

  const findOpen = (text: string): { key: string; name?: string; openTag: string; closeTag: string; index: number; endIndex: number } | null => {
    const xmlMatch = findFirstXmlToolTag(text, xmlNames, { closing: false });
    let legacyMatch: { key: string; name?: string; openTag: string; closeTag: string; index: number; endIndex: number } | null = null;
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf('<', searchFrom);
      if (idx === -1) break;
      const end = text.indexOf('>', idx + 1);
      if (end === -1) break;
      const candidate = text.slice(idx, end + 1);
      const exact = targetByOpenTag.get(candidate);
      if (exact) {
        legacyMatch = { ...exact, index: idx, endIndex: end + 1 };
        break;
      }
      searchFrom = candidate.includes('<', 1) ? idx + 1 : end + 1;
    }
    if (!xmlMatch) return legacyMatch;
    const target = xmlTargets.get(xmlMatch.name);
    if (!target) return legacyMatch;
    const xmlTarget = {
      ...target,
      name: xmlMatch.name,
      openTag: xmlMatch.raw,
      index: xmlMatch.index,
      endIndex: xmlMatch.endIndex,
    };
    return !legacyMatch || xmlTarget.index <= legacyMatch.index ? xmlTarget : legacyMatch;
  };

  return {
    append(chunk: string): string {
      if (!chunk || targets.length === 0) {
        visibleText += chunk;
        return visibleText;
      }
      let remaining = chunk;
      while (remaining.length > 0) {
        if (state === 'NORMAL') {
          const text = pendingNormal + remaining;
          pendingNormal = '';
          const found = findOpen(text);
          if (!found) {
            const tail = Math.max(
              getPartialTailLength(text, openPrefixes, maxOpenPrefix),
              getPartialXmlToolTagTailLength(text, xmlNames, { closing: false }),
            );
            const emitLen = text.length - tail;
            if (emitLen > 0) visibleText += text.slice(0, emitLen);
            pendingNormal = tail > 0 ? text.slice(-tail) : '';
            remaining = '';
          } else {
            if (found.index > 0) visibleText += text.slice(0, found.index);
            state = 'SUPPRESSING';
            currentTarget = { key: found.key, name: 'name' in found ? found.name : undefined, closeTag: found.closeTag };
            pendingSuppressed = '';
            remaining = text.slice(found.endIndex);
          }
        } else {
          const target = currentTarget;
          if (!target) {
            state = 'NORMAL';
            continue;
          }
          const text = pendingSuppressed + remaining;
          pendingSuppressed = '';
          const closeMatch = target.name
            ? findFirstXmlToolTag(text, new Set([target.name]), { closing: true })
            : null;
          const closeIdx = closeMatch?.index ?? text.indexOf(target.closeTag);
          if (closeIdx === -1) {
            const tail = Math.max(
              getPartialTailLength(text, closePrefixes.get(target.key) ?? new Set(), target.closeTag.length - 1),
              target.name ? getPartialXmlToolTagTailLength(text, new Set([target.name]), { closing: true }) : 0,
            );
            pendingSuppressed = tail > 0 ? text.slice(-tail) : '';
            remaining = '';
          } else {
            state = 'NORMAL';
            currentTarget = null;
            remaining = text.slice(closeMatch?.endIndex ?? closeIdx + target.closeTag.length);
          }
        }
      }
      return visibleText;
    },
    flush(): string {
      if (state === 'NORMAL' && pendingNormal) {
        visibleText += pendingNormal;
      }
      state = 'NORMAL';
      currentTarget = null;
      pendingNormal = '';
      pendingSuppressed = '';
      return visibleText;
    },
  };
}

export function createInlineStreamingToolCallParser(
  descriptors: readonly ToolDescriptor[],
): InlineStreamingToolCallParser {
  const catalog: ToolInvocationCatalog = createToolInvocationCatalog(descriptors);
  const invocationNames = new Set(catalog.invocationNames);
  let state: 'NORMAL' | 'SUPPRESSING' = 'NORMAL';
  let pendingNormal = '';
  let pendingSuppressed = '';
  let current: {
    id: string;
    invocationName: string;
    openTag: string;
    closeTag: string;
    bodyParts: string[];
  } | null = null;

  const parseError = (code: string, invocationName: string, message: string): ToolError => ({
    code,
    message,
    retryable: false,
    details: { invocationName },
  });

  const completeCall = (entry: NonNullable<typeof current>, closeRaw: string): ToolCall => {
    const body = entry.bodyParts.join('');
    const raw = `${entry.openTag}${body}${closeRaw}`;
    try {
      const parsed = body.length === 0 ? {} : JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return createToolCallFromInvocation(entry.invocationName, {}, raw, catalog, {
          id: entry.id,
          parseError: parseError('tool_call_payload_invalid', entry.invocationName, 'Tool call body must be a JSON object.'),
        });
      }
      return createToolCallFromInvocation(entry.invocationName, parsed as Record<string, unknown>, raw, catalog, {
        id: entry.id,
      });
    } catch (error) {
      return createToolCallFromInvocation(entry.invocationName, {}, raw, catalog, {
        id: entry.id,
        parseError: parseError(
          'tool_call_json_invalid',
          entry.invocationName,
          error instanceof Error ? error.message : String(error),
        ),
      });
    }
  };

  return {
    append(chunk: string): InlineStreamingToolCallEvent {
      const event: InlineStreamingToolCallEvent = { completed: [], failed: [] };
      if (!chunk || invocationNames.size === 0) return event;
      let remaining = chunk;
      while (remaining.length > 0) {
        if (state === 'NORMAL') {
          const text = pendingNormal + remaining;
          pendingNormal = '';
          const found = findFirstXmlToolTag(text, invocationNames, { closing: false });
          if (!found) {
            const tail = getPartialXmlToolTagTailLength(text, invocationNames, { closing: false });
            pendingNormal = tail > 0 ? text.slice(-tail) : '';
            remaining = '';
          } else {
            state = 'SUPPRESSING';
            pendingSuppressed = '';
            current = {
              id: crypto.randomUUID(),
              invocationName: found.name,
              openTag: found.raw,
              closeTag: getToolCloseTag(found.name),
              bodyParts: [],
            };
            remaining = text.slice(found.endIndex);
          }
        } else {
          const entry = current;
          if (!entry) {
            state = 'NORMAL';
            continue;
          }
          const text = pendingSuppressed + remaining;
          pendingSuppressed = '';
          const closeTag = findFirstXmlToolTag(text, new Set([entry.invocationName]), { closing: true });
          if (!closeTag) {
            const tail = getPartialXmlToolTagTailLength(text, new Set([entry.invocationName]), { closing: true });
            const bodyChunk = text.slice(0, text.length - tail);
            if (bodyChunk) entry.bodyParts.push(bodyChunk);
            pendingSuppressed = tail > 0 ? text.slice(-tail) : '';
            remaining = '';
          } else {
            const bodyChunk = text.slice(0, closeTag.index);
            if (bodyChunk) entry.bodyParts.push(bodyChunk);
            event.completed.push(completeCall(entry, closeTag.raw));
            state = 'NORMAL';
            pendingSuppressed = '';
            current = null;
            remaining = text.slice(closeTag.endIndex);
          }
        }
      }
      return event;
    },
    flush(): InlineStreamingToolCallEvent {
      const event: InlineStreamingToolCallEvent = { completed: [], failed: [] };
      if (current) {
        const raw = `${current.openTag}${current.bodyParts.join('')}${pendingSuppressed}`;
        event.failed.push(createToolCallFromInvocation(current.invocationName, {}, raw, catalog, {
          id: current.id,
          parseError: parseError(
            INCOMPLETE_TOOL_CALL_ERROR_CODE,
            current.invocationName,
            `Tool call ended before the closing tag ${current.closeTag}.`,
          ),
        }));
      }
      state = 'NORMAL';
      pendingNormal = '';
      pendingSuppressed = '';
      current = null;
      return event;
    },
  };
}

function createPrefixSet(tags: readonly string[]): Set<string> {
  const prefixes = new Set<string>();
  for (const tag of tags) {
    for (let length = 1; length < tag.length; length++) {
      prefixes.add(tag.slice(0, length));
    }
  }
  return prefixes;
}

function getPartialTailLength(text: string, prefixes: Set<string>, maxLength: number): number {
  const limit = Math.min(text.length, maxLength);
  for (let length = limit; length > 0; length--) {
    if (prefixes.has(text.slice(-length))) return length;
  }
  return 0;
}
