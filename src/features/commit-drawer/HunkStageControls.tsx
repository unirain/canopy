import { useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, Check, ChevronDown, ChevronUp, Minus, Plus, X } from 'lucide-react';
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
}: HunkStageControlsProps) {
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
    file.status === 'conflicted'
      ? 'Resolve merge conflicts before staging hunks'
      : file.kind === 'submodule'
        ? 'Submodules are read-only (BR-006)'
        : null;

  const hunkLabel = useMemo(() => {
    const start = hunk.staged ? hunk.newStart : hunk.oldStart || hunk.newStart;
    const count = hunk.staged ? hunk.newLines : hunk.newLines || hunk.oldLines;
    const end = count > 0 ? start + count - 1 : start;
    return `Hunk #${hunk.index + 1} · L${start}${end > start ? `–${end}` : ''}`;
  }, [hunk]);

  const handleToggleWholeHunk = async () => {
    if (busy || disabledReason) return;
    setBusy(true);
    setLocalError(null);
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
      setLastError(appErr, file.worktreePath);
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
      setLastError(appErr, file.worktreePath);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid={`hunk-stage-controls-${hunk.index}`}
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        gap: 4,
        maxWidth: '100%',
      }}
    >
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '2px 6px',
          borderRadius: 6,
          background: hunk.staged ? 'var(--add-bg)' : 'var(--bg-surface-elevated)',
          border: hunk.staged
            ? '1px solid var(--add-fg)'
            : '1px solid var(--border-subtle)',
          fontSize: 11,
        }}
      >
        <span
          className="mono"
          style={{
            color: hunk.staged ? 'var(--add-fg)' : 'var(--text-secondary)',
            fontWeight: 600,
          }}
          title={hunk.header}
        >
          {hunkLabel}
        </span>

        <span
          className={`badge ${hunk.staged ? 'badge-add' : ''}`}
          style={{ fontSize: 10, padding: '0px 5px' }}
        >
          {hunk.staged ? 'Staged' : 'Unstaged'}
        </span>

        <button
          type="button"
          className="btn"
          data-testid={
            hunk.staged
              ? `unstage-hunk-btn-${hunk.index}`
              : `stage-hunk-btn-${hunk.index}`
          }
          disabled={busy || Boolean(disabledReason)}
          title={
            disabledReason ??
            (hunk.staged
              ? `Unstage hunk #${hunk.index + 1}`
              : `Stage hunk #${hunk.index + 1}`)
          }
          onClick={() => void handleToggleWholeHunk()}
          style={{ padding: '1px 7px', fontSize: 11 }}
        >
          {hunk.staged ? <Minus size={11} /> : <Plus size={11} />}
          {hunk.staged ? 'Unstage Hunk' : 'Stage Hunk'}
        </button>

        {changedLines.length > 1 && !disabledReason && (
          <button
            type="button"
            className="btn"
            data-testid={`toggle-line-stage-btn-${hunk.index}`}
            aria-expanded={linePickerOpen}
            disabled={busy}
            onClick={() => setLinePickerOpen((open) => !open)}
            style={{ padding: '1px 6px', fontSize: 11 }}
            title="Select individual lines within this hunk"
          >
            Lines
            {linePickerOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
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
            minWidth: 320,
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
              Select lines to {hunk.staged ? 'unstage' : 'stage'} ({selectedLineIndices.length}/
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
                All
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
                onClick={() => setSelectedLineIndices([])}
              >
                Clear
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
              Cancel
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
              {hunk.staged ? 'Unstage' : 'Stage'} {selectedLineIndices.length} Line
              {selectedLineIndices.length === 1 ? '' : 's'}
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
            {localError.message}
            {localError.lockPath ? ` (${localError.lockPath})` : ''}
          </span>
          <button
            type="button"
            aria-label="Dismiss hunk staging error"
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
