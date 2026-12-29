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
  ERASURE_CATEGORIES,
  type ErasureCategory,
  type LocalErasureReport,
} from '../../../../core/privacy/types';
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
  const [selectedCategories, setSelectedCategories] = useState<ErasureCategory[]>(['memories']);
  const [includeLocalBackendOnReset, setIncludeLocalBackendOnReset] = useState(false);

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

  const categoryLabels: Record<ErasureCategory, { label: string; description: string }> = {
    memories: {
      label: t('sidepanel.settings.erasure.categoryMemories'),
      description: t('sidepanel.settings.erasure.categoryMemoriesDesc'),
    },
    artifacts: {
      label: t('sidepanel.settings.erasure.categoryArtifacts'),
      description: t('sidepanel.settings.erasure.categoryArtifactsDesc'),
    },
    tool_history: {
      label: t('sidepanel.settings.erasure.categoryToolHistory'),
      description: t('sidepanel.settings.erasure.categoryToolHistoryDesc'),
    },
    library: {
      label: t('sidepanel.settings.erasure.categoryLibrary'),
      description: t('sidepanel.settings.erasure.categoryLibraryDesc'),
    },
    credentials_sync: {
      label: t('sidepanel.settings.erasure.categoryCredentialsSync'),
      description: t('sidepanel.settings.erasure.categoryCredentialsSyncDesc'),
    },
    local_backend: {
      label: t('sidepanel.settings.erasure.categoryLocalBackend'),
      description: t('sidepanel.settings.erasure.categoryLocalBackendDesc'),
    },
  };

  const toggleCategory = (category: ErasureCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(category) ? prev.filter((item) => item !== category) : [...prev, category],
    );
  };

  const onEraseSelected = async () => {
    if (selectedCategories.length === 0) return;
    const includesCredentials = selectedCategories.includes('credentials_sync');
    const message = includesCredentials
      ? `${t('sidepanel.settings.erasure.eraseSelectedConfirmMessage')} ${t('sidepanel.settings.erasure.eraseSelectedCredentialsWarning')}`
      : t('sidepanel.settings.erasure.eraseSelectedConfirmMessage');
    const ok = await confirm({
      title: t('sidepanel.settings.erasure.eraseSelectedConfirmTitle'),
      message,
      confirmLabel: t('sidepanel.settings.erasure.eraseSelected', {
        count: selectedCategories.length,
      }),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    const result = await state.handleEraseLocalData({
      mode: 'categories',
      categories: selectedCategories,
      includeLocalBackend: selectedCategories.includes('local_backend'),
      confirmed: true,
    });
    if (!result.ok) {
      banner.show('error', t('sidepanel.settings.erasure.eraseFailed', { error: result.error }));
    } else if (
      result.mode === 'categories' &&
      result.clearedCategories.includes('credentials_sync')
    ) {
      setAutoSync(DEFAULT_AUTO_SYNC_SETTINGS);
    }
  };

  const onFactoryReset = async () => {
    const ok = await confirm({
      title: t('sidepanel.settings.erasure.factoryResetConfirmTitle'),
      message: t('sidepanel.settings.erasure.factoryResetConfirmMessage'),
      confirmLabel: t('sidepanel.settings.erasure.factoryResetConfirmButton'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    const result = await state.handleEraseLocalData({
      mode: 'factory_reset',
      includeLocalBackend: includeLocalBackendOnReset,
      confirmed: true,
    });
    if (!result.ok) {
      banner.show('error', t('sidepanel.settings.erasure.eraseFailed', { error: result.error }));
    } else {
      setAutoSync(DEFAULT_AUTO_SYNC_SETTINGS);
    }
  };

  const renderBackendOutcome = (report: LocalErasureReport) => {
    if (!report.localBackend.attempted && report.localBackend.status === 'skipped') {
      return null;
    }
    switch (report.localBackend.status) {
      case 'wiped':
        return t('sidepanel.settings.erasure.reportBackendWiped', {
          count: report.localBackend.stoppedServerCount ?? 0,
        });
      case 'unreachable':
        return t('sidepanel.settings.erasure.reportBackendUnreachable');
      case 'unauthorized':
        return t('sidepanel.settings.erasure.reportBackendUnauthorized');
      case 'not_configured':
        return t('sidepanel.settings.erasure.reportBackendNotConfigured');
      case 'error':
        return t('sidepanel.settings.erasure.reportBackendError', {
          error: report.localBackend.error ?? 'Unknown error',
        });
      default:
        return null;
    }
  };

  const reportHasWarnings = (report: LocalErasureReport) =>
    report.errors.length > 0 ||
    report.localBackend.status === 'unreachable' ||
    report.localBackend.status === 'unauthorized' ||
    report.localBackend.status === 'error';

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
                {autoSync.enabled && autoSyncReady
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
          {autoSync.lastAutoSyncError && (
            <div className="text-[10px]" style={{ color: 'var(--ds-danger)' }}>
              Last auto-sync error: {autoSync.lastAutoSyncError}
            </div>
          )}
        </div>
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
      </SettingsSection>

      <SettingsSection
        title={t('sidepanel.settings.erasure.title')}
        description={t('sidepanel.settings.erasure.description')}
      >
        <div className="space-y-2">
          <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
            {t('sidepanel.settings.erasure.categoriesHeading')}
          </div>
          <div className="space-y-1.5">
            {ERASURE_CATEGORIES.map((category) => {
              const checked = selectedCategories.includes(category);
              const meta = categoryLabels[category];
              return (
                <label
                  key={category}
                  className="flex items-start gap-2.5 rounded-lg p-2 cursor-pointer transition-colors"
                  style={{
                    background: 'var(--ds-bg-tertiary)',
                    border: '1px solid var(--ds-border)',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={state.erasingLocalData || state.syncBusy}
                    onChange={() => toggleCategory(category)}
                    className="mt-0.5"
                    data-erasure-category={category}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text)' }}>
                      {meta.label}
                    </div>
                    <div
                      className="text-[10px] leading-snug"
                      style={{ color: 'var(--ds-text-tertiary)' }}
                    >
                      {meta.description}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void onEraseSelected()}
            disabled={selectedCategories.length === 0 || state.erasingLocalData || state.syncBusy}
            className="ds-btn-secondary w-full py-2.5 text-xs font-medium rounded-lg transition-all duration-150 disabled:opacity-40"
            data-testid="erase-selected-btn"
          >
            {state.erasingLocalData
              ? t('sidepanel.settings.erasure.erasing')
              : t('sidepanel.settings.erasure.eraseSelected', { count: selectedCategories.length })}
          </button>
        </div>

        <div
          className="rounded-lg p-3 space-y-2.5"
          style={{
            background: 'var(--ds-bg-tertiary)',
            border: '1px solid var(--ds-border)',
          }}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold" style={{ color: 'var(--ds-danger)' }}>
              {t('sidepanel.settings.erasure.factoryResetHeading')}
            </div>
            <div
              className="text-[10px] leading-relaxed"
              style={{ color: 'var(--ds-text-tertiary)' }}
            >
              {t('sidepanel.settings.erasure.factoryResetDesc')}
            </div>
          </div>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeLocalBackendOnReset}
              disabled={state.erasingLocalData || state.syncBusy}
              onChange={(e) => setIncludeLocalBackendOnReset(e.target.checked)}
              className="mt-0.5"
              data-testid="factory-reset-include-backend"
            />
            <span
              className="text-[11px] leading-snug"
              style={{ color: 'var(--ds-text-secondary)' }}
            >
              {t('sidepanel.settings.erasure.factoryResetIncludeBackend')}
            </span>
          </label>

          <button
            type="button"
            onClick={() => void onFactoryReset()}
            disabled={state.erasingLocalData || state.syncBusy}
            className="ds-btn-danger w-full py-2.5 text-xs font-medium rounded-lg transition-all duration-150 disabled:opacity-40"
            data-testid="factory-reset-btn"
          >
            {state.erasingLocalData
              ? t('sidepanel.settings.erasure.erasing')
              : t('sidepanel.settings.erasure.factoryResetButton')}
          </button>
        </div>

        {state.lastErasureReport && (
          <div data-testid="erasure-report">
            <StatusMessage
              tone={reportHasWarnings(state.lastErasureReport) ? 'warning' : 'success'}
            >
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    {reportHasWarnings(state.lastErasureReport)
                      ? t('sidepanel.settings.erasure.reportPartialTitle')
                      : state.lastErasureReport.mode === 'factory_reset'
                        ? t('sidepanel.settings.erasure.reportFactoryResetDone')
                        : t('sidepanel.settings.erasure.reportSelectiveDone')}
                  </span>
                  <button
                    type="button"
                    onClick={state.clearErasureReport}
                    className="text-[10px] underline opacity-80 hover:opacity-100"
                  >
                    {t('sidepanel.settings.erasure.reportDismiss')}
                  </button>
                </div>

                {state.lastErasureReport.clearedCategories.length > 0 && (
                  <div>
                    {t('sidepanel.settings.erasure.reportClearedCategories', {
                      categories: state.lastErasureReport.clearedCategories
                        .map((cat) => categoryLabels[cat].label)
                        .join(', '),
                    })}
                  </div>
                )}

                {state.lastErasureReport.deletedDatabases.length > 0 && (
                  <div>
                    {t('sidepanel.settings.erasure.reportClearedDatabases', {
                      databases: state.lastErasureReport.deletedDatabases.join(', '),
                    })}
                  </div>
                )}

                {state.lastErasureReport.clearedStorageAreas.length > 0 && (
                  <div>
                    {t('sidepanel.settings.erasure.reportClearedStorage', {
                      areas: state.lastErasureReport.clearedStorageAreas.join(', '),
                    })}
                  </div>
                )}

                {state.lastErasureReport.syncPaused && (
                  <div>{t('sidepanel.settings.erasure.reportSyncPaused')}</div>
                )}

                {renderBackendOutcome(state.lastErasureReport) && (
                  <div>{renderBackendOutcome(state.lastErasureReport)}</div>
                )}

                <div>{t('sidepanel.settings.erasure.reportNativeLogNotice')}</div>

                {state.lastErasureReport.manualCleanupPaths.length > 0 && (
                  <div className="break-all opacity-90">
                    {t('sidepanel.settings.erasure.reportManualPaths', {
                      paths: state.lastErasureReport.manualCleanupPaths.join(', '),
                    })}
                  </div>
                )}
              </div>
            </StatusMessage>
          </div>
        )}
      </SettingsSection>
    </div>
  );
}
