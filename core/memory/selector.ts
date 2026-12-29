import type { Memory } from '../types';
import { MEMORY_TOKEN_BUDGET, STOP_WORDS } from '../constants';
import { DEFAULT_LOCALE, translate, type SupportedLocale } from '../i18n/background';
import { estimateTokens } from '../token/estimator';

export { estimateTokens } from '../token/estimator';

const segmenter =
  typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
    : null;

const SEGMENT_CACHE_LIMIT = 1000;
const segmentCache = new Map<string, string[]>();

const CJK_IDEOGRAPH_RE = /^\p{Script=Han}$/u;
const SHORT_TECH_TOKENS = new Set(['c', 'r', 'd', 'f', 'v', 'k', 'q', 'j']);

function isKeepableToken(token: string): boolean {
  if (!token || STOP_WORDS.has(token)) return false;
  if (token.length > 1) return true;
  return CJK_IDEOGRAPH_RE.test(token) || SHORT_TECH_TOKENS.has(token);
}

export function segmentText(text: string): string[] {
  const cached = segmentCache.get(text);
  if (cached) return cached;

  const words = segmenter
    ? [...segmenter.segment(text)]
        .filter((s) => s.isWordLike)
        .map((s) => s.segment.toLowerCase())
        .filter(isKeepableToken)
    : text
        .toLowerCase()
        .split(/[\s,，。！？；：、\-_/]+/)
        .filter(isKeepableToken);

  if (segmentCache.size >= SEGMENT_CACHE_LIMIT) {
    const firstKey = segmentCache.keys().next().value;
    if (firstKey !== undefined) segmentCache.delete(firstKey);
  }
  segmentCache.set(text, words);
  return words;
}

const NAME_AVG_LEN = 4;
const CONTENT_AVG_LEN = 15;
const LENGTH_NORM_B = 0.5;

function normalizedFieldHits(promptSet: Set<string>, fieldWords: string[], avgLen: number): number {
  if (fieldWords.length === 0 || promptSet.size === 0) return 0;

  const matched = new Set<string>();
  for (const w of fieldWords) {
    if (promptSet.has(w)) {
      matched.add(w);
    }
  }
  if (matched.size === 0) return 0;

  const lengthNorm = 1 - LENGTH_NORM_B + LENGTH_NORM_B * (fieldWords.length / avgLen);
  return matched.size / lengthNorm;
}

function keywordScore(promptWords: string[], memory: Memory): number {
  if (promptWords.length === 0) return 0;

  const promptSet = new Set(promptWords);

  let tagHits = 0;
  const seenTags = new Set<string>();
  for (const tag of memory.tags) {
    const tagLower = tag.trim().toLowerCase();
    if (!tagLower || seenTags.has(tagLower)) continue;
    seenTags.add(tagLower);

    if (!STOP_WORDS.has(tagLower) && promptSet.has(tagLower)) {
      tagHits++;
    }
    for (const pw of promptSet) {
      if (pw.length > 2 && tagLower.includes(pw) && tagLower !== pw) {
        tagHits += 0.5;
      }
    }
  }

  const nameHits = normalizedFieldHits(promptSet, segmentText(memory.name), NAME_AVG_LEN);
  const contentHits = normalizedFieldHits(promptSet, segmentText(memory.content), CONTENT_AVG_LEN);

  return tagHits * 20 + nameHits * 15 + contentHits * 5;
}

function decayScore(memory: Memory, now: number): number {
  const daysSinceAccess = (now - memory.lastAccessedAt) / 86_400_000;
  const freshness = Math.max(0, 10 - daysSinceAccess * 0.1);
  return Math.min(memory.accessCount, 20) + freshness;
}

export interface SelectOptions {
  budget?: number;
  identityOnly?: boolean;
}

export function getMemoryBudget(promptTokens: number): number {
  if (promptTokens > 3000) {
    return Math.max(800, MEMORY_TOKEN_BUDGET - Math.floor((promptTokens - 3000) * 0.2));
  }
  return MEMORY_TOKEN_BUDGET;
}

export function selectMemories(
  prompt: string,
  allMemories: Memory[],
  options?: SelectOptions,
): Memory[] {
  if (allMemories.length === 0) return [];

  const { budget = MEMORY_TOKEN_BUDGET, identityOnly = false } = options ?? {};

  const candidates = identityOnly
    ? allMemories.filter((m) => m.type === 'user' || m.type === 'feedback' || m.pinned)
    : allMemories;

  if (candidates.length === 0) return [];

  const promptWords = segmentText(prompt);
  const now = Date.now();

  const scored = candidates.map((m) => {
    const kwScore = keywordScore(promptWords, m);
    return {
      memory: m,
      kwScore,
      score:
        (m.pinned ? 1000 : 0) +
        kwScore +
        decayScore(m, now) +
        (now - m.lastAccessedAt < 3600_000 ? 5 : 0),
    };
  });

  const eligible = scored.filter(
    ({ memory, kwScore }) => memory.pinned || identityOnly || kwScore > 0,
  );
  if (eligible.length === 0) return [];

  eligible.sort((a, b) => b.score - a.score);

  const selected: Memory[] = [];
  let remaining = budget;

  for (const { memory } of eligible) {
    const cost = estimateTokens(formatMemoryLine(memory));
    if (remaining - cost < 0) continue;
    selected.push(memory);
    remaining -= cost;
  }

  if (selected.length === 0) {
    selected.push(eligible[0].memory);
  }

  return selected;
}

function sanitizeContent(text: string): string {
  return text.replace(/｜DSML｜/g, '|DSML|');
}

export function formatMemoryLine(m: Memory): string {
  const idPrefix = m.id != null ? `#${m.id} ` : '';
  const scopePrefix = m.scope === 'project' ? 'project ' : '';
  return `- ${idPrefix}[${scopePrefix}${m.type}] ${sanitizeContent(m.name)}: ${sanitizeContent(m.content)}`;
}

export function formatMemoriesBlock(
  memories: Memory[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  if (memories.length === 0) return translate(locale, 'prompt.memoryEmpty');
  return memories.map(formatMemoryLine).join('\n');
}
