import { describe, expect, it } from 'vitest';
import {
  estimateTokens,
  formatMemoryLine,
  segmentText,
  selectMemories,
} from '../core/memory/selector';
import type { Memory } from '../core/types';

function makeMemory(overrides: Partial<Memory> & { id: number; name: string; content: string }): Memory {
  const now = Date.now();
  return {
    syncId: `sync-${overrides.id}`,
    scope: 'global',
    type: 'topic',
    description: '',
    tags: [],
    pinned: false,
    createdAt: now - 10_000,
    updatedAt: now - 10_000,
    accessCount: 1,
    lastAccessedAt: now - 10_000,
    ...overrides,
  };
}

describe('segmentText', () => {
  it('preserves single-character CJK ideographs while filtering CJK stop words', () => {
    const tokens = segmentText('我想学习树和图');
    expect(tokens).toContain('树');
    expect(tokens).toContain('图');
    expect(tokens).not.toContain('和');
    expect(tokens).not.toContain('我');
  });

  it('preserves short technical identifiers such as C and R while filtering English stop words', () => {
    const tokens = segmentText('Write a C and R script with I');
    expect(tokens).toContain('c');
    expect(tokens).toContain('r');
    expect(tokens).not.toContain('a');
    expect(tokens).not.toContain('i');
    expect(tokens).not.toContain('and');
  });
});

describe('selectMemories', () => {
  it('matches single-character CJK ideographs and single-letter technical tags', () => {
    const cMemory = makeMemory({
      id: 1,
      name: 'Systems preference',
      content: 'Prefer portable standard libraries',
      tags: ['C'],
    });
    const rMemory = makeMemory({
      id: 2,
      name: 'Statistics preference',
      content: 'Use tidyverse workflows',
      tags: ['R'],
    });
    const cjkMemory = makeMemory({
      id: 3,
      name: '数据结构',
      content: '喜欢用红黑树实现索引',
      tags: ['树'],
    });
    const unrelated = makeMemory({
      id: 4,
      name: 'Cooking notes',
      content: 'Bake sourdough bread at 230C',
      tags: ['baking'],
    });

    const cSelected = selectMemories('How should I structure pointers in C?', [
      cMemory,
      rMemory,
      cjkMemory,
      unrelated,
    ]);
    expect(cSelected.map((m) => m.id)).toEqual([1]);

    const rSelected = selectMemories('Plot regressions with R', [
      cMemory,
      rMemory,
      cjkMemory,
      unrelated,
    ]);
    expect(rSelected.map((m) => m.id)).toEqual([2]);

    const cjkSelected = selectMemories('帮我复习树', [
      cMemory,
      rMemory,
      cjkMemory,
      unrelated,
    ]);
    expect(cjkSelected.map((m) => m.id)).toEqual([3]);
  });

  it('ranks concise relevant memories above long repetitive keyword-stuffed memories', () => {
    const now = Date.now();
    const repetitiveLong = makeMemory({
      id: 1,
      name: 'General project notes',
      content: `${'react '.repeat(25)}${'filler '.repeat(25)}`,
      lastAccessedAt: now - 10_000,
    });
    const conciseMatch = makeMemory({
      id: 2,
      name: 'React stack',
      content: 'Use React with TypeScript',
      lastAccessedAt: now - 10_000,
    });

    const selected = selectMemories('React component patterns', [repetitiveLong, conciseMatch]);
    expect(selected.map((m) => m.id)).toEqual([2, 1]);
  });

  it('deduplicates repeated prompt tokens during substring tag matching', () => {
    const now = Date.now();
    const substringTagMemory = makeMemory({
      id: 1,
      name: 'Config notes',
      content: 'General setup details',
      tags: ['typescript-eslint'],
      lastAccessedAt: now - 10_000,
    });
    const exactNameMemory = makeMemory({
      id: 2,
      name: 'TypeScript',
      content: 'Strict compiler mode enabled',
      tags: [],
      lastAccessedAt: now - 10_000,
    });

    const selected = selectMemories(
      'typescript typescript typescript typescript typescript',
      [substringTagMemory, exactNameMemory],
    );
    expect(selected.map((m) => m.id)).toEqual([2, 1]);
  });

  it('skips oversized entries so smaller relevant memories still fit the remaining budget', () => {
    const smallFirst = makeMemory({
      id: 1,
      name: 'Vitest config',
      content: 'Use vitest run',
      tags: ['vitest', 'testing'],
    });
    const hugeMiddle = makeMemory({
      id: 2,
      name: 'Vitest migration log',
      content: `Vitest details: ${'long migration paragraph '.repeat(60)}`,
      tags: ['vitest'],
    });
    const smallLast = makeMemory({
      id: 3,
      name: 'Vitest tip',
      content: 'Keep tests deterministic',
      tags: [],
    });

    const firstCost = estimateTokens(formatMemoryLine(smallFirst));
    const lastCost = estimateTokens(formatMemoryLine(smallLast));
    const hugeCost = estimateTokens(formatMemoryLine(hugeMiddle));
    const budget = firstCost + lastCost + 5;
    expect(hugeCost).toBeGreaterThan(budget);

    const selected = selectMemories('vitest testing guide', [smallFirst, hugeMiddle, smallLast], {
      budget,
    });
    expect(selected.map((m) => m.id)).toEqual([1, 3]);
  });

  it('skips an oversized top-ranked entry when a smaller relevant entry fits within budget', () => {
    const hugeTop = makeMemory({
      id: 1,
      name: 'Docker guide',
      content: `Docker architecture ${'verbose notes '.repeat(80)}`,
      tags: ['docker'],
    });
    const smallSecond = makeMemory({
      id: 2,
      name: 'Docker tip',
      content: 'Use multi-stage builds',
      tags: [],
    });

    const smallCost = estimateTokens(formatMemoryLine(smallSecond));
    const hugeCost = estimateTokens(formatMemoryLine(hugeTop));
    expect(hugeCost).toBeGreaterThan(smallCost + 10);

    const selected = selectMemories('docker build optimization', [hugeTop, smallSecond], {
      budget: smallCost + 5,
    });
    expect(selected.map((m) => m.id)).toEqual([2]);
  });

  it('falls back to the top eligible memory if every eligible memory exceeds the budget', () => {
    const hugeRelevant = makeMemory({
      id: 1,
      name: 'Kubernetes cluster',
      content: `Kubernetes setup ${'details '.repeat(50)}`,
      tags: ['kubernetes'],
    });

    const selected = selectMemories('kubernetes ingress', [hugeRelevant], { budget: 10 });
    expect(selected.map((m) => m.id)).toEqual([1]);
  });

  it('gates zero-relevance unpinned memories while preserving pinned and identityOnly memories', () => {
    const unpinnedTopic = makeMemory({
      id: 1,
      type: 'topic',
      name: 'Database tuning',
      content: 'Tune PostgreSQL shared buffers',
      tags: ['postgres'],
      pinned: false,
    });
    const pinnedRef = makeMemory({
      id: 2,
      type: 'reference',
      name: 'Team handbook',
      content: 'Always keep diffs focused',
      tags: ['handbook'],
      pinned: true,
    });
    const userIdentity = makeMemory({
      id: 3,
      type: 'user',
      name: 'User profile',
      content: 'Senior TypeScript engineer',
      tags: ['profile'],
      pinned: false,
    });
    const feedbackIdentity = makeMemory({
      id: 4,
      type: 'feedback',
      name: 'Response style',
      content: 'Be concise and direct',
      tags: ['style'],
      pinned: false,
    });

    // Unrelated prompt with only unpinned memories returns empty
    expect(selectMemories('weather forecast tomorrow', [unpinnedTopic])).toEqual([]);

    // Unrelated prompt preserves pinned memories but excludes zero-relevance unpinned ones
    expect(
      selectMemories('weather forecast tomorrow', [unpinnedTopic, pinnedRef, userIdentity]).map((m) => m.id),
    ).toEqual([2]);

    // Empty prompt preserves pinned memories only when identityOnly is false
    expect(
      selectMemories('', [unpinnedTopic, pinnedRef, userIdentity]).map((m) => m.id),
    ).toEqual([2]);

    // identityOnly preserves user, feedback, and pinned memories even on empty or unrelated prompts
    const identityOnEmpty = selectMemories(
      '',
      [unpinnedTopic, pinnedRef, userIdentity, feedbackIdentity],
      { identityOnly: true },
    );
    expect(identityOnEmpty.map((m) => m.id ?? 0).sort((a, b) => a - b)).toEqual([2, 3, 4]);

    const identityOnUnrelated = selectMemories(
      'weather forecast tomorrow',
      [unpinnedTopic, pinnedRef, userIdentity, feedbackIdentity],
      { identityOnly: true },
    );
    expect(identityOnUnrelated.map((m) => m.id ?? 0).sort((a, b) => a - b)).toEqual([2, 3, 4]);
  });
});
