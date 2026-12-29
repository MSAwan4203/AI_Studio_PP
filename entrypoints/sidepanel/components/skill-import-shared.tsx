import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export type ImportState = 'idle' | 'previewing' | 'ready' | 'importing' | 'success' | 'error';

export interface SkillImportPanelProps {
  onImported: () => Promise<void> | void;
  onCancel: () => void;
}

export interface SkillImportPreviewItemBase {
  path: string;
  importName: string;
  description: string;
  version?: string;
  bytes: number;
  bodyBytes: number;
  includedFiles: readonly unknown[];
  omittedFiles: readonly unknown[];
  nameChanged: boolean;
}

export interface SkillImportPreviewBase<
  TItem extends SkillImportPreviewItemBase = SkillImportPreviewItemBase,
> {
  skills: TItem[];
}

export interface SkillImportResultBase {
  imported: readonly unknown[];
  renamed: number;
}

export interface UseSkillImportFlowOptions<
  TPreview extends SkillImportPreviewBase<TItem>,
  TResult extends SkillImportResultBase,
  TItem extends SkillImportPreviewItemBase = TPreview['skills'][number],
> {
  onImported: () => Promise<void> | void;
  isSelectable?: (skill: TItem) => boolean;
  busy?: boolean;
  fetchPreview: (trimmedInput: string) => Promise<TPreview>;
  performImport: (params: {
    trimmedInput: string;
    preview: TPreview;
    selectedPaths: Set<string>;
  }) => Promise<TResult>;
  formatSuccessMessage: (result: TResult) => string;
}

export function useSkillImportFlow<
  TPreview extends SkillImportPreviewBase<TItem>,
  TResult extends SkillImportResultBase,
  TItem extends SkillImportPreviewItemBase = TPreview['skills'][number],
>({
  onImported,
  isSelectable,
  busy = false,
  fetchPreview,
  performImport,
  formatSuccessMessage,
}: UseSkillImportFlowOptions<TPreview, TResult, TItem>) {
  const [input, setInput] = useState('');
  const [state, setState] = useState<ImportState>('idle');
  const [preview, setPreview] = useState<TPreview | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<TResult | null>(null);
  const latestInputRef = useRef('');
  const previewRequestIdRef = useRef(0);

  const selectablePaths = useMemo(
    () =>
      new Set(
        preview?.skills
          .filter((skill) => (isSelectable ? isSelectable(skill) : true))
          .map((skill) => skill.path) ?? [],
      ),
    [preview, isSelectable],
  );

  const selectedCount = selectedPaths.size;
  const allSelected =
    selectablePaths.size > 0 && [...selectablePaths].every((path) => selectedPaths.has(path));
  const canPreview =
    input.trim().length > 0 && state !== 'previewing' && state !== 'importing' && !busy;
  const canImport =
    Boolean(preview) &&
    selectedCount > 0 &&
    [...selectedPaths].every((path) => selectablePaths.has(path)) &&
    state !== 'importing' &&
    state !== 'previewing' &&
    !busy;

  const selectedBytes = useMemo(() => {
    if (!preview) return 0;
    return preview.skills
      .filter((skill) => selectedPaths.has(skill.path))
      .reduce((sum, skill) => sum + skill.bytes, 0);
  }, [preview, selectedPaths]);

  const handleInputChange = (nextInput: string) => {
    setInput(nextInput);
    latestInputRef.current = nextInput;
    previewRequestIdRef.current += 1;
    setPreview(null);
    setSelectedPaths(new Set());
    setResult(null);
    setMessage('');
    if (state !== 'importing') setState('idle');
  };

  const clearFeedback = () => {
    setMessage('');
    setResult(null);
  };

  const failWithError = (error: unknown) => {
    setPreview(null);
    setSelectedPaths(new Set());
    setState('error');
    setMessage(error instanceof Error ? error.message : String(error));
  };

  const runPreview = async (overrideInput?: string) => {
    const requestedInput = (overrideInput ?? input).trim();
    if (!requestedInput) return;
    if (overrideInput !== undefined) {
      setInput(requestedInput);
      latestInputRef.current = requestedInput;
    }
    const requestId = previewRequestIdRef.current + 1;
    previewRequestIdRef.current = requestId;
    setState('previewing');
    setMessage('');
    setResult(null);
    try {
      const nextPreview = await fetchPreview(requestedInput);
      if (
        requestId !== previewRequestIdRef.current ||
        latestInputRef.current.trim() !== requestedInput
      )
        return;
      setPreview(nextPreview);
      setSelectedPaths(
        new Set(
          nextPreview.skills
            .filter((skill) => (isSelectable ? isSelectable(skill) : true))
            .map((skill) => skill.path),
        ),
      );
      setState('ready');
    } catch (error) {
      if (
        requestId !== previewRequestIdRef.current ||
        latestInputRef.current.trim() !== requestedInput
      )
        return;
      failWithError(error);
    }
  };

  const runImport = async () => {
    if (!preview || selectedPaths.size === 0) return;
    setState('importing');
    setMessage('');
    try {
      const importResult = await performImport({
        trimmedInput: input.trim(),
        preview,
        selectedPaths,
      });
      setResult(importResult);
      setState('success');
      setMessage(formatSuccessMessage(importResult));
      await onImported();
    } catch (error) {
      setState('error');
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const togglePath = (path: string) => {
    if (!selectablePaths.has(path)) return;
    setSelectedPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleAll = () => {
    if (!preview) return;
    setSelectedPaths(allSelected ? new Set() : new Set(selectablePaths));
  };

  return {
    input,
    state,
    preview,
    selectedPaths,
    selectedCount,
    selectablePaths,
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
  };
}

export function SkillImportPanelShell({
  title,
  description,
  closeLabel,
  onCancel,
  inputRow,
  hintTags,
  hasPreview,
  sourceSummary,
  selectionBar,
  previewRows,
  cancelLabel,
  importLabel,
  canImport,
  importing,
  onImport,
  status,
}: {
  title: string;
  description: string;
  closeLabel: string;
  onCancel: () => void;
  inputRow: ReactNode;
  hintTags: readonly string[];
  hasPreview: boolean;
  sourceSummary?: ReactNode;
  selectionBar?: ReactNode;
  previewRows?: ReactNode;
  cancelLabel: string;
  importLabel: string;
  canImport: boolean;
  importing: boolean;
  onImport: () => void;
  status?: ReactNode;
}) {
  return (
    <section className="ds-form rounded-xl p-4 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-medium" style={{ color: 'var(--ds-text)' }}>
            {title}
          </h3>
          <p
            className="text-[11px] mt-1 leading-relaxed"
            style={{ color: 'var(--ds-text-tertiary)' }}
          >
            {description}
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="ds-btn-cancel shrink-0 px-2.5 py-1.5 text-[11px] font-medium rounded-lg"
        >
          {closeLabel}
        </button>
      </div>

      <div className="space-y-2">
        {inputRow}

        <div
          className="flex flex-wrap gap-1.5 text-[10px]"
          style={{ color: 'var(--ds-text-tertiary)' }}
        >
          {hintTags.map((tag) => (
            <span key={tag} className="ds-tag px-2 py-0.5 rounded-full">
              {tag}
            </span>
          ))}
        </div>
      </div>

      {hasPreview && (
        <div className="space-y-3">
          {sourceSummary}

          {selectionBar}

          <div className="space-y-2">{previewRows}</div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="ds-btn-cancel px-3.5 py-1.5 text-xs font-medium rounded-lg"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onImport}
              disabled={!canImport}
              className="ds-btn-primary px-4 py-1.5 text-xs font-medium rounded-lg disabled:opacity-40 flex items-center gap-1.5"
            >
              {importing && <SkillImportSpinner />}
              {importLabel}
            </button>
          </div>
        </div>
      )}

      {status}
    </section>
  );
}

export function SkillImportSelectionBar({
  allSelected,
  selectAllLabel,
  clearSelectionLabel,
  summaryText,
  onToggleAll,
}: {
  allSelected: boolean;
  selectAllLabel: string;
  clearSelectionLabel: string;
  summaryText: string;
  onToggleAll: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <button
        type="button"
        onClick={onToggleAll}
        className="ds-btn-secondary px-2.5 py-1.5 text-[11px] font-medium rounded-lg"
      >
        {allSelected ? clearSelectionLabel : selectAllLabel}
      </button>
      <span className="text-[11px]" style={{ color: 'var(--ds-text-tertiary)' }}>
        {summaryText}
      </span>
    </div>
  );
}

export function SkillImportWarningBox({
  warnings,
  overflowLabel,
}: {
  warnings: readonly string[];
  overflowLabel: (overflowCount: number) => string;
}) {
  if (warnings.length === 0) return null;
  return (
    <div
      className="rounded-lg px-3 py-2 text-[11px] leading-relaxed"
      style={{ color: 'var(--ds-warning)', background: 'var(--ds-warning-bg)' }}
    >
      {warnings.slice(0, 4).map((warning) => (
        <div key={warning}>• {warning}</div>
      ))}
      {warnings.length > 4 && <div>• {overflowLabel(warnings.length - 4)}</div>}
    </div>
  );
}

export function SkillImportPreviewRow({
  skill,
  checked,
  disabled = false,
  renamedBadgeLabel,
  resourceCountLabel,
  omittedFilesLabel,
  omittedFilesTitle,
  extraTags,
  warningBlock,
  onToggle,
}: {
  skill: SkillImportPreviewItemBase;
  checked: boolean;
  disabled?: boolean;
  renamedBadgeLabel: string;
  resourceCountLabel: string;
  omittedFilesLabel?: string;
  omittedFilesTitle?: string;
  extraTags?: ReactNode;
  warningBlock?: ReactNode;
  onToggle: () => void;
}) {
  return (
    <label
      className={`ds-card rounded-xl p-3 block ${disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
    >
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={onToggle}
          className="mt-1 w-4 h-4"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <code className="ds-trigger text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded truncate">
              /{skill.importName}
            </code>
            {skill.nameChanged && (
              <span className="ds-badge-warning inline-flex text-[10px] px-1.5 py-0.5 rounded-full font-medium">
                {renamedBadgeLabel}
              </span>
            )}
            {skill.version && (
              <span className="ds-badge-info inline-flex text-[10px] px-1.5 py-0.5 rounded-full font-medium">
                v{skill.version}
              </span>
            )}
          </div>
          <p
            className="text-xs mt-1.5 leading-relaxed line-clamp-2"
            style={{ color: 'var(--ds-text-secondary)' }}
          >
            {skill.description}
          </p>
          <div
            className="flex flex-wrap gap-1.5 mt-2 text-[10px]"
            style={{ color: 'var(--ds-text-tertiary)' }}
          >
            <span className="ds-tag px-1.5 py-0.5 rounded-full">{skill.path}</span>
            <span className="ds-tag px-1.5 py-0.5 rounded-full">
              {formatBytes(skill.bodyBytes)}
            </span>
            <span className="ds-tag px-1.5 py-0.5 rounded-full">{resourceCountLabel}</span>
            {extraTags}
            {skill.omittedFiles.length > 0 && omittedFilesLabel && (
              <span className="ds-tag px-1.5 py-0.5 rounded-full" title={omittedFilesTitle}>
                {omittedFilesLabel}
              </span>
            )}
          </div>
          {warningBlock}
        </div>
      </div>
    </label>
  );
}

export function SkillImportStatusMessage({
  state,
  message,
  renamedNotice,
}: {
  state: ImportState;
  message: string;
  renamedNotice?: string | null;
}) {
  const success = state === 'success';
  return (
    <div
      className="rounded-lg px-3 py-2 text-[11px] leading-relaxed"
      style={{
        color: success ? 'var(--ds-success)' : 'var(--ds-danger)',
        background: success ? 'var(--ds-success-bg)' : 'var(--ds-danger-bg)',
      }}
    >
      <div>{message}</div>
      {renamedNotice && <div>{renamedNotice}</div>}
    </div>
  );
}

export function SkillImportMeta({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg px-2 py-1.5" style={{ background: 'var(--ds-bg)' }}>
      <div className="text-[10px]" style={{ color: 'var(--ds-text-tertiary)' }}>
        {label}
      </div>
      <div className="text-[11px] font-medium truncate" style={{ color: 'var(--ds-text)' }}>
        {value}
      </div>
    </div>
  );
}

export function SkillImportSpinner() {
  return (
    <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
