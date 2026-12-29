import type { Memory, NewMemory } from '../types';

export const MEMORY_MAX_CONTENT_LENGTH = 8000;
export const MEMORY_MAX_TITLE_LENGTH = 80;
export const MEMORY_DEFAULT_MAX_COUNT = 500;

export type MemoryDedupeMatchReason = 'sync_id' | 'content' | 'title_and_type';

export type MemoryPolicyErrorCode = 'content_too_long' | 'cap_exceeded';

export type MemorySaveSuccessOutcome =
  | {
      ok: true;
      id: number;
      status: 'created';
    }
  | {
      ok: true;
      id: number;
      status: 'deduplicated';
      matchedBy: MemoryDedupeMatchReason;
    };

export type MemorySaveFailureOutcome =
  | {
      ok: false;
      status: 'content_too_long';
      error: string;
      maxLength: number;
      actualLength: number;
    }
  | {
      ok: false;
      status: 'cap_exceeded';
      error: string;
      maxCount: number;
      currentCount: number;
    };

export type MemorySaveOutcome = MemorySaveSuccessOutcome | MemorySaveFailureOutcome;

export class MemoryPolicyError extends Error {
  readonly code: MemoryPolicyErrorCode;
  readonly maxLength?: number;
  readonly actualLength?: number;
  readonly maxCount?: number;
  readonly currentCount?: number;

  constructor(options: {
    code: MemoryPolicyErrorCode;
    message: string;
    maxLength?: number;
    actualLength?: number;
    maxCount?: number;
    currentCount?: number;
  }) {
    super(options.message);
    this.name = 'MemoryPolicyError';
    this.code = options.code;
    this.maxLength = options.maxLength;
    this.actualLength = options.actualLength;
    this.maxCount = options.maxCount;
    this.currentCount = options.currentCount;
  }
}

export function isMemoryPolicyError(value: unknown): value is MemoryPolicyError {
  return value instanceof MemoryPolicyError;
}

export function toMemorySaveFailureOutcome(error: MemoryPolicyError): MemorySaveFailureOutcome {
  if (error.code === 'content_too_long') {
    return {
      ok: false,
      status: 'content_too_long',
      error: error.message,
      maxLength: error.maxLength ?? MEMORY_MAX_CONTENT_LENGTH,
      actualLength: error.actualLength ?? 0,
    };
  }
  return {
    ok: false,
    status: 'cap_exceeded',
    error: error.message,
    maxCount: error.maxCount ?? MEMORY_DEFAULT_MAX_COUNT,
    currentCount: error.currentCount ?? 0,
  };
}

export function normalizeMemoryTitle(value: string, fallback = 'Imported memory'): string {
  const title = value
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (title || fallback).slice(0, MEMORY_MAX_TITLE_LENGTH);
}

export function titleDedupeKey(value: string): string {
  return normalizeMemoryTitle(value, '').toLowerCase();
}

export function dedupeKey(content: string): string {
  return content.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function normalizeMemoryTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((tag): tag is string => typeof tag === 'string')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

export function mergeMemoryTags(
  existing: readonly string[],
  incoming: readonly string[],
): string[] {
  return [...new Set([...normalizeMemoryTags(existing), ...normalizeMemoryTags(incoming)])];
}

export function isSameMemoryScope(
  a: Pick<Memory, 'scope' | 'projectId'>,
  b: Pick<NewMemory, 'scope' | 'projectId'>,
): boolean {
  const scopeA = a.scope ?? 'global';
  const scopeB = b.scope ?? 'global';
  if (scopeA !== scopeB) return false;
  if (scopeA === 'project') {
    return Boolean(a.projectId && b.projectId && a.projectId === b.projectId);
  }
  return true;
}

export function validateMemoryContentLength(
  value: string,
  maxLength = MEMORY_MAX_CONTENT_LENGTH,
): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error('memory content cannot be empty');
  }
  if (trimmed.length > maxLength) {
    throw new MemoryPolicyError({
      code: 'content_too_long',
      message: `Memory content exceeds the ${maxLength}-character limit (${trimmed.length} characters). Shorten the memory and try again.`,
      maxLength,
      actualLength: trimmed.length,
    });
  }
  return trimmed;
}

export function createMemoryCapExceededError(
  maxCount: number,
  currentCount: number,
): MemoryPolicyError {
  return new MemoryPolicyError({
    code: 'cap_exceeded',
    message: `Memory library limit reached (${currentCount}/${maxCount}). Delete or prune older memories in the Memory Library before saving a new one.`,
    maxCount,
    currentCount,
  });
}
