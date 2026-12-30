import { createUniqueSkillName } from '../skill/slug';
import { isLocalOnlySkill, isLocalOnlySkillSource } from '../skill/sync-policy';
import type { Skill, SkillImportSource } from '../types';

interface SkillImportSnapshot {
  skills: Skill[];
  skillSources: SkillImportSource[];
}

export function mergeLocalSkillImportsIntoSyncSnapshot(
  snapshot: SkillImportSnapshot,
  localState: SkillImportSnapshot,
): SkillImportSnapshot {
  const occupiedNames = new Set(snapshot.skills.map((skill) => skill.name));
  const localSkills = localState.skills.filter(isLocalOnlySkill);
  const localNameBySourcePath = new Map<string, string>();

  const mergedLocalSkills = localSkills.map((skill) => {
    const nextName = createUniqueSkillName(skill.name, occupiedNames, {
      normalizeName: (rawName) => {
        const base = rawName.trim();
        if (!base) throw new Error('Local Skill cannot be merged because its name is empty.');
        return base;
      },
      onExhausted: (preferred) => {
        throw new Error(`Unable to generate a unique name for local Skill: ${preferred}`);
      },
    });
    occupiedNames.add(nextName);
    localNameBySourcePath.set(sourcePathKey(skill.remote.sourceId, skill.remote.path), nextName);
    return nextName === skill.name ? skill : { ...skill, name: nextName };
  });

  const mergedLocalSources = localState.skillSources
    .filter(isLocalOnlySkillSource)
    .map((source) => ({
      ...source,
      importedSkillNames: source.skillPaths
        .map((path) => localNameBySourcePath.get(sourcePathKey(source.id, path)))
        .filter((name): name is string => Boolean(name)),
    }));

  return {
    skills: [...snapshot.skills, ...mergedLocalSkills],
    skillSources: [...snapshot.skillSources, ...mergedLocalSources],
  };
}

function sourcePathKey(sourceId: string, path: string): string {
  return `${sourceId}\n${path}`;
}
