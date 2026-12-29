import type { GitHubSkillImportResult, GitHubSkillPreview } from '../../../core/types';
import { requestGitHubApiPermission } from '../github-permission';
import { useI18n } from '../i18n';
import { sidepanelRuntimeClient } from '../runtime-client';
import {
  SkillImportMeta,
  SkillImportPanelShell,
  SkillImportPreviewRow,
  SkillImportSelectionBar,
  SkillImportSpinner,
  SkillImportStatusMessage,
  SkillImportWarningBox,
  formatBytes,
  useSkillImportFlow,
} from './skill-import-shared';
import type { SkillImportPanelProps } from './skill-import-shared';

const GITHUB_HINT_TAGS = ['repo', 'tree', 'blob/SKILL.md', 'raw.githubusercontent.com'] as const;

export default function GitHubSkillImportPanel({ onImported, onCancel }: SkillImportPanelProps) {
  const { t } = useI18n();
  const {
    input: url,
    state,
    preview,
    selectedPaths,
    selectedCount,
    allSelected,
    selectedBytes,
    canPreview,
    canImport,
    message,
    result,
    handleInputChange,
    runPreview,
    runImport,
    togglePath,
    toggleAll,
  } = useSkillImportFlow<GitHubSkillPreview, GitHubSkillImportResult>({
    onImported,
    fetchPreview: async (requestedUrl) => {
      const granted = await requestGitHubApiPermission();
      if (!granted) throw new Error(t('sidepanel.githubSkillImport.permissionError'));
      return sidepanelRuntimeClient.request({
        type: 'PREVIEW_GITHUB_SKILL_SOURCE',
        payload: { url: requestedUrl },
      });
    },
    performImport: async ({ trimmedInput, selectedPaths: paths }) =>
      sidepanelRuntimeClient.request({
        type: 'IMPORT_GITHUB_SKILL_SOURCE',
        payload: {
          url: trimmedInput,
          selectedPaths: [...paths],
        },
      }),
    formatSuccessMessage: (importResult) =>
      t('sidepanel.githubSkillImport.importedMessage', { count: importResult.imported.length }),
  });

  return (
    <SkillImportPanelShell
      title={t('sidepanel.githubSkillImport.title')}
      description={t('sidepanel.githubSkillImport.description')}
      closeLabel={t('common.close')}
      onCancel={onCancel}
      inputRow={
        <div className="flex gap-2">
          <input
            type="url"
            placeholder={t('sidepanel.githubSkillImport.urlPlaceholder')}
            value={url}
            onChange={(event) => handleInputChange(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && canPreview && runPreview()}
            className="ds-input min-w-0 flex-1 px-3 py-2 text-xs rounded-lg transition-all duration-150"
          />
          <button
            type="button"
            onClick={() => runPreview()}
            disabled={!canPreview}
            className="ds-btn-secondary shrink-0 px-3 py-2 text-[11px] font-medium rounded-lg disabled:opacity-40 flex items-center gap-1.5"
          >
            {state === 'previewing' && <SkillImportSpinner />}
            {t('common.preview')}
          </button>
        </div>
      }
      hintTags={GITHUB_HINT_TAGS}
      hasPreview={Boolean(preview)}
      sourceSummary={preview ? <SourceSummary preview={preview} /> : null}
      selectionBar={
        preview ? (
          <SkillImportSelectionBar
            allSelected={allSelected}
            selectAllLabel={t('sidepanel.githubSkillImport.selectAll')}
            clearSelectionLabel={t('sidepanel.githubSkillImport.clearSelection')}
            summaryText={t('sidepanel.githubSkillImport.selectedSummary', {
              selected: selectedCount,
              total: preview.skills.length,
              bytes: formatBytes(selectedBytes),
            })}
            onToggleAll={toggleAll}
          />
        ) : null
      }
      previewRows={
        preview
          ? preview.skills.map((skill) => (
              <SkillImportPreviewRow
                key={skill.path}
                skill={skill}
                checked={selectedPaths.has(skill.path)}
                renamedBadgeLabel={t('sidepanel.githubSkillImport.renamedBadge')}
                resourceCountLabel={t('sidepanel.githubSkillImport.resourceCount', {
                  count: skill.includedFiles.length,
                })}
                omittedFilesLabel={
                  skill.omittedFiles.length > 0
                    ? t('sidepanel.githubSkillImport.omittedCount', {
                        count: skill.omittedFiles.length,
                      })
                    : undefined
                }
                onToggle={() => togglePath(skill.path)}
              />
            ))
          : null
      }
      cancelLabel={t('common.cancel')}
      importLabel={t('sidepanel.githubSkillImport.importSelected')}
      canImport={canImport}
      importing={state === 'importing'}
      onImport={runImport}
      status={
        message ? (
          <SkillImportStatusMessage
            state={state}
            message={message}
            renamedNotice={
              result && result.renamed > 0
                ? t('sidepanel.githubSkillImport.renamedNotice', { count: result.renamed })
                : null
            }
          />
        ) : null
      }
    />
  );
}

function SourceSummary({ preview }: { preview: GitHubSkillPreview }) {
  const { t } = useI18n();
  const { source } = preview;
  const warnings = [
    ...preview.warnings,
    ...preview.skills.flatMap((skill) =>
      skill.warnings.map((warning) => `${skill.importName}: ${warning}`),
    ),
  ];

  return (
    <div className="ds-surface-panel rounded-xl p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold truncate" style={{ color: 'var(--ds-text)' }}>
            {source.repository}
          </div>
          <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ds-text-tertiary)' }}>
            {source.rootPath || t('sidepanel.githubSkillImport.repoRoot')} · {source.ref} ·{' '}
            {shortSha(source.commitSha)}
          </div>
        </div>
        <a
          href={source.repoUrl}
          target="_blank"
          rel="noreferrer"
          className="ds-btn-secondary shrink-0 w-7 h-7 rounded-lg flex items-center justify-center"
          title={t('sidepanel.githubSkillImport.openRepository')}
          aria-label={t('sidepanel.githubSkillImport.openRepository')}
        >
          <span className="sr-only">{t('sidepanel.githubSkillImport.openRepository')}</span>
          <svg
            aria-hidden="true"
            className="w-3.5 h-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.1}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M13.5 6H18m0 0v4.5M18 6l-7.5 7.5M6 6h3m-3 0v12h12v-3"
            />
          </svg>
        </a>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <SkillImportMeta
          label={t('sidepanel.githubSkillImport.meta.license')}
          value={
            source.licenseSpdxId ??
            source.licenseName ??
            t('sidepanel.githubSkillImport.unknownLicense')
          }
        />
        <SkillImportMeta
          label={t('sidepanel.githubSkillImport.meta.version')}
          value={source.packageVersion ?? '-'}
        />
        <SkillImportMeta
          label={t('sidepanel.githubSkillImport.meta.skill')}
          value={String(preview.skills.length)}
        />
        <SkillImportMeta
          label={t('sidepanel.githubSkillImport.meta.defaultBranch')}
          value={source.defaultBranch}
        />
      </div>
      <SkillImportWarningBox
        warnings={warnings}
        overflowLabel={(count) => t('sidepanel.githubSkillImport.warningOverflow', { count })}
      />
    </div>
  );
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
