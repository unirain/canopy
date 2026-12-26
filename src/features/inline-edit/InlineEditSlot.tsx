import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  AlertTriangle,
  Copy,
  Eye,
  FileCode2,
  Info,
  Lock,
  Pencil,
  RefreshCw,
  Save,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { AppError, AppErrorCode, InlineEditSaveRequest, InlineEditSession } from '../../types/ipc';
import type { InlineEditSlotProps } from '../../types/slots';
import { InlineCodeMirror, detectLanguageLabel } from './InlineCodeMirror';
import { EditConflictModal } from './EditConflictModal';
import { UnsavedDraftGuard } from './UnsavedDraftGuard';

interface ParsedError {
  code?: AppErrorCode;
  message: string;
  details?: string;
}

interface PreviewDiffRow {
  kind: 'context' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

function parseAppError(err: unknown, fallback: string): ParsedError {
  if (typeof err === 'string') {
    return { message: err };
  }
  if (err && typeof err === 'object') {
    const maybe = err as Partial<AppError>;
    if (typeof maybe.message === 'string' && maybe.message.length > 0) {
      return {
        code: maybe.code,
        message: maybe.message,
        details: maybe.details,
      };
    }
    if (err instanceof Error && err.message) {
      return { message: err.message };
    }
  }
  return { message: fallback };
}

function splitLinesPreserve(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Computes a clean line-by-line unified diff preview for Unified Edit's `Preview Diff` toggle
 * (`FR-026`, `DEC-005`). Uses exact LCS for files up to 1,200 lines and a fast linear fallback
 * beyond that to guarantee snappy main-thread responsiveness (`NFR-004`).
 */
function computeUnifiedPreviewDiff(baseText: string, draftText: string): {
  rows: PreviewDiffRow[];
  insertions: number;
  deletions: number;
} {
  const oldLines = splitLinesPreserve(baseText);
  const newLines = splitLinesPreserve(draftText);

  // Fast trim of common prefix and suffix before DP
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const rows: PreviewDiffRow[] = [];
  for (let i = 0; i < prefix; i += 1) {
    rows.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: oldLines[i] });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);
  let insertions = 0;
  let deletions = 0;

  if (midOld.length * midNew.length <= 250_000) {
    const m = midOld.length;
    const n = midNew.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const width = n + 1;

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    let oldNum = prefix + 1;
    let newNum = prefix + 1;

    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        rows.push({ kind: 'context', oldLine: oldNum, newLine: newNum, text: midOld[i] });
        i += 1;
        j += 1;
        oldNum += 1;
        newNum += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        rows.push({ kind: 'del', oldLine: oldNum, text: midOld[i] });
        deletions += 1;
        i += 1;
        oldNum += 1;
      } else {
        rows.push({ kind: 'add', newLine: newNum, text: midNew[j] });
        insertions += 1;
        j += 1;
        newNum += 1;
      }
    }
    while (i < m) {
      rows.push({ kind: 'del', oldLine: oldNum, text: midOld[i] });
      deletions += 1;
      i += 1;
      oldNum += 1;
    }
    while (j < n) {
      rows.push({ kind: 'add', newLine: newNum, text: midNew[j] });
      insertions += 1;
      j += 1;
      newNum += 1;
    }
  } else {
    let oldNum = prefix + 1;
    let newNum = prefix + 1;
    for (const line of midOld) {
      rows.push({ kind: 'del', oldLine: oldNum, text: line });
      deletions += 1;
      oldNum += 1;
    }
    for (const line of midNew) {
      rows.push({ kind: 'add', newLine: newNum, text: line });
      insertions += 1;
      newNum += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    rows.push({
      kind: 'context',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: oldLines[oldIdx],
    });
  }

  return { rows, insertions, deletions };
}

function isValidInlineEditSession(value: unknown): value is InlineEditSession {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as InlineEditSession).content === 'string' &&
      typeof (value as InlineEditSession).contentSha256 === 'string'
  );
}

export function InlineEditSlot({
  file,
  layout,
  onSaved,
  onCancel,
  onDirtyChange,
}: InlineEditSlotProps) {
  const [session, setSession] = useState<InlineEditSession | null>(null);
  const [draft, setDraft] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [openError, setOpenError] = useState<ParsedError | null>(null);
  const [saveError, setSaveError] = useState<ParsedError | null>(null);
  const [conflictError, setConflictError] = useState<ParsedError | null>(null);
  const [conflictCopied, setConflictCopied] = useState<boolean>(false);
  const [symlinkAlert, setSymlinkAlert] = useState<string | null>(null);
  const [symlinkCopied, setSymlinkCopied] = useState<boolean>(false);
  const [previewDiff, setPreviewDiff] = useState<boolean>(false);
  const [showUnsavedGuard, setShowUnsavedGuard] = useState<boolean>(false);

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const savingRef = useRef(false);

  const isDirty = Boolean(session && draft !== session.content);
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  // Reset Preview Diff automatically if user toggles from Unified to Split mode.
  useEffect(() => {
    if (layout === 'split' && previewDiff) {
      setPreviewDiff(false);
    }
  }, [layout, previewDiff]);

  const loadSession = useCallback(async () => {
    setIsLoading(true);
    setOpenError(null);
    setSaveError(null);
    setConflictError(null);
    setConflictCopied(false);
    setSymlinkAlert(null);
    setSymlinkCopied(false);

    try {
      const result = await invoke<InlineEditSession>('open_inline_edit', {
        worktreePath: file.worktreePath,
        filePath: file.path,
      });

      if (!isValidInlineEditSession(result)) {
        setSession(null);
        setDraft(file.newContent ?? '');
        setIsLoading(false);
        return;
      }

      setSession(result);
      setDraft(result.content);
      setIsLoading(false);
    } catch (err) {
      setSession(null);
      setOpenError(parseAppError(err, 'Unable to open file for inline editing'));
      setIsLoading(false);
    }
  }, [file.newContent, file.path, file.worktreePath]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadSession();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadSession]);

  // Synchronize dirty state upward to `DiffWorkbench` and clear cleanly on unmount.
  useEffect(() => {
    onDirtyChangeRef.current(isDirty);
  }, [isDirty]);

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current(false);
    };
  }, []);

  // Warn before window close / quit when unsaved inline edits exist (`FR-026`, `BR-001`).
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const performSave = useCallback(
    async (forceOverwrite: boolean, closeAfterSave: boolean) => {
      if (!session || savingRef.current) return;

      savingRef.current = true;
      setIsSaving(true);
      setSaveError(null);
      setSymlinkAlert(null);

      const request: InlineEditSaveRequest = {
        worktreePath: session.worktreePath,
        filePath: session.filePath,
        content: draft,
        lineEnding: session.lineEnding,
        expectedDev: session.dev,
        expectedIno: session.ino,
        expectedMtimeNs: session.mtimeNs,
        expectedByteSize: session.byteSize,
        expectedContentSha256: session.contentSha256,
        forceOverwrite,
      };

      try {
        const refreshed = await invoke<InlineEditSession>('save_inline_edit', {
          request,
        });
        if (isValidInlineEditSession(refreshed)) {
          setSession(refreshed);
          setDraft(refreshed.content);
        }
        setConflictError(null);
        setConflictCopied(false);
        setShowUnsavedGuard(false);
        savingRef.current = false;
        setIsSaving(false);
        onDirtyChangeRef.current(false);
        if (closeAfterSave) {
          onSaved();
        }
      } catch (err) {
        const parsed = parseAppError(err, 'Failed to save inline edits');
        savingRef.current = false;
        setIsSaving(false);
        setShowUnsavedGuard(false);

        if (parsed.code === 'EXTERNAL_EDIT_CONFLICT') {
          setConflictError(parsed);
          setConflictCopied(false);
          return;
        }
        if (parsed.code === 'SYMLINK_READ_ONLY') {
          setSymlinkAlert(parsed.message);
          setSymlinkCopied(false);
          return;
        }
        setSaveError(parsed);
      }
    },
    [draft, onSaved, session]
  );

  const handleRequestSave = useCallback(() => {
    void performSave(false, true);
  }, [performSave]);

  const handleRequestCancel = useCallback(() => {
    if (isSaving) return;
    if (isDirtyRef.current) {
      setShowUnsavedGuard(true);
      return;
    }
    onCancel();
  }, [isSaving, onCancel]);

  const handleCopyDraftToClipboard = useCallback(async (source: 'conflict' | 'symlink') => {
    try {
      await invoke('copy_to_clipboard', { text: draft });
      if (source === 'conflict') {
        setConflictCopied(true);
      } else {
        setSymlinkCopied(true);
      }
    } catch (err) {
      setSaveError(parseAppError(err, 'Failed to copy draft to clipboard'));
    }
  }, [draft]);

  const handleReloadDiskAfterConflict = useCallback(async () => {
    setConflictError(null);
    setConflictCopied(false);
    await loadSession();
  }, [loadSession]);

  const referenceContent = useMemo(() => {
    if (session && session.baseContent !== undefined) {
      return session.baseContent;
    }
    if (file.oldContent !== undefined) {
      return file.oldContent;
    }
    return null;
  }, [file.oldContent, session]);

  const referenceLines = useMemo(
    () => (referenceContent !== null ? splitLinesPreserve(referenceContent) : []),
    [referenceContent]
  );

  const previewDiffData = useMemo(() => {
    if (!previewDiff) return null;
    const baseline = referenceContent ?? session?.content ?? '';
    return computeUnifiedPreviewDiff(baseline, draft);
  }, [draft, previewDiff, referenceContent, session?.content]);

  const draftLineCount = useMemo(() => splitLinesPreserve(draft).length, [draft]);
  const languageLabel = useMemo(() => detectLanguageLabel(file.path), [file.path]);
  const lineEndingBadge = (session?.lineEnding ?? 'lf').toUpperCase();

  return (
    <div
      data-testid="inline-edit-stub"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        background: 'var(--bg-surface)',
      }}
    >
      <div
        data-testid="inline-edit-slot"
        data-edit-layout={layout}
        data-dirty={isDirty ? 'true' : 'false'}
        onKeyDown={(e) => {
          if (e.defaultPrevented) return;
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (session && !savingRef.current) {
              handleRequestSave();
            }
          } else if (e.key === 'Escape' && !conflictError && !showUnsavedGuard) {
            e.preventDefault();
            handleRequestCancel();
          }
        }}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          minWidth: 0,
        }}
      >
        {/* Inline Edit Action Toolbar */}
        <div
          data-testid="inline-edit-toolbar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '7px 12px',
            background: 'var(--bg-sidebar)',
            borderBottom: '1px solid var(--border-subtle)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--text-primary)',
              }}
            >
              <Pencil size={12} style={{ color: 'var(--accent)' }} />
              {layout === 'split' ? 'Split Inline Edit' : 'Unified Inline Edit'}
            </span>

            <span className="badge mono" data-testid="inline-edit-language" style={{ fontSize: 10.5 }}>
              <FileCode2 size={10} />
              {languageLabel}
            </span>

            {session && (
              <span
                className="badge mono"
                data-testid="inline-edit-line-ending"
                title={
                  session.lineEnding === 'crlf'
                    ? 'Original Windows CRLF (\\r\\n) line endings will be preserved on save'
                    : 'Unix LF (\\n) line endings will be preserved on save'
                }
                style={{ fontSize: 10.5 }}
              >
                {lineEndingBadge}
              </span>
            )}

            {isDirty && (
              <span
                className="badge badge-warn"
                data-testid="inline-edit-dirty-badge"
                style={{ fontSize: 10.5, gap: 5 }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'var(--warn-fg)',
                    display: 'inline-block',
                  }}
                />
                Unsaved draft
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {layout === 'unified' && session && (
              <button
                type="button"
                className={`btn ${previewDiff ? 'btn-primary' : ''}`}
                data-testid="inline-edit-preview-diff-btn"
                aria-pressed={previewDiff}
                style={{ padding: '3px 9px', fontSize: 11.5 }}
                onClick={() => setPreviewDiff((v) => !v)}
              >
                <Eye size={12} />
                {previewDiff ? 'Back to Editor' : 'Preview Diff'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary"
              data-testid="inline-edit-save-btn"
              disabled={!session || isLoading || isSaving}
              title="Save inline edits (⌘S)"
              style={{ padding: '3px 10px', fontSize: 11.5 }}
              onClick={handleRequestSave}
            >
              <Save size={12} />
              {isSaving ? 'Saving…' : 'Save (⌘S)'}
            </button>

            <button
              type="button"
              className="btn"
              aria-label="Cancel"
              data-testid="inline-edit-cancel-btn"
              disabled={isSaving}
              title="Cancel editing (Esc)"
              style={{ padding: '3px 9px', fontSize: 11.5 }}
              onClick={handleRequestCancel}
            >
              <X size={12} />
              Cancel
            </button>
          </div>
        </div>

        {/* Partially-Staged Working-Tree Notice Banner (`FR-026`) */}
        {session?.hasStagedHunks && (
          <div
            role="status"
            data-testid="inline-edit-staged-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '7px 12px',
              background: 'var(--warn-bg)',
              color: 'var(--text-primary)',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 12,
            }}
          >
            <Info size={14} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            <span>
              <strong>Partially staged file:</strong> Inline edits modify the{' '}
              <strong>working tree only</strong> and will not overwrite already-staged hunks in the
              Git index.
            </span>
          </div>
        )}

        {/* Runtime Symlink Swap Race Alert (`BR-005`, `SEC-002`) */}
        {symlinkAlert && (
          <div
            role="alert"
            data-testid="inline-edit-symlink-alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 12px',
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <ShieldAlert size={15} style={{ flexShrink: 0 }} />
              <span>{symlinkAlert}</span>
            </div>
            <button
              type="button"
              className="btn"
              data-testid="symlink-alert-copy-draft"
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => void handleCopyDraftToClipboard('symlink')}
            >
              <Copy size={11} />
              {symlinkCopied ? 'Draft Copied' : 'Copy My Draft'}
            </button>
          </div>
        )}

        {/* Generic Non-Blocking Save Error Banner */}
        {saveError && (
          <div
            role="alert"
            data-testid="inline-edit-save-error"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 12px',
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={14} />
              <span>
                {saveError.code ? `[${saveError.code}] ` : ''}
                {saveError.message}
              </span>
            </div>
            <button
              type="button"
              aria-label="Dismiss save error"
              onClick={() => setSaveError(null)}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                display: 'inline-flex',
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Main Surface: Loading | Read-Only Error Card | Split/Unified Editor */}
        {isLoading ? (
          <div
            data-testid="inline-edit-loading"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              minHeight: 160,
              padding: 20,
              color: 'var(--text-muted)',
              fontSize: 12.5,
            }}
          >
            <RefreshCw size={14} />
            <span>Opening {file.path} with O_NOFOLLOW verification…</span>
          </div>
        ) : openError ? (
          <div
            role="alert"
            data-testid="inline-edit-readonly-error"
            data-error-code={openError.code ?? 'UNKNOWN'}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 10,
              padding: '18px 20px',
              background: 'var(--bg-surface)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {openError.code === 'SYMLINK_READ_ONLY' ? (
                <ShieldAlert size={18} style={{ color: 'var(--danger-fg)' }} />
              ) : (
                <Lock size={18} style={{ color: 'var(--warn-fg)' }} />
              )}
              <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
                {openError.code === 'SYMLINK_READ_ONLY'
                  ? 'Symlink File Is Read-Only'
                  : 'File Cannot Be Edited Inline'}
              </strong>
              {openError.code && (
                <span className="badge badge-danger mono" style={{ fontSize: 10 }}>
                  {openError.code}
                </span>
              )}
            </div>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 640 }}>
              {openError.message}
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                data-testid="inline-edit-error-close"
                onClick={onCancel}
              >
                Back to Diff
              </button>
              <button
                type="button"
                className="btn"
                data-testid="inline-edit-error-retry"
                onClick={() => void loadSession()}
              >
                <RefreshCw size={12} />
                Retry
              </button>
            </div>
          </div>
        ) : !session ? (
          <div
            data-testid="inline-edit-unavailable"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '14px 16px',
              color: 'var(--text-secondary)',
              fontSize: 12.5,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <AlertTriangle size={14} style={{ color: 'var(--warn-fg)' }} />
              Inline edit session unavailable for <code className="mono">{file.path}</code>.
            </span>
            <button type="button" className="btn" onClick={() => void loadSession()}>
              <RefreshCw size={12} />
              Reload
            </button>
          </div>
        ) : layout === 'split' ? (
          /* Split Mode: Left Read-Only Base Reference + Right Live CodeMirror 6 (`DEC-005`, `FR-026`) */
          <div
            data-testid="inline-edit-split-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
              width: '100%',
              minWidth: 0,
              background: 'var(--bg-surface)',
            }}
          >
            {/* Left Read-Only Reference Pane */}
            <div
              data-testid="inline-edit-reference-pane"
              style={{
                display: 'flex',
                flexDirection: 'column',
                minWidth: 0,
                borderRight: '1px solid var(--border-strong)',
                background: 'var(--bg-app)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '5px 10px',
                  background: 'var(--bg-surface-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                  <Lock size={11} style={{ color: 'var(--text-muted)' }} />
                  {referenceContent !== null
                    ? 'HEAD Reference (Read-only)'
                    : 'No HEAD Base (New Working-Tree File)'}
                </span>
                {referenceContent !== null && (
                  <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                    {referenceLines.length} lines
                  </span>
                )}
              </div>

              {referenceContent === null ? (
                <div
                  data-testid="inline-edit-reference-empty"
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 20,
                    color: 'var(--text-muted)',
                    fontSize: 12,
                    minHeight: 260,
                  }}
                >
                  This file does not exist in HEAD yet.
                </div>
              ) : (
                <div
                  className="mono"
                  style={{
                    flex: 1,
                    overflow: 'auto',
                    minHeight: 260,
                    maxHeight: 560,
                    fontSize: 12,
                    lineHeight: 1.55,
                  }}
                >
                  {referenceLines.map((line, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '44px minmax(0, 1fr)',
                      }}
                    >
                      <span
                        style={{
                          textAlign: 'right',
                          padding: `${idx === 0 ? '10px' : '0'} 8px ${idx === referenceLines.length - 1 ? '10px' : '0'} 6px`,
                          background: 'var(--bg-surface-elevated)',
                          borderRight: '1px solid var(--border-subtle)',
                          color: 'var(--text-muted)',
                          userSelect: 'none',
                          fontSize: 11,
                        }}
                      >
                        {idx + 1}
                      </span>
                      <span
                        style={{
                          padding: `${idx === 0 ? '10px' : '0'} 10px ${idx === referenceLines.length - 1 ? '10px' : '0'} 10px`,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {line || ' '}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right Live CodeMirror 6 Editor Pane */}
            <div
              data-testid="inline-edit-editor-pane"
              style={{
                display: 'flex',
                flexDirection: 'column',
                minWidth: 0,
                background: 'var(--bg-surface)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '5px 10px',
                  background: 'var(--bg-surface-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                  <Pencil size={11} style={{ color: 'var(--accent)' }} />
                  Working Tree (Editable)
                </span>
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                  {draftLineCount} lines · {lineEndingBadge}
                </span>
              </div>

              <InlineCodeMirror
                filePath={session.filePath}
                value={draft}
                readOnly={isSaving}
                onChange={setDraft}
                onSave={handleRequestSave}
                onCancel={handleRequestCancel}
              />
            </div>
          </div>
        ) : previewDiff && previewDiffData ? (
          /* Unified Mode: Preview Diff Toggle comparing HEAD/base vs current draft (`FR-026`) */
          <div
            data-testid="inline-edit-preview-diff"
            style={{
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
              background: 'var(--bg-surface)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 12px',
                background: 'var(--bg-surface-elevated)',
                borderBottom: '1px solid var(--border-subtle)',
                fontSize: 11.5,
                color: 'var(--text-secondary)',
              }}
            >
              <span style={{ fontWeight: 600 }}>
                Draft Preview Diff ({referenceContent !== null ? 'HEAD → Draft' : 'Saved → Draft'})
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="badge badge-add mono" style={{ fontSize: 10.5 }}>
                  +{previewDiffData.insertions}
                </span>
                <span className="badge badge-del mono" style={{ fontSize: 10.5 }}>
                  -{previewDiffData.deletions}
                </span>
              </div>
            </div>

            <div
              className="mono"
              style={{
                overflow: 'auto',
                minHeight: 260,
                maxHeight: 560,
                fontSize: 12,
                lineHeight: 1.55,
                padding: '6px 0',
              }}
            >
              {previewDiffData.rows.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>
                  Empty file
                </div>
              ) : (
                previewDiffData.rows.map((row, idx) => {
                  const bg =
                    row.kind === 'add'
                      ? 'var(--add-bg)'
                      : row.kind === 'del'
                        ? 'var(--del-bg)'
                        : 'transparent';
                  const markerColor =
                    row.kind === 'add'
                      ? 'var(--add-fg)'
                      : row.kind === 'del'
                        ? 'var(--del-fg)'
                        : 'var(--text-muted)';
                  const marker = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
                  return (
                    <div
                      key={idx}
                      data-preview-row-kind={row.kind}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '42px 42px 20px minmax(0, 1fr)',
                        background: bg,
                        paddingRight: 12,
                      }}
                    >
                      <span
                        style={{
                          textAlign: 'right',
                          paddingRight: 8,
                          color: 'var(--text-muted)',
                          userSelect: 'none',
                          fontSize: 11,
                        }}
                      >
                        {row.oldLine ?? ''}
                      </span>
                      <span
                        style={{
                          textAlign: 'right',
                          paddingRight: 8,
                          color: 'var(--text-muted)',
                          userSelect: 'none',
                          fontSize: 11,
                        }}
                      >
                        {row.newLine ?? ''}
                      </span>
                      <span
                        style={{
                          textAlign: 'center',
                          fontWeight: 600,
                          color: markerColor,
                          userSelect: 'none',
                        }}
                      >
                        {marker}
                      </span>
                      <span
                        style={{
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {row.text || ' '}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          /* Unified Mode: Single-Pane Full-Width CodeMirror 6 Editor (`DEC-005`, `FR-026`) */
          <div
            data-testid="inline-edit-editor-pane"
            style={{
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
              minWidth: 0,
              background: 'var(--bg-surface)',
            }}
          >
            <InlineCodeMirror
              filePath={session.filePath}
              value={draft}
              readOnly={isSaving}
              onChange={setDraft}
              onSave={handleRequestSave}
              onCancel={handleRequestCancel}
            />
          </div>
        )}
      </div>

      {/* Unsaved Draft Guard Modal (`FR-026`, `BR-001`) */}
      <UnsavedDraftGuard
        open={showUnsavedGuard}
        filePath={file.path}
        saving={isSaving}
        onSave={() => void performSave(false, true)}
        onDiscard={() => {
          setShowUnsavedGuard(false);
          onDirtyChangeRef.current(false);
          onCancel();
        }}
        onCancel={() => setShowUnsavedGuard(false)}
      />

      {/* External Disk Edit Conflict Modal (`FR-027`, `BR-001`) */}
      <EditConflictModal
        open={conflictError !== null}
        filePath={file.path}
        conflictMessage={conflictError?.message ?? ''}
        conflictDetails={conflictError?.details}
        draftLineCount={draftLineCount}
        busy={isSaving}
        copiedToast={conflictCopied}
        onReloadDisk={() => void handleReloadDiskAfterConflict()}
        onCopyDraft={() => void handleCopyDraftToClipboard('conflict')}
        onForceOverwrite={() => void performSave(true, true)}
        onClose={() => setConflictError(null)}
      />
    </div>
  );
}
