import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  GitBranch,
  History,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  AppError,
  DiffBundle,
  DiffFileEntry,
  StashEntry,
  WorktreeSummary,
} from '../../types/ipc';
import type { GitOpsOverlaysProps } from '../../types/slots';
import {
  buildHunkPatch,
  normalizeAppError,
  useCommitStore,
} from '../commit-drawer/commitStore';
import { hasActiveConflict, useRadarStore } from '../radar/radarStore';
import { BranchWorktreeControls } from './BranchWorktreeControls';
import {
  ConfirmModal,
  GitOpDiagnosticBanner,
  type ConfirmModalRequest,
} from './ConfirmModals';
import { ConflictBanner } from './ConflictBanner';
import { ExternalOpenMenu } from './ExternalOpenMenu';
import { StashPanel } from './StashPanel';

export type GitOpCustomEventDetail =
  | {
      type: 'discard_tracked_file';
      worktreePath: string;
      repoName: string;
      filePath: string;
      insertions?: number;
      deletions?: number;
      hasStagedHunks?: boolean;
    }
  | {
      type: 'discard_tracked_hunk';
      worktreePath: string;
      repoName: string;
      filePath: string;
      hunkHeader: string;
      patch: string;
      hasStagedHunks?: boolean;
    }
  | {
      type: 'discard_untracked_path';
      worktreePath: string;
      repoName: string;
      relPath: string;
      isDirectory?: boolean;
    }
  | {
      type: 'revert_commit';
      worktreePath: string;
      repoName: string;
      sha: string;
      subject?: string;
    };

type ActivePanel = 'none' | 'stashes' | 'branches' | 'discard' | 'revert';

interface PendingConfirmState {
  id: number;
  request: ConfirmModalRequest;
  onConfirm: (opts?: { forceDeleteBranch?: boolean }) => Promise<void>;
}

interface NoticeState {
  message: string;
  isError: boolean;
}

export function GitOpsOverlays({
  worktree,
  activeFile,
  onMutated,
  onOpenCommitDrawer,
}: GitOpsOverlaysProps) {
  const editors = useRadarStore((s) => s.editors);
  const defaultEditorId = useRadarStore((s) => s.defaultEditorId);
  const loadEditors = useRadarStore((s) => s.loadEditors);
  const reposById = useRadarStore((s) => s.reposById);
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);

  const setCommitSummary = useCommitStore((s) => s.setSummary);
  const setCommitDescription = useCommitStore((s) => s.setDescription);
  const setCommitAmend = useCommitStore((s) => s.setAmend);

  const [activePanel, setActivePanel] = useState<ActivePanel>('none');
  const [busy, setBusy] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState | null>(null);
  const [activeError, setActiveError] = useState<AppError | null>(null);
  const [retryAction, setRetryAction] = useState<(() => Promise<void>) | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  const [discardFiles, setDiscardFiles] = useState<DiffFileEntry[]>([]);
  const [discardLoading, setDiscardLoading] = useState(false);
  const [customUntrackedPath, setCustomUntrackedPath] = useState('');
  const [revertShaInput, setRevertShaInput] = useState('');

  const modalIdRef = useRef(0);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load external editors lazily only once a worktree is actually selected so cold start
  // (`NFR-001`) never blocks on synchronous `detect_external_editors` / `EnvResolver` probe.
  useEffect(() => {
    if (!worktree || editors.length > 0) return;
    void loadEditors();
  }, [worktree, editors.length, loadEditors]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const showNotice = useCallback((message: string, isError = false) => {
    setNotice({ message, isError });
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
    }, 4500);
  }, []);

  const reportError = useCallback((err: AppError, retry?: () => Promise<void>) => {
    setActiveError(err);
    setRetryAction(() => retry ?? null);
  }, []);

  const openConfirm = useCallback(
    (
      request: ConfirmModalRequest,
      onConfirm: (opts?: { forceDeleteBranch?: boolean }) => Promise<void>
    ) => {
      modalIdRef.current += 1;
      setPendingConfirm({
        id: modalIdRef.current,
        request,
        onConfirm,
      });
    },
    []
  );

  const handleConfirmSubmit = useCallback(
    async (opts?: { forceDeleteBranch?: boolean }) => {
      if (!pendingConfirm) return;
      const currentId = pendingConfirm.id;
      setConfirmBusy(true);
      setActiveError(null);
      try {
        await pendingConfirm.onConfirm(opts);
        if (modalIdRef.current === currentId) {
          setPendingConfirm(null);
        }
      } catch (err) {
        const appErr = normalizeAppError(err);
        reportError(appErr);
        if (modalIdRef.current === currentId) {
          setPendingConfirm(null);
        }
        if (appErr.code === 'MERGE_CONFLICT') {
          onMutated();
        }
      } finally {
        setConfirmBusy(false);
      }
    },
    [pendingConfirm, reportError, onMutated]
  );

  const triggerDiscardTrackedFile = useCallback(
    (params: {
      worktreePath: string;
      repoName: string;
      filePath: string;
      insertions?: number;
      deletions?: number;
      hasStagedHunks?: boolean;
    }) => {
      openConfirm(
        {
          kind: 'discard_tracked_file',
          ...params,
        },
        async () => {
          await invoke('discard_tracked_file', {
            worktreePath: params.worktreePath,
            filePath: params.filePath,
          });
          onMutated();
          showNotice(`Discarded unstaged changes in ${params.filePath}`);
        }
      );
    },
    [openConfirm, onMutated, showNotice]
  );

  const triggerDiscardTrackedHunk = useCallback(
    (params: {
      worktreePath: string;
      repoName: string;
      filePath: string;
      hunkHeader: string;
      patch: string;
      hasStagedHunks?: boolean;
    }) => {
      openConfirm(
        {
          kind: 'discard_tracked_hunk',
          ...params,
        },
        async () => {
          await invoke('discard_tracked_hunk', {
            worktreePath: params.worktreePath,
            patch: params.patch,
          });
          onMutated();
          showNotice(`Discarded hunk in ${params.filePath}`);
        }
      );
    },
    [openConfirm, onMutated, showNotice]
  );

  const triggerDiscardUntrackedPath = useCallback(
    (params: {
      worktreePath: string;
      repoName: string;
      relPath: string;
      isDirectory?: boolean;
    }) => {
      openConfirm(
        {
          kind: 'discard_untracked_path',
          ...params,
        },
        async () => {
          await invoke('discard_untracked_path', {
            worktreePath: params.worktreePath,
            relPath: params.relPath,
          });
          onMutated();
          showNotice(`Moved '${params.relPath}' to macOS Trash`);
        }
      );
    },
    [openConfirm, onMutated, showNotice]
  );

  const triggerRevertCommit = useCallback(
    (params: {
      worktreePath: string;
      repoName: string;
      sha: string;
      subject?: string;
    }) => {
      openConfirm(
        {
          kind: 'revert_commit',
          ...params,
        },
        async () => {
          await invoke('revert_commit', {
            worktreePath: params.worktreePath,
            sha: params.sha,
          });
          onMutated();
          showNotice(`Reverted commit ${params.sha.slice(0, 7)}`);
        }
      );
    },
    [openConfirm, onMutated, showNotice]
  );

  // Listen for custom `wa-diff:git-op` events dispatched from CommitDrawer or Diff views.
  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<GitOpCustomEventDetail>;
      const detail = custom.detail;
      if (!detail) return;
      if (detail.type === 'discard_tracked_file') {
        triggerDiscardTrackedFile(detail);
      } else if (detail.type === 'discard_tracked_hunk') {
        triggerDiscardTrackedHunk(detail);
      } else if (detail.type === 'discard_untracked_path') {
        triggerDiscardUntrackedPath(detail);
      } else if (detail.type === 'revert_commit') {
        triggerRevertCommit(detail);
      }
    };
    window.addEventListener('wa-diff:git-op', handler);
    return () => window.removeEventListener('wa-diff:git-op', handler);
  }, [
    triggerDiscardTrackedFile,
    triggerDiscardTrackedHunk,
    triggerDiscardUntrackedPath,
    triggerRevertCommit,
  ]);

  const siblingWorktrees = useMemo(() => {
    if (!worktree) return [];
    const repo = reposById[worktree.repoId];
    if (!repo) return [worktree];
    const resolved = repo.worktreeIds
      .map((id) => byWorktreeId[id])
      .filter((w): w is WorktreeSummary => Boolean(w));
    return resolved.length > 0 ? resolved : [worktree];
  }, [worktree, reposById, byWorktreeId]);

  const loadDiscardableFiles = useCallback(async () => {
    if (!worktree) return;
    setDiscardLoading(true);
    try {
      const bundle = await invoke<DiffBundle>('get_worktree_diff', {
        worktreePath: worktree.path,
        scope: { kind: 'uncommitted' },
      });
      const list = (bundle.files ?? []).filter(
        (f) => f.unstaged || f.status === 'untracked'
      );
      setDiscardFiles(list);
    } catch (err) {
      reportError(normalizeAppError(err), loadDiscardableFiles);
    } finally {
      setDiscardLoading(false);
    }
  }, [worktree, reportError]);

  useEffect(() => {
    if (activePanel === 'discard' && worktree) {
      void loadDiscardableFiles();
    }
  }, [activePanel, worktree, loadDiscardableFiles]);

  const runRemoteOp = useCallback(
    async (
      cmd: 'git_fetch' | 'git_pull' | 'git_push',
      forceWithLease = false
    ) => {
      if (!worktree) return;
      setBusy(true);
      setActiveError(null);
      const run = async () => {
        if (cmd === 'git_push') {
          await invoke('git_push', {
            worktreePath: worktree.path,
            forceWithLease,
          });
        } else {
          await invoke(cmd, { worktreePath: worktree.path });
        }
        onMutated();
        if (cmd === 'git_fetch') showNotice(`Fetched remote updates for ${worktree.repoName}`);
        if (cmd === 'git_pull') showNotice(`Pulled updates for ${worktree.repoName}`);
        if (cmd === 'git_push') {
          showNotice(
            forceWithLease
              ? `Pushed ${worktree.branch ?? 'HEAD'} with --force-with-lease`
              : `Pushed ${worktree.branch ?? 'HEAD'} to remote`
          );
        }
      };

      try {
        await run();
      } catch (err) {
        const appErr = normalizeAppError(err);
        reportError(appErr, () => runRemoteOp(cmd, forceWithLease));
        if (appErr.code === 'MERGE_CONFLICT') {
          onMutated();
        }
      } finally {
        setBusy(false);
      }
    },
    [worktree, onMutated, showNotice, reportError]
  );

  const handleOpenForcePushLease = () => {
    if (!worktree) return;
    const branch = worktree.branch ?? worktree.headShortSha ?? 'HEAD';
    openConfirm(
      {
        kind: 'force_push_lease',
        worktreePath: worktree.path,
        repoName: worktree.repoName,
        branch,
        remoteBranch: `origin/${branch}`,
        ahead: worktree.ahead,
        behind: worktree.behind,
      },
      async () => {
        await invoke('git_push', {
          worktreePath: worktree.path,
          forceWithLease: true,
        });
        onMutated();
        showNotice(`Pushed ${branch} with --force-with-lease`);
      }
    );
  };

  const handleOpenExternalPath = useCallback(
    async (targetPath: string, editorId?: string) => {
      const available = editors.filter((e) => e.available);
      const chosen =
        (editorId ? available.find((e) => e.id === editorId) : undefined) ??
        (defaultEditorId
          ? available.find((e) => e.id === defaultEditorId)
          : undefined) ??
        available.find((e) => e.kind === 'editor') ??
        available[0];

      if (!chosen) {
        showNotice('No installed external editor detected on this Mac.', true);
        return;
      }

      try {
        await invoke('open_in_external_tool', {
          editorId: chosen.id,
          targetPath,
          line: null,
        });
        showNotice(`Opened in ${chosen.name}`);
      } catch (err) {
        showNotice(normalizeAppError(err).message, true);
      }
    },
    [editors, defaultEditorId, showNotice]
  );

  const handleOpenTerminal = useCallback(
    async (dirPath: string) => {
      const available = editors.filter((e) => e.available);
      const term =
        available.find((e) => e.id === 'iterm2') ??
        available.find((e) => e.id === 'terminal') ??
        available.find((e) => e.kind === 'terminal');

      if (!term) {
        showNotice('No external terminal app detected on this Mac.', true);
        return;
      }

      try {
        await invoke('open_in_external_tool', {
          editorId: term.id,
          targetPath: dirPath,
          line: null,
        });
        showNotice(`Opened ${term.name}`);
      } catch (err) {
        showNotice(normalizeAppError(err).message, true);
      }
    },
    [editors, showNotice]
  );

  const handleOpenFinderOrFolder = useCallback(
    async (dirPath: string) => {
      const available = editors.filter((e) => e.available);
      const finder =
        available.find((e) => e.id === 'finder') ??
        available.find((e) => e.kind === 'finder') ??
        available[0];
      if (!finder) {
        showNotice('Finder launcher is unavailable.', true);
        return;
      }
      try {
        await invoke('open_in_external_tool', {
          editorId: finder.id,
          targetPath: dirPath,
          line: null,
        });
        showNotice(`Opened ${dirPath} in ${finder.name}`);
      } catch (err) {
        showNotice(normalizeAppError(err).message, true);
      }
    },
    [editors, showNotice]
  );

  const handleRequestAbortConflict = useCallback(
    (conflictKind: 'merge' | 'revert') => {
      if (!worktree) return;
      openConfirm(
        {
          kind: 'abort_conflict',
          worktreePath: worktree.path,
          repoName: worktree.repoName,
          conflictKind,
          conflictedCount: worktree.conflictState.conflictedFiles.length,
        },
        async () => {
          await invoke('abort_conflict', { worktreePath: worktree.path });
          onMutated();
          showNotice(
            conflictKind === 'merge' ? 'Aborted active merge' : 'Aborted active revert'
          );
        }
      );
    },
    [worktree, openConfirm, onMutated, showNotice]
  );

  const handleCompleteConflict = useCallback(() => {
    if (!worktree) return;
    const prepared = worktree.conflictState.preparedMessage;
    const existingDraft = useCommitStore.getState().getDraft(worktree.path);
    if (prepared && existingDraft.summary.trim().length === 0) {
      const [firstLine, ...rest] = prepared.split('\n');
      setCommitSummary(worktree.path, firstLine.trim());
      const body = rest.join('\n').trim();
      if (body) {
        setCommitDescription(worktree.path, body);
      }
    }
    setCommitAmend(worktree.path, false);
    onOpenCommitDrawer();
  }, [worktree, setCommitSummary, setCommitDescription, setCommitAmend, onOpenCommitDrawer]);

  const handleRequestDropStash = useCallback(
    (entry: StashEntry, onConfirmDrop: () => Promise<void>) => {
      if (!worktree) return;
      openConfirm(
        {
          kind: 'stash_drop',
          worktreePath: worktree.path,
          repoName: worktree.repoName,
          index: entry.index,
          refName: entry.refName,
          message: entry.message,
        },
        onConfirmDrop
      );
    },
    [worktree, openConfirm]
  );

  const handleRevertFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!worktree) return;
    const sha = revertShaInput.trim();
    if (!sha) return;
    setActivePanel('none');
    setRevertShaInput('');
    triggerRevertCommit({
      worktreePath: worktree.path,
      repoName: worktree.repoName,
      sha,
    });
  };

  const handleCustomUntrackedDiscard = (e: FormEvent) => {
    e.preventDefault();
    if (!worktree) return;
    const relPath = customUntrackedPath.trim();
    if (!relPath) return;
    setActivePanel('none');
    setCustomUntrackedPath('');
    triggerDiscardUntrackedPath({
      worktreePath: worktree.path,
      repoName: worktree.repoName,
      relPath,
      isDirectory: relPath.endsWith('/'),
    });
  };

  const hasUnresolvedConflicts = Boolean(
    worktree && worktree.conflictState.conflictedFiles.length > 0
  );
  const showConflictBanner = Boolean(worktree && hasActiveConflict(worktree));

  const activeFileUnstagedHunks = useMemo(
    () => (activeFile ? activeFile.hunks.filter((h) => !h.staged) : []),
    [activeFile]
  );

  return (
    <>
      {/* Top-Right Stack: Conflict Banner (`FR-019`) + Diagnostic Error Banner (`FR-020`, `OBS-003`) + Toast Notice */}
      {(worktree && showConflictBanner) || activeError || notice ? (
        <div
          style={{
            position: 'fixed',
            top: 50,
            left: 312,
            right: 16,
            zIndex: 46,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            pointerEvents: 'none',
          }}
        >
          {worktree && showConflictBanner && (
            <div style={{ pointerEvents: 'auto' }}>
              <ConflictBanner
                worktree={worktree}
                defaultEditorId={defaultEditorId}
                editors={editors}
                busy={busy || confirmBusy}
                onOpenExternal={(target, editorId) =>
                  void handleOpenExternalPath(target, editorId)
                }
                onOpenTerminal={(dir) => void handleOpenTerminal(dir)}
                onRequestAbort={handleRequestAbortConflict}
                onCompleteConflict={handleCompleteConflict}
              />
            </div>
          )}

          {activeError && (
            <div
              data-testid="git-ops-diagnostic-banner"
              style={{
                alignSelf: 'flex-end',
                width: 'min(520px, 100%)',
                pointerEvents: 'auto',
              }}
            >
              <GitOpDiagnosticBanner
                error={activeError}
                busy={busy}
                onRetry={
                  retryAction
                    ? () => {
                        const fn = retryAction;
                        setActiveError(null);
                        void fn();
                      }
                    : undefined
                }
                onDismiss={() => {
                  setActiveError(null);
                  setRetryAction(null);
                }}
              />
            </div>
          )}

          {notice && !activeError && (
            <div
              role="status"
              data-testid="git-ops-notice"
              style={{
                alignSelf: 'flex-end',
                pointerEvents: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 11px',
                borderRadius: 8,
                background: notice.isError ? 'var(--danger-bg)' : 'var(--bg-surface)',
                border: notice.isError
                  ? '1px solid var(--danger-fg)'
                  : '1px solid var(--border-strong)',
                color: notice.isError ? 'var(--danger-fg)' : 'var(--text-primary)',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16)',
                fontSize: 12,
              }}
            >
              {!notice.isError && (
                <CheckCircle2 size={14} style={{ color: 'var(--add-fg)', flexShrink: 0 }} />
              )}
              <span>{notice.message}</span>
              <button
                type="button"
                aria-label="Dismiss notice"
                onClick={() => setNotice(null)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  padding: 0,
                  display: 'inline-flex',
                }}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* Floating Popover Panels (Stashes / Branches & Worktrees / Discard / Revert) */}
      {worktree && activePanel !== 'none' && (
        <div
          style={{
            position: 'fixed',
            right: 16,
            bottom: 52,
            zIndex: 48,
          }}
        >
          {activePanel === 'stashes' && (
            <StashPanel
              worktree={worktree}
              onMutated={onMutated}
              onError={reportError}
              onNotice={(m) => showNotice(m)}
              onRequestDropConfirm={handleRequestDropStash}
              onClose={() => setActivePanel('none')}
            />
          )}

          {activePanel === 'branches' && (
            <BranchWorktreeControls
              worktree={worktree}
              siblingWorktrees={siblingWorktrees}
              onMutated={onMutated}
              onError={reportError}
              onNotice={(m) => showNotice(m)}
              onRequestConfirm={openConfirm}
              onOpenPath={(dir) => void handleOpenFinderOrFolder(dir)}
              onClose={() => setActivePanel('none')}
            />
          )}

          {activePanel === 'discard' && (
            <div
              data-testid="discard-panel"
              style={{
                width: 'min(440px, calc(100vw - 32px))',
                maxHeight: '60vh',
                display: 'flex',
                flexDirection: 'column',
                borderRadius: 11,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-strong)',
                boxShadow: '0 16px 40px rgba(0, 0, 0, 0.24)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '9px 12px',
                  background: 'var(--bg-surface-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Trash2 size={14} style={{ color: 'var(--danger-fg)' }} />
                  <strong style={{ fontSize: 12.5 }}>Safe Discard (FR-016)</strong>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label="Close Discard panel"
                  onClick={() => setActivePanel('none')}
                  style={{ padding: '2px 6px' }}
                >
                  <X size={12} />
                </button>
              </div>

              {activeFile && activeFileUnstagedHunks.length > 0 && (
                <div
                  style={{
                    padding: '8px 12px',
                    borderBottom: '1px solid var(--border-subtle)',
                    background: 'var(--bg-app)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Active file unstaged hunks ({activeFile.path})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {activeFileUnstagedHunks.map((hunk) => (
                      <button
                        key={hunk.index}
                        type="button"
                        className="btn"
                        data-testid={`discard-active-hunk-${hunk.index}`}
                        onClick={() => {
                          const patch = buildHunkPatch(activeFile, hunk);
                          setActivePanel('none');
                          triggerDiscardTrackedHunk({
                            worktreePath: worktree.path,
                            repoName: worktree.repoName,
                            filePath: activeFile.path,
                            hunkHeader: hunk.header,
                            patch,
                            hasStagedHunks: activeFile.staged,
                          });
                        }}
                        style={{ padding: '2px 7px', fontSize: 11, color: 'var(--danger-fg)' }}
                      >
                        Discard Hunk #{hunk.index + 1}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ overflowY: 'auto', flex: 1 }}>
                {discardLoading ? (
                  <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>
                    Loading uncommitted files…
                  </div>
                ) : discardFiles.length === 0 ? (
                  <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>
                    No unstaged or untracked files in {worktree.name}.
                  </div>
                ) : (
                  discardFiles.map((file) => {
                    const isUntracked = file.status === 'untracked';
                    return (
                      <div
                        key={file.path}
                        data-testid={`discard-row-${file.path}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 12px',
                          borderBottom: '1px solid var(--border-subtle)',
                          fontSize: 12,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span
                            className={`badge mono ${
                              isUntracked ? 'badge-warn' : 'badge-del'
                            }`}
                            style={{ fontSize: 10 }}
                          >
                            {isUntracked ? 'Untracked' : file.staged ? 'Partial' : 'Tracked'}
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
                        <button
                          type="button"
                          className="btn"
                          data-testid={`discard-item-btn-${file.path}`}
                          onClick={() => {
                            setActivePanel('none');
                            if (isUntracked) {
                              triggerDiscardUntrackedPath({
                                worktreePath: worktree.path,
                                repoName: worktree.repoName,
                                relPath: file.path,
                              });
                            } else {
                              triggerDiscardTrackedFile({
                                worktreePath: worktree.path,
                                repoName: worktree.repoName,
                                filePath: file.path,
                                insertions: file.insertions,
                                deletions: file.deletions,
                                hasStagedHunks: file.staged,
                              });
                            }
                          }}
                          style={{
                            padding: '2px 8px',
                            fontSize: 11,
                            color: 'var(--danger-fg)',
                            flexShrink: 0,
                          }}
                        >
                          {isUntracked ? 'Move to Trash' : 'Discard'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <form
                onSubmit={handleCustomUntrackedDiscard}
                style={{
                  display: 'flex',
                  gap: 6,
                  padding: '8px 12px',
                  background: 'var(--bg-app)',
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <input
                  type="text"
                  data-testid="discard-untracked-dir-input"
                  placeholder="Untracked file or dir path to Trash…"
                  value={customUntrackedPath}
                  onChange={(e) => setCustomUntrackedPath(e.target.value)}
                  onInput={(e) => setCustomUntrackedPath(e.currentTarget.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-surface)',
                    fontSize: 11.5,
                  }}
                />
                <button
                  type="submit"
                  className="btn"
                  data-testid="discard-untracked-dir-submit"
                  disabled={!customUntrackedPath.trim()}
                  style={{ padding: '4px 8px', fontSize: 11 }}
                >
                  Trash Path
                </button>
              </form>
            </div>
          )}

          {activePanel === 'revert' && (
            <form
              data-testid="revert-commit-panel"
              onSubmit={handleRevertFormSubmit}
              style={{
                width: 'min(380px, calc(100vw - 32px))',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: 12,
                borderRadius: 11,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-strong)',
                boxShadow: '0 16px 40px rgba(0, 0, 0, 0.24)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Undo2 size={14} style={{ color: 'var(--accent)' }} />
                  <strong style={{ fontSize: 12.5 }}>Revert Commit</strong>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label="Close Revert panel"
                  onClick={() => setActivePanel('none')}
                  style={{ padding: '2px 6px' }}
                >
                  <X size={12} />
                </button>
              </div>
              <input
                type="text"
                data-testid="revert-sha-input"
                placeholder="Commit SHA or ref (e.g. HEAD or a1b2c3d)"
                value={revertShaInput}
                onChange={(e) => setRevertShaInput(e.target.value)}
                onInput={(e) => setRevertShaInput(e.currentTarget.value)}
                style={{
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12,
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setActivePanel('none')}
                  style={{ padding: '4px 9px', fontSize: 11.5 }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  data-testid="revert-sha-submit"
                  disabled={!revertShaInput.trim()}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                >
                  Continue…
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Floating Compact Single-Row Git Ops Toolbar */}
      {worktree && (
        <div
          data-testid="git-ops-toolbar"
          style={{
            position: 'fixed',
            right: 16,
            bottom: 10,
            zIndex: 42,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 7px',
            borderRadius: 9,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-strong)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16)',
            maxWidth: 'calc(100vw - 320px)',
            whiteSpace: 'nowrap',
          }}
        >
          <button
            type="button"
            className="btn"
            data-testid="git-op-fetch"
            disabled={busy}
            onClick={() => void runRemoteOp('git_fetch')}
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <RefreshCw size={11} />
            Fetch
          </button>

          <button
            type="button"
            className="btn"
            data-testid="git-op-pull"
            disabled={busy || hasUnresolvedConflicts}
            title={
              hasUnresolvedConflicts
                ? 'Resolve conflicts before pulling'
                : 'Pull from remote'
            }
            onClick={() => void runRemoteOp('git_pull')}
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <ArrowDown size={11} />
            Pull
            {worktree.behind > 0 && (
              <span className="badge badge-warn mono" style={{ fontSize: 9.5, padding: '0 4px' }}>
                {worktree.behind}
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn"
            data-testid="git-op-push"
            disabled={busy || hasUnresolvedConflicts}
            title={
              hasUnresolvedConflicts
                ? 'Resolve conflicts before pushing'
                : 'Push to remote'
            }
            onClick={() => void runRemoteOp('git_push', false)}
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <ArrowUp size={11} />
            Push
            {worktree.ahead > 0 && (
              <span className="badge badge-add mono" style={{ fontSize: 9.5, padding: '0 4px' }}>
                {worktree.ahead}
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn"
            data-testid="git-op-force-push-lease"
            disabled={busy || hasUnresolvedConflicts}
            title="Push with --force-with-lease (requires strong confirmation; bare --force prohibited)"
            onClick={handleOpenForcePushLease}
            style={{ padding: '3px 7px', fontSize: 11, gap: 4, color: 'var(--warn-fg)' }}
          >
            <ShieldAlert size={11} />
            Force Lease
          </button>

          <span
            aria-hidden="true"
            style={{ width: 1, height: 16, background: 'var(--border-subtle)', margin: '0 1px' }}
          />

          <button
            type="button"
            className={`btn ${activePanel === 'discard' ? 'btn-primary' : ''}`}
            data-testid="git-op-discard-btn"
            disabled={busy}
            onClick={() =>
              setActivePanel((p) => (p === 'discard' ? 'none' : 'discard'))
            }
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <Trash2 size={11} />
            Discard
          </button>

          <button
            type="button"
            className={`btn ${activePanel === 'revert' ? 'btn-primary' : ''}`}
            data-testid="git-op-revert-btn"
            disabled={busy || hasUnresolvedConflicts}
            onClick={() =>
              setActivePanel((p) => (p === 'revert' ? 'none' : 'revert'))
            }
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <History size={11} />
            Revert
          </button>

          <button
            type="button"
            className={`btn ${activePanel === 'stashes' ? 'btn-primary' : ''}`}
            data-testid="git-op-stashes-btn"
            disabled={busy}
            onClick={() =>
              setActivePanel((p) => (p === 'stashes' ? 'none' : 'stashes'))
            }
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <Archive size={11} />
            Stashes
          </button>

          <button
            type="button"
            className={`btn ${activePanel === 'branches' ? 'btn-primary' : ''}`}
            data-testid="git-op-branches-btn"
            disabled={busy}
            onClick={() =>
              setActivePanel((p) => (p === 'branches' ? 'none' : 'branches'))
            }
            style={{ padding: '3px 7px', fontSize: 11, gap: 4 }}
          >
            <GitBranch size={11} />
            Branches
          </button>

          <span
            aria-hidden="true"
            style={{ width: 1, height: 16, background: 'var(--border-subtle)', margin: '0 1px' }}
          />

          <ExternalOpenMenu
            worktree={worktree}
            activeFile={activeFile}
            onNotice={showNotice}
          />
        </div>
      )}

      {/* HIL Normal & Strong Confirmation Modal */}
      <ConfirmModal
        request={pendingConfirm?.request ?? null}
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null);
        }}
        onConfirm={(opts) => void handleConfirmSubmit(opts)}
      />
    </>
  );
}
