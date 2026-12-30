import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  AppError,
  BranchInfo,
  DiffBundle,
  DiffFileEntry,
  ExternalEditor,
  StashEntry,
  WorktreeSummary,
} from '../../types/ipc';

// Register happy-dom globals BEFORE importing React / @testing-library/react, and backfill
// all DOM constructors needed across multi-file `bun test src/` execution.
const activeWin =
  typeof window !== 'undefined' && 'document' in window
    ? (window as unknown as Window)
    : new Window();
Object.assign(globalThis, {
  window: activeWin,
  document: activeWin.document,
  navigator: activeWin.navigator,
  localStorage: activeWin.localStorage,
  HTMLElement: activeWin.HTMLElement,
  HTMLInputElement: activeWin.HTMLInputElement,
  HTMLTextAreaElement: activeWin.HTMLTextAreaElement,
  HTMLSelectElement: activeWin.HTMLSelectElement,
  HTMLButtonElement: activeWin.HTMLButtonElement,
  Element: activeWin.Element,
  Node: activeWin.Node,
  Event: activeWin.Event,
  CustomEvent: activeWin.CustomEvent,
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  customElements: activeWin.customElements,
});

const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

function typeIntoField(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.input(element, { target: { value } });
}

type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => null;

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { GitOpsOverlays } = await import('./GitOpsOverlays');
const { WorkbenchTopbar } = await import('../diff/ScopeBar');
const { CommitGraphView } = await import('../graph/CommitGraphView');
const { DiffWorkbench } = await import('../diff/DiffWorkbench');
const { useDiffStore } = await import('../diff/diffStore');
function GitWorkbench({worktree, onMutated, onOpenCommitDrawer, diff = false}: {
  worktree: WorktreeSummary;
  onMutated: () => void;
  onOpenCommitDrawer: () => void;
  diff?: boolean;
}) {
  const props = {
    worktree, mode: 'diff' as const, scope: {kind: 'uncommitted' as const},
    onScopeChange: () => {}, onModeChange: () => {}, onRequestRefresh: onMutated,
  };
  return <>
    <WorkbenchTopbar {...props} onSelectWorktree={() => {}} onToggleNotes={() => {}} openNoteCount={0} />
    {diff && <DiffWorkbench {...props} hideInternalTopbar />}
    <GitOpsOverlays worktree={worktree} onMutated={onMutated} onOpenCommitDrawer={onOpenCommitDrawer} />
  </>;
}
const { ExternalOpenMenu } = await import('./ExternalOpenMenu');
const { CommitDrawer } = await import('../commit-drawer/CommitDrawer');
const { useCommitStore } = await import('../commit-drawer/commitStore');
const { useRadarStore } = await import('../radar/radarStore');

const SAMPLE_EDITORS: ExternalEditor[] = [
  {
    id: 'intellij-idea',
    name: 'IntelliJ IDEA',
    appPath: '/Applications/IntelliJ IDEA.app',
    cliPath: '/Applications/IntelliJ IDEA.app/Contents/MacOS/idea',
    kind: 'editor',
    available: true,
  },
  {
    id: 'vscode',
    name: 'Visual Studio Code',
    appPath: '/Applications/Visual Studio Code.app',
    cliPath: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    kind: 'editor',
    available: true,
  },
  {
    id: 'iterm2',
    name: 'iTerm 2',
    appPath: '/Applications/iTerm.app',
    kind: 'terminal',
    available: true,
  },
  {
    id: 'finder',
    name: 'Finder',
    appPath: '/System/Library/CoreServices/Finder.app',
    kind: 'finder',
    available: true,
  },
];

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-main',
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    name: 'wa-diff',
    path: '/tmp/repo-01',
    isMain: true,
    branch: 'feat/task-009',
    headShortSha: 'abc1234',
    detached: false,
    unborn: false,
    dirtyFileCount: 2,
    stagedCount: 1,
    unstagedCount: 1,
    untrackedCount: 1,
    insertions: 10,
    deletions: 3,
    ahead: 2,
    behind: 1,
    openNoteCount: 0,
    outdatedNoteCount: 0,
    conflictState: {
      kind: 'none',
      conflictedFiles: [],
      readyToComplete: false,
      canAbort: false,
    },
    missingOnDisk: false,
    isLocalVolume: true,
    manualRefreshOnly: false,
    hasSubmodules: false,
    lastRefreshedAt: '2026-12-26T08:00:00Z',
    ...overrides,
  };
}

function makeDiffFile(path: string, overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    worktreeId: 'wt-main',
    worktreePath: '/tmp/repo-01',
    worktreeName: 'wa-diff',
    branchOrSha: 'feat/task-009',
    path,
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 4,
    deletions: 1,
    byteSize: 320,
    lineCount: 12,
    diffSha256: `sha-${path}`,
    hunks: [],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

function makeBundle(files: DiffFileEntry[]): DiffBundle {
  return {
    scopeKey: 'uncommitted',
    files,
    totalInsertions: files.reduce((a, f) => a + f.insertions, 0),
    totalDeletions: files.reduce((a, f) => a + f.deletions, 0),
    viewedCount: 0,
    totalFiles: files.length,
  };
}

beforeEach(() => {
  useCommitStore.getState().reset();
  useDiffStore.getState().reset();
  useRadarStore.getState().reset();
  invokeSpy.mockClear();

  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args),
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  };

  mockInvokeImpl = async (cmd) => {
    if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
    if (cmd === 'get_worktree_diff') return makeBundle([]);
    if (cmd === 'list_stashes') return [];
    if (cmd === 'list_branches') return [];
    if (cmd === 'check_head_pushed') return false;
    return null;
  };
});

afterEach(() => {
  cleanup();
  const winRecord = window as unknown as Record<string, unknown>;
  if (prevTauriInternals === undefined) {
    delete winRecord.__TAURI_INTERNALS__;
  } else {
    winRecord.__TAURI_INTERNALS__ = prevTauriInternals;
  }
});

describe('Normal vs Strong Confirmation Modals (BR-001, BR-002, BR-003, FR-016, FR-017)', () => {
  it('gates tracked partial-stage discard and untracked Trash discard behind normal confirmation modals', async () => {
    const partialTracked = makeDiffFile('src/ops.rs', {
      staged: true,
      unstaged: true,
      status: 'modified',
    });
    const untracked = makeDiffFile('scratch-note.txt', {
      staged: false,
      unstaged: false,
      status: 'untracked',
    });

    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    mockInvokeImpl = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'get_worktree_diff') return makeBundle([partialTracked, untracked]);
      return null;
    };

    const onMutated = mock(() => undefined);
    const view = render(
      <GitWorkbench diff
        worktree={makeWorktree()}
        onMutated={onMutated}
        onOpenCommitDrawer={() => undefined}
      />
    );

    // Open Discard panel -> pick partially-staged tracked file -> verify staged-intact notice
    fireEvent.click(await view.findByTestId('file-menu-src/ops.rs'));
    await waitFor(() =>
      expect(view.getByTestId('discard-item-btn-src/ops.rs')).toBeTruthy()
    );
    fireEvent.click(view.getByTestId('discard-item-btn-src/ops.rs'));

    const modal = view.getByTestId('confirm-modal');
    expect(modal.getAttribute('data-confirm-tier')).toBe('normal');
    expect(view.getByTestId('confirm-partial-staged-notice').textContent).toContain(
      '已暂存的 Hunk 会保留'
    );

    // Canceling does NOT invoke discard_tracked_file
    fireEvent.click(view.getByTestId('confirm-modal-cancel'));
    expect(view.queryByTestId('confirm-modal')).toBeNull();
    expect(calls.filter((c) => c.cmd === 'discard_tracked_file')).toHaveLength(0);

    // Confirming invokes discard_tracked_file
    fireEvent.click(await view.findByTestId('file-menu-src/ops.rs'));
    await waitFor(() =>
      expect(view.getByTestId('discard-item-btn-src/ops.rs')).toBeTruthy()
    );
    fireEvent.click(view.getByTestId('discard-item-btn-src/ops.rs'));
    fireEvent.click(view.getByTestId('confirm-modal-submit'));

    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === 'discard_tracked_file')).toHaveLength(1)
    );
    expect(calls.find((c) => c.cmd === 'discard_tracked_file')?.args).toEqual({
      worktreePath: '/tmp/repo-01',
      filePath: 'src/ops.rs',
    });

    // Untracked file -> displays macOS Trash BR-003 notice -> confirms -> discard_untracked_path
    fireEvent.click(await view.findByTestId('file-menu-scratch-note.txt'));
    await waitFor(() =>
      expect(view.getByTestId('discard-item-btn-scratch-note.txt')).toBeTruthy()
    );
    fireEvent.click(view.getByTestId('discard-item-btn-scratch-note.txt'));

    expect(view.getByTestId('confirm-macos-trash-notice').textContent).toContain(
      'macOS 废纸篓中恢复'
    );
    fireEvent.click(view.getByTestId('confirm-modal-submit'));

    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === 'discard_untracked_path')).toHaveLength(1)
    );
    expect(calls.find((c) => c.cmd === 'discard_untracked_path')?.args).toEqual({
      worktreePath: '/tmp/repo-01',
      relPath: 'scratch-note.txt',
    });
  });

  it('requires strong confirmation with impact summary for --force-with-lease push (BR-002)', async () => {
    const pushCalls: Array<{ worktreePath: string; forceWithLease: boolean }> = [];
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'list_branches') return [
        { isCurrent: true, name: 'feat/rewrite', headSha: 'abc', upstream: 'origin/feat/rewrite', ahead: 3, behind: 2 },
        { isRemote: true, name: 'origin/feat/rewrite', headSha: 'def' },
      ];
      if (cmd === 'git_push') {
        pushCalls.push({
          worktreePath: String(args?.worktreePath ?? ''),
          forceWithLease: Boolean(args?.forceWithLease),
        });
        return null;
      }
      return null;
    };

    const view = render(
      <GitWorkbench
        worktree={makeWorktree({ branch: 'feat/rewrite', ahead: 3, behind: 2 })}
        onMutated={() => undefined}
        onOpenCommitDrawer={() => undefined}
      />
    );

    fireEvent.click(view.getByTestId('sync-dropdown'));
    await act(async () => {
      fireEvent.click(view.getByTestId('git-op-force-push-lease'));
    });

    const modal = view.getByTestId('confirm-modal');
    expect(modal.getAttribute('data-confirm-tier')).toBe('strong');
    expect(view.getByTestId('strong-confirm-impact').textContent).toContain(
      'origin/feat/rewrite'
    );
    expect(view.getByTestId('strong-confirm-impact').textContent).toContain(
      '--force-with-lease'
    );

    expect(modal.textContent).not.toMatch(/--force(?!-with-lease)/);
    const submitBtn = view.getByTestId('confirm-modal-submit') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Check explicit confirmation checkbox -> button unlocks -> invokes forceWithLease: true
    fireEvent.click(view.getByTestId('strong-confirm-checkbox'));
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);
    await waitFor(() => expect(pushCalls).toHaveLength(1));
    expect(pushCalls[0]).toEqual({
      worktreePath: '/tmp/repo-01',
      forceWithLease: true,
    });
  });

  it('names the actual upstream and rejects an update to a changed target', async () => {
    let upstream = 'fork/release';
    let pushes = 0;
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'list_branches') return [
        { isCurrent: true, name: 'feat/rewrite', headSha: 'abc', upstream, ahead: 3, behind: 2 },
        { isRemote: true, name: upstream, headSha: 'def' },
      ];
      if (cmd === 'git_push') pushes++;
      return null;
    };
    const view = render(<GitWorkbench worktree={makeWorktree({branch:'feat/rewrite'})}
      onMutated={() => {}} onOpenCommitDrawer={() => {}} />);
    fireEvent.click(view.getByTestId('sync-dropdown'));
    await act(async () => { fireEvent.click(view.getByTestId('git-op-force-push-lease')); });
    const impact = view.getByTestId('strong-confirm-impact').textContent;
    expect(impact).toContain('fork/release');
    expect(impact).toContain('领先 3');
    expect(impact).toContain('覆盖 2');
    expect(impact).not.toContain('origin/');
    fireEvent.click(view.getByTestId('strong-confirm-checkbox'));
    upstream = 'elsewhere/main';
    await act(async () => { fireEvent.click(view.getByTestId('confirm-modal-submit')); });
    expect(pushes).toBe(0);
    expect(view.getByTestId('git-ops-notice').textContent).toContain('重新确认');
  });

  it('supports confirmed Revert Commit and Stash save/apply/pop/confirmed-drop (FR-016)', async () => {
    const stashes: StashEntry[] = [
      {
        index: 0,
        refName: 'stash@{0}',
        message: 'wip refactor',
        branch: 'feat/task-009',
        createdAt: '2026-12-26T08:15:00Z',
      },
    ];
    const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];

    mockInvokeImpl = async (cmd, args) => {
      invoked.push({ cmd, args });
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'list_stashes') return stashes;
      return null;
    };

    const view = render(
      <GitWorkbench
        worktree={makeWorktree()}
        onMutated={() => undefined}
        onOpenCommitDrawer={() => undefined}
      />
    );

    // Revert Commit flow
    expect(view.queryByTestId('revert-sha-input')).toBeNull();
    fireEvent(window, new window.CustomEvent('wa-diff:git-op', {detail: {
      type: 'revert_commit', worktreePath: '/tmp/repo-01', repoName: 'wa-diff', sha: 'deadbeef', subject: '撤销功能',
    }}));
    expect(view.getByTestId('confirm-modal').textContent).toContain('deadbeef');
    expect(view.getByTestId('confirm-modal').textContent).toContain('撤销功能');
    expect(invoked.some((c) => c.cmd === 'revert_commit')).toBe(false);
    expect(view.getByTestId('confirm-modal').getAttribute('data-confirm-kind')).toBe(
      'revert_commit'
    );
    fireEvent.click(view.getByTestId('confirm-modal-submit'));
    await waitFor(() =>
      expect(invoked.some((c) => c.cmd === 'revert_commit')).toBe(true)
    );

    expect(invoked.find((c) => c.cmd === 'revert_commit')?.args).toEqual({
      sha: 'deadbeef', worktreePath: '/tmp/repo-01',
    });
    // Stash panel flow: save, apply, pop, confirmed drop
    fireEvent.click(view.getByTestId('sync-dropdown'));
    fireEvent.click(view.getByTestId('git-op-stashes-btn'));
    await waitFor(() => expect(view.getByTestId('stash-row-0')).toBeTruthy());

    typeIntoField(view.getByTestId('stash-message-input'), 'checkpoint 2');
    fireEvent.click(view.getByTestId('stash-save-btn'));
    await waitFor(() =>
      expect(invoked.some((c) => c.cmd === 'stash_save')).toBe(true)
    );

    fireEvent.click(view.getByTestId('stash-apply-0'));
    await waitFor(() =>
      expect(invoked.some((c) => c.cmd === 'stash_apply')).toBe(true)
    );

    fireEvent.click(view.getByTestId('stash-pop-0'));
    await waitFor(() =>
      expect(invoked.some((c) => c.cmd === 'stash_pop')).toBe(true)
    );

    fireEvent.click(view.getByTestId('stash-drop-0'));
    expect(view.getByTestId('confirm-modal').getAttribute('data-confirm-kind')).toBe(
      'stash_drop'
    );
    fireEvent.click(view.getByTestId('confirm-modal-submit'));
    await waitFor(() =>
      expect(invoked.some((c) => c.cmd === 'stash_drop')).toBe(true)
    );
  });
});

describe('BranchWorktreeControls & DIRTY_WORKTREE_BLOCKED escalation (FR-018, BR-004)', () => {
  it('protects main worktree, escalates DIRTY_WORKTREE_BLOCKED to strong confirm, and supports branch CRUD', async () => {
    const mainWt = makeWorktree({ id: 'wt-main', path: '/tmp/repo-01', isMain: true });
    const linkedWt = makeWorktree({
      id: 'wt-linked',
      name: 'wt-linked',
      path: '/tmp/repo-01-wt-linked',
      isMain: false,
      branch: 'feat/linked-dirty',
      dirtyFileCount: 3,
    });

    useRadarStore.getState().applySnapshot({
      roots: [],
      repos: [
        {
          id: 'repo-01',
          commonGitDir: '/tmp/repo-01/.git',
          name: 'wa-diff',
          rootPath: '/tmp/repo-01',
          worktrees: [mainWt, linkedWt],
          missingOnDisk: false,
        },
      ],
      defaultEditorId: 'intellij-idea',
      scannedAt: '2026-12-26T08:00:00Z',
    });

    const branches: BranchInfo[] = [
      {
        name: 'feat/task-009',
        isCurrent: true,
        isRemote: false,
        ahead: 1,
        behind: 0,
        headSha: 'abc1234567',
        merged: true,
      },
      {
        name: 'feat/old-unmerged',
        isCurrent: false,
        isRemote: false,
        ahead: 0,
        behind: 0,
        headSha: 'def9876543',
        merged: false,
      },
    ];

    const removeCalls: Array<{ worktreePath: string; forceConfirmed: boolean }> = [];
    const deleteBranchCalls: Array<{ name: string; force: boolean }> = [];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'list_branches') return branches;
      if (cmd === 'delete_branch') {
        deleteBranchCalls.push({
          name: String(args?.name ?? ''),
          force: Boolean(args?.force),
        });
        return null;
      }
      if (cmd === 'remove_worktree') {
        const forceConfirmed = Boolean(args?.forceConfirmed);
        removeCalls.push({
          worktreePath: String(args?.worktreePath ?? ''),
          forceConfirmed,
        });
        if (!forceConfirmed) {
          const blockedErr: AppError = {
            code: 'DIRTY_WORKTREE_BLOCKED',
            message: 'Dirty worktree intercepted',
            dirtySummary: {
              worktreePath: '/tmp/repo-01-wt-linked',
              uncommittedCount: 2,
              untrackedCount: 1,
              unpushedCommits: 1,
              unmergedCommits: 2,
              isMain: false,
            },
          };
          throw blockedErr;
        }
        return null;
      }
      return null;
    };

    const view = render(
      <GitWorkbench
        worktree={mainWt}
        onMutated={() => undefined}
        onOpenCommitDrawer={() => undefined}
      />
    );

    // Open Branches / Worktrees panel
    fireEvent.click(view.getByTestId('git-op-branches-btn'));
    await waitFor(() =>
      expect(view.getByTestId('branch-row-feat/old-unmerged')).toBeTruthy()
    );

    // Unmerged branch delete -> normal confirm with -D force checkbox
    fireEvent.click(view.getByTestId('branch-delete-feat/old-unmerged'));
    fireEvent.click(view.getByTestId('branch-force-delete-checkbox'));
    fireEvent.click(view.getByTestId('confirm-modal-submit'));
    await waitFor(() => expect(deleteBranchCalls).toHaveLength(1));
    expect(deleteBranchCalls[0]).toEqual({ name: 'feat/old-unmerged', force: true });

    // Switch to Worktrees tab
    fireEvent.click(view.getByTestId('bw-tab-worktrees'));
    await waitFor(() => expect(view.getByTestId('worktree-row-wt-linked')).toBeTruthy());

    // Main worktree delete button MUST be disabled (`BR-004`)!
    const mainRemoveBtn = view.getByTestId('worktree-remove-wt-main') as HTMLButtonElement;
    expect(mainRemoveBtn.disabled).toBe(true);

    // Linked dirty worktree delete -> first normal confirm -> backend throws DIRTY_WORKTREE_BLOCKED
    // -> seamlessly escalates to Strong Confirmation Modal with exact counts!
    fireEvent.click(view.getByTestId('worktree-remove-wt-linked'));
    expect(view.getByTestId('confirm-modal').getAttribute('data-confirm-tier')).toBe(
      'normal'
    );
    fireEvent.click(view.getByTestId('confirm-modal-submit'));

    await waitFor(() =>
      expect(view.getByTestId('confirm-modal').getAttribute('data-confirm-tier')).toBe(
        'strong'
      )
    );
    const countsText = view.getByTestId('dirty-worktree-summary-counts').textContent ?? '';
    expect(countsText).toContain('2 个未提交文件');
    expect(countsText).toContain('1 个未跟踪文件');
    expect(countsText).toContain('1 个未推送提交');
    expect(countsText).toContain('2 个未合并提交');

    const strongSubmit = view.getByTestId('confirm-modal-submit') as HTMLButtonElement;
    expect(strongSubmit.disabled).toBe(true);

    fireEvent.click(view.getByTestId('strong-confirm-checkbox'));
    expect(strongSubmit.disabled).toBe(false);
    fireEvent.click(strongSubmit);

    await waitFor(() => expect(removeCalls).toHaveLength(2));
    expect(removeCalls[0].forceConfirmed).toBe(false);
    expect(removeCalls[1]).toEqual({
      worktreePath: '/tmp/repo-01-wt-linked',
      forceConfirmed: true,
    });
  });
});

describe('ConflictBanner & CommitDrawer MERGE_MSG completion vs Stash conflict (FR-019)', () => {
  it('supports confirmed Merge Abort, Ready-to-Complete MERGE_MSG hydration into CommitDrawer, and disables Abort for Stash conflicts', async () => {
    const abortCalls: string[] = [];
    const commitCalls: Array<{ message: string; amend: boolean }> = [];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'get_worktree_diff') return makeBundle([]);
      if (cmd === 'abort_conflict') {
        abortCalls.push(String(args?.worktreePath ?? ''));
        return null;
      }
      if (cmd === 'commit_changes') {
        commitCalls.push({
          message: String(args?.message ?? ''),
          amend: Boolean(args?.amend),
        });
        return 'feedface1234567890abcdef1234567890abcdef';
      }
      return null;
    };

    // 1. Active Merge Conflict with conflicted file -> Abort Merge enabled + confirmed
    const mergeConflictedWt = makeWorktree({
      conflictState: {
        kind: 'merge',
        conflictedFiles: ['src/shared.rs'],
        readyToComplete: false,
        preparedMessage: "Merge branch 'main' into feat/task-009",
        canAbort: true,
      },
    });

    const onOpenCommitDrawer = mock(() => undefined);
    const view = render(
      <GitWorkbench
        worktree={mergeConflictedWt}
        onMutated={() => undefined}
        onOpenCommitDrawer={onOpenCommitDrawer}
      />
    );

    expect(view.getByTestId('conflict-banner')).toBeTruthy();
    expect(view.getByTestId('conflict-banner').style.position).not.toBe('fixed');
    expect(view.queryByTestId('git-ops-toolbar')).toBeNull();
    expect(view.getByTestId('conflict-file-chip-src/shared.rs')).toBeTruthy();
    const abortBtn = view.getByTestId('conflict-abort-btn') as HTMLButtonElement;
    expect(abortBtn.disabled).toBe(false);

    fireEvent.click(abortBtn);
    expect(view.getByTestId('confirm-modal').getAttribute('data-confirm-kind')).toBe(
      'abort_conflict'
    );
    fireEvent.click(view.getByTestId('confirm-modal-submit'));
    await waitFor(() => expect(abortCalls).toEqual(['/tmp/repo-01']));

    // 2. Ready to Complete Merge -> opens CommitDrawer, auto-hydrates MERGE_MSG, allows commit with 0 staged files!
    const readyMergeWt = makeWorktree({
      conflictState: {
        kind: 'merge',
        conflictedFiles: [],
        readyToComplete: true,
        preparedMessage: "Merge branch 'main' into feat/task-009\n\nResolved cleanly.",
        canAbort: true,
      },
    });

    view.rerender(
      <GitWorkbench
        worktree={readyMergeWt}
        onMutated={() => undefined}
        onOpenCommitDrawer={onOpenCommitDrawer}
      />
    );

    expect(view.getByTestId('conflict-banner-title').textContent).toContain(
      '可以完成 Merge'
    );
    fireEvent.click(view.getByTestId('conflict-complete-btn'));
    expect(onOpenCommitDrawer).toHaveBeenCalledTimes(1);

    // Mount CommitDrawer with readyMergeWt -> verifies auto-hydration & Complete Merge submit!
    const drawerView = render(
      <CommitDrawer
        worktree={readyMergeWt}
        onClose={() => undefined}
        onMutated={() => undefined}
      />
    );

    await waitFor(() =>
      expect(
        (drawerView.getByTestId('commit-summary-input') as HTMLInputElement).value
      ).toBe("Merge branch 'main' into feat/task-009")
    );
    expect(
      (drawerView.getByTestId('commit-description-input') as HTMLTextAreaElement).value
    ).toBe('Resolved cleanly.');
    expect(
      (drawerView.getByTestId('commit-amend-checkbox') as HTMLInputElement).disabled
    ).toBe(true);
    expect(drawerView.getByTestId('commit-submit-btn').textContent).toContain(
      '完成 Merge'
    );
    expect(
      (drawerView.getByTestId('commit-submit-btn') as HTMLButtonElement).disabled
    ).toBe(false);

    fireEvent.click(drawerView.getByTestId('commit-submit-btn'));
    await waitFor(() => expect(commitCalls).toHaveLength(1));
    expect(commitCalls[0]).toEqual({
      message: "Merge branch 'main' into feat/task-009\n\nResolved cleanly.",
      amend: false,
    });

    // 3. Stash Pop Conflict (`spec.md` approval condition #3): Abort MUST be strictly disabled!
    const stashConflictedWt = makeWorktree({
      conflictState: {
        kind: 'stash',
        conflictedFiles: ['notes.txt'],
        readyToComplete: false,
        canAbort: false,
      },
    });

    view.rerender(
      <GitWorkbench
        worktree={stashConflictedWt}
        onMutated={() => undefined}
        onOpenCommitDrawer={onOpenCommitDrawer}
      />
    );

    expect(view.getByTestId('stash-abort-disabled-badge')).toBeTruthy();
    expect(view.getByTestId('stash-conflict-guidance').textContent).toContain(
      'Stash 冲突无法中止'
    );
    const stashAbortBtn = view.getByTestId('conflict-abort-btn') as HTMLButtonElement;
    expect(stashAbortBtn.disabled).toBe(true);
    fireEvent.click(stashAbortBtn);
    expect(view.queryByTestId('confirm-modal')).toBeNull();
    expect(abortCalls).toHaveLength(1); // Still only the earlier Merge abort!
  });
});

describe('ExternalOpenMenu & FR-020/OBS-003 diagnostic hint banners', () => {
  it('opens active file in configured default editor and updates default editor preference (FR-021)', async () => {
    useRadarStore.getState().setEditors(SAMPLE_EDITORS);
    useRadarStore.getState().setDefaultEditorId('intellij-idea');

    const opened: Array<{ editorId: string; targetPath: string; line: number | null }> = [];
    const defaultSaved: string[] = [];
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'open_in_external_tool') {
        opened.push({
          editorId: String(args?.editorId ?? ''),
          targetPath: String(args?.targetPath ?? ''),
          line: (args?.line as number | null) ?? null,
        });
        return null;
      }
      if (cmd === 'set_default_editor') {
        defaultSaved.push(String(args?.editorId ?? ''));
        return null;
      }
      return null;
    };

    const view = render(
      <ExternalOpenMenu
        worktree={makeWorktree()}
        activeFile={makeDiffFile('src/main.rs')}
        line={42}
      />
    );

    expect(view.getByTestId('external-open-primary').textContent).toContain(
      'IntelliJ IDEA'
    );
    fireEvent.click(view.getByTestId('external-open-primary'));

    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toEqual({
      editorId: 'intellij-idea',
      targetPath: '/tmp/repo-01/src/main.rs',
      line: 42,
    });

    // Switch default editor to VS Code and open Terminal
    fireEvent.click(view.getByTestId('external-open-menu-toggle'));
    fireEvent.click(view.getByTestId('external-set-default-vscode'));
    await waitFor(() => expect(defaultSaved).toEqual(['vscode']));

    fireEvent.click(view.getByTestId('external-open-item-iterm2'));
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[1]).toEqual({
      editorId: 'iterm2',
      targetPath: '/tmp/repo-01',
      line: null,
    });
  });

  it('surfaces pre-push HOOK_REJECTED stderr plus AUTH_REQUIRED and INDEX_LOCKED OBS-003 hints with Retry', async () => {
    let fetchAttempt = 0;
    let pullAttempt = 0;

    mockInvokeImpl = async (cmd) => {
      if (cmd === 'detect_external_editors') return SAMPLE_EDITORS;
      if (cmd === 'git_push') {
        const hookErr: AppError = {
          code: 'HOOK_REJECTED',
          message: 'Git pre-push hook rejected push; local commits remain untouched',
          stderr: 'pre-push: cargo test failed on 2 suites',
        };
        throw hookErr;
      }
      if (cmd === 'git_fetch') {
        fetchAttempt += 1;
        if (fetchAttempt === 1) {
          const authErr: AppError = {
            code: 'AUTH_REQUIRED',
            message: 'Git remote authentication failed',
            stderr: 'Permission denied (publickey).',
            envHints: {
              shell: '/bin/zsh',
              pathPresent: true,
              sshAuthSockPresent: false,
              gnupgHomePresent: false,
              probeDurationMs: 28,
              probeTimedOut: false,
            },
            details: 'EnvResolver (/bin/zsh) status: PATH resolved; SSH_AUTH_SOCK missing.',
          };
          throw authErr;
        }
        return null;
      }
      if (cmd === 'git_pull') {
        pullAttempt += 1;
        if (pullAttempt === 1) {
          const lockErr: AppError = {
            code: 'INDEX_LOCKED',
            message: 'Git index is locked',
            lockPath: '/tmp/repo-01/.git/worktrees/feat/index.lock',
          };
          throw lockErr;
        }
        return null;
      }
      return null;
    };

    const view = render(
      <GitWorkbench
        worktree={makeWorktree()}
        onMutated={() => undefined}
        onOpenCommitDrawer={() => undefined}
      />
    );

    // 1. pre-push HOOK_REJECTED
    fireEvent.click(view.getByTestId('sync-dropdown'));
    fireEvent.click(view.getByTestId('git-op-push'));
    await waitFor(() =>
      expect(view.getByTestId('git-op-hook-rejected-panel')).toBeTruthy()
    );
    expect(view.getByTestId('git-op-hook-stderr').textContent).toContain(
      'cargo test failed on 2 suites'
    );

    // 2. AUTH_REQUIRED with OBS-003 EnvResolver hints + Retry
    fireEvent.click(view.getByTestId('sync-dropdown'));
    fireEvent.click(view.getByTestId('git-op-fetch'));
    await waitFor(() =>
      expect(view.getByTestId('git-op-auth-required-panel')).toBeTruthy()
    );
    expect(view.getByTestId('auth-env-hints').textContent).toContain(
      'SSH_AUTH_SOCK 未设置'
    );
    expect(view.getByTestId('auth-env-hints').textContent).toContain('PATH 已设置');

    fireEvent.click(view.getByTestId('git-op-auth-retry-btn'));
    await waitFor(() => expect(fetchAttempt).toBe(2));
    await waitFor(() =>
      expect(view.queryByTestId('git-op-auth-required-panel')).toBeNull()
    );

    // 3. INDEX_LOCKED with exact lockPath + Retry
    fireEvent.click(view.getByTestId('sync-dropdown'));
    fireEvent.click(view.getByTestId('git-op-pull'));
    await waitFor(() =>
      expect(view.getByTestId('git-op-index-locked-panel')).toBeTruthy()
    );
    expect(view.getByTestId('git-op-lock-path').textContent).toBe(
      '/tmp/repo-01/.git/worktrees/feat/index.lock'
    );

    fireEvent.click(view.getByTestId('git-op-lock-retry-btn'));
    await waitFor(() => expect(pullAttempt).toBe(2));
    await waitFor(() =>
      expect(view.queryByTestId('git-op-index-locked-panel')).toBeNull()
    );
  });
});

it('queries only the active Worktree lazily, shows sync priority and exits Files mode', async () => {
  const selected: string[] = [];
  const requests: string[] = [];
  mockInvokeImpl = async (cmd, args) => {
    if (cmd === 'list_stashes') { requests.push(String(args?.worktreePath)); return [{ index: 0 }, { index: 1 }]; }
    return [];
  };
  const top = (worktree: WorktreeSummary, mode: 'diff' | 'graph' | 'files' = 'diff') =>
    <WorkbenchTopbar {...{worktree, mode}} scope={{ kind: 'uncommitted' }} onScopeChange={() => {}}
      onRequestRefresh={() => {}} onSelectWorktree={() => {}} onModeChange={(m) => selected.push(m)}
      onToggleNotes={() => {}} openNoteCount={3} />;
  const view = render(top(makeWorktree()));
  expect(view.getByTestId('sync-primary').textContent).toBe('↑ Push 2');
  expect(requests).toHaveLength(0);
  view.rerender(top(makeWorktree({ ahead: 0, behind: 4 })));
  expect(view.getByTestId('sync-primary').textContent).toBe('↓ Pull 4');
  view.rerender(top(makeWorktree({ ahead: 0, behind: 0, path: '/tmp/linked' })));
  expect(view.getByTestId('sync-primary').textContent).toBe('Fetch');
  expect(requests).toHaveLength(0);
  fireEvent.click(view.getByTestId('sync-dropdown'));
  await waitFor(() => expect(view.getByTestId('git-op-stashes-btn').textContent).toContain('2'));
  expect(requests).toEqual(['/tmp/linked']);
  expect(view.getByTestId('git-op-force-push-lease').previousElementSibling?.tagName).toBe('HR');
  const exposed = [...document.querySelectorAll('[title],[aria-label]')].map((node) =>
    [node.getAttribute('title'), node.getAttribute('aria-label')].join(' ')).join(' ');
  expect(exposed + document.body.textContent).not.toMatch(/\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}|scope:\s*uncommitted|--force(?!-with-lease)/);
  view.rerender(top(makeWorktree(), 'files'));
  expect(view.queryByTestId('scope-dropdown')).toBeNull();
  fireEvent.click(view.getByTestId('files-exit'));
  fireEvent.click(view.getByTestId('mode-tab-graph'));
  expect(selected).toEqual(['diff', 'graph']);
  const conflicted = makeWorktree({ conflictState: {
    kind: 'revert', conflictedFiles: ['a.ts'], canAbort: true, readyToComplete: false,
  }});
  view.rerender(top(conflicted, 'diff'));
  expect((view.getByTestId('sync-primary') as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByTestId('sync-primary').title).toContain('解决文件冲突');
  await act(async () => {
    view.rerender(<>{top(conflicted, 'graph')}<CommitGraphView worktree={conflicted} onSelectCommit={() => {}} /></>);
  });
  expect(view.queryByTestId('sync-primary')).toBeNull();
  for (const id of ['graph-push', 'graph-fetch']) {
    expect((view.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByTestId(id).title).toContain('解决文件冲突');
  }
  expect(view.queryByTestId('view-options-btn')).toBeNull();
  expect(view.queryByTestId('scope-dropdown')).toBeNull();
});

it('discards a single unstaged Hunk and only offers Trash for backend-proven untracked directories', async () => {
  const tracked = makeDiffFile('src/partial.ts', {
    staged: true, unstaged: true,
    hunks: [{ index: 0, header: '@@ -1,1 +1,1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1,
      staged: false, lines: [{kind:'del', oldLine:1, content:'before'}, {kind:'add', newLine:1, content:'after'}] }],
  });
  const files = [tracked, ...['mixed/new.ts', 'scratch/child/new.ts'].map((path) =>
    makeDiffFile(path, { status: 'untracked', hunks: [] }))];
  const calls: {cmd: string; args?: Record<string,unknown>}[] = [];
  mockInvokeImpl = async (cmd, args) => {
    if (cmd === 'get_worktree_diff') return {...makeBundle(files), untrackedDirs: ['scratch','scratch/child']};
    if (cmd.startsWith('discard_')) calls.push({cmd,args});
    return [];
  };
  const onMutated = mock(() => undefined);
  const view = render(<GitWorkbench diff worktree={makeWorktree()} onMutated={onMutated} onOpenCommitDrawer={() => {}} />);
  await view.findByTestId('tree-dir-mixed');
  expect(view.queryByTestId('directory-menu-mixed')).toBeNull();
  expect(view.getByTestId('directory-menu-scratch/child')).toBeTruthy();
  fireEvent.click(view.getByTestId('directory-menu-scratch'));
  fireEvent.click(view.getByTestId('discard-directory-scratch'));
  expect(view.getByTestId('confirm-modal').textContent).toContain('目录及其全部内容');
  expect(calls).toHaveLength(0);
  fireEvent.click(view.getByTestId('confirm-modal-submit'));
  await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(1));
  expect(calls[0]).toEqual({cmd:'discard_untracked_path', args:{worktreePath:'/tmp/repo-01', relPath:'scratch'}});
  fireEvent.click(view.getByTestId('discard-hunk-0'));
  expect(view.getByTestId('confirm-partial-staged-notice').textContent).toContain('已暂存的 Hunk 会保留');
  expect(calls).toHaveLength(1);
  fireEvent.click(view.getByTestId('confirm-modal-submit'));
  await waitFor(() => expect(onMutated).toHaveBeenCalledTimes(2));
  expect(calls[1].cmd).toBe('discard_tracked_hunk');
  expect(calls[1].args?.worktreePath).toBe('/tmp/repo-01');
  expect(calls[1].args?.patch).toContain('@@ -1,1 +1,1 @@\n-before\n+after\n');
});
