export interface ProfileBackupCounts {
  memories: number;
  skills: number;
  skillSources: number;
  presets: number;
  projects: number;
  savedItems: number;
}

export type ProfileBackupFormat = 'profile-v1' | 'legacy-memories' | 'saved-items-v1';

export interface ProfileBackupPreview {
  format: ProfileBackupFormat;
  exportedAt: string | null;
  appVersion: string | null;
  counts: ProfileBackupCounts;
}

export function createEmptyProfileBackupCounts(): ProfileBackupCounts {
  return {
    memories: 0,
    skills: 0,
    skillSources: 0,
    presets: 0,
    projects: 0,
    savedItems: 0,
  };
}
