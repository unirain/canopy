import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Lock,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { AppError, DirtyWorktreeSummary } from '../../types/ipc';

export type ConfirmModalRequest =
  | {
      kind: 'discard_tracked_file';
      worktreePath: string;
      repoName: string;
      filePath: string;
      insertions?: number;
      deletions?: number;
      hasStagedHunks?: boolean;
    }
  | {
      kind: 'discard_tracked_hunk';
      worktreePath: string;
      repoName: string;
      filePath: string;
      hunkHeader: string;
      patch: string;
      hasStagedHunks?: boolean;
    }
  | {
      kind: 'discard_untracked_path';
      worktreePath: string;
      repoName: string;
      relPath: string;
      isDirectory?: boolean;
    }
  | {
      kind: 'revert_commit';
      worktreePath: string;
      repoName: string;
      sha: string;
      subject?: string;
    }
  | {
      kind: 'stash_drop';
      worktreePath: string;
      repoName: string;
      index: number;
      refName: string;
      message: string;
    }
  | {
      kind: 'delete_branch';
      worktreePath: string;
      repoName: string;
      branchName: string;
      merged: boolean;
      force: boolean;
    }
  | {
      kind: 'remove_worktree_clean';
      repoPath: string;
      repoName: string;
      worktreePath: string;
      branchLabel?: string;
    }
  | {
      kind: 'abort_conflict';
      worktreePath: string;
      repoName: string;
      conflictKind: 'merge' | 'revert';
      conflictedCount: number;
    }
  | {
      kind: 'force_push_lease';
      worktreePath: string;
      repoName: string;
      branch: string;
      remoteBranch: string;
      ahead: number;
      behind: number;
    }
  | {
      kind: 'remove_worktree_dirty';
      repoPath: string;
      repoName: string;
      dirtySummary: DirtyWorktreeSummary;
    };

export interface ConfirmModalProps {
  request: ConfirmModalRequest | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (options?: { forceDeleteBranch?: boolean }) => void;
}

export function isStrongConfirmRequest(req: ConfirmModalRequest): boolean {
  return req.kind === 'force_push_lease' || req.kind === 'remove_worktree_dirty';
}

export function ConfirmModal({
  request,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  const [strongChecked, setStrongChecked] = useState(false);
  const [forceBranchChecked, setForceBranchChecked] = useState(false);

  useEffect(() => {
    setStrongChecked(false);
    setForceBranchChecked(
      request?.kind === 'delete_branch' ? Boolean(request.force) : false
    );
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, busy, onCancel]);

  if (!request) return null;

  const isStrong = isStrongConfirmRequest(request);
  const isMainWorktreeBlocked =
    request.kind === 'remove_worktree_dirty' && request.dirtySummary.isMain;

  const canSubmit =
    !busy && !isMainWorktreeBlocked && (!isStrong || strongChecked);

  const renderBody = () => {
    switch (request.kind) {
      case 'discard_tracked_file':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Discard unstaged working-tree edits for{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.filePath}
              </code>{' '}
              in <strong>{request.repoName}</strong>?
            </p>
            {(request.insertions !== undefined || request.deletions !== undefined) && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="badge badge-add mono">+{request.insertions ?? 0}</span>
                <span className="badge badge-del mono">-{request.deletions ?? 0}</span>
              </div>
            )}
            {request.hasStagedHunks ? (
              <div
                data-testid="confirm-partial-staged-notice"
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--warn-bg)',
                  border: '1px solid var(--warn-fg)',
                  fontSize: 12,
                  color: 'var(--text-primary)',
                }}
              >
                Only unstaged working-tree changes will be discarded via{' '}
                <code className="mono">git restore --worktree</code>. Already-staged index
                hunks remain intact.
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--danger-fg)' }}>
                Unstaged working-tree edits cannot be undone once discarded.
              </div>
            )}
          </>
        );

      case 'discard_tracked_hunk':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Discard unstaged hunk in{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.filePath}
              </code>{' '}
              ({request.repoName})?
            </p>
            <div
              className="mono"
              style={{
                padding: '6px 9px',
                borderRadius: 6,
                background: 'var(--bg-app)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11.5,
              }}
            >
              {request.hunkHeader}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Applies reverse patch only to the working tree; already-staged index hunks remain
              intact.
            </div>
          </>
        );

      case 'discard_untracked_path':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Move untracked {request.isDirectory ? 'directory' : 'file'}{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.relPath}
              </code>{' '}
              ({request.repoName}) to macOS Trash?
            </p>
            <div
              data-testid="confirm-macos-trash-notice"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--bg-surface-elevated)',
                border: '1px solid var(--border-strong)',
                fontSize: 12,
              }}
            >
              <Trash2 size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span>
                <strong>Move to macOS Trash (BR-003):</strong> Recoverable from Finder Trash.
                If moving to Trash fails, wa-diff aborts without permanent deletion.
              </span>
            </div>
          </>
        );

      case 'revert_commit':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Create a new revert commit inverting{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.sha}
              </code>{' '}
              in <strong>{request.repoName}</strong>?
            </p>
            {request.subject && (
              <div
                style={{
                  padding: '6px 9px',
                  borderRadius: 6,
                  background: 'var(--bg-app)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 12,
                }}
              >
                {request.subject}
              </div>
            )}
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              If reverting produces conflicts, wa-diff will pause unsafe writes and offer
              external IDE handoff or Abort Revert.
            </div>
          </>
        );

      case 'stash_drop':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Permanently drop stash{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.refName}
              </code>{' '}
              in <strong>{request.repoName}</strong>?
            </p>
            <div
              style={{
                padding: '6px 9px',
                borderRadius: 6,
                background: 'var(--bg-app)',
                border: '1px solid var(--border-subtle)',
                fontSize: 12,
              }}
            >
              {request.message}
            </div>
          </>
        );

      case 'delete_branch':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Delete local branch{' '}
              <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                {request.branchName}
              </code>{' '}
              in <strong>{request.repoName}</strong>?
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`badge ${request.merged ? 'badge-add' : 'badge-warn'}`}>
                {request.merged ? 'Merged into HEAD' : 'Unmerged commits present'}
              </span>
            </div>
            {!request.merged && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  cursor: 'pointer',
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: 'var(--warn-bg)',
                  border: '1px solid var(--warn-fg)',
                }}
              >
                <input
                  type="checkbox"
                  data-testid="branch-force-delete-checkbox"
                  checked={forceBranchChecked}
                  onChange={(e) => setForceBranchChecked(e.target.checked)}
                />
                <span>
                  Force delete unmerged branch (<code className="mono">git branch -D</code>)
                </span>
              </label>
            )}
          </>
        );

      case 'remove_worktree_clean':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Remove linked worktree from <strong>{request.repoName}</strong>?
            </p>
            <div
              className="mono"
              style={{
                padding: '6px 9px',
                borderRadius: 6,
                background: 'var(--bg-app)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11.5,
                overflowWrap: 'anywhere',
              }}
            >
              {request.worktreePath}
            </div>
            {request.branchLabel && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Branch: <code className="mono">{request.branchLabel}</code>
              </div>
            )}
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              If uncommitted files, untracked files, or unpushed/unmerged commits exist,
              wa-diff will intercept removal and require strong confirmation (BR-004).
            </div>
          </>
        );

      case 'abort_conflict':
        return (
          <>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Abort in-progress{' '}
              <strong>{request.conflictKind === 'merge' ? 'Merge' : 'Revert'}</strong> in{' '}
              <strong>{request.repoName}</strong>?
            </p>
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 6,
                background: 'var(--warn-bg)',
                border: '1px solid var(--warn-fg)',
                fontSize: 12,
              }}
            >
              Runs{' '}
              <code className="mono">
                {request.conflictKind === 'merge'
                  ? 'git merge --abort'
                  : 'git revert --abort'}
              </code>
              . Any manual conflict edits in {request.conflictedCount || 'active'} file(s)
              will be discarded.
            </div>
          </>
        );

      case 'force_push_lease':
        return (
          <>
            <div
              data-testid="strong-confirm-impact"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--danger-bg)',
                border: '1px solid var(--danger-fg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="badge badge-danger mono">--force-with-lease</span>
                <span className="badge" style={{ fontSize: 10.5 }}>
                  Bare --force prohibited (BR-002)
                </span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                Rewrites remote branch tip{' '}
                <code className="mono" style={{ fontWeight: 700 }}>
                  {request.remoteBranch}
                </code>{' '}
                from local branch{' '}
                <code className="mono" style={{ fontWeight: 700 }}>
                  {request.branch}
                </code>{' '}
                in <strong>{request.repoName}</strong>.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
                <span className="badge badge-add mono">+{request.ahead} local ahead</span>
                <span className="badge badge-del mono">
                  -{request.behind} remote overwritten
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Git re-verifies the remote ref lease at push time and aborts automatically if
                someone else pushed newer commits.
              </div>
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="strong-confirm-checkbox"
                checked={strongChecked}
                onChange={(e) => setStrongChecked(e.target.checked)}
              />
              <span>
                I understand this rewrites remote history using{' '}
                <code className="mono">--force-with-lease</code>
              </span>
            </label>
          </>
        );

      case 'remove_worktree_dirty': {
        const s = request.dirtySummary;
        if (s.isMain) {
          return (
            <div
              data-testid="main-worktree-blocked-notice"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--danger-bg)',
                border: '1px solid var(--danger-fg)',
                fontSize: 12.5,
              }}
            >
              <strong style={{ color: 'var(--danger-fg)' }}>
                Main Worktree Deletion Prohibited (BR-004)
              </strong>
              <span>
                The primary repository worktree at{' '}
                <code className="mono">{s.worktreePath}</code> cannot be deleted from wa-diff.
              </span>
            </div>
          );
        }

        return (
          <>
            <div
              data-testid="strong-confirm-impact"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--danger-bg)',
                border: '1px solid var(--danger-fg)',
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--danger-fg)' }}>
                Dirty / Unmerged Worktree Intercepted (BR-004)
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 11.5,
                  padding: '4px 8px',
                  borderRadius: 5,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  overflowWrap: 'anywhere',
                }}
              >
                {s.worktreePath}
              </div>
              <div
                data-testid="dirty-worktree-summary-counts"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: 6,
                  fontSize: 11.5,
                }}
              >
                <span className="badge badge-danger mono">
                  {s.uncommittedCount} uncommitted file{s.uncommittedCount === 1 ? '' : 's'}
                </span>
                <span className="badge badge-warn mono">
                  {s.untrackedCount} untracked file{s.untrackedCount === 1 ? '' : 's'}
                </span>
                <span className="badge badge-warn mono">
                  {s.unpushedCommits} unpushed commit{s.unpushedCommits === 1 ? '' : 's'}
                </span>
                <span className="badge badge-warn mono">
                  {s.unmergedCommits} unmerged commit{s.unmergedCommits === 1 ? '' : 's'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>
                Force-removing runs <code className="mono">git worktree remove --force</code>{' '}
                and permanently destroys uncommitted working-tree files in this linked
                worktree.
              </div>
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="strong-confirm-checkbox"
                checked={strongChecked}
                onChange={(e) => setStrongChecked(e.target.checked)}
              />
              <span>
                I understand force-removing permanently discards dirty worktree changes
              </span>
            </label>
          </>
        );
      }
    }
  };

  const title = (() => {
    switch (request.kind) {
      case 'discard_tracked_file':
        return 'Discard Tracked File Changes';
      case 'discard_tracked_hunk':
        return 'Discard Tracked Hunk';
      case 'discard_untracked_path':
        return 'Move Untracked Item to macOS Trash';
      case 'revert_commit':
        return 'Revert Commit';
      case 'stash_drop':
        return 'Drop Stash Entry';
      case 'delete_branch':
        return 'Delete Branch';
      case 'remove_worktree_clean':
        return 'Remove Linked Worktree';
      case 'abort_conflict':
        return request.conflictKind === 'merge' ? 'Abort Merge' : 'Abort Revert';
      case 'force_push_lease':
        return 'Strong Confirmation: Push --force-with-lease';
      case 'remove_worktree_dirty':
        return request.dirtySummary.isMain
          ? 'Main Worktree Protected'
          : 'Strong Confirmation: Force Remove Worktree';
    }
  })();

  const confirmLabel = (() => {
    if (busy) return 'Working…';
    switch (request.kind) {
      case 'discard_tracked_file':
        return 'Discard Changes';
      case 'discard_tracked_hunk':
        return 'Discard Hunk';
      case 'discard_untracked_path':
        return 'Move to Trash';
      case 'revert_commit':
        return 'Revert Commit';
      case 'stash_drop':
        return 'Drop Stash';
      case 'delete_branch':
        return forceBranchChecked ? 'Force Delete (-D)' : 'Delete Branch';
      case 'remove_worktree_clean':
        return 'Remove Worktree';
      case 'abort_conflict':
        return request.conflictKind === 'merge' ? 'Abort Merge' : 'Abort Revert';
      case 'force_push_lease':
        return 'Push --force-with-lease';
      case 'remove_worktree_dirty':
        return 'Force Remove Worktree';
    }
  })();

  return (
    <div
      data-testid="confirm-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 85,
        background: 'rgba(15, 23, 42, 0.56)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        data-testid="confirm-modal"
        data-confirm-tier={isStrong ? 'strong' : 'normal'}
        data-confirm-kind={request.kind}
        style={{
          width: 'min(520px, calc(100vw - 32px))',
          borderRadius: 12,
          background: 'var(--bg-surface)',
          border: isStrong
            ? '2px solid var(--danger-fg)'
            : '1px solid var(--border-strong)',
          boxShadow: '0 20px 48px rgba(0, 0, 0, 0.28)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '12px 16px',
            background: isStrong ? 'var(--danger-bg)' : 'var(--bg-surface-elevated)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {isStrong ? (
              <ShieldAlert size={17} style={{ color: 'var(--danger-fg)', flexShrink: 0 }} />
            ) : (
              <AlertTriangle size={16} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            )}
            <strong
              id="confirm-modal-title"
              style={{
                fontSize: 13.5,
                color: isStrong ? 'var(--danger-fg)' : 'var(--text-primary)',
              }}
            >
              {title}
            </strong>
          </div>
          <button
            type="button"
            className="btn"
            aria-label="Cancel confirmation"
            disabled={busy}
            onClick={onCancel}
            style={{ padding: '3px 6px' }}
          >
            <X size={13} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: '14px 16px',
          }}
        >
          {renderBody()}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '10px 16px',
            background: 'var(--bg-surface-elevated)',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <button
            type="button"
            className="btn"
            data-testid="confirm-modal-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            {isMainWorktreeBlocked ? 'Close' : 'Cancel'}
          </button>
          {!isMainWorktreeBlocked && (
            <button
              type="button"
              className="btn btn-danger"
              data-testid="confirm-modal-submit"
              disabled={!canSubmit}
              onClick={() =>
                onConfirm({
                  forceDeleteBranch:
                    request.kind === 'delete_branch' ? forceBranchChecked : undefined,
                })
              }
            >
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface GitOpDiagnosticBannerProps {
  error: AppError;
  busy?: boolean;
  onRetry?: () => void;
  onDismiss: () => void;
}

/**
 * Renders structured diagnostic hint panels for `HOOK_REJECTED` (`FR-020`), `AUTH_REQUIRED`
 * (`OBS-003`), `INDEX_LOCKED` (`OBS-003`), `TRASH_FAILED` (`BR-003`), and `MERGE_CONFLICT`.
 */
export function GitOpDiagnosticBanner({
  error,
  busy = false,
  onRetry,
  onDismiss,
}: GitOpDiagnosticBannerProps) {
  const [copied, setCopied] = useState(false);

  const combinedHookText = [
    error.stderr?.trimEnd(),
    error.stdout?.trimEnd()
      ? error.stderr?.trimEnd()
        ? `--- stdout ---\n${error.stdout.trimEnd()}`
        : error.stdout.trimEnd()
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const handleCopy = async () => {
    const text = combinedHookText || error.message;
    try {
      await invoke('copy_to_clipboard', { text });
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text).catch(() => undefined);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }
    }
  };

  if (error.code === 'HOOK_REJECTED') {
    return (
      <div
        role="alert"
        data-testid="git-op-hook-rejected-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '10px 12px',
          borderRadius: 9,
          background: 'var(--bg-surface)',
          border: '1.5px solid var(--danger-fg)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <AlertOctagon size={15} style={{ color: 'var(--danger-fg)', flexShrink: 0 }} />
            <strong style={{ fontSize: 12.5, color: 'var(--danger-fg)' }}>
              Git Hook Rejected Operation (FR-020)
            </strong>
            <span className="badge" style={{ fontSize: 10.5 }}>
              Local commits remain untouched
            </span>
          </div>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              className="btn"
              data-testid="git-op-copy-hook-output"
              onClick={() => void handleCopy()}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Dismiss diagnostic error"
              onClick={onDismiss}
              style={{ padding: '2px 6px' }}
            >
              <X size={12} />
            </button>
          </div>
        </div>
        <pre
          data-testid="git-op-hook-stderr"
          className="mono"
          style={{
            margin: 0,
            padding: 8,
            borderRadius: 6,
            background: 'var(--bg-app)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            maxHeight: 150,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {combinedHookText || error.message}
        </pre>
      </div>
    );
  }

  if (error.code === 'AUTH_REQUIRED') {
    const hints = error.envHints;
    return (
      <div
        role="alert"
        data-testid="git-op-auth-required-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          padding: '10px 12px',
          borderRadius: 9,
          background: 'var(--bg-surface)',
          border: '1.5px solid var(--warn-fg)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <KeyRound size={15} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            <strong style={{ fontSize: 12.5, color: 'var(--warn-fg)' }}>
              Remote Authentication Required (OBS-003)
            </strong>
          </div>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            {onRetry && (
              <button
                type="button"
                className="btn"
                data-testid="git-op-auth-retry-btn"
                disabled={busy}
                onClick={onRetry}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                <RotateCcw size={11} />
                Retry
              </button>
            )}
            <button
              type="button"
              className="btn"
              aria-label="Dismiss auth hint"
              onClick={onDismiss}
              style={{ padding: '2px 6px' }}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{error.message}</div>

        {hints && (
          <div
            data-testid="auth-env-hints"
            style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}
          >
            <span className="badge mono">shell: {hints.shell || '/bin/zsh'}</span>
            <span className={`badge mono ${hints.pathPresent ? 'badge-add' : 'badge-warn'}`}>
              PATH: {hints.pathPresent ? 'OK' : 'Fallback'}
            </span>
            <span
              className={`badge mono ${
                hints.sshAuthSockPresent ? 'badge-add' : 'badge-danger'
              }`}
            >
              SSH_AUTH_SOCK: {hints.sshAuthSockPresent ? 'Detected' : 'Missing'}
            </span>
            <span className="badge mono">
              GNUPGHOME: {hints.gnupgHomePresent ? 'Set' : 'Default'}
            </span>
            {hints.probeTimedOut && (
              <span className="badge badge-warn">Login-shell probe timed out</span>
            )}
          </div>
        )}

        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          {error.details ??
            'Verify your SSH key is loaded (`ssh-add --apple-use-keychain`) or macOS Keychain HTTPS credentials are authorized.'}
        </div>

        {error.stderr && error.stderr.trim() && (
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 7,
              borderRadius: 6,
              background: 'var(--bg-app)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11,
              maxHeight: 100,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
            }}
          >
            {error.stderr.trim()}
          </pre>
        )}
      </div>
    );
  }

  if (error.code === 'INDEX_LOCKED') {
    return (
      <div
        role="alert"
        data-testid="git-op-index-locked-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          padding: '10px 12px',
          borderRadius: 9,
          background: 'var(--bg-surface)',
          border: '1.5px solid var(--warn-fg)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Lock size={15} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            <strong style={{ fontSize: 12.5, color: 'var(--warn-fg)' }}>
              Git Index Locked (OBS-003)
            </strong>
          </div>
          <div style={{ display: 'inline-flex', gap: 4 }}>
            {onRetry && (
              <button
                type="button"
                className="btn"
                data-testid="git-op-lock-retry-btn"
                disabled={busy}
                onClick={onRetry}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                <RotateCcw size={11} />
                Retry
              </button>
            )}
            <button
              type="button"
              className="btn"
              aria-label="Dismiss lock hint"
              onClick={onDismiss}
              style={{ padding: '2px 6px' }}
            >
              <X size={12} />
            </button>
          </div>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
          Another Git process (IDE, terminal, or AI agent) holds the lock. Wait for it to
          finish and click Retry — wa-diff never auto-deletes lock files.
        </div>
        {error.lockPath && (
          <div
            data-testid="git-op-lock-path"
            className="mono"
            style={{
              padding: '5px 8px',
              borderRadius: 6,
              background: 'var(--bg-app)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11,
              overflowWrap: 'anywhere',
            }}
          >
            {error.lockPath}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="git-op-generic-error-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 12px',
        borderRadius: 9,
        background: 'var(--bg-surface)',
        border: '1.5px solid var(--danger-fg)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <span className="badge badge-danger mono">{error.code}</span>
          <strong style={{ fontSize: 12, color: 'var(--danger-fg)' }}>{error.message}</strong>
        </div>
        <button
          type="button"
          className="btn"
          aria-label="Dismiss error"
          onClick={onDismiss}
          style={{ padding: '2px 6px' }}
        >
          <X size={12} />
        </button>
      </div>
      {error.conflictedFiles && error.conflictedFiles.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {error.conflictedFiles.map((file) => (
            <span key={file} className="badge badge-danger mono">
              {file}
            </span>
          ))}
        </div>
      )}
      {error.stderr && error.stderr.trim() && (
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: 7,
            borderRadius: 6,
            background: 'var(--bg-app)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11,
            maxHeight: 110,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          {error.stderr.trim()}
        </pre>
      )}
    </div>
  );
}
