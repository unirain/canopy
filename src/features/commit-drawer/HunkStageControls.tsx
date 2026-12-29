import { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, Check, ChevronDown, ChevronUp, Minus, Plus, X } from 'lucide-react';
import { formatAppErrorSummary } from '../../i18n/zhCN';
import { requestGitOp } from '../git-ops/gitActions';
import { useReviewStore } from '../review/reviewStore';
import type { AppError } from '../../types/ipc';
import type { HunkStageControlsProps } from '../../types/slots';
import {
  buildHunkPatch,
  buildLineSelectionPatch,
  normalizeAppError,
  useCommitStore,
} from './commitStore';

export function HunkStageControls({
  file,
  hunk,
  onMutated,
  blocked = false,
}: HunkStageControlsProps & { blocked?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [linePickerOpen, setLinePickerOpen] = useState(false);
  const [selectedLineIndices, setSelectedLineIndices] = useState<number[]>([]);
  const [localError, setLocalError] = useState<AppError | null>(null);

  const setLastError = useCommitStore((s) => s.setLastError);

  const changedLines = useMemo(
    () =>
      hunk.lines
        .map((line, index) => ({ line, index }))
        .filter((item) => item.line.kind === 'add' || item.line.kind === 'del'),
    [hunk.lines]
  );

  const disabledReason =
    blocked || file.status === 'conflicted'
      ? '请先解决文件冲突'
      : file.kind === 'submodule'
        ? 'Submodule 为只读'
        : null;

  const hunkLabel = useMemo(() => {
    const start = hunk.newLines ? hunk.newStart : hunk.oldStart;
    const count = hunk.newLines || hunk.oldLines;
    const end = count > 0 ? start + count - 1 : start;
    return `Hunk #${hunk.index + 1} · L${start}${end > start ? `–${end}` : ''}`;
  }, [hunk]);

  const handleToggleWholeHunk = async () => {
    if (busy || disabledReason) return;
    setBusy(true);
    setLocalError(null);
    useCommitStore.getState().clearError(file.worktreePath);
    try {
      const patch = buildHunkPatch(file, hunk);
      const command = hunk.staged ? 'unstage_hunk' : 'stage_hunk';
      await invoke(command, {
        worktreePath: file.worktreePath,
        patch,
      });
      setLinePickerOpen(false);
      setSelectedLineIndices([]);
      onMutated?.();
    } catch (err) {
      const appErr = normalizeAppError(err);
      setLocalError(appErr);
      setLastError(appErr, file.worktreePath, handleToggleWholeHunk);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLine = (lineIdx: number) => {
    setSelectedLineIndices((prev) =>
      prev.includes(lineIdx)
        ? prev.filter((id) => id !== lineIdx)
        : [...prev, lineIdx].sort((a, b) => a - b)
    );
  };

  const handleApplySelectedLines = async () => {
    if (busy || disabledReason || selectedLineIndices.length === 0) return;
    setBusy(true);
    setLocalError(null);
    useCommitStore.getState().clearError(file.worktreePath);
    try {
      const patch = buildLineSelectionPatch(
        file,
        hunk,
        selectedLineIndices,
        hunk.staged
      );
      const command = hunk.staged ? 'unstage_hunk' : 'stage_hunk';
      await invoke(command, {
        worktreePath: file.worktreePath,
        patch,
      });
      setLinePickerOpen(false);
      setSelectedLineIndices([]);
      onMutated?.();
    } catch (err) {
      const appErr = normalizeAppError(err);
      setLocalError(appErr);
      setLastError(appErr, file.worktreePath, handleApplySelectedLines);
    } finally {
      setBusy(false);
    }
  };

  const annotate = () => {
    const side = hunk.newLines ? 'new' : 'old';
    const lines = hunk.lines.filter((line) => side === 'new' ? line.kind !== 'del' : line.kind !== 'add');
    const startLine = side === 'new' ? hunk.newStart : hunk.oldStart;
    useReviewStore.getState().openComposerForFile(file, 'uncommitted', {
      side, startLine, endLine: startLine + Math.max(0, lines.length - 1),
      snippetText: lines.map((line) => line.content).join('\n'),
    });
  };

  return (
    <div className="wb-hunk" data-testid={`hunk-stage-controls-${hunk.index}`}>
      <div className="wb-row">
        <span className="mono" title={hunk.header}>{hunkLabel}</span>
        <button type="button" className="wb-button"
          data-testid={`${hunk.staged ? 'unstage' : 'stage'}-hunk-btn-${hunk.index}`}
          disabled={busy || !!disabledReason} title={disabledReason ?? hunk.header}
          onClick={() => void handleToggleWholeHunk()}>
          {hunk.staged ? <Minus size={11} /> : <Plus size={11} />}
          {hunk.staged ? 'Unstage Hunk' : 'Stage Hunk'}
        </button>
        {changedLines.length > 1 && !disabledReason && (
          <button type="button" className="wb-button" data-testid={`toggle-line-stage-btn-${hunk.index}`}
            aria-expanded={linePickerOpen} disabled={busy} onClick={() => setLinePickerOpen(!linePickerOpen)}
            title="选择要暂存的行">
            选行 {linePickerOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
        )}
        <button className="wb-button" data-testid={`annotate-hunk-${hunk.index}`} onClick={annotate}>+ 批注</button>
        {!hunk.staged && file.status !== 'untracked' && !disabledReason && (
          <button className="wb-button wb-discard" data-testid={`discard-hunk-${hunk.index}`} disabled={busy}
            onClick={() => requestGitOp({
              type: 'discard_tracked_hunk', worktreePath: file.worktreePath, repoName: file.repoName,
              filePath: file.path, hunkHeader: hunk.header, patch: buildHunkPatch(file, hunk),
              hasStagedHunks: file.staged,
            })}>放弃此 Hunk…</button>
        )}
      </div>

      {linePickerOpen && (
        <div
          data-testid={`hunk-line-picker-${hunk.index}`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: 8,
            borderRadius: 7,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-strong)',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.12)',
            minWidth: 0,
            maxWidth: 560,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 11,
              color: 'var(--text-secondary)',
            }}
          >
            <span>
              选择要 {hunk.staged ? 'Unstage' : 'Stage'} 的行 ({selectedLineIndices.length}/
              {changedLines.length})
            </span>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
                onClick={() =>
                  setSelectedLineIndices(changedLines.map((item) => item.index))
                }
              >
                全选
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
                onClick={() => setSelectedLineIndices([])}
              >
                清空
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              maxHeight: 160,
              overflowY: 'auto',
              borderRadius: 4,
              border: '1px solid var(--border-subtle)',
              padding: 4,
            }}
          >
            {changedLines.map(({ line, index }) => {
              const checked = selectedLineIndices.includes(index);
              const lineNum = line.kind === 'add' ? line.newLine : line.oldLine;
              return (
                <label
                  key={index}
                  data-testid={`hunk-line-option-${hunk.index}-${index}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '2px 5px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background:
                      line.kind === 'add' ? 'var(--add-bg)' : 'var(--del-bg)',
                    color:
                      line.kind === 'add' ? 'var(--add-fg)' : 'var(--del-fg)',
                    fontSize: 11.5,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleToggleLine(index)}
                  />
                  <span
                    className="mono"
                    style={{
                      minWidth: 34,
                      opacity: 0.8,
                      textAlign: 'right',
                      fontSize: 10.5,
                    }}
                  >
                    {lineNum ?? ''}
                  </span>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {line.kind === 'add' ? '+' : '-'}
                  </span>
                  <span
                    className="mono"
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 1,
                    }}
                  >
                    {line.content}
                  </span>
                </label>
              );
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setLinePickerOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid={`apply-line-stage-btn-${hunk.index}`}
              disabled={busy || selectedLineIndices.length === 0}
              onClick={() => void handleApplySelectedLines()}
              style={{ padding: '3px 9px', fontSize: 11 }}
            >
              <Check size={11} />
              {hunk.staged ? 'Unstage' : 'Stage'} {selectedLineIndices.length} 行
            </button>
          </div>
        </div>
      )}

      {localError && (
        <div
          role="alert"
          data-testid={`hunk-stage-error-${hunk.index}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '3px 8px',
            borderRadius: 6,
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            fontSize: 11,
          }}
        >
          <AlertCircle size={12} style={{ flexShrink: 0 }} />
          <span>
            {formatAppErrorSummary(localError)}
            {localError.lockPath ? ` (${localError.lockPath})` : ''}
          </span>
          <button
            type="button"
            aria-label="关闭暂存错误提示"
            onClick={() => setLocalError(null)}
            style={{
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              color: 'inherit',
              padding: 0,
              display: 'inline-flex',
            }}
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );
}
