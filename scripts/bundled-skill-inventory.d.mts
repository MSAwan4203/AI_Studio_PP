export type BundledSkillInventoryGroup = 'officecli' | 'spec-driven-develop';

export interface BundledSkillGroupSpec {
  readonly sourceDir: string;
  readonly include: (relativePath: string) => boolean;
}

export interface BundledSkillInventory {
  schemaVersion: 1;
  sourceRoots: Record<BundledSkillInventoryGroup, string>;
  groups: Record<BundledSkillInventoryGroup, string[]>;
}

export declare const BUNDLED_SKILL_CATALOG_SCHEMA_VERSION: 1;
export declare const BUNDLED_SKILL_GROUP_SPECS: Readonly<
  Record<BundledSkillInventoryGroup, BundledSkillGroupSpec>
>;

export declare function collectRelativeFiles(
  directory: string,
  include?: (relativePath: string) => boolean,
  prefix?: string,
): string[];

export declare function collectBundledSkillInventory(rootDir: string): BundledSkillInventory;
