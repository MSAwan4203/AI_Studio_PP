import { pruneArtifacts } from '../artifact/store';
import { pruneAutomationRuns } from '../automation/store';
import { archiveStaleMemories } from '../memory/store';
import { pruneToolCallHistory } from '../tool/history';
import { pruneUsageTurns } from '../usage/store';
import {
  getRetentionPolicy,
  retentionPresetToMs,
  type RetentionCategory,
  type RetentionPolicy,
} from './retention-policy';

export interface RetentionSweepError {
  category: RetentionCategory;
  error: unknown;
}

export interface RetentionSweepResult {
  now: number;
  pruned: Record<RetentionCategory, number>;
  errors: RetentionSweepError[];
}

export interface RetentionSweepDependencies {
  pruneToolHistory(now: number, ttlMs: number | null): Promise<number>;
  pruneArtifacts(now: number, ttlMs: number | null): Promise<number>;
  pruneAutomationRuns(now: number, ttlMs: number | null): Promise<number>;
  pruneUsageMetrics(now: number, ttlMs: number | null): Promise<number>;
  pruneStaleMemories(now: number, ttlMs: number | null): Promise<number>;
}

const DEFAULT_SWEEP_DEPENDENCIES: RetentionSweepDependencies = {
  pruneToolHistory: (now, ttlMs) => pruneToolCallHistory(now, ttlMs),
  pruneArtifacts: (now, ttlMs) => pruneArtifacts(now, ttlMs),
  pruneAutomationRuns: (now, ttlMs) => pruneAutomationRuns(now, ttlMs),
  pruneUsageMetrics: (now, ttlMs) => pruneUsageTurns(now, ttlMs),
  pruneStaleMemories: (now, ttlMs) => archiveStaleMemories(now, ttlMs),
};

export async function runRetentionSweep(options?: {
  now?: number;
  policy?: RetentionPolicy;
  dependencies?: Partial<RetentionSweepDependencies>;
}): Promise<RetentionSweepResult> {
  const now = options?.now ?? Date.now();
  const policy = options?.policy ?? (await getRetentionPolicy());
  const deps: RetentionSweepDependencies = {
    ...DEFAULT_SWEEP_DEPENDENCIES,
    ...options?.dependencies,
  };

  const pruned: Record<RetentionCategory, number> = {
    toolHistory: 0,
    artifacts: 0,
    automationRuns: 0,
    usageMetrics: 0,
    staleMemories: 0,
  };
  const errors: RetentionSweepError[] = [];

  const tasks: ReadonlyArray<{
    category: RetentionCategory;
    run: (ttlMs: number | null) => Promise<number>;
  }> = [
    { category: 'toolHistory', run: (ttlMs) => deps.pruneToolHistory(now, ttlMs) },
    { category: 'artifacts', run: (ttlMs) => deps.pruneArtifacts(now, ttlMs) },
    { category: 'automationRuns', run: (ttlMs) => deps.pruneAutomationRuns(now, ttlMs) },
    { category: 'usageMetrics', run: (ttlMs) => deps.pruneUsageMetrics(now, ttlMs) },
    { category: 'staleMemories', run: (ttlMs) => deps.pruneStaleMemories(now, ttlMs) },
  ];

  for (const task of tasks) {
    const ttlMs = retentionPresetToMs(policy.categories[task.category]);
    if (ttlMs === null) continue;
    try {
      pruned[task.category] = await task.run(ttlMs);
    } catch (error) {
      errors.push({ category: task.category, error });
    }
  }

  return { now, pruned, errors };
}
