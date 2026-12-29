import { useState } from 'react';
import type {
  LocalSkillImportBlock,
  LocalSkillImportResult,
  LocalSkillPreview,
  LocalSkillPreviewItem,
} from '../../../core/types';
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

const LOCAL_HINT_TAGS = ['SKILL.md', 'references', 'templates', 'Shell MCP'] as const;

const isLocalSkillSelectable = (skill: LocalSkillPreviewItem) => !skill.importBlock;

export default function LocalSkillImportPanel({ onImported, onCancel }: SkillImportPanelProps) {
  const { t } = useI18n();
  const [picking, setPicking] = useState(false);

  const {
    input: rootPath,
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
    clearFeedback,
    failWithError,
    runPreview,
    runImport,
    togglePath,
    toggleAll,
  } = useSkillImportFlow<LocalSkillPreview, LocalSkillImportResult>({
    onImported,
    isSelectable: isLocalSkillSelectable,
    busy: picking,
    fetchPreview: (requestedPath) =>
      sidepanelRuntimeClient.request({
        type: 'PREVIEW_LOCAL_SKILL_SOURCE',
        payload: { rootPath: requestedPath },
      }),
    performImport: async ({ trimmedInput, preview: currentPreview, selectedPaths: paths }) => {
      const response = await sidepanelRuntimeClient.request(
        {
          type: 'IMPORT_LOCAL_SKILL_SOURCE',
          payload: {
            rootPath: trimmedInput,
            selectedPaths: [...paths],
            selectedImportNames: Object.fromEntries(
              currentPreview.skills
                .filter((skill) => paths.has(skill.path))
                .map((skill) => [skill.path, skill.importName]),
            ),
          },
        },
        { acceptFailure: true },
      );
      if (response?.ok === false) {
        const importBlock = readLocalSkillImportBlock(response.importBlock);
        if (importBlock) throw new Error(formatImportBlockMessage(importBlock, t));
        throw new Error(response.error ?? t('sidepanel.localSkillImport.importFailed'));
      }
      return response;
    },
    formatSuccessMessage: (importResult) =>
      t('sidepanel.localSkillImport.importedMessage', { count: importResult.imported.length }),
  });

  const canPick = state !== 'previewing' && state !== 'importing' && !picking;

  const pickFolder = async () => {
    if (!canPick) return;
    setPicking(true);
    clearFeedback();
    try {
      const response = await sidepanelRuntimeClient.request({
        type: 'PICK_LOCAL_SKILL_FOLDER',
        payload: {
          ...(rootPath.trim() ? { defaultPath: rootPath.trim() } : {}),
        },
      });
      const pickedPath = typeof response?.path === 'string' ? response.path.trim() : '';
      if (!pickedPath) throw new Error(t('sidepanel.localSkillImport.pickFailed'));
      await runPreview(pickedPath);
    } catch (error) {
      failWithError(error);
    } finally {
      setPicking(false);
    }
  };

  return (
    <SkillImportPanelShell
      title={t('sidepanel.localSkillImport.title')}
      description={t('sidepanel.localSkillImport.description')}
      closeLabel={t('common.close')}
      onCancel={onCancel}
      inputRow={
        <div className="flex gap-2">
          <input
            type="text"
            placeholder={t('sidepanel.localSkillImport.pathPlaceholder')}
            value={rootPath}
            onChange={(event) => handleInputChange(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && canPreview && runPreview()}
            className="ds-input min-w-0 flex-1 px-3 py-2 text-xs rounded-lg transition-all duration-150"
          />
          <button
            type="button"
            onClick={pickFolder}
            disabled={!canPick}
            className="ds-btn-secondary shrink-0 px-2.5 py-2 text-[11px] font-medium rounded-lg disabled:opacity-40 flex items-center gap-1.5"
          >
            {picking ? <SkillImportSpinner /> : <FolderPickerIcon />}
            {t('sidepanel.localSkillImport.pickFolder')}
          </button>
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
      hintTags={LOCAL_HINT_TAGS}
      hasPreview={Boolean(preview)}
      sourceSummary={preview ? <SourceSummary preview={preview} /> : null}
      selectionBar={
        preview ? (
          <SkillImportSelectionBar
            allSelected={allSelected}
            selectAllLabel={t('sidepanel.localSkillImport.selectAll')}
            clearSelectionLabel={t('sidepanel.localSkillImport.clearSelection')}
            summaryText={t('sidepanel.localSkillImport.selectedSummary', {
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
          ? preview.skills.map((skill) => {
              const blocked = Boolean(skill.importBlock);
              const blockInstructions = skill.importBlock
                ? getImportBlockInstructions(skill.importBlock, t)
                : '';
              return (
                <SkillImportPreviewRow
                  key={skill.path}
                  skill={skill}
                  checked={selectedPaths.has(skill.path)}
                  disabled={blocked}
                  renamedBadgeLabel={t('sidepanel.localSkillImport.renamedBadge')}
                  resourceCountLabel={t('sidepanel.localSkillImport.resourceCount', {
                    count: skill.includedFiles.length,
                  })}
                  extraTags={
                    skill.scriptFiles.length > 0 ? (
                      <span className="ds-tag px-1.5 py-0.5 rounded-full">
                        {t('sidepanel.localSkillImport.scriptCount', {
                          count: skill.scriptFiles.length,
                        })}
                      </span>
                    ) : null
                  }
                  omittedFilesLabel={
                    skill.omittedFiles.length > 0
                      ? t(
                          blocked
                            ? 'sidepanel.localSkillImport.notBundledCount'
                            : 'sidepanel.localSkillImport.omittedCount',
                          { count: skill.omittedFiles.length },
                        )
                      : undefined
                  }
                  omittedFilesTitle={
                    skill.omittedFiles.length > 0
                      ? t(
                          blocked
                            ? 'sidepanel.localSkillImport.omittedUnavailableExplanation'
                            : 'sidepanel.localSkillImport.omittedExplanation',
                          { count: skill.omittedFiles.length },
                        )
                      : undefined
                  }
                  warningBlock={
                    skill.importBlock ? (
                      <div
                        className="mt-2 rounded-lg px-2.5 py-2 text-[10px] leading-relaxed"
                        style={{ color: 'var(--ds-warning)', background: 'var(--ds-warning-bg)' }}
                      >
                        <div className="font-medium">
                          {t('sidepanel.localSkillImport.readerUnavailable')}
                        </div>
                        <div className="mt-0.5">{blockInstructions}</div>
                        {skill.importBlock.detail && (
                          <div className="mt-0.5 opacity-80">
                            {t('sidepanel.localSkillImport.readerTechnicalDetail', {
                              detail: skill.importBlock.detail,
                            })}
                          </div>
                        )}
                      </div>
                    ) : null
                  }
                  onToggle={() => togglePath(skill.path)}
                />
              );
            })
          : null
      }
      cancelLabel={t('common.cancel')}
      importLabel={t('sidepanel.localSkillImport.importSelected')}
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
                ? t('sidepanel.localSkillImport.renamedNotice', { count: result.renamed })
                : null
            }
          />
        ) : null
      }
    />
  );
}

function SourceSummary({ preview }: { preview: LocalSkillPreview }) {
  const { t } = useI18n();
  const { source } = preview;
  const omittedCount = preview.skills.reduce((sum, skill) => sum + skill.omittedFiles.length, 0);
  const unavailableOmittedCount = preview.skills
    .filter((skill) => skill.importBlock)
    .reduce((sum, skill) => sum + skill.omittedFiles.length, 0);
  const sourceWarningSet = new Set(preview.warnings);
  const warnings = [
    ...preview.warnings,
    ...preview.skills.flatMap((skill) =>
      skill.warnings
        .filter((warning) => !sourceWarningSet.has(warning) && !isGenericOmissionWarning(warning))
        .map((warning) => `${skill.importName}: ${warning}`),
    ),
  ].filter((warning) => !isGenericOmissionWarning(warning));

  return (
    <div className="ds-surface-panel rounded-xl p-3 space-y-2">
      <div className="min-w-0">
        <div className="text-xs font-semibold truncate" style={{ color: 'var(--ds-text)' }}>
          {source.displayName}
        </div>
        <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--ds-text-tertiary)' }}>
          {source.rootPath}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <SkillImportMeta
          label={t('sidepanel.localSkillImport.meta.skill')}
          value={String(preview.skills.length)}
        />
        <SkillImportMeta
          label={t('sidepanel.localSkillImport.meta.mode')}
          value={t('sidepanel.localSkillImport.referencedMode')}
        />
      </div>
      {omittedCount > 0 && (
        <div
          className="rounded-lg px-3 py-2 text-[11px] leading-relaxed"
          style={{ color: 'var(--ds-info)', background: 'var(--ds-info-bg)' }}
        >
          {t(
            unavailableOmittedCount > 0
              ? 'sidepanel.localSkillImport.omittedUnavailableExplanation'
              : 'sidepanel.localSkillImport.omittedExplanation',
            { count: omittedCount },
          )}
        </div>
      )}
      <SkillImportWarningBox
        warnings={warnings}
        overflowLabel={(count) => t('sidepanel.localSkillImport.warningOverflow', { count })}
      />
    </div>
  );
}

function getImportBlockInstructions(
  block: LocalSkillImportBlock,
  t: ReturnType<typeof useI18n>['t'],
): string {
  switch (block.code) {
    case 'shell_host_update_required':
      return t('sidepanel.localSkillImport.readerActions.updateHost');
    case 'shell_reader_unavailable':
      return t('sidepanel.localSkillImport.readerActions.enableReader');
    case 'shell_discovery_failed':
      return t('sidepanel.localSkillImport.readerActions.checkConnection');
  }
}

function formatImportBlockMessage(
  block: LocalSkillImportBlock,
  t: ReturnType<typeof useI18n>['t'],
): string {
  return [
    t('sidepanel.localSkillImport.readerUnavailable'),
    getImportBlockInstructions(block, t),
    block.detail
      ? t('sidepanel.localSkillImport.readerTechnicalDetail', { detail: block.detail })
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function readLocalSkillImportBlock(value: unknown): LocalSkillImportBlock | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { code?: unknown; detail?: unknown };
  if (
    candidate.code !== 'shell_host_update_required' &&
    candidate.code !== 'shell_reader_unavailable' &&
    candidate.code !== 'shell_discovery_failed'
  )
    return null;
  return {
    code: candidate.code,
    ...(typeof candidate.detail === 'string' && candidate.detail
      ? { detail: candidate.detail }
      : {}),
  };
}

function isGenericOmissionWarning(warning: string): boolean {
  return /^\d+ local supporting file\(s\) were omitted\.$/.test(warning.trim());
}

function FolderPickerIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="w-3.5 h-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 7.5V17a2.5 2.5 0 0 0 2.5 2.5h13A2.5 2.5 0 0 0 21 17V9.5A2.5 2.5 0 0 0 18.5 7H12l-2-2.5H5.5A2.5 2.5 0 0 0 3 7.5Z" />
      <path d="M8 13h8" />
    </svg>
  );
}
