import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  GitCommitHorizontal,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  AppError,
  DiffBundle,
  DiffChangeStatus,
  DiffFileEntry,
  WorktreeSummary,
} from '../../types/ipc';
import {
  composeCommitMessage,
  EMPTY_COMMIT_DRAFT,
  normalizeAppError,
  useCommitStore,
} from './commitStore';

export interface CommitDrawerProps {
  worktree: WorktreeSummary | null;
  onClose: () => void;
  onMutated: () => void;
}

function statusLetter(status: DiffChangeStatus): { label: string; color: string } {
  switch (status) {
    case 'added':
      return { label: 'A', color: 'var(--add-fg)' };
    case 'deleted':
      return { label: 'D', color: 'var(--del-fg)' };
    case 'renamed':
      return { label: 'R', color: 'var(--accent)' };
    case 'untracked':
      return { label: '?', color: 'var(--warn-fg)' };
    case 'conflicted':
      return { label: 'U', color: 'var(--danger-fg)' };
    case 'submodule':
      return { label: 'S', color: 'var(--text-muted)' };
    default:
      return { label: 'M', color: 'var(--warn-fg)' };
  }
}

export function CommitDrawer({
  worktree,
  onClose,
  onMutated,
}: CommitDrawerProps) {
  const worktreePath = worktree?.path ?? '';

  const draft = useCommitStore((s) =>
    worktreePath ? (s.draftsByWorktree[worktreePath] ?? EMPTY_COMMIT_DRAFT) : EMPTY_COMMIT_DRAFT
  );
  const activeError = useCommitStore((s) =>
    worktreePath ? (s.errorsByWorktree[worktreePath] ?? null) : null
  );
  const lastCommit = useCommitStore((s) =>
    worktreePath ? (s.lastCommitByWorktree[worktreePath] ?? null) : null
  );

  const setSummary = useCommitStore((s) => s.setSummary);
  const setDescription = useCommitStore((s) => s.setDescription);
  const setAmend = useCommitStore((s) => s.setAmend);
  const setLastError = useCommitStore((s) => s.setLastError);
  const clearError = useCommitStore((s) => s.clearError);
  const recordCommitSuccess = useCommitStore((s) => s.recordCommitSuccess);

  const [files, setFiles] = useState<DiffFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [headPushed, setHeadPushed] = useState(false);
  const [checkingPushed, setCheckingPushed] = useState(false);
  const [amendConfirmed, setAmendConfirmed] = useState(false);
  const [copiedHookOutput, setCopiedHookOutput] = useState(false);
  const [lastFailedAction, setLastFailedAction] = useState<(() => Promise<void>) | null>(
    null
  );
  const errorPanelRef = useRef<HTMLDivElement | null>(null);
  const hydratedMergeMsgKeyRef = useRef<string | null>(null);

  const isReadyToComplete = Boolean(
    worktree &&
      worktree.conflictState.readyToComplete &&
      (worktree.conflictState.kind === 'merge' ||
        worktree.conflictState.kind === 'revert')
  );

  // Auto-populate CommitDrawer draft from Git's prepared `MERGE_MSG` when entering
  // `Ready to Complete Merge / Revert` and the draft is currently empty (`FR-019`).
  useEffect(() => {
    if (!worktreePath || !isReadyToComplete) {
      hydratedMergeMsgKeyRef.current = null;
      return;
    }
    const prepared = worktree?.conflictState.preparedMessage?.trim() ?? '';
    if (!prepared) return;
    const key = `${worktreePath}::${prepared}`;
    if (hydratedMergeMsgKeyRef.current === key) return;

    const currentDraft = useCommitStore.getState().getDraft(worktreePath);
    if (currentDraft.summary.trim().length === 0) {
      const [firstLine, ...rest] = prepared.split('\n');
      setSummary(worktreePath, firstLine.trim());
      const body = rest.join('\n').trim();
      if (body && currentDraft.description.trim().length === 0) {
        setDescription(worktreePath, body);
      }
      if (currentDraft.amend) {
        setAmend(worktreePath, false);
      }
    }
    hydratedMergeMsgKeyRef.current = key;
  }, [
    worktreePath,
    isReadyToComplete,
    worktree?.conflictState.preparedMessage,
    setSummary,
    setDescription,
    setAmend,
  ]);

  useEffect(() => {
    if (activeError && errorPanelRef.current?.scrollIntoView) {
      errorPanelRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [activeError]);

  const fetchUncommittedFiles = useCallback(async () => {
    if (!worktreePath) {
      setFiles([]);
      return;
    }
    setLoadingFiles(true);
    try {
      const bundle = await invoke<DiffBundle>('get_worktree_diff', {
        worktreePath,
        scope: { kind: 'uncommitted' },
      });
      setFiles(bundle.files ?? []);
    } catch (err) {
      setLastError(normalizeAppError(err), worktreePath);
    } finally {
      setLoadingFiles(false);
    }
  }, [worktreePath, setLastError]);

  useEffect(() => {
    setAmendConfirmed(false);
    setHeadPushed(false);
    setCopiedHookOutput(false);
    setLastFailedAction(null);
    void fetchUncommittedFiles();
  }, [
    fetchUncommittedFiles,
    worktree?.lastRefreshedAt,
    worktree?.dirtyFileCount,
    worktree?.stagedCount,
    worktree?.unstagedCount,
    worktree?.untrackedCount,
  ]);

  // Whenever Amend is enabled for a non-unborn worktree, check whether HEAD is already pushed (`FR-015`).
  useEffect(() => {
    if (!worktreePath || !draft.amend || worktree?.unborn) {
      setHeadPushed(false);
      setCheckingPushed(false);
      setAmendConfirmed(false);
      return;
    }
    let cancelled = false;
    setCheckingPushed(true);
    setAmendConfirmed(false);

    void invoke<boolean>('check_head_pushed', { worktreePath })
      .then((pushed) => {
        if (!cancelled) {
          setHeadPushed(Boolean(pushed));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHeadPushed(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCheckingPushed(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [worktreePath, draft.amend, worktree?.unborn, worktree?.headShortSha]);

  const stagedFiles = useMemo(() => files.filter((f) => f.staged), [files]);
  const unstagedFiles = useMemo(
    () => files.filter((f) => f.unstaged || f.status === 'untracked'),
    [files]
  );
  const conflictedFiles = useMemo(() => {
    const set = new Set<string>(worktree?.conflictState.conflictedFiles ?? []);
    for (const f of files) {
      if (f.status === 'conflicted') {
        set.add(f.path);
      }
    }
    return Array.from(set);
  }, [files, worktree?.conflictState.conflictedFiles]);

  const runStageMutation = useCallback(
    async (command: 'stage_files' | 'unstage_files', paths: string[]) => {
      if (!worktreePath || paths.length === 0) return;
      setMutating(true);
      clearError(worktreePath);
      const action = async () => {
        await invoke(command, { worktreePath, paths });
        await fetchUncommittedFiles();
        onMutated();
      };
      try {
        await action();
        setLastFailedAction(null);
      } catch (err) {
        const appErr = normalizeAppError(err);
        setLastError(appErr, worktreePath);
        if (appErr.code === 'INDEX_LOCKED') {
          setLastFailedAction(() => async () => {
            await runStageMutation(command, paths);
          });
        }
      } finally {
        setMutating(false);
      }
    },
    [worktreePath, clearError, fetchUncommittedFiles, onMutated, setLastError]
  );

  const canCommit =
    Boolean(worktreePath) &&
    !committing &&
    !mutating &&
    conflictedFiles.length === 0 &&
    draft.summary.trim().length > 0 &&
    (draft.amend || stagedFiles.length > 0 || isReadyToComplete) &&
    (!draft.amend || (!checkingPushed && (!headPushed || amendConfirmed)));

  const handleCommit = useCallback(async () => {
    if (!worktreePath || !canCommit) return;
    const message = composeCommitMessage(draft);
    if (!message) return;

    setCommitting(true);
    clearError(worktreePath);
    try {
      const sha = await invoke<string>('commit_changes', {
        worktreePath,
        message,
        amend: draft.amend,
      });
      // Draft is cleared ONLY on exit code 0 (`FR-020`).
      recordCommitSuccess(worktreePath, sha, draft.summary.trim());
      setAmendConfirmed(false);
      setHeadPushed(false);
      setLastFailedAction(null);
      await fetchUncommittedFiles();
      onMutated();
    } catch (err) {
      // Preserve draft & staged hunks intact on HOOK_REJECTED / INDEX_LOCKED / GIT_ERROR (`FR-020`).
      const appErr = normalizeAppError(err);
      setLastError(appErr, worktreePath);
      if (appErr.code === 'INDEX_LOCKED') {
        setLastFailedAction(() => async () => {
          await handleCommit();
        });
      }
    } finally {
      setCommitting(false);
    }
  }, [
    worktreePath,
    canCommit,
    draft,
    clearError,
    recordCommitSuccess,
    fetchUncommittedFiles,
    onMutated,
    setLastError,
  ]);

  const hookOutputText = useMemo(() => {
    if (!activeError || activeError.code !== 'HOOK_REJECTED') return '';
    const parts: string[] = [];
    if (activeError.stderr && activeError.stderr.trim().length > 0) {
      parts.push(activeError.stderr.trimEnd());
    }
    if (activeError.stdout && activeError.stdout.trim().length > 0) {
      if (parts.length > 0) {
        parts.push('--- stdout ---');
      }
      parts.push(activeError.stdout.trimEnd());
    }
    if (parts.length === 0) {
      return activeError.message;
    }
    return parts.join('\n');
  }, [activeError]);

  const handleCopyHookOutput = async () => {
    if (!hookOutputText) return;
    try {
      await invoke('copy_to_clipboard', { text: hookOutputText });
      setCopiedHookOutput(true);
      setTimeout(() => setCopiedHookOutput(false), 1800);
    } catch {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(hookOutputText).catch(() => undefined);
        setCopiedHookOutput(true);
        setTimeout(() => setCopiedHookOutput(false), 1800);
      }
    }
  };

  const renderErrorPanel = (err: AppError) => {
    if (err.code === 'HOOK_REJECTED') {
      return (
        <div
          ref={errorPanelRef}
          role="alert"
          data-testid="hook-rejected-panel"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: '8px 10px',
            borderRadius: 7,
            background: 'var(--danger-bg)',
            border: '1px solid var(--danger-fg)',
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <AlertOctagon
                size={14}
                style={{ color: 'var(--danger-fg)', flexShrink: 0 }}
              />
              <strong style={{ fontSize: 12, color: 'var(--danger-fg)' }}>
                Git Hook Rejected Commit
              </strong>
              <span className="badge" style={{ fontSize: 10.5 }}>
                Staged hunks &amp; draft preserved
              </span>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn"
                data-testid="copy-hook-output-btn"
                onClick={() => void handleCopyHookOutput()}
                style={{ padding: '2px 7px', fontSize: 11 }}
              >
                {copiedHookOutput ? <Check size={11} /> : <Copy size={11} />}
                {copiedHookOutput ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                className="btn"
                aria-label="Dismiss hook rejection"
                onClick={() => clearError(worktreePath)}
                style={{ padding: '2px 5px', fontSize: 11 }}
              >
                <X size={11} />
              </button>
            </div>
          </div>

          <pre
            data-testid="hook-rejected-output"
            className="mono"
            style={{
              margin: 0,
              padding: 8,
              borderRadius: 5,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
              fontSize: 11.5,
              lineHeight: 1.45,
              maxHeight: 140,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {hookOutputText}
          </pre>
        </div>
      );
    }

    if (err.code === 'INDEX_LOCKED') {
      return (
        <div
          ref={errorPanelRef}
          role="alert"
          data-testid="index-locked-panel"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: '8px 10px',
            borderRadius: 7,
            background: 'var(--warn-bg)',
            border: '1px solid var(--warn-fg)',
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Lock size={14} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
              <strong style={{ fontSize: 12, color: 'var(--warn-fg)' }}>
                Git Index Locked (OBS-003)
              </strong>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn"
                data-testid="index-locked-retry-btn"
                disabled={mutating || committing}
                onClick={() => {
                  if (lastFailedAction) {
                    void lastFailedAction();
                  } else {
                    void fetchUncommittedFiles();
                  }
                }}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                <RotateCcw size={11} />
                Retry
              </button>
              <button
                type="button"
                className="btn"
                aria-label="Dismiss lock warning"
                onClick={() => clearError(worktreePath)}
                style={{ padding: '2px 5px', fontSize: 11 }}
              >
                <X size={11} />
              </button>
            </div>
          </div>

          <div style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>
            Another Git process may be writing to this repository. Wait for it to finish and
            retry — wa-diff never auto-deletes lock files.
          </div>

          {err.lockPath && (
            <div
              data-testid="index-locked-path"
              className="mono"
              style={{
                padding: '4px 8px',
                borderRadius: 5,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11,
                overflowWrap: 'anywhere',
              }}
            >
              {err.lockPath}
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        ref={errorPanelRef}
        role="alert"
        data-testid="commit-error-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          padding: 9,
          borderRadius: 7,
          background: 'var(--danger-bg)',
          border: '1px solid var(--danger-fg)',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="badge badge-danger mono" style={{ fontSize: 10 }}>
              {err.code}
            </span>
            <span style={{ fontSize: 12, color: 'var(--danger-fg)', fontWeight: 600 }}>
              {err.message}
            </span>
          </div>
          <button
            type="button"
            className="btn"
            aria-label="Dismiss commit error"
            onClick={() => clearError(worktreePath)}
            style={{ padding: '2px 5px', fontSize: 11 }}
          >
            <X size={11} />
          </button>
        </div>
        {err.stderr && err.stderr.trim() && (
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 6,
              borderRadius: 5,
              background: 'var(--bg-surface)',
              fontSize: 11,
              maxHeight: 96,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
            }}
          >
            {err.stderr.trim()}
          </pre>
        )}
      </div>
    );
  };

  const expandedHeight = Boolean(activeError || (draft.amend && headPushed));

  return (
    <div
      data-testid="commit-drawer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        maxHeight: expandedHeight ? '52vh' : '44vh',
        minHeight: worktree ? 240 : 96,
        background: 'var(--bg-surface)',
        borderTop: '1px solid var(--border-strong)',
      }}
    >
      {/* Drawer Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 14px',
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <GitCommitHorizontal size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <strong style={{ fontSize: 12.5 }}>Staging &amp; Commit</strong>
          {worktree && (
            <>
              <span
                className="badge mono"
                data-testid="commit-drawer-worktree-badge"
                style={{ fontSize: 11 }}
              >
                {worktree.repoName} ·{' '}
                {worktree.detached
                  ? `detached@${worktree.headShortSha ?? 'HEAD'}`
                  : worktree.branch || worktree.headShortSha || 'HEAD'}
                {worktree.unborn ? ' (unborn)' : ''}
              </span>
              <span
                className={`badge mono ${stagedFiles.length > 0 ? 'badge-add' : ''}`}
                data-testid="commit-staged-count"
              >
                {stagedFiles.length} staged
              </span>
              <span
                className={`badge mono ${unstagedFiles.length > 0 ? 'badge-warn' : ''}`}
                data-testid="commit-unstaged-count"
              >
                {unstagedFiles.length} unstaged
              </span>
              {worktree.conflictState.readyToComplete && (
                <span className="badge badge-warn">Ready to complete merge/revert</span>
              )}
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {lastCommit && (
            <span
              className="badge badge-add mono"
              data-testid="commit-success-badge"
              style={{ fontSize: 11 }}
            >
              <CheckCircle2 size={11} />
              Committed {lastCommit.sha.slice(0, 7)}
            </span>
          )}
          {worktree && (
            <button
              type="button"
              className="btn"
              aria-label="Refresh staging status"
              data-testid="commit-drawer-refresh-btn"
              disabled={loadingFiles || mutating}
              onClick={() => void fetchUncommittedFiles()}
              style={{ padding: '3px 8px', fontSize: 11.5 }}
            >
              <RefreshCw size={12} />
              Refresh
            </button>
          )}
          <button
            type="button"
            className="btn"
            aria-label="Close Commit Drawer"
            data-testid="commit-drawer-close-btn"
            onClick={onClose}
            style={{ padding: '3px 8px', fontSize: 11.5 }}
          >
            <X size={12} />
            Close
          </button>
        </div>
      </div>

      {/* Body */}
      {!worktree ? (
        <div
          data-testid="commit-drawer-empty"
          style={{
            padding: 18,
            color: 'var(--text-muted)',
            fontSize: 12.5,
          }}
        >
          Select a repository or linked worktree in the sidebar to stage changes and create a
          commit.
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(290px, 1.15fr) minmax(320px, 1fr)',
            gap: 14,
            padding: '12px 14px 54px 14px',
            overflowY: 'auto',
            minHeight: 0,
            flex: 1,
          }}
        >
          {/* Left Column: Staged vs Unstaged File Lists */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              minWidth: 0,
              minHeight: 0,
            }}
          >
            {/* Staged Changes */}
            <div
              data-testid="staged-files-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                borderRadius: 7,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '5px 9px',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-elevated)',
                  fontSize: 11.5,
                }}
              >
                <span style={{ fontWeight: 600, color: 'var(--add-fg)' }}>
                  Staged Changes ({stagedFiles.length})
                </span>
                <button
                  type="button"
                  className="btn"
                  data-testid="unstage-all-btn"
                  disabled={mutating || stagedFiles.length === 0}
                  onClick={() =>
                    void runStageMutation(
                      'unstage_files',
                      stagedFiles.map((f) => f.path)
                    )
                  }
                  style={{ padding: '1px 7px', fontSize: 11 }}
                >
                  <Minus size={11} />
                  Unstage All
                </button>
              </div>
              <div style={{ maxHeight: 110, overflowY: 'auto' }}>
                {stagedFiles.length === 0 ? (
                  <div
                    style={{
                      padding: '8px 10px',
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                    }}
                  >
                    No staged changes yet. Stage files below or stage individual hunks in the
                    diff.
                  </div>
                ) : (
                  stagedFiles.map((file) => {
                    const badge = statusLetter(file.status);
                    return (
                      <div
                        key={`staged:${file.path}`}
                        data-testid={`staged-file-row-${file.path}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '4px 9px',
                          borderBottom: '1px solid var(--border-subtle)',
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <span
                            className="mono"
                            style={{
                              fontWeight: 700,
                              fontSize: 11,
                              color: badge.color,
                              width: 14,
                              textAlign: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {badge.label}
                          </span>
                          <span
                            className="mono"
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: 11.5,
                            }}
                            title={file.path}
                          >
                            {file.path}
                          </span>
                        </div>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {(file.insertions > 0 || file.deletions > 0) && (
                            <span className="mono" style={{ fontSize: 10.5, display: 'inline-flex', gap: 4 }}>
                              {file.insertions > 0 && (
                                <span style={{ color: 'var(--add-fg)' }}>+{file.insertions}</span>
                              )}
                              {file.deletions > 0 && (
                                <span style={{ color: 'var(--del-fg)' }}>-{file.deletions}</span>
                              )}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn"
                            data-testid={`unstage-file-${file.path}`}
                            disabled={mutating}
                            onClick={() =>
                              void runStageMutation('unstage_files', [file.path])
                            }
                            style={{ padding: '1px 7px', fontSize: 11 }}
                          >
                            Unstage
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Unstaged & Untracked Changes */}
            <div
              data-testid="unstaged-files-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                borderRadius: 7,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '5px 9px',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-elevated)',
                  fontSize: 11.5,
                }}
              >
                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Unstaged &amp; Untracked ({unstagedFiles.length})
                </span>
                <button
                  type="button"
                  className="btn"
                  data-testid="stage-all-btn"
                  disabled={mutating || unstagedFiles.length === 0}
                  onClick={() =>
                    void runStageMutation(
                      'stage_files',
                      unstagedFiles
                        .filter((f) => f.status !== 'conflicted')
                        .map((f) => f.path)
                    )
                  }
                  style={{ padding: '1px 7px', fontSize: 11 }}
                >
                  <Plus size={11} />
                  Stage All
                </button>
              </div>
              <div style={{ maxHeight: 110, overflowY: 'auto' }}>
                {unstagedFiles.length === 0 ? (
                  <div
                    style={{
                      padding: '8px 10px',
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                    }}
                  >
                    {loadingFiles ? 'Loading working-tree status…' : 'No unstaged changes.'}
                  </div>
                ) : (
                  unstagedFiles.map((file) => {
                    const badge = statusLetter(file.status);
                    const isConflicted = file.status === 'conflicted';
                    return (
                      <div
                        key={`unstaged:${file.path}`}
                        data-testid={`unstaged-file-row-${file.path}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '4px 9px',
                          borderBottom: '1px solid var(--border-subtle)',
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <span
                            className="mono"
                            style={{
                              fontWeight: 700,
                              fontSize: 11,
                              color: badge.color,
                              width: 14,
                              textAlign: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {badge.label}
                          </span>
                          <span
                            className="mono"
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: 11.5,
                            }}
                            title={file.path}
                          >
                            {file.path}
                          </span>
                        </div>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {(file.insertions > 0 || file.deletions > 0) && (
                            <span className="mono" style={{ fontSize: 10.5, display: 'inline-flex', gap: 4 }}>
                              {file.insertions > 0 && (
                                <span style={{ color: 'var(--add-fg)' }}>+{file.insertions}</span>
                              )}
                              {file.deletions > 0 && (
                                <span style={{ color: 'var(--del-fg)' }}>-{file.deletions}</span>
                              )}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn"
                            data-testid={`stage-file-${file.path}`}
                            disabled={mutating || isConflicted}
                            title={
                              isConflicted
                                ? 'Resolve conflict externally before staging'
                                : `Stage ${file.path}`
                            }
                            onClick={() => void runStageMutation('stage_files', [file.path])}
                            style={{ padding: '1px 7px', fontSize: 11 }}
                          >
                            Stage
                          </button>
                          {!isConflicted && worktree && (
                            <button
                              type="button"
                              className="btn"
                              data-testid={`discard-file-${file.path}`}
                              disabled={mutating}
                              title={
                                file.status === 'untracked'
                                  ? `Move ${file.path} to macOS Trash`
                                  : `Discard unstaged changes in ${file.path}`
                              }
                              onClick={() => {
                                const detail =
                                  file.status === 'untracked'
                                    ? {
                                        type: 'discard_untracked_path' as const,
                                        worktreePath: worktree.path,
                                        repoName: worktree.repoName,
                                        relPath: file.path,
                                      }
                                    : {
                                        type: 'discard_tracked_file' as const,
                                        worktreePath: worktree.path,
                                        repoName: worktree.repoName,
                                        filePath: file.path,
                                        insertions: file.insertions,
                                        deletions: file.deletions,
                                        hasStagedHunks: file.staged,
                                      };
                                window.dispatchEvent(
                                  new CustomEvent('wa-diff:git-op', { detail })
                                );
                              }}
                              style={{
                                padding: '1px 7px',
                                fontSize: 11,
                                color: 'var(--danger-fg)',
                              }}
                            >
                              {file.status === 'untracked' ? 'Trash' : 'Discard'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Right Column: Commit Composer, Amend Warning Gate & Hook/Lock Error Panels */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              minWidth: 0,
            }}
          >
            {conflictedFiles.length > 0 && (
              <div
                role="alert"
                data-testid="commit-conflict-guard"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 9px',
                  borderRadius: 6,
                  background: 'var(--danger-bg)',
                  color: 'var(--danger-fg)',
                  fontSize: 11.5,
                  fontWeight: 500,
                }}
              >
                <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                <span>
                  {conflictedFiles.length} unresolved conflicted file
                  {conflictedFiles.length === 1 ? '' : 's'} — resolve externally before
                  committing.
                </span>
              </div>
            )}

            {worktree.conflictState.readyToComplete &&
              worktree.conflictState.preparedMessage &&
              draft.summary.trim().length === 0 && (
                <button
                  type="button"
                  className="btn"
                  data-testid="use-prepared-merge-msg-btn"
                  onClick={() => {
                    const msg = worktree.conflictState.preparedMessage ?? '';
                    const [firstLine, ...rest] = msg.split('\n');
                    setSummary(worktreePath, firstLine.trim());
                    const body = rest.join('\n').trim();
                    if (body) setDescription(worktreePath, body);
                  }}
                  style={{ alignSelf: 'flex-start', padding: '3px 8px', fontSize: 11.5 }}
                >
                  Use prepared merge/revert commit message
                </button>
              )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                }}
              >
                <label htmlFor="commit-summary-field" style={{ fontWeight: 600 }}>
                  Summary
                </label>
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    color:
                      draft.summary.length > 72
                        ? 'var(--warn-fg)'
                        : 'var(--text-muted)',
                  }}
                >
                  {draft.summary.length}/72
                </span>
              </div>
              <input
                id="commit-summary-field"
                type="text"
                data-testid="commit-summary-input"
                placeholder="Commit summary (required)"
                value={draft.summary}
                onChange={(e) => setSummary(worktreePath, e.target.value)}
                onInput={(e) => setSummary(worktreePath, e.currentTarget.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
                    e.preventDefault();
                    void handleCommit();
                  }
                }}
                style={{
                  width: '100%',
                  padding: '6px 9px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label
                htmlFor="commit-description-field"
                style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}
              >
                Description (optional)
              </label>
              <textarea
                id="commit-description-field"
                data-testid="commit-description-input"
                rows={2}
                placeholder="Add extended context or rationale..."
                value={draft.description}
                onChange={(e) => setDescription(worktreePath, e.target.value)}
                onInput={(e) => setDescription(worktreePath, e.currentTarget.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
                    e.preventDefault();
                    void handleCommit();
                  }
                }}
                style={{
                  width: '100%',
                  padding: '6px 9px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12,
                  resize: 'vertical',
                  outline: 'none',
                }}
              />
            </div>

            {/* Amend checkbox & Submit Row */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  cursor: worktree.unborn || isReadyToComplete ? 'not-allowed' : 'pointer',
                  opacity: worktree.unborn || isReadyToComplete ? 0.5 : 1,
                }}
                title={
                  worktree.unborn
                    ? 'Cannot amend before the initial commit exists'
                    : isReadyToComplete
                      ? 'Cannot amend while completing an active merge or revert'
                      : 'Amend the most recent HEAD commit'
                }
              >
                <input
                  type="checkbox"
                  data-testid="commit-amend-checkbox"
                  disabled={worktree.unborn || isReadyToComplete || committing}
                  checked={isReadyToComplete ? false : draft.amend}
                  onChange={(e) => setAmend(worktreePath, e.target.checked)}
                />
                <span>Amend last commit</span>
                {checkingPushed && (
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    (checking upstream…)
                  </span>
                )}
              </label>

              <button
                type="button"
                className={`btn ${
                  draft.amend && headPushed ? 'btn-danger' : 'btn-primary'
                }`}
                data-testid="commit-submit-btn"
                disabled={!canCommit}
                onClick={() => void handleCommit()}
                style={{ padding: '5px 12px', fontSize: 12 }}
              >
                <GitCommitHorizontal size={13} />
                {committing
                  ? draft.amend
                    ? 'Amending…'
                    : isReadyToComplete
                      ? 'Completing…'
                      : 'Committing…'
                  : isReadyToComplete
                    ? worktree.conflictState.kind === 'merge'
                      ? 'Complete Merge'
                      : 'Complete Revert'
                    : draft.amend
                      ? 'Amend Commit'
                      : `Commit (${stagedFiles.length} staged)`}
              </button>
            </div>

            {/* Explicit Pushed-HEAD Rewrite Warning & Confirmation Gate (`FR-015`, `BR-001`) */}
            {draft.amend && headPushed && (
              <div
                role="alert"
                data-testid="amend-pushed-warning"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--warn-bg)',
                  border: '1px solid var(--warn-fg)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle
                    size={14}
                    style={{ color: 'var(--warn-fg)', flexShrink: 0 }}
                  />
                  <strong style={{ fontSize: 12, color: 'var(--warn-fg)' }}>
                    HEAD is already pushed to upstream — rewriting published history
                  </strong>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>
                  Commit{' '}
                  <code className="mono">{worktree.headShortSha ?? 'HEAD'}</code> is already
                  reachable from its upstream tracking branch. Amending replaces its commit
                  SHA and will require a <code className="mono">--force-with-lease</code>{' '}
                  push.
                </div>
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    color: 'var(--text-primary)',
                  }}
                >
                  <input
                    type="checkbox"
                    data-testid="amend-confirm-checkbox"
                    checked={amendConfirmed}
                    onChange={(e) => setAmendConfirmed(e.target.checked)}
                  />
                  <span>I understand amending rewrites pushed history</span>
                </label>
              </div>
            )}

            {/* Structured Error Output Panel (`FR-020`, `OBS-003`) */}
            {activeError && renderErrorPanel(activeError)}
          </div>
        </div>
      )}
    </div>
  );
}
