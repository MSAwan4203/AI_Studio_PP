import { useI18n } from '../../i18n';
import type { PendingBackupRestore } from '../../controllers/useSettingsController';
import type {
  ProfileBackupCounts,
  ProfileBackupFormat,
} from '../../../../core/sync/profile-backup-types';

export default function ProfileRestorePreviewCard({
  pending,
  busy,
  onCancel,
  onConfirm,
  onBanner,
}: {
  pending: PendingBackupRestore;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (
    onResult: (result: {
      ok: boolean;
      format?: ProfileBackupFormat;
      counts?: ProfileBackupCounts;
      error?: string;
    }) => void,
  ) => Promise<void>;
  onBanner: (tone: 'success' | 'error', text: string) => void;
}) {
  const { t, locale } = useI18n();
  const { fileName, preview } = pending;
  const isV1 = preview.format === 'profile-v1';
  const isLegacyMem = preview.format === 'legacy-memories';
  const title = isV1
    ? t('sidepanel.settings.backupPreviewV1Title')
    : isLegacyMem
      ? t('sidepanel.settings.backupPreviewLegacyMemoriesTitle')
      : t('sidepanel.settings.backupPreviewSavedItemsTitle');
  const exportedLabel = preview.exportedAt
    ? new Date(preview.exportedAt).toLocaleDateString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : null;
  const subtitle = exportedLabel
    ? t('sidepanel.settings.backupPreviewExported', { date: exportedLabel })
    : t('sidepanel.settings.backupPreviewLegacyHint');
  const safety = isV1
    ? t('sidepanel.settings.backupSafetyV1')
    : isLegacyMem
      ? t('sidepanel.settings.backupSafetyLegacyMemories')
      : t('sidepanel.settings.backupSafetySavedItems');

  const rows: Array<{ key: keyof ProfileBackupCounts; label: string }> = [
    { key: 'memories', label: t('sidepanel.settings.domainMemories') },
    { key: 'skills', label: t('sidepanel.settings.domainSkills') },
    { key: 'skillSources', label: t('sidepanel.settings.domainSkillSources') },
    { key: 'presets', label: t('sidepanel.settings.domainPresets') },
    { key: 'projects', label: t('sidepanel.settings.domainProjects') },
    { key: 'savedItems', label: t('sidepanel.settings.domainSavedItems') },
  ];
  const visible = isV1
    ? rows
    : rows.filter((row) => row.key === (isLegacyMem ? 'memories' : 'savedItems'));

  return (
    <div
      className="rounded-lg p-3 space-y-2.5"
      style={{
        background: 'color-mix(in srgb, var(--ds-blue) 8%, var(--ds-bg))',
        border: '1px solid color-mix(in srgb, var(--ds-blue) 35%, var(--ds-border))',
      }}
    >
      <div className="flex items-center">
        <span
          className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full max-w-full truncate"
          style={{
            background: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
            color: 'var(--ds-blue)',
          }}
        >
          <span className="truncate">{fileName}</span>
        </span>
      </div>
      <div className="space-y-0.5">
        <div className="text-xs font-semibold" style={{ color: 'var(--ds-text)' }}>
          ✓ {title}
        </div>
        <div className="text-[11px]" style={{ color: 'var(--ds-text-secondary)' }}>
          {subtitle}
        </div>
      </div>
      <div
        className={`grid ${visible.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} gap-x-4 gap-y-1 px-2.5 py-2 rounded-lg`}
        style={{ background: 'var(--ds-bg)', border: '1px solid var(--ds-border)' }}
      >
        {visible.map(({ key, label }) => (
          <div key={key} className="flex items-center justify-between text-xs">
            <span style={{ color: 'var(--ds-text-secondary)' }}>{label}</span>
            <span className="font-semibold tabular-nums" style={{ color: 'var(--ds-blue)' }}>
              {preview.counts[key]}
            </span>
          </div>
        ))}
      </div>
      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ds-text-secondary)' }}>
        {safety}
      </p>
      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40"
          style={{ color: 'var(--ds-text-secondary)' }}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void onConfirm((result) => {
              if (!result.ok) {
                onBanner(
                  'error',
                  t('sidepanel.settings.restoreFailed', {
                    error: result.error ?? t('sidepanel.settings.operationFailed'),
                  }),
                );
                return;
              }
              if (result.format === 'legacy-memories') {
                onBanner(
                  'success',
                  t('sidepanel.settings.importSuccess', {
                    count: result.counts?.memories ?? 0,
                  }),
                );
              } else if (result.format === 'saved-items-v1') {
                onBanner(
                  'success',
                  t('sidepanel.settings.restoreSavedItemsSuccess', {
                    count: result.counts?.savedItems ?? 0,
                  }),
                );
              } else if (result.counts) {
                onBanner(
                  'success',
                  t('sidepanel.settings.restoreProfileSuccess', {
                    memories: result.counts.memories,
                    skills: result.counts.skills,
                    presets: result.counts.presets,
                    projects: result.counts.projects,
                    savedItems: result.counts.savedItems,
                  }),
                );
              }
            })
          }
          className="px-3.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40"
          style={{ background: 'var(--ds-blue)', color: 'var(--ds-text-on-primary)' }}
        >
          {busy ? t('sidepanel.settings.restoring') : t('sidepanel.settings.confirmRestore')}
        </button>
      </div>
    </div>
  );
}
