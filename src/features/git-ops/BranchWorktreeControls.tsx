import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Check,
  FolderOpen,
  GitBranch,
  GitFork,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import type { AppError, BranchInfo, WorktreeSummary } from '../../types/ipc';
import { normalizeAppError } from '../commit-drawer/commitStore';
import type { ConfirmModalRequest } from './ConfirmModals';

export interface BranchWorktreeControlsProps {
  worktree: WorktreeSummary;
  siblingWorktrees: WorktreeSummary[];
  initialTab?: 'branches' | 'worktrees';
  onMutated: () => void;
  onError: (err: AppError, retry?: () => Promise<void>) => void;
  onNotice: (msg: string) => void;
  onRequestConfirm: (
    req: ConfirmModalRequest,
    onConfirm: (opts?: { forceDeleteBranch?: boolean }) => Promise<void>
  ) => void;
  onOpenPath: (dirPath: string) => void;
  onClose: () => void;
}

export function BranchWorktreeControls({
  worktree,
  siblingWorktrees,
  initialTab = 'branches',
  onMutated,
  onError,
  onNotice,
  onRequestConfirm,
  onOpenPath,
  onClose,
}: BranchWorktreeControlsProps) {
  const [tab, setTab] = useState<'branches' | 'worktrees'>(initialTab);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [branchQuery, setBranchQuery] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchStart, setNewBranchStart] = useState('');

  const [newWtPath, setNewWtPath] = useState('');
  const [newWtBranch, setNewWtBranch] = useState('');
  const [newWtCreateBranch, setNewWtCreateBranch] = useState(true);
  const [busy, setBusy] = useState(false);

  const hasConflictBlock =
    worktree.conflictState.conflictedFiles.length > 0 ||
    worktree.conflictState.kind === 'merge' ||
    worktree.conflictState.kind === 'revert';

  const allWorktrees = useMemo(() => {
    const map = new Map<string, WorktreeSummary>();
    for (const wt of siblingWorktrees) {
      map.set(wt.path, wt);
    }
    if (!map.has(worktree.path)) {
      map.set(worktree.path, worktree);
    }
    return Array.from(map.values()).sort((a, b) =>
      Number(b.isMain) - Number(a.isMain) || a.name.localeCompare(b.name)
    );
  }, [siblingWorktrees, worktree]);

  const repoPath = useMemo(() => {
    const mainWt = allWorktrees.find((w) => w.isMain);
    return mainWt?.path ?? worktree.path;
  }, [allWorktrees, worktree.path]);

  const loadBranches = useCallback(async () => {
    setLoadingBranches(true);
    try {
      const list = await invoke<BranchInfo[]>('list_branches', {
        worktreePath: worktree.path,
      });
      setBranches(list ?? []);
    } catch (err) {
      onError(normalizeAppError(err), loadBranches);
    } finally {
      setLoadingBranches(false);
    }
  }, [worktree.path, onError]);

  useEffect(() => {
    void loadBranches();
  }, [loadBranches]);

  const filteredBranches = useMemo(() => {
    const needle = branchQuery.trim().toLowerCase();
    if (!needle) return branches;
    return branches.filter((b) => b.name.toLowerCase().includes(needle));
  }, [branches, branchQuery]);

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    const name = newBranchName.trim();
    if (!name || busy) return;
    setBusy(true);
    const startPoint = newBranchStart.trim() || null;
    const run = async () => {
      await invoke('create_branch', {
        worktreePath: worktree.path,
        name,
        startPoint,
      });
      setNewBranchName('');
      setNewBranchStart('');
      await loadBranches();
      onMutated();
      onNotice(`Created branch '${name}'`);
    };
    try {
      await run();
    } catch (err) {
      onError(normalizeAppError(err), run);
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchBranch = async (branchName: string) => {
    if (busy || hasConflictBlock) return;
    setBusy(true);
    const run = async () => {
      await invoke('switch_branch', {
        worktreePath: worktree.path,
        name: branchName,
      });
      await loadBranches();
      onMutated();
      onNotice(`Switched to branch '${branchName}'`);
    };
    try {
      await run();
    } catch (err) {
      onError(normalizeAppError(err), run);
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDeleteBranch = (branch: BranchInfo) => {
    onRequestConfirm(
      {
        kind: 'delete_branch',
        worktreePath: worktree.path,
        repoName: worktree.repoName,
        branchName: branch.name,
        merged: branch.merged,
        force: false,
      },
      async (opts) => {
        setBusy(true);
        try {
          await invoke('delete_branch', {
            worktreePath: worktree.path,
            name: branch.name,
            force: Boolean(opts?.forceDeleteBranch),
          });
          await loadBranches();
          onMutated();
          onNotice(`Deleted branch '${branch.name}'`);
        } finally {
          setBusy(false);
        }
      }
    );
  };

  const handleCreateWorktree = async (e: FormEvent) => {
    e.preventDefault();
    const cleanPath = newWtPath.trim();
    const cleanBranch = newWtBranch.trim();
    if (!cleanPath || !cleanBranch || busy) return;
    setBusy(true);
    const run = async () => {
      await invoke('create_worktree', {
        repoPath,
        newPath: cleanPath,
        branch: cleanBranch,
        createBranch: newWtCreateBranch,
      });
      setNewWtPath('');
      setNewWtBranch('');
      onMutated();
      onNotice(`Created linked worktree at ${cleanPath}`);
    };
    try {
      await run();
    } catch (err) {
      onError(normalizeAppError(err), run);
    } finally {
      setBusy(false);
    }
  };

  const handleRequestRemoveWorktree = (wt: WorktreeSummary) => {
    if (wt.isMain) {
      onRequestConfirm(
        {
          kind: 'remove_worktree_dirty',
          repoPath,
          repoName: worktree.repoName,
          dirtySummary: {
            worktreePath: wt.path,
            uncommittedCount: 0,
            untrackedCount: 0,
            unpushedCommits: 0,
            unmergedCommits: 0,
            isMain: true,
          },
        },
        async () => {}
      );
      return;
    }

    onRequestConfirm(
      {
        kind: 'remove_worktree_clean',
        repoPath,
        repoName: worktree.repoName,
        worktreePath: wt.path,
        branchLabel: wt.branch ?? wt.headShortSha,
      },
      async () => {
        setBusy(true);
        try {
          await invoke('remove_worktree', {
            repoPath,
            worktreePath: wt.path,
            forceConfirmed: false,
          });
          onMutated();
          onNotice(`Removed worktree '${wt.name}'`);
        } catch (err) {
          const appErr = normalizeAppError(err);
          if (appErr.code === 'DIRTY_WORKTREE_BLOCKED' && appErr.dirtySummary) {
            const summary = appErr.dirtySummary;
            // Escalate seamlessly to BR-004 Strong Confirmation Modal!
            onRequestConfirm(
              {
                kind: 'remove_worktree_dirty',
                repoPath,
                repoName: worktree.repoName,
                dirtySummary: summary,
              },
              async () => {
                setBusy(true);
                try {
                  await invoke('remove_worktree', {
                    repoPath,
                    worktreePath: wt.path,
                    forceConfirmed: true,
                  });
                  onMutated();
                  onNotice(`Force-removed linked worktree '${wt.name}'`);
                } finally {
                  setBusy(false);
                }
              }
            );
            return;
          }
          throw err;
        } finally {
          setBusy(false);
        }
      }
    );
  };

  return (
    <div
      data-testid="branch-worktree-panel"
      style={{
        width: 'min(480px, calc(100vw - 32px))',
        maxHeight: '66vh',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 11,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-strong)',
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.24)',
        overflow: 'hidden',
      }}
    >
      {/* Header & Tabs */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'inline-flex', gap: 6 }}>
          <button
            type="button"
            className={`btn ${tab === 'branches' ? 'btn-primary' : ''}`}
            data-testid="bw-tab-branches"
            onClick={() => setTab('branches')}
            style={{ padding: '3px 9px', fontSize: 11.5 }}
          >
            <GitBranch size={12} />
            Branches ({branches.length})
          </button>
          <button
            type="button"
            className={`btn ${tab === 'worktrees' ? 'btn-primary' : ''}`}
            data-testid="bw-tab-worktrees"
            onClick={() => setTab('worktrees')}
            style={{ padding: '3px 9px', fontSize: 11.5 }}
          >
            <GitFork size={12} />
            Worktrees ({allWorktrees.length})
          </button>
        </div>

        <div style={{ display: 'inline-flex', gap: 4 }}>
          <button
            type="button"
            className="btn"
            aria-label="Refresh branches"
            disabled={loadingBranches || busy}
            onClick={() => void loadBranches()}
            style={{ padding: '2px 6px' }}
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Close Branches and Worktrees panel"
            onClick={onClose}
            style={{ padding: '2px 6px' }}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {tab === 'branches' ? (
        <>
          <form
            onSubmit={(e) => void handleCreateBranch(e)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 12px',
              background: 'var(--bg-app)',
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                data-testid="branch-create-name"
                placeholder="New branch name (e.g. feat/my-change)"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                onInput={(e) => setNewBranchName(e.currentTarget.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-surface)',
                  fontSize: 12,
                }}
              />
              <input
                type="text"
                data-testid="branch-create-start"
                placeholder="Start ref (HEAD)"
                value={newBranchStart}
                onChange={(e) => setNewBranchStart(e.target.value)}
                onInput={(e) => setNewBranchStart(e.currentTarget.value)}
                style={{
                  width: 115,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-surface)',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="branch-create-submit"
                disabled={busy || newBranchName.trim().length === 0}
                style={{ padding: '5px 9px', fontSize: 11.5 }}
              >
                <Plus size={12} />
                Create
              </button>
            </div>
            <input
              type="text"
              data-testid="branch-search-input"
              placeholder="Filter branches…"
              value={branchQuery}
              onChange={(e) => setBranchQuery(e.target.value)}
              onInput={(e) => setBranchQuery(e.currentTarget.value)}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
                fontSize: 11.5,
              }}
            />
          </form>

          <div style={{ overflowY: 'auto', flex: 1 }}>
            {filteredBranches.length === 0 ? (
              <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>
                {loadingBranches ? 'Loading branches…' : 'No matching branches.'}
              </div>
            ) : (
              filteredBranches.map((b) => (
                <div
                  key={`${b.isRemote ? 'r' : 'l'}:${b.name}`}
                  data-testid={`branch-row-${b.name}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 12px',
                    borderBottom: '1px solid var(--border-subtle)',
                    background: b.isCurrent ? 'var(--bg-selected)' : 'transparent',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      {b.isCurrent && (
                        <Check size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      )}
                      <span
                        className="mono"
                        style={{ fontSize: 12, fontWeight: b.isCurrent ? 700 : 500 }}
                      >
                        {b.name}
                      </span>
                      {b.isRemote && (
                        <span className="badge" style={{ fontSize: 10 }}>
                          remote
                        </span>
                      )}
                      {b.merged && !b.isCurrent && (
                        <span className="badge badge-add" style={{ fontSize: 10 }}>
                          merged
                        </span>
                      )}
                      {b.ahead > 0 && (
                        <span className="badge badge-add mono" style={{ fontSize: 10 }}>
                          ↑{b.ahead}
                        </span>
                      )}
                      {b.behind > 0 && (
                        <span className="badge badge-warn mono" style={{ fontSize: 10 }}>
                          ↓{b.behind}
                        </span>
                      )}
                    </div>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {b.headSha.slice(0, 7)}
                      {b.upstream ? ` → ${b.upstream}` : ''}
                    </span>
                  </div>

                  <div style={{ display: 'inline-flex', gap: 5, flexShrink: 0 }}>
                    {!b.isCurrent && (
                      <button
                        type="button"
                        className="btn"
                        data-testid={`branch-switch-${b.name}`}
                        disabled={busy || hasConflictBlock}
                        title={
                          hasConflictBlock
                            ? 'Resolve active conflicts before switching branches'
                            : `Switch to ${b.name}`
                        }
                        onClick={() => void handleSwitchBranch(b.name)}
                        style={{ padding: '2px 8px', fontSize: 11 }}
                      >
                        Switch
                      </button>
                    )}
                    {!b.isCurrent && !b.isRemote && (
                      <button
                        type="button"
                        className="btn"
                        data-testid={`branch-delete-${b.name}`}
                        disabled={busy}
                        onClick={() => handleRequestDeleteBranch(b)}
                        style={{ padding: '2px 7px', fontSize: 11, color: 'var(--danger-fg)' }}
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      ) : (
        <>
          <form
            onSubmit={(e) => void handleCreateWorktree(e)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 12px',
              background: 'var(--bg-app)',
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <input
              type="text"
              data-testid="worktree-create-path"
              placeholder="New worktree path (e.g. ../repo-wt-feat)"
              value={newWtPath}
              onChange={(e) => setNewWtPath(e.target.value)}
              onInput={(e) => setNewWtPath(e.currentTarget.value)}
              style={{
                padding: '5px 8px',
                borderRadius: 6,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface)',
                fontSize: 12,
              }}
            />
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="text"
                data-testid="worktree-create-branch"
                placeholder="Branch name"
                value={newWtBranch}
                onChange={(e) => setNewWtBranch(e.target.value)}
                onInput={(e) => setNewWtBranch(e.currentTarget.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-surface)',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="worktree-create-submit"
                disabled={busy || !newWtPath.trim() || !newWtBranch.trim()}
                style={{ padding: '5px 9px', fontSize: 11.5 }}
              >
                <Plus size={12} />
                Add Worktree
              </button>
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="worktree-create-new-branch"
                checked={newWtCreateBranch}
                onChange={(e) => setNewWtCreateBranch(e.target.checked)}
              />
              <span>
                Create new branch (<code className="mono">-b</code>)
              </span>
            </label>
          </form>

          <div style={{ overflowY: 'auto', flex: 1 }}>
            {allWorktrees.map((wt) => (
              <div
                key={wt.id}
                data-testid={`worktree-row-${wt.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 12px',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: wt.id === worktree.id ? 'var(--bg-selected)' : 'transparent',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                      {wt.branch ?? wt.headShortSha ?? wt.name}
                    </span>
                    <span className={`badge ${wt.isMain ? '' : 'badge-add'}`} style={{ fontSize: 10 }}>
                      {wt.isMain ? 'Main' : 'Linked'}
                    </span>
                    {wt.dirtyFileCount > 0 && (
                      <span className="badge badge-warn mono" style={{ fontSize: 10 }}>
                        {wt.dirtyFileCount} dirty
                      </span>
                    )}
                  </div>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={wt.path}
                  >
                    {wt.path}
                  </span>
                </div>

                <div style={{ display: 'inline-flex', gap: 5, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn"
                    data-testid={`worktree-open-${wt.id}`}
                    onClick={() => onOpenPath(wt.path)}
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    title="Open worktree directory"
                  >
                    <FolderOpen size={11} />
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid={`worktree-remove-${wt.id}`}
                    disabled={busy || wt.isMain}
                    title={
                      wt.isMain
                        ? 'Main repository worktree cannot be deleted (BR-004)'
                        : `Remove linked worktree ${wt.name}`
                    }
                    onClick={() => handleRequestRemoveWorktree(wt)}
                    style={{
                      padding: '2px 7px',
                      fontSize: 11,
                      color: wt.isMain ? 'var(--text-muted)' : 'var(--danger-fg)',
                    }}
                  >
                    {wt.isMain ? <Shield size={11} /> : <Trash2 size={11} />}
                    {wt.isMain ? 'Protected' : 'Remove'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
