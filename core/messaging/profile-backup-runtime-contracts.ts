import type {
  ProfileBackupCounts,
  ProfileBackupFormat,
  ProfileBackupPreview,
} from '../sync/profile-backup';

type DomainFailure = { ok: false; error: string };

export interface ProfileBackupRawTextPayload {
  rawText: string;
}

export interface ProfileBackupExportSuccess {
  ok: true;
  filename: string;
  content: string;
  counts: ProfileBackupCounts;
}

export interface ProfileBackupPreviewSuccess {
  ok: true;
  preview: ProfileBackupPreview;
}

export interface ProfileBackupImportSuccess {
  ok: true;
  format: ProfileBackupFormat;
  counts: ProfileBackupCounts;
  currentCounts: ProfileBackupCounts;
}

export interface ProfileBackupRuntimeCommandContracts {
  GET_PROFILE_BACKUP_COUNTS: {
    request: { type: 'GET_PROFILE_BACKUP_COUNTS' };
    response: ProfileBackupCounts;
  };
  EXPORT_PROFILE_BACKUP: {
    request: { type: 'EXPORT_PROFILE_BACKUP' };
    response: ProfileBackupExportSuccess | DomainFailure;
  };
  PREVIEW_PROFILE_BACKUP: {
    request: { type: 'PREVIEW_PROFILE_BACKUP'; payload: ProfileBackupRawTextPayload };
    response: ProfileBackupPreviewSuccess | DomainFailure;
  };
  IMPORT_PROFILE_BACKUP: {
    request: { type: 'IMPORT_PROFILE_BACKUP'; payload: ProfileBackupRawTextPayload };
    response: ProfileBackupImportSuccess | DomainFailure;
  };
}
