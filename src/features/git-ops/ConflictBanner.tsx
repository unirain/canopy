import {
  AlertOctagon,
  CheckCircle2,
  ExternalLink,
  GitCommitHorizontal,
  ShieldOff,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { ExternalEditor, WorktreeSummary } from '../../types/ipc';

export interface ConflictBannerProps {
  worktree: WorktreeSummary;
  defaultEditorId?: string;
  editors: ExternalEditor[];
  busy?: boolean;
  onOpenExternal: (targetPath: string, editorId?: string) => void;
  onOpenTerminal: (dirPath: string) => void;
  onRequestAbort: (kind: 'merge' | 'revert') => void;
  onCompleteConflict: () => void;
}

export function ConflictBanner({
  worktree,
  defaultEditorId,
  editors,
  busy = false,
  onOpenExternal,
  onOpenTerminal,
  onRequestAbort,
  onCompleteConflict,
}: ConflictBannerProps) {
  const { conflictState } = worktree;
  const isActive =
    conflictState.kind !== 'none' ||
    conflictState.conflictedFiles.length > 0 ||
    conflictState.readyToComplete;

  if (!isActive) return null;

  const isStash = conflictState.kind === 'stash';
  const isMerge = conflictState.kind === 'merge';
  const isRevert = conflictState.kind === 'revert';
  const isReady = conflictState.readyToComplete && (isMerge || isRevert);
  const abortAllowed = conflictState.canAbort && (isMerge || isRevert) && !isStash;

  const preferredEditor =
    editors.find((e) => e.id === defaultEditorId && e.available) ??
    editors.find((e) => e.kind === 'editor' && e.available);

  const title = isReady
    ? isMerge
      ? 'Ready to Complete Merge'
      : 'Ready to Complete Revert'
    : isStash
      ? 'Stash Apply/Pop Conflict'
      : isMerge
        ? 'Merge Conflict Detected'
        : isRevert
          ? 'Revert Conflict Detected'
          : 'Unresolved Conflicts';

  const joinFilePath = (rel: string) =>
    `${worktree.path.replace(/\/+$/, '')}/${rel.replace(/^\/+/, '')}`;

  const firstConflictedPath = conflictState.conflictedFiles[0]
    ? joinFilePath(conflictState.conflictedFiles[0])
    : worktree.path;

  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="conflict-banner"
      data-conflict-kind={conflictState.kind}
      data-ready-to-complete={isReady ? 'true' : 'false'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 12px',
        borderRadius: 9,
        background: 'var(--bg-surface)',
        border: isReady
          ? '1.5px solid var(--add-fg)'
          : '1.5px solid var(--danger-fg)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {isReady ? (
            <CheckCircle2 size={16} style={{ color: 'var(--add-fg)', flexShrink: 0 }} />
          ) : (
            <AlertOctagon size={16} style={{ color: 'var(--danger-fg)', flexShrink: 0 }} />
          )}
          <strong
            data-testid="conflict-banner-title"
            style={{
              fontSize: 13,
              color: isReady ? 'var(--add-fg)' : 'var(--danger-fg)',
            }}
          >
            {title}
          </strong>
          <span className="badge mono" style={{ fontSize: 11 }}>
            {worktree.repoName} · {worktree.name}
          </span>
          {conflictState.conflictedFiles.length > 0 && (
            <span className="badge badge-danger mono" data-testid="conflict-file-count">
              {conflictState.conflictedFiles.length} conflicted file
              {conflictState.conflictedFiles.length === 1 ? '' : 's'}
            </span>
          )}
          {isStash && (
            <span
              className="badge badge-warn"
              data-testid="stash-abort-disabled-badge"
              style={{ fontSize: 11 }}
            >
              <ShieldOff size={11} />
              Abort disabled · Popped stash preserved
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {isReady && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="conflict-complete-btn"
              disabled={busy}
              onClick={onCompleteConflict}
              style={{ padding: '4px 10px', fontSize: 12 }}
            >
              <GitCommitHorizontal size={13} />
              {isMerge ? 'Complete Merge Commit' : 'Complete Revert Commit'}
            </button>
          )}

          <button
            type="button"
            className="btn"
            data-testid="conflict-open-ide-btn"
            disabled={busy}
            onClick={() => onOpenExternal(firstConflictedPath, preferredEditor?.id)}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <ExternalLink size={12} />
            Open in {preferredEditor?.name ?? 'External IDE'}
          </button>

          <button
            type="button"
            className="btn"
            data-testid="conflict-open-terminal-btn"
            disabled={busy}
            onClick={() => onOpenTerminal(worktree.path)}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <Terminal size={12} />
            Terminal
          </button>

          <button
            type="button"
            className={`btn ${abortAllowed ? 'btn-danger' : ''}`}
            data-testid="conflict-abort-btn"
            disabled={!abortAllowed || busy}
            title={
              abortAllowed
                ? `Abort active ${isMerge ? 'merge' : 'revert'}`
                : 'Destructive Abort is disabled for Stash conflicts (spec.md condition #3) to protect uncommitted work'
            }
            onClick={() => {
              if (abortAllowed) {
                onRequestAbort(isMerge ? 'merge' : 'revert');
              }
            }}
            style={{ padding: '4px 9px', fontSize: 11.5 }}
          >
            <XCircle size={12} />
            {isMerge ? 'Abort Merge' : isRevert ? 'Abort Revert' : 'Abort Disabled'}
          </button>
        </div>
      </div>

      {isStash && (
        <div
          data-testid="stash-conflict-guidance"
          style={{
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            padding: '5px 9px',
            borderRadius: 6,
            background: 'var(--warn-bg)',
            border: '1px solid var(--warn-fg)',
          }}
        >
          Destructive Abort is disabled for Stash apply/pop conflicts to avoid discarding local
          worktree edits. Resolve conflicted files in your IDE and stage them — the worktree
          will return cleanly to normal dirty state while keeping your popped stash entry
          preserved.
        </div>
      )}

      {isReady && conflictState.preparedMessage && (
        <div
          data-testid="conflict-prepared-message-preview"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '5px 9px',
            borderRadius: 6,
            background: 'var(--add-bg)',
            border: '1px solid var(--add-fg)',
            fontSize: 11.5,
          }}
        >
          <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Prepared MERGE_MSG: {conflictState.preparedMessage.split('\n')[0]}
          </span>
          <span style={{ color: 'var(--add-fg)', fontWeight: 600, flexShrink: 0 }}>
            All unmerged paths resolved
          </span>
        </div>
      )}

      {conflictState.conflictedFiles.length > 0 && (
        <div
          data-testid="conflict-files-list"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          {conflictState.conflictedFiles.map((file) => (
            <div
              key={file}
              data-testid={`conflict-file-chip-${file}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '3px 8px',
                borderRadius: 6,
                background: 'var(--danger-bg)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11.5,
              }}
            >
              <span className="mono" style={{ color: 'var(--danger-fg)', fontWeight: 600 }}>
                U
              </span>
              <span className="mono">{file}</span>
              <button
                type="button"
                className="btn"
                data-testid={`conflict-open-file-${file}`}
                onClick={() => onOpenExternal(joinFilePath(file), preferredEditor?.id)}
                style={{ padding: '1px 6px', fontSize: 10.5 }}
              >
                Open
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
