import type { LocalStateMutationRunner } from '../persistence/local-state-mutation';
import type { Skill, SkillImportSource } from '../types';
import {
  getAllSkillSources,
  getSkillCollisionCandidates,
  type ImportedSkillMutationResult,
  type SkillCollisionCandidate,
} from './registry';

export interface ExistingSkillContext {
  occupiedNames: Set<string>;
  byName: Map<string, SkillCollisionCandidate>;
  bySourcePath: Map<string, SkillCollisionCandidate>;
}

export async function createExistingSkillContext(sourceId: string): Promise<ExistingSkillContext> {
  const [skills, sources] = await Promise.all([
    getSkillCollisionCandidates(),
    getAllSkillSources(),
  ]);
  const validSourceIds = new Set(sources.map((source) => source.id));
  validSourceIds.add(sourceId);
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  const bySourcePath = new Map<string, SkillCollisionCandidate>();
  for (const skill of skills) {
    if (skill.source === 'remote' && skill.remote && validSourceIds.has(skill.remote.sourceId)) {
      bySourcePath.set(`${skill.remote.sourceId}:${skill.remote.path}`, skill);
    }
  }

  return {
    occupiedNames: new Set(skills.map((skill) => skill.name)),
    byName,
    bySourcePath,
  };
}

export {
  type CreateUniqueSkillNameOptions,
  createUniqueSkillName,
  type NormalizeSkillSlugOptions,
  normalizeSkillSlug,
  sanitizeSkillSlug,
} from './slug';

export interface LoadedImportSkill {
  item: { path: string };
  skill: Skill;
}

export interface SelectImportedSkillsMessages {
  missingPaths: (missing: string[]) => string;
  emptySelection: string;
}

export function selectImportedSkills<T extends LoadedImportSkill>(
  loadedSkills: readonly T[],
  selectedPaths: readonly string[],
  messages: SelectImportedSkillsMessages,
): T[] {
  const selected = loadedSkills.filter((skill) => selectedPaths.includes(skill.item.path));
  const importedPaths = new Set(selected.map((skill) => skill.item.path));
  const missingPaths = selectedPaths.filter((path) => !importedPaths.has(path));
  if (missingPaths.length > 0) {
    throw new Error(messages.missingPaths(missingPaths));
  }
  if (selected.length === 0) {
    throw new Error(messages.emptySelection);
  }
  return selected;
}

export interface CommitImportedSkillSourceParams<TSource extends SkillImportSource> {
  baseSource: TSource;
  loadedSkills: readonly LoadedImportSkill[];
  selectedPaths: readonly string[];
  warnings: string[];
  messages: SelectImportedSkillsMessages;
  overrideRemoteSourceId?: string;
  deps: LocalStateMutationRunner;
  stageUpsert: (
    source: TSource,
    incomingSkills: Skill[],
  ) => Promise<() => Promise<ImportedSkillMutationResult>>;
}

export interface CommittedSkillImportResult<TSource extends SkillImportSource> {
  ok: true;
  source: TSource;
  imported: Skill[];
  replaced: number;
  renamed: number;
  warnings: string[];
}

export async function commitImportedSkillSource<TSource extends SkillImportSource>(
  params: CommitImportedSkillSourceParams<TSource>,
): Promise<CommittedSkillImportResult<TSource>> {
  const selected = selectImportedSkills(params.loadedSkills, params.selectedPaths, params.messages);
  const now = Date.now();
  const source: TSource = {
    ...params.baseSource,
    skillPaths: selected.map((skill) => skill.item.path),
    importedSkillNames: selected.map((skill) => skill.skill.name),
    updatedAt: now,
    lastCheckedAt: now,
  };
  const incomingSkills: Skill[] = selected.map((loadedSkill) => ({
    ...loadedSkill.skill,
    remote: loadedSkill.skill.remote
      ? {
          ...loadedSkill.skill.remote,
          ...(params.overrideRemoteSourceId ? { sourceId: params.overrideRemoteSourceId } : {}),
          importedAt: loadedSkill.skill.remote.importedAt || now,
          updatedAt: now,
          lastCheckedAt: now,
        }
      : undefined,
  }));
  const result = await params.deps.runLocalStateMutation(() =>
    params.stageUpsert(source, incomingSkills),
  );

  return {
    ok: true,
    source: {
      ...source,
      importedSkillNames: result.imported.map((skill) => skill.name),
    },
    imported: result.imported,
    replaced: result.replaced,
    renamed: result.renamed,
    warnings: params.warnings,
  };
}
