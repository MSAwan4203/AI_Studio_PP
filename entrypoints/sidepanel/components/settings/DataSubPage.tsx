import { useEffect, useState } from 'react';
import { SVG_PATHS } from '../../constants';
import { useI18n } from '../../i18n';
import {
  SegmentedControl,
  SettingsSection,
  StatusMessage,
  TextField,
  useBanner,
  useConfirm,
} from './primitives';
import type { SettingsState } from '../../controllers/useSettingsController';
import type { SyncConfig, SyncCounts, SyncProvider } from '../../../../core/types';
import {
  AUTO_SYNC_SETTINGS_STORAGE_KEY,
  DEFAULT_AUTO_SYNC_SETTINGS,
  getAutoSyncSettings,
  isSyncConfigAuthorizedForAutoSync,
  normalizeAutoSyncSettings,
  updateAutoSyncSettings,
  type AutoSyncSettings,
} from '../../../../core/sync/auto-sync';

/** A config has enough fields to attempt a sync (per-provider required set). */
function isSyncReady(config: SyncConfig): boolean {
  if (config.provider === 'webdav') return Boolean(config.url);
  return Boolean(config.clientId && config.clientSecret);
}

function isOAuthAuthorized(config: SyncConfig): boolean {
  return (
    (config.provider === 'gdrive' || config.provider === 'onedrive') && Boolean(config.refreshToken)
  );
}

/** Shared fields + authorize button for Google Drive / OneDrive. */
function OAuthConfigFields({ state }: { state: SettingsState }) {
  const { t } = useI18n();
  const config = state.syncConfig;
  if (config.provider !== 'gdrive' && config.provider !== 'onedrive') return null;
  const consoleName =
    config.provider === 'gdrive'
      ? t('sidepanel.settings.gdriveConsole')
      : t('sidepanel.settings.onedriveConsole');
  const authorized = isOAuthAuthorized(config);
  const redirectUri = state.syncRedirectUri ?? t('sidepanel.settings.redirectUriUnavailable');

  return (
    <>
      <TextField
        label={t('sidepanel.settings.clientId')}
        value={config.clientId}
        disabled={state.syncBusy}
        onChange={(v) => state.updateSyncField('clientId', v)}
      />
      <TextField
        label={t('sidepanel.settings.clientSecret')}
        type="password"
        value={config.clientSecret}
        disabled={state.syncBusy}
        onChange={(v) => state.updateSyncField('clientSecret', v)}
      />

      <div className="space-y-1">
        <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
          {t('sidepanel.settings.redirectUri')}
        </div>
        <code
          className="block text-[10px] break-all px-2 py-1.5 rounded"
          style={{
            background: 'var(--ds-bg-tertiary)',
            color: state.syncRedirectUri ? 'var(--ds-text-secondary)' : 'var(--ds-danger)',
          }}
        >
          {redirectUri}
        </code>
        <div className="text-[10px]" style={{ color: 'var(--ds-text-tertiary)' }}>
          {t('sidepanel.settings.redirectUriHint')}
        </div>
      </div>

      <div className="text-[10px] leading-relaxed" style={{ color: 'var(--ds-text-tertiary)' }}>
        {t('sidepanel.settings.oauthSetupHint', { link: consoleName })}
      </div>

      <button
        type="button"
        onClick={() =>
          state.handleAuthorizeSync(state.captureSyncTarget(), {
            success: t('sidepanel.settings.authorizeSuccess'),
            failed: t('sidepanel.settings.operationFailed'),
            configChanged: t('sidepanel.settings.syncConfigChanged'),
            committedWarning: t('sidepanel.settings.syncRemoteCommittedWarning'),
          })
        }
        disabled={state.syncBusy || !isSyncReady(config) || !state.syncRedirectUri}
        className="ds-btn-secondary w-full py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5 disabled:opacity-40"
      >
        {state.syncStatus === 'testing' ? (
          <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
        ) : (
          <svg
            aria-hidden="true"
            className="w-3.5 h-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15 7a2 2 0 12-4 2 2 0 014 0zM5 19a4 4 0 014-4h6a4 4 0 014 4M12 11v8m-3-3l3 3 3-3"
            />
          </svg>
        )}
        {authorized ? t('sidepanel.settings.reauthorize') : t('sidepanel.settings.authorize')}
      </button>

      {authorized && (
        <div className="text-[11px] text-center" style={{ color: 'var(--ds-text-tertiary)' }}>
          ✓ {t('sidepanel.settings.authorized')}
        </div>
      )}
    </>
  );
}

export default function DataSubPage({ state }: { state: SettingsState }) {
  const { t, locale } = useI18n();
  const { confirm, node: confirmNode } = useConfirm();
  const banner = useBanner();
  const [autoSync, setAutoSync] = useState<AutoSyncSettings>(DEFAULT_AUTO_SYNC_SETTINGS);

  useEffect(() => {
    let active = true;
    void getAutoSyncSettings().then((loaded) => {
      if (active) setAutoSync(loaded);
    });
    const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local' || !(AUTO_SYNC_SETTINGS_STORAGE_KEY in changes)) return;
      setAutoSync(normalizeAutoSyncSettings(changes[AUTO_SYNC_SETTINGS_STORAGE_KEY]?.newValue));
    };
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(listener);
    }
    return () => {
      active = false;
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(listener);
      }
    };
  }, []);

  const handleToggleAutoSync = async (enabled: boolean) => {
    const updated = await updateAutoSyncSettings({ enabled, lastAutoSyncError: null });
    setAutoSync(updated);
  };

  const autoSyncReady = isSyncConfigAuthorizedForAutoSync(state.syncConfig);

  const formatTime = (ts: number | null) => {
    if (!ts) return t('sidepanel.settings.neverSynced');
    return new Date(ts).toLocaleString(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatSyncCounts = (counts?: SyncCounts) => {
    if (!counts) return '';
    return t('sidepanel.settings.syncCounts', {
      memories: counts.memories,
      skills: counts.skills,
      presets: counts.presets,
      projects: counts.projects,
      projectConversations: counts.projectConversations,
      savedItems: counts.savedItems,
    });
  };

  const onTest = () =>
    state.handleTestSync(state.captureSyncTarget(), {
      permissionDenied: t('sidepanel.settings.webDavPermissionDenied'),
      operationFailed: t('sidepanel.settings.operationFailed'),
      configChanged: t('sidepanel.settings.syncConfigChanged'),
      success: t('sidepanel.settings.connectionSuccess'),
      failed: t('sidepanel.settings.connectionFailed'),
      committedWarning: t('sidepanel.settings.syncRemoteCommittedWarning'),
    });

  const onUpload = async () => {
    const target = state.captureSyncTarget();
    const ok = await confirm({
      title: t('sidepanel.settings.uploadLocal'),
      message: t('sidepanel.settings.uploadConfirm'),
      confirmLabel: t('sidepanel.settings.uploadLocal'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    state.handleUploadSync(target, {
      permissionDenied: t('sidepanel.settings.webDavPermissionDenied'),
      operationFailed: t('sidepanel.settings.operationFailed'),
      configChanged: t('sidepanel.settings.syncConfigChanged'),
      failed: t('sidepanel.settings.uploadFailed'),
      committedWarning: t('sidepanel.settings.syncRemoteCommittedWarning'),
      success: (counts) =>
        t('sidepanel.settings.uploadSuccess', { counts: formatSyncCounts(counts) }),
    });
  };

  const onDownload = async () => {
    const target = state.captureSyncTarget();
    const ok = await confirm({
      title: t('sidepanel.settings.downloadRemote'),
      message: t('sidepanel.settings.downloadConfirm'),
      confirmLabel: t('sidepanel.settings.downloadRemote'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    state.handleDownloadSync(target, {
      permissionDenied: t('sidepanel.settings.webDavPermissionDenied'),
      operationFailed: t('sidepanel.settings.operationFailed'),
      configChanged: t('sidepanel.settings.syncConfigChanged'),
      failed: t('sidepanel.settings.downloadFailed'),
      committedWarning: t('sidepanel.settings.syncRemoteCommittedWarning'),
      success: (counts) =>
        t('sidepanel.settings.downloadSuccess', { counts: formatSyncCounts(counts) }),
    });
  };

  const onForceUpload = async () => {
    const conflict = autoSync.conflict;
    if (!conflict) return;
    const target = state.captureSyncTarget();
    const ok = await confirm({
      title: t('sidepanel.settings.forceUploadConfirmTitle'),
      message: t('sidepanel.settings.forceUploadConfirmMessage', {
        remoteTime: formatTime(conflict.observedRemotePublishedAt),
      }),
      confirmLabel: t('sidepanel.settings.forceUploadLocal'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    state.handleForceUploadSync(
      target,
      {
        generationId: conflict.observedRemoteGenerationId,
        pointerEtag: conflict.observedRemotePointerEtag,
      },
      {
        permissionDenied: t('sidepanel.settings.webDavPermissionDenied'),
        operationFailed: t('sidepanel.settings.operationFailed'),
        configChanged: t('sidepanel.settings.syncConfigChanged'),
        failed: t('sidepanel.settings.uploadFailed'),
        committedWarning: t('sidepanel.settings.syncRemoteCommittedWarning'),
        success: (counts) =>
          t('sidepanel.settings.uploadSuccess', { counts: formatSyncCounts(counts) }),
      },
    );
  };

  const onClearAll = async () => {
    const ok = await confirm({
      title: t('sidepanel.settings.clearAllMemories'),
      message: t('sidepanel.settings.clearAllConfirm'),
      confirmLabel: t('sidepanel.settings.clearAllMemories'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    await state.handleClearAllMemories();
  };

  return (
    <div className="space-y-5">
      {confirmNode}
      {banner.node}

      <SettingsSection
        title={t('sidepanel.settings.cloudSyncSection')}
        description={t('sidepanel.settings.dataDescription')}
      >
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
            {t('sidepanel.settings.syncProvider')}
          </div>
          <SegmentedControl
            ariaLabel={t('sidepanel.settings.syncProvider')}
            value={state.syncConfig.provider}
            disabled={state.syncBusy}
            onChange={(p) => state.switchSyncProvider(p as SyncProvider)}
            options={[
              { key: 'webdav', label: t('sidepanel.settings.providerWebdav') },
              { key: 'gdrive', label: t('sidepanel.settings.providerGdrive') },
              { key: 'onedrive', label: t('sidepanel.settings.providerOnedrive') },
            ]}
          />
        </div>

        {state.syncConfig.provider === 'webdav' && (
          <>
            <TextField
              label={t('sidepanel.settings.webDavUrl')}
              type="url"
              value={state.syncConfig.url}
              placeholder="https://dav.example.com/dav/"
              disabled={state.syncBusy}
              onChange={(v) => state.updateSyncField('url', v)}
            />
            <div className="grid grid-cols-2 gap-2">
              <TextField
                label={t('sidepanel.settings.username')}
                value={state.syncConfig.username}
                disabled={state.syncBusy}
                onChange={(v) => state.updateSyncField('username', v)}
              />
              <TextField
                label={t('sidepanel.settings.password')}
                type="password"
                value={state.syncConfig.password}
                disabled={state.syncBusy}
                onChange={(v) => state.updateSyncField('password', v)}
              />
            </div>
            <TextField
              label={t('sidepanel.settings.remotePath')}
              value={state.syncConfig.remotePath}
              disabled={state.syncBusy}
              onChange={(v) => state.updateSyncField('remotePath', v)}
            />
          </>
        )}

        {(state.syncConfig.provider === 'gdrive' || state.syncConfig.provider === 'onedrive') && (
          <OAuthConfigFields state={state} />
        )}

        <div
          className="rounded-lg p-2.5 space-y-1.5"
          style={{
            background: 'var(--ds-bg-tertiary)',
            border: '1px solid var(--ds-border)',
          }}
        >
          <label className="flex items-start justify-between gap-2 cursor-pointer">
            <div className="space-y-0.5">
              <div
                className="text-[11px] font-semibold"
                style={{ color: 'var(--ds-text-primary)' }}
              >
                Auto-Sync to{' '}
                {state.syncConfig.provider === 'gdrive'
                  ? 'Google Drive'
                  : state.syncConfig.provider === 'onedrive'
                    ? 'OneDrive'
                    : 'WebDAV'}
              </div>
              <div
                className="text-[10px] leading-snug"
                style={{ color: 'var(--ds-text-tertiary)' }}
              >
                {autoSync.conflict
                  ? t('sidepanel.settings.autoSyncPausedConflict')
                  : autoSync.enabled && autoSyncReady
                    ? `Active — automatically backs up memories, skills, presets & projects when they change and every ${autoSync.intervalMinutes} min.`
                    : autoSync.enabled
                      ? 'Enabled — authorize Google Drive above to start automatic background backups.'
                      : 'Paused — use Upload / Download buttons below to sync manually.'}
              </div>
            </div>
            <input
              type="checkbox"
              checked={autoSync.enabled}
              disabled={state.syncBusy}
              onChange={(e) => void handleToggleAutoSync(e.target.checked)}
              className="mt-0.5"
            />
          </label>
          {autoSync.lastAutoSyncAt && (
            <div className="text-[10px]" style={{ color: 'var(--ds-text-tertiary)' }}>
              Last auto-sync: {formatTime(autoSync.lastAutoSyncAt)}
            </div>
          )}
          {autoSync.lastAutoSyncError && !autoSync.conflict && (
            <div className="text-[10px]" style={{ color: 'var(--ds-danger)' }}>
              Last auto-sync error: {autoSync.lastAutoSyncError}
            </div>
          )}
        </div>

        {autoSync.conflict && (
          <div
            role="alert"
            data-testid="sync-conflict-banner"
            className="rounded-lg p-3 space-y-2.5"
            style={{
              background:
                'color-mix(in srgb, var(--ds-warning, #f59e0b) 12%, var(--ds-bg-secondary, transparent))',
              border:
                '1px solid color-mix(in srgb, var(--ds-warning, #f59e0b) 45%, var(--ds-border))',
            }}
          >
            <div className="space-y-1">
              <div
                className="text-xs font-semibold flex items-center gap-1.5"
                style={{ color: 'var(--ds-text-primary, var(--ds-text))' }}
              >
                <span aria-hidden="true">⚠</span>
                <span>{t('sidepanel.settings.syncConflictTitle')}</span>
              </div>
              <p
                className="text-[11px] leading-relaxed"
                style={{ color: 'var(--ds-text-secondary)' }}
              >
                {t('sidepanel.settings.syncConflictDescription')}
              </p>
              <div
                className="text-[10px] space-y-0.5 pt-0.5"
                style={{ color: 'var(--ds-text-tertiary)' }}
              >
                <div>
                  {t('sidepanel.settings.syncConflictLocalTime', {
                    time: formatTime(state.syncConfig.lastSyncAt),
                  })}
                </div>
                <div>
                  {t('sidepanel.settings.syncConflictRemoteTime', {
                    time: formatTime(autoSync.conflict.observedRemotePublishedAt),
                  })}
                </div>
                <div className="font-mono truncate">
                  {t('sidepanel.settings.syncConflictRemoteGen', {
                    id: autoSync.conflict.observedRemoteGenerationId,
                  })}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onDownload}
                disabled={!isSyncReady(state.syncConfig) || state.syncBusy}
                className="ds-btn-secondary py-2 px-2.5 text-[11px] font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1 disabled:opacity-40"
                style={
                  isSyncReady(state.syncConfig) && !state.syncBusy
                    ? {
                        background: 'var(--ds-blue)',
                        color: 'var(--ds-text-on-primary)',
                        borderColor: 'var(--ds-blue)',
                      }
                    : undefined
                }
              >
                {t('sidepanel.settings.downloadRemote')}
              </button>
              <button
                type="button"
                onClick={onForceUpload}
                disabled={!isSyncReady(state.syncConfig) || state.syncBusy}
                className="ds-btn-danger py-2 px-2.5 text-[11px] font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1 disabled:opacity-40"
              >
                {t('sidepanel.settings.forceUploadLocal')}
              </button>
            </div>
          </div>
        )}
      </SettingsSection>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onTest}
          disabled={!isSyncReady(state.syncConfig) || state.syncBusy}
          className="ds-btn-secondary col-span-2 py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          {state.syncStatus === 'testing' ? (
            <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          )}
          {t('sidepanel.settings.testConnection')}
        </button>
        <button
          type="button"
          onClick={onUpload}
          disabled={!isSyncReady(state.syncConfig) || state.syncBusy}
          className="ds-btn-secondary py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5 disabled:opacity-40"
          style={
            isSyncReady(state.syncConfig) && !state.syncBusy
              ? {
                  background: 'var(--ds-blue)',
                  color: 'var(--ds-text-on-primary)',
                  borderColor: 'var(--ds-blue)',
                }
              : undefined
          }
        >
          {state.syncStatus === 'uploading' ? (
            <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={SVG_PATHS.upload} />
            </svg>
          )}
          {t('sidepanel.settings.uploadLocal')}
        </button>
        <button
          type="button"
          onClick={onDownload}
          disabled={!isSyncReady(state.syncConfig) || state.syncBusy}
          className="ds-btn-secondary py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          {state.syncStatus === 'downloading' ? (
            <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={SVG_PATHS.download} />
            </svg>
          )}
          {t('sidepanel.settings.downloadRemote')}
        </button>
      </div>

      {state.syncMessage && (
        <StatusMessage
          tone={
            state.syncStatus === 'error'
              ? 'error'
              : state.syncStatus === 'warning'
                ? 'warning'
                : 'success'
          }
        >
          {state.syncMessage}
        </StatusMessage>
      )}

      <div className="text-[11px] text-center" style={{ color: 'var(--ds-text-tertiary)' }}>
        {t('sidepanel.settings.lastSync', { time: formatTime(state.syncConfig.lastSyncAt) })}
      </div>

      <SettingsSection
        title={t('sidepanel.settings.dataSection')}
        description={t('sidepanel.settings.dataDescription')}
      >
        <div className="flex justify-between items-center text-sm">
          <span style={{ color: 'var(--ds-text-secondary)' }}>
            {t('sidepanel.settings.memoryTotal')}
          </span>
          <span className="text-lg font-semibold" style={{ color: 'var(--ds-blue)' }}>
            {state.memoryCount}
          </span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={state.handleExport}
            className="ds-btn-secondary flex-1 py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5"
          >
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={SVG_PATHS.download} />
            </svg>
            {t('sidepanel.settings.exportMemories')}
          </button>
          <button
            type="button"
            onClick={() =>
              void state
                .handleExportLogs()
                .catch(() => banner.show('error', t('sidepanel.settings.operationFailed')))
            }
            className="ds-btn-secondary flex-1 py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5"
            title={t('sidepanel.settings.exportLogsHint')}
          >
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={SVG_PATHS.download} />
            </svg>
            {t('sidepanel.settings.exportLogs')}
          </button>
          <button
            type="button"
            onClick={() =>
              state.handleImport(
                {
                  arrayError: t('sidepanel.settings.importMemoryArrayError'),
                  jsonError: t('sidepanel.settings.jsonFormatError'),
                },
                (result) => {
                  if (result.ok) {
                    banner.show(
                      'success',
                      t('sidepanel.settings.importSuccess', { count: result.imported ?? 0 }),
                    );
                  } else {
                    banner.show('error', result.error ?? t('sidepanel.settings.jsonFormatError'));
                  }
                },
              )
            }
            className="ds-btn-secondary flex-1 py-2.5 text-xs font-medium rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5"
          >
            <svg
              aria-hidden="true"
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={SVG_PATHS.upload} />
            </svg>
            {t('sidepanel.settings.importMemories')}
          </button>
        </div>

        <button
          type="button"
          onClick={onClearAll}
          className="ds-btn-danger w-full py-2.5 text-xs font-medium rounded-lg transition-all duration-150"
        >
          {t('sidepanel.settings.clearAllMemories')}
        </button>
      </SettingsSection>
    </div>
  );
}
