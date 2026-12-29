import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const BUNDLED_SKILL_CATALOG_SCHEMA_VERSION = 1;

export const BUNDLED_SKILL_GROUP_SPECS = Object.freeze({
  officecli: Object.freeze({
    sourceDir: 'core/skill/officecli-official',
    include: (relativePath) =>
      /^skills\/[^/]+\/SKILL\.md$/.test(relativePath) || relativePath === 'styles/INDEX.md',
  }),
  'spec-driven-develop': Object.freeze({
    sourceDir: 'core/skill/spec-driven-develop-official',
    include: (relativePath) => /\.(?:md|py|sh|js)$/.test(relativePath),
  }),
});

export function collectRelativeFiles(directory, include = () => true, prefix = '') {
  if (!existsSync(directory)) return [];
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      paths.push(...collectRelativeFiles(resolve(directory, entry.name), include, relativePath));
    } else if (entry.isFile() && include(relativePath)) {
      paths.push(relativePath);
    }
  }
  return paths.sort((left, right) => left.localeCompare(right));
}

export function collectBundledSkillInventory(rootDir) {
  const sourceRoots = {
    officecli: resolve(rootDir, BUNDLED_SKILL_GROUP_SPECS.officecli.sourceDir),
    'spec-driven-develop': resolve(
      rootDir,
      BUNDLED_SKILL_GROUP_SPECS['spec-driven-develop'].sourceDir,
    ),
  };
  const groups = {
    officecli: collectRelativeFiles(
      sourceRoots.officecli,
      BUNDLED_SKILL_GROUP_SPECS.officecli.include,
    ),
    'spec-driven-develop': collectRelativeFiles(
      sourceRoots['spec-driven-develop'],
      BUNDLED_SKILL_GROUP_SPECS['spec-driven-develop'].include,
    ),
  };
  return {
    schemaVersion: BUNDLED_SKILL_CATALOG_SCHEMA_VERSION,
    sourceRoots,
    groups,
  };
}
