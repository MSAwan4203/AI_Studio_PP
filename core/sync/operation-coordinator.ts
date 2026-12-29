import type { SyncCommandExpectedRemoteBase, SyncCommandTarget, SyncCounts } from '../types';
import { createSerialOperationQueue } from '../persistence/serial-operation-queue';
import {
  SyncConfigCommitIndeterminateError,
  SyncConfigConflictError,
  createSyncCommandTarget,
  type SyncConfigStore,
  type SyncRemotePointerStateUpdate,
  type VersionedOAuthSyncConfig,
  type VersionedSyncConfig,
} from './config';
import { SyncRemoteConflictError, type SyncRemoteConflictDetails } from './generation';

export interface SyncUploadEffectOptions {
  expectedRemoteBase?: SyncCommandExpectedRemoteBase;
}

export interface SyncUploadEffectResult {
  counts: SyncCounts;
  remoteGenerationId?: string | null;
  remotePointerEtag?: string | null;
}

export interface SyncDownloadResult {
  counts: SyncCounts;
  projectContextChanged: boolean;
  savedItemsChanged: boolean;
  remoteGenerationId?: string | null;
  remotePointerEtag?: string | null;
}

export interface SyncTransferSuccessResponse {
  ok: true;
  lastSyncAt: number;
  counts: SyncCounts;
  revision: number;
  lastKnownRemoteGenerationId?: string | null;
  lastKnownRemotePointerEtag?: string | null;
}

export interface SyncOperationEffects {
  test(config: VersionedSyncConfig): Promise<void>;
  authorize(config: VersionedOAuthSyncConfig): Promise<string>;
  upload(
    config: VersionedSyncConfig,
    options?: SyncUploadEffectOptions,
  ): Promise<SyncCounts | SyncUploadEffectResult>;
  download(config: VersionedSyncConfig): Promise<SyncDownloadResult>;
  authorizationNotRequiredMessage?: () => string;
  now?: () => number;
}

export interface SyncOperationCoordinator {
  getConfig(): Promise<VersionedSyncConfig | null>;
  save(target: SyncCommandTarget): Promise<{ ok: true; revision: number }>;
  test(target: SyncCommandTarget): Promise<{ ok: true; revision: number }>;
  authorize(
    target: SyncCommandTarget,
  ): Promise<{ ok: true; refreshToken: string; revision: number }>;
  upload(target: SyncCommandTarget): Promise<SyncTransferSuccessResponse>;
  download(
    target: SyncCommandTarget,
    notifyCommitted?: (result: SyncDownloadResult) => Promise<void>,
  ): Promise<SyncTransferSuccessResponse>;
}

export interface SyncCommandErrorResponse {
  ok: false;
  error: string;
  code:
    | 'sync_config_conflict'
    | 'sync_config_commit_indeterminate'
    | 'sync_remote_conflict'
    | 'sync_operation_effect_completed_config_persist_failed'
    | 'sync_operation_failed_after_config_commit';
  revision?: number;
  lastSyncAt?: number | null;
  conflict?: SyncRemoteConflictDetails;
  reloadConfig?: true;
  effectCompleted?: true;
}

class SyncOperationRemoteConflictError extends Error {
  readonly code = 'sync_remote_conflict' as const;
  readonly conflict: SyncRemoteConflictDetails;

  constructor(
    error: SyncRemoteConflictError,
    readonly revision: number,
    readonly lastSyncAt: number | null,
  ) {
    super(error.message);
    this.name = 'SyncOperationRemoteConflictError';
    this.conflict = error.conflict;
  }
}

class SyncOperationAfterConfigCommitError extends Error {
  readonly code = 'sync_operation_failed_after_config_commit' as const;

  constructor(
    error: unknown,
    readonly revision: number,
    readonly lastSyncAt: number | null,
    readonly effectCompleted = false,
  ) {
    super(error instanceof Error ? error.message : String(error));
    this.name = 'SyncOperationAfterConfigCommitError';
  }
}

class SyncOperationAfterEffectPersistenceError extends Error {
  readonly code = 'sync_operation_effect_completed_config_persist_failed' as const;

  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error));
    this.name = 'SyncOperationAfterEffectPersistenceError';
  }
}

export function extractSyncRemoteConflict(error: unknown): SyncRemoteConflictDetails | null {
  if (
    error instanceof SyncRemoteConflictError ||
    error instanceof SyncOperationRemoteConflictError
  ) {
    return error.conflict;
  }
  return null;
}

export function createSyncOperationCoordinator(
  store: SyncConfigStore,
  effects: SyncOperationEffects,
): SyncOperationCoordinator {
  const operations = createSerialOperationQueue();

  const runAfterConfigCommit = async <T>(
    target: SyncCommandTarget,
    operation: (config: VersionedSyncConfig, revision: number) => Promise<T>,
  ): Promise<T> => {
    const stored = await store.replace(target);
    try {
      return await operation(stored.config, stored.revision);
    } catch (error) {
      if (
        error instanceof SyncConfigCommitIndeterminateError ||
        error instanceof SyncOperationRemoteConflictError ||
        error instanceof SyncOperationAfterConfigCommitError ||
        error instanceof SyncOperationAfterEffectPersistenceError
      )
        throw error;
      if (error instanceof SyncRemoteConflictError) {
        throw new SyncOperationRemoteConflictError(
          error,
          stored.revision,
          stored.config.lastSyncAt,
        );
      }
      throw new SyncOperationAfterConfigCommitError(
        error,
        stored.revision,
        stored.config.lastSyncAt,
      );
    }
  };

  const persistAfterEffect = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw new SyncOperationAfterEffectPersistenceError(error);
    }
  };

  const updateLastSyncAfterEffect = (
    revision: number,
    lastSyncAt: number,
    remoteState?: SyncRemotePointerStateUpdate,
  ) =>
    persistAfterEffect(() =>
      remoteState
        ? store.updateLastSyncAt(revision, lastSyncAt, remoteState)
        : store.updateLastSyncAt(revision, lastSyncAt),
    );

  return Object.freeze({
    getConfig: () => operations.run(async () => (await store.read())?.config ?? null),
    save(target: SyncCommandTarget) {
      const confirmedTarget = snapshotSyncCommandTarget(target);
      return operations.run(async () => {
        const stored = await store.replace(confirmedTarget);
        return { ok: true as const, revision: stored.revision };
      });
    },
    test(target: SyncCommandTarget) {
      const confirmedTarget = snapshotSyncCommandTarget(target);
      return operations.run(() =>
        runAfterConfigCommit(confirmedTarget, async (config, revision) => {
          await effects.test(config);
          return { ok: true as const, revision };
        }),
      );
    },
    authorize(target: SyncCommandTarget) {
      const confirmedTarget = snapshotSyncCommandTarget(target);
      return operations.run(async () => {
        await store.assertExpectedRevision(confirmedTarget.expectedRevision);
        if (confirmedTarget.config.provider === 'webdav') {
          throw new Error(
            effects.authorizationNotRequiredMessage?.() ??
              'WebDAV sync does not require OAuth authorization',
          );
        }
        const refreshToken = await effects.authorize(
          confirmedTarget.config as VersionedOAuthSyncConfig,
        );
        const authorizedTarget = createSyncCommandTarget(
          { ...confirmedTarget.config, refreshToken },
          confirmedTarget.expectedRevision,
        );
        const stored = await persistAfterEffect(() => store.replace(authorizedTarget));
        return { ok: true as const, refreshToken, revision: stored.revision };
      });
    },
    upload(target: SyncCommandTarget) {
      const confirmedTarget = snapshotSyncCommandTarget(target);
      return operations.run(() =>
        runAfterConfigCommit(confirmedTarget, async (config, revision) => {
          const uploadOptions =
            confirmedTarget.expectedRemoteBase !== undefined
              ? { expectedRemoteBase: confirmedTarget.expectedRemoteBase }
              : undefined;
          const uploadResult = await effects.upload(config, uploadOptions);
          const normalized = normalizeUploadEffectResult(uploadResult);
          const lastSyncAt = effects.now?.() ?? Date.now();
          const updated = await updateLastSyncAfterEffect(
            revision,
            lastSyncAt,
            normalized.remoteState,
          );
          return buildTransferResponse(
            lastSyncAt,
            normalized.counts,
            updated.revision,
            normalized.remoteState,
            updated.config,
          );
        }),
      );
    },
    download(
      target: SyncCommandTarget,
      notifyCommitted?: (result: SyncDownloadResult) => Promise<void>,
    ) {
      const confirmedTarget = snapshotSyncCommandTarget(target);
      return operations.run(() =>
        runAfterConfigCommit(confirmedTarget, async (config, revision) => {
          const result = await effects.download(config);
          const remoteState = extractRemoteState(
            result.remoteGenerationId,
            result.remotePointerEtag,
          );
          const lastSyncAt = effects.now?.() ?? Date.now();
          const updated = await updateLastSyncAfterEffect(revision, lastSyncAt, remoteState);
          try {
            await notifyCommitted?.(result);
          } catch (error) {
            throw new SyncOperationAfterConfigCommitError(
              error,
              updated.revision,
              updated.config.lastSyncAt,
              true,
            );
          }
          return buildTransferResponse(
            lastSyncAt,
            result.counts,
            updated.revision,
            remoteState,
            updated.config,
          );
        }),
      );
    },
  });
}

function normalizeUploadEffectResult(result: SyncCounts | SyncUploadEffectResult): {
  counts: SyncCounts;
  remoteState?: SyncRemotePointerStateUpdate;
} {
  if ('counts' in result) {
    return {
      counts: result.counts,
      remoteState: extractRemoteState(result.remoteGenerationId, result.remotePointerEtag),
    };
  }
  return { counts: result };
}

function extractRemoteState(
  remoteGenerationId?: string | null,
  remotePointerEtag?: string | null,
): SyncRemotePointerStateUpdate | undefined {
  if (remoteGenerationId === undefined && remotePointerEtag === undefined) {
    return undefined;
  }
  return {
    lastKnownRemoteGenerationId: remoteGenerationId ?? null,
    lastKnownRemotePointerEtag: remotePointerEtag ?? null,
  };
}

function buildTransferResponse(
  lastSyncAt: number,
  counts: SyncCounts,
  revision: number,
  remoteState: SyncRemotePointerStateUpdate | undefined,
  config: VersionedSyncConfig,
): SyncTransferSuccessResponse {
  const response: SyncTransferSuccessResponse = {
    ok: true as const,
    lastSyncAt,
    counts,
    revision,
  };
  if (remoteState !== undefined) {
    response.lastKnownRemoteGenerationId = config.lastKnownRemoteGenerationId ?? null;
    response.lastKnownRemotePointerEtag = config.lastKnownRemotePointerEtag ?? null;
  }
  return response;
}

function snapshotSyncCommandTarget(target: SyncCommandTarget): SyncCommandTarget {
  if (target.expectedRemoteBase !== undefined) {
    return {
      config: { ...target.config },
      expectedRevision: target.expectedRevision,
      expectedRemoteBase: { ...target.expectedRemoteBase },
    };
  }
  return {
    config: { ...target.config },
    expectedRevision: target.expectedRevision,
  };
}

export function createSyncCommandErrorResponse(error: unknown): SyncCommandErrorResponse | null {
  if (error instanceof SyncConfigConflictError) {
    return {
      ok: false,
      error: error.message,
      code: error.code,
    };
  }
  if (error instanceof SyncConfigCommitIndeterminateError) {
    return {
      ok: false,
      error: error.message,
      code: error.code,
      reloadConfig: true,
    };
  }
  if (error instanceof SyncOperationRemoteConflictError) {
    return {
      ok: false,
      error: error.message,
      code: error.code,
      revision: error.revision,
      lastSyncAt: error.lastSyncAt,
      conflict: error.conflict,
    };
  }
  if (error instanceof SyncRemoteConflictError) {
    return {
      ok: false,
      error: error.message,
      code: error.code,
      conflict: error.conflict,
    };
  }
  if (error instanceof SyncOperationAfterEffectPersistenceError) {
    return {
      ok: false,
      error: error.message,
      code: error.code,
      reloadConfig: true,
      effectCompleted: true,
    };
  }
  if (error instanceof SyncOperationAfterConfigCommitError) {
    const response: SyncCommandErrorResponse = {
      ok: false,
      error: error.message,
      code: error.code,
      revision: error.revision,
      lastSyncAt: error.lastSyncAt,
    };
    if (error.effectCompleted) response.effectCompleted = true;
    return response;
  }
  return null;
}
