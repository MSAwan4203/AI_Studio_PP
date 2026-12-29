export interface RuntimeLockfilePackage {
  lockfilePath: string;
  name: string;
  version: string;
  license: string;
  optional: boolean;
  resolved: string;
}

export interface RuntimeLockfileInventory {
  allRuntimeEntries: RuntimeLockfilePackage[];
  npmRuntimePackages: RuntimeLockfilePackage[];
  workspaceEntries: RuntimeLockfilePackage[];
}

export interface ThirdPartyNoticesSummary {
  totalRuntimeLockfileEntries: number;
  npmRuntimePackageCount: number;
  workspacePackageCount: number;
  vendoredSkillCount: number;
  pyodideVersion: string;
}

export function compareCodePoint(left: string, right: string): number;
export function collectRuntimeLockfileEntries(lockfile: unknown): RuntimeLockfileInventory;
export function validateVendoredSkills(rootDir: string, manifest: unknown): Array<Record<string, unknown>>;
export function buildThirdPartyNoticesContent(options?: {
  rootDir?: string;
  lockfilePath?: string;
  manifestPath?: string;
}): { content: string; summary: ThirdPartyNoticesSummary };
export function generateThirdPartyNotices(options?: {
  rootDir?: string;
  outputPath?: string | null;
  lockfilePath?: string;
  manifestPath?: string;
}): { outputPath: string | null; bytes: number; content?: string; summary: ThirdPartyNoticesSummary };
