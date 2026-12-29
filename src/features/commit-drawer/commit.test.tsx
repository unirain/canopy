import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  AppError,
  DiagnosticsSnapshot,
  DiffBundle,
  DiffFileEntry,
  WorktreeSummary,
} from '../../types/ipc';

// Register happy-dom globals BEFORE importing React / @testing-library/react, and backfill
// any DOM constructors omitted by earlier test files when running the full `bun test src/` suite.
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
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  customElements: activeWin.customElements,
});

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

function typeIntoField(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.input(element, { target: { value } });
}

type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled invoke');
};

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { EmbeddedCommitBox } = await import('./CommitDrawer');
const { DiffWorkbench } = await import('../diff/DiffWorkbench');
const { useDiffStore } = await import('../diff/diffStore');
const { HunkStageControls } = await import('./HunkStageControls');
const { DiagnosticsDrawer } = await import('../diagnostics/DiagnosticsDrawer');
const {
  buildHunkPatch,
  buildLineSelectionPatch,
  composeCommitMessage,
  useCommitStore,
} = await import('./commitStore');

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-main',
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    name: 'main',
    path: '/tmp/repo-01',
    isMain: true,
    branch: 'feat/task-008',
    headShortSha: 'a1b2c3d',
    detached: false,
    unborn: false,
    dirtyFileCount: 2,
    stagedCount: 1,
    unstagedCount: 1,
    untrackedCount: 0,
    insertions: 6,
    deletions: 2,
    ahead: 0,
    behind: 0,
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
    worktreeName: 'main',
    branchOrSha: 'feat/task-008',
    path,
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 2,
    deletions: 1,
    byteSize: 256,
    lineCount: 6,
    diffSha256: `sha-${path}`,
    patchText: [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -1,3 +1,4 @@',
      ' export function run() {',
      '-  return 1;',
      '+  const next = 2;',
      '+  return next;',
      ' }',
      '',
    ].join('\n'),
    hunks: [
      {
        index: 0,
        header: '@@ -1,3 +1,4 @@',
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 4,
        staged: false,
        lines: [
          { kind: 'context', oldLine: 1, newLine: 1, content: 'export function run() {' },
          { kind: 'del', oldLine: 2, content: '  return 1;' },
          { kind: 'add', newLine: 2, content: '  const next = 2;' },
          { kind: 'add', newLine: 3, content: '  return next;' },
          { kind: 'context', oldLine: 3, newLine: 4, content: '}' },
        ],
      },
    ],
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

function makeDiagnosticsSnapshot(
  overrides: Partial<DiagnosticsSnapshot> = {}
): DiagnosticsSnapshot {
  return {
    recentCommands: [
      {
        id: 'cmd-1',
        timestamp: '2026-12-26T08:01:00Z',
        repoPath: '/tmp/repo-01',
        args: ['status', '--porcelain=v2', '-z'],
        durationMs: 11,
        exitCode: 0,
      },
      {
        id: 'cmd-2',
        timestamp: '2026-12-26T08:01:05Z',
        repoPath: '/tmp/repo-01',
        args: ['add', '--', 'src/app.ts'],
        durationMs: 1014,
        exitCode: 128,
        errorCode: 'INDEX_LOCKED',
        stderrPreview:
          "fatal: Unable to create '/tmp/repo-01/.git/worktrees/feat/index.lock': File exists.",
      },
      {
        id: 'cmd-3',
        timestamp: '2026-12-26T08:01:10Z',
        repoPath: '/tmp/repo-01',
        args: ['commit', '-F', '-'],
        durationMs: 145,
        exitCode: 1,
        errorCode: 'HOOK_REJECTED',
        stderrPreview: 'pre-commit hook failed: eslint found 2 errors in src/app.ts',
      },
    ],
    watchedRepoCount: 12,
    memory: {
      totalPhysFootprintBytes: 158 * 1024 * 1024,
      totalMb: 158.0,
      attributionMethod: 'responsible_pid',
      processes: [
        {
          pid: 4100,
          name: 'wa-diff',
          role: 'main',
          physFootprintBytes: 24 * 1024 * 1024,
        },
        {
          pid: 4101,
          name: 'com.apple.WebKit.WebContent',
          role: 'webkit_webcontent',
          physFootprintBytes: 98 * 1024 * 1024,
        },
        {
          pid: 4102,
          name: 'com.apple.WebKit.GPU',
          role: 'webkit_gpu',
          physFootprintBytes: 26 * 1024 * 1024,
        },
        {
          pid: 4103,
          name: 'com.apple.WebKit.Networking',
          role: 'webkit_networking',
          physFootprintBytes: 10 * 1024 * 1024,
        },
      ],
      capturedAt: '2026-12-26T08:01:12Z',
    },
    envHints: {
      shell: '/bin/zsh',
      pathPresent: true,
      sshAuthSockPresent: false,
      gnupgHomePresent: false,
      probeDurationMs: 42,
      probeTimedOut: false,
    },
    logDir: '/Users/lim/Library/Logs/wa-diff',
    dbPath: '/Users/lim/Library/Application Support/wa-diff/wa-diff.db',
    ...overrides,
  };
}

beforeEach(() => {
  useCommitStore.getState().reset();
  useDiffStore.getState().reset();
  invokeSpy.mockClear();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args),
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  };
  mockInvokeImpl = async (cmd) => {
    if (cmd === 'get_worktree_diff') return makeBundle([]);
    if (cmd === 'check_head_pushed') return false;
    if (cmd === 'get_diagnostics_snapshot') return makeDiagnosticsSnapshot();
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

describe('commitStore drafts & TS patch builder', () => {
  it('persists commit drafts per worktree independently and clears only on success', () => {
    const store = useCommitStore.getState();
    store.setSummary('/tmp/repo-a', 'feat: repo A summary');
    store.setDescription('/tmp/repo-a', 'Detailed body for repo A');
    store.setSummary('/tmp/repo-b', 'fix: repo B summary');

    expect(composeCommitMessage(useCommitStore.getState().getDraft('/tmp/repo-a'))).toBe(
      'feat: repo A summary\n\nDetailed body for repo A'
    );
    expect(useCommitStore.getState().getDraft('/tmp/repo-b').summary).toBe(
      'fix: repo B summary'
    );

    // Setting an error never clears draft
    store.setLastError(
      { code: 'HOOK_REJECTED', message: 'rejected', stderr: 'lint failed' },
      '/tmp/repo-a'
    );
    expect(useCommitStore.getState().getDraft('/tmp/repo-a').summary).toBe(
      'feat: repo A summary'
    );

    // Only successful commit clears that worktree's draft while leaving sibling intact
    store.recordCommitSuccess('/tmp/repo-a', 'deadbeef123456', 'feat: repo A summary');
    expect(useCommitStore.getState().getDraft('/tmp/repo-a').summary).toBe('');
    expect(useCommitStore.getState().getDraft('/tmp/repo-b').summary).toBe(
      'fix: repo B summary'
    );
  });

  it('builds exact line-level and EOF-no-newline patches matching git/patch.rs', () => {
    const eofFile = makeDiffFile('eof.txt', {
      patchText: [
        'diff --git a/eof.txt b/eof.txt',
        '--- a/eof.txt',
        '+++ b/eof.txt',
        '@@ -1,2 +1,3 @@',
        ' line1',
        '-line2',
        '\\ No newline at end of file',
        '+line2',
        '+line3',
        '',
      ].join('\n'),
      hunks: [
        {
          index: 0,
          header: '@@ -1,2 +1,3 @@',
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 3,
          staged: false,
          lines: [
            { kind: 'context', oldLine: 1, newLine: 1, content: 'line1' },
            { kind: 'del', oldLine: 2, content: 'line2' },
            { kind: 'add', newLine: 2, content: 'line2' },
            { kind: 'add', newLine: 3, content: 'line3' },
          ],
        },
      ],
    });

    const partial = buildLineSelectionPatch(eofFile, eofFile.hunks[0], [3], false);
    expect(partial).toContain('@@ -1,2 +1,3 @@\n');
    expect(partial).toContain('-line2\n\\ No newline at end of file\n+line2\n+line3\n');

    const whole = buildHunkPatch(eofFile, eofFile.hunks[0]);
    expect(whole).toContain('diff --git a/eof.txt b/eof.txt\n');
  });
});

describe('HunkStageControls (hunk & line-level staging/unstaging)', () => {
  it('stages an unstaged hunk, unstages a staged hunk, and supports partial line staging', async () => {
    const stagedPatches: string[] = [];
    const unstagedPatches: string[] = [];
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'stage_hunk') {
        stagedPatches.push(String(args?.patch ?? ''));
        return null;
      }
      if (cmd === 'unstage_hunk') {
        unstagedPatches.push(String(args?.patch ?? ''));
        return null;
      }
      return null;
    };

    const onMutated = mock(() => undefined);
    const unstagedFile = makeDiffFile('src/calc.ts');

    const view = render(
      <HunkStageControls
        file={unstagedFile}
        hunk={unstagedFile.hunks[0]}
        onMutated={onMutated}
      />
    );

    // Whole hunk stage
    fireEvent.click(view.getByTestId('stage-hunk-btn-0'));
    await waitFor(() => expect(stagedPatches).toHaveLength(1));
    expect(stagedPatches[0]).toContain('@@ -1,3 +1,4 @@');
    expect(onMutated).toHaveBeenCalledTimes(1);

    // Partial line selection staging (select only `+  const next = 2;`, index 2)
    fireEvent.click(view.getByTestId('toggle-line-stage-btn-0'));
    const lineOption = view.getByTestId('hunk-line-option-0-2');
    const checkbox = lineOption.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(checkbox);
    fireEvent.click(view.getByTestId('apply-line-stage-btn-0'));

    await waitFor(() => expect(stagedPatches).toHaveLength(2));
    expect(stagedPatches[1]).toContain('+  const next = 2;\n');
    expect(stagedPatches[1]).not.toContain('+  return next;\n');
    expect(stagedPatches[1]).toContain('   return 1;\n');
    expect(onMutated).toHaveBeenCalledTimes(2);

    // Staged hunk unstage
    const stagedHunk = { ...unstagedFile.hunks[0], staged: true };
    view.rerender(
      <HunkStageControls
        file={{ ...unstagedFile, staged: true, unstaged: false }}
        hunk={stagedHunk}
        onMutated={onMutated}
      />
    );
    fireEvent.click(view.getByTestId('unstage-hunk-btn-0'));
    await waitFor(() => expect(unstagedPatches).toHaveLength(1));
    expect(unstagedPatches[0]).toContain('@@ -1,3 +1,4 @@');
  });
});

describe('CommitDrawer (staging, commit, pushed-HEAD amend gate, hook rejection & index.lock)', () => {
  it('stages/unstages files and clears draft only after successful commit', async () => {
    const stagedFile = makeDiffFile('src/ready.ts', {
      staged: true,
      unstaged: false,
      status: 'modified',
    });
    const unstagedFile = makeDiffFile('src/wip.ts', {
      staged: false,
      unstaged: true,
      status: 'modified',
    });

    const stageCalls: Array<{ cmd: string; paths: string[] }> = [];
    const commitCalls: Array<{ message: string; amend: boolean }> = [];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'get_worktree_diff') return makeBundle([stagedFile, unstagedFile]);
      if (cmd === 'stage_files' || cmd === 'unstage_files') {
        stageCalls.push({ cmd, paths: (args?.paths as string[]) ?? [] });
        return null;
      }
      if (cmd === 'commit_changes') {
        commitCalls.push({
          message: String(args?.message ?? ''),
          amend: Boolean(args?.amend),
        });
        return 'abc1234567890abcdef1234567890abcdef12345';
      }
      return null;
    };

    const onMutated = mock(() => undefined);
    const view = render(
      <DiffWorkbench mode="diff" scope={{ kind: 'uncommitted' }} onScopeChange={() => {}} onModeChange={() => {}}
        worktree={makeWorktree()}
        onRequestRefresh={onMutated}
      />
    );

    await waitFor(() =>
      expect(view.getByTestId('staged-file-row-src/ready.ts')).toBeTruthy()
    );
    expect(view.getByTestId('unstaged-file-row-src/wip.ts')).toBeTruthy();

    // Stage single file
    fireEvent.click(view.getByTestId('stage-file-src/wip.ts'));
    await waitFor(() => expect(stageCalls).toHaveLength(1));
    expect(stageCalls[0]).toEqual({ cmd: 'stage_files', paths: ['src/wip.ts'] });

    // Unstage single file
    fireEvent.click(view.getByTestId('unstage-file-src/ready.ts'));
    await waitFor(() => expect(stageCalls).toHaveLength(2));
    expect(stageCalls[1]).toEqual({ cmd: 'unstage_files', paths: ['src/ready.ts'] });

    // Enter summary + description and commit
    typeIntoField(view.getByTestId('commit-summary-input'), 'feat: wire commit drawer');
    fireEvent.click(view.getByTestId('commit-description-toggle'));
    typeIntoField(
      view.getByTestId('commit-description-input'),
      'Ensures staging and draft persistence.'
    );

    fireEvent.click(view.getByTestId('commit-submit-btn'));
    await waitFor(() => expect(commitCalls).toHaveLength(1));
    expect(commitCalls[0]).toEqual({
      message: 'feat: wire commit drawer\n\nEnsures staging and draft persistence.',
      amend: false,
    });

    // Draft cleared on success and SHA badge shown
    await waitFor(() =>
      expect(
        (view.getByTestId('commit-summary-input') as HTMLInputElement).value
      ).toBe('')
    );
    expect(view.getByTestId('commit-success-badge').textContent).toContain('abc1234');
  });

  it('requires explicit confirmation warning when amending an already-pushed HEAD (FR-015, BR-001)', async () => {
    const stagedFile = makeDiffFile('src/ready.ts', { staged: true, unstaged: false });
    const commitCalls: Array<{ message: string; amend: boolean }> = [];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'get_worktree_diff') return makeBundle([stagedFile]);
      if (cmd === 'check_head_pushed') return true;
      if (cmd === 'commit_changes') {
        commitCalls.push({
          message: String(args?.message ?? ''),
          amend: Boolean(args?.amend),
        });
        return '9999999abcdef0123456789abcdef01234567890';
      }
      return null;
    };

    const view = render(
      <DiffWorkbench mode="diff" scope={{ kind: 'uncommitted' }} onScopeChange={() => {}} onModeChange={() => {}}
        worktree={makeWorktree({ headShortSha: 'deadbee' })}
        onRequestRefresh={() => undefined}
      />
    );

    await waitFor(() =>
      expect(view.getByTestId('staged-file-row-src/ready.ts')).toBeTruthy()
    );

    typeIntoField(view.getByTestId('commit-summary-input'), 'fix: amend pushed commit');

    // Toggle Amend -> triggers check_head_pushed -> renders amber warning and blocks submit!
    fireEvent.click(view.getByTestId('commit-amend-checkbox'));
    await waitFor(() =>
      expect(view.getByTestId('amend-pushed-warning')).toBeTruthy()
    );
    expect(view.getByTestId('amend-pushed-warning').textContent).toContain('deadbee');

    const submitBtn = view.getByTestId('commit-submit-btn') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Explicitly confirm pushed-HEAD rewrite -> submit unlocks and executes with amend: true
    fireEvent.click(view.getByTestId('amend-confirm-checkbox'));
    await waitFor(() => expect(submitBtn.disabled).toBe(false));

    fireEvent.click(submitBtn);
    await waitFor(() => expect(commitCalls).toHaveLength(1));
    expect(commitCalls[0]).toEqual({
      message: 'fix: amend pushed commit',
      amend: true,
    });
  });

  it('preserves full stderr/stdout and commit message draft intact on HOOK_REJECTED (FR-020)', async () => {
    const stagedFile = makeDiffFile('src/ready.ts', { staged: true, unstaged: false });
    const hookError: AppError = {
      code: 'HOOK_REJECTED',
      message: 'Git hook rejected `commit`; staged changes and draft message were preserved',
      stderr: 'pre-commit: cargo clippy failed\nerror: unused variable `foo` at src/lib.rs:42',
      stdout: 'Running pre-commit checks...',
    };

    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([stagedFile]);
      if (cmd === 'commit_changes') throw hookError;
      return null;
    };

    const view = render(
      <DiffWorkbench mode="diff" scope={{ kind: 'uncommitted' }} onScopeChange={() => {}} onModeChange={() => {}}
        worktree={makeWorktree()}
        onRequestRefresh={() => undefined}
      />
    );

    await waitFor(() =>
      expect(view.getByTestId('staged-file-row-src/ready.ts')).toBeTruthy()
    );

    typeIntoField(view.getByTestId('commit-summary-input'), 'feat: keep my draft safe');
    fireEvent.click(view.getByTestId('commit-description-toggle'));
    typeIntoField(
      view.getByTestId('commit-description-input'),
      'Do not wipe this body when pre-commit rejects!'
    );
    fireEvent.click(view.getByTestId('commit-submit-btn'));

    await waitFor(() =>
      expect(view.getByTestId('hook-rejected-panel')).toBeTruthy()
    );

    expect(view.queryByTestId('hook-rejected-output')).toBeNull();
    fireEvent.click(view.getByTestId('show-hook-output'));
    const output = view.getByTestId('hook-rejected-output').textContent ?? '';
    expect(output).toContain('cargo clippy failed');
    expect(output).toContain('unused variable `foo` at src/lib.rs:42');
    expect(output).toContain('Running pre-commit checks...');

    fireEvent.click(view.getByTestId('copy-hook-output'));
    await waitFor(() => expect(invokeSpy.mock.calls.some(([cmd, args]) => cmd === 'copy_to_clipboard' &&
      String(args?.text).includes('cargo clippy failed') && String(args?.text).includes('Running pre-commit checks...'))).toBe(true));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(view.queryByTestId('hook-rejected-output')).toBeNull();
    // Draft MUST stay 100% intact (`FR-020`)!
    expect(
      (view.getByTestId('commit-summary-input') as HTMLInputElement).value
    ).toBe('feat: keep my draft safe');
    expect(
      (view.getByTestId('commit-description-input') as HTMLTextAreaElement).value
    ).toBe('Do not wipe this body when pre-commit rejects!');
    // Staged file list remains intact
    expect(view.getByTestId('staged-file-row-src/ready.ts')).toBeTruthy();
  });

  it('displays exact lockPath and Retry button on INDEX_LOCKED without auto-delete (OBS-003)', async () => {
    const unstagedFile = makeDiffFile('src/wip.ts', { staged: false, unstaged: true });
    const lockErr: AppError = {
      code: 'INDEX_LOCKED',
      message: 'Git index is locked',
      lockPath: '/tmp/repo-01/.git/worktrees/feat/index.lock',
    };

    let attempt = 0;
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([unstagedFile]);
      if (cmd === 'stage_files') {
        attempt += 1;
        if (attempt === 1) throw lockErr;
        return null;
      }
      return null;
    };

    const view = render(
      <DiffWorkbench mode="diff" scope={{ kind: 'uncommitted' }} onScopeChange={() => {}} onModeChange={() => {}}
        worktree={makeWorktree()}
        onRequestRefresh={() => undefined}
      />
    );

    await waitFor(() =>
      expect(view.getByTestId('unstaged-file-row-src/wip.ts')).toBeTruthy()
    );

    fireEvent.click(view.getByTestId('stage-file-src/wip.ts'));
    await waitFor(() =>
      expect(view.getByTestId('index-locked-panel')).toBeTruthy()
    );
    expect(view.getByTestId('index-locked-path').textContent).toBe(
      '/tmp/repo-01/.git/worktrees/feat/index.lock'
    );
    expect(view.getByTestId('index-locked-panel').textContent).toContain(
      '不会自动删除锁文件'
    );

    // Clicking manual Retry re-attempts stage_files cleanly and clears error
    fireEvent.click(view.getByTestId('index-locked-retry-btn'));
    await waitFor(() =>
      expect(view.queryByTestId('index-locked-panel')).toBeNull()
    );
    expect(attempt).toBe(2);
  });
});

describe('DiagnosticsDrawer (OBS-002 phys_footprint & OBS-003 hints)', () => {
  it('renders live phys_footprint breakdown, EnvResolver PATH/SSH_AUTH_SOCK hints, index.lock path, and Git command logs', async () => {
    let fetchCount = 0;
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_diagnostics_snapshot') {
        fetchCount += 1;
        return makeDiagnosticsSnapshot();
      }
      return null;
    };

    const view = render(<DiagnosticsDrawer onClose={() => undefined} />);

    await waitFor(() =>
      expect(view.getByTestId('diagnostics-memory-card')).toBeTruthy()
    );

    // OBS-002: Summed phys_footprint + per-PID WebKit breakdown + attributionMethod
    expect(view.getByTestId('diagnostics-memory-pill').textContent).toContain('158.0 MB');
    expect(view.getByTestId('diagnostics-attribution-method').textContent).toBe(
      'responsible_pid'
    );
    expect(view.getByTestId('diagnostics-proc-4100').textContent).toContain('wa-diff');
    expect(view.getByTestId('diagnostics-proc-4101').textContent).toContain(
      'WebKit.WebContent'
    );
    expect(view.getByTestId('diagnostics-proc-4102').textContent).toContain('WebKit.GPU');
    expect(view.getByTestId('diagnostics-proc-4103').textContent).toContain(
      'WebKit.Networking'
    );

    // Watched count + paths
    expect(view.getByTestId('diagnostics-watched-count').textContent).toContain('正在监控 12 个仓库');
    expect(view.getByTestId('diagnostics-paths').textContent).toContain(
      '/Users/lim/Library/Logs/wa-diff'
    );
    expect(view.getByTestId('diagnostics-paths').textContent).toContain('wa-diff.db');

    // OBS-003: EnvResolver PATH / SSH_AUTH_SOCK status + resolved index.lock path + hook detail
    expect(view.getByTestId('env-hint-path').textContent).toContain('PATH 已设置');
    expect(view.getByTestId('env-hint-ssh').textContent).toContain('SSH_AUTH_SOCK 未设置');
    expect(view.getByTestId('env-hint-ssh-warning')).toBeTruthy();
    expect(view.getByTestId('diagnostics-lock-path').textContent).toBe(
      '/tmp/repo-01/.git/worktrees/feat/index.lock'
    );
    expect(view.getByTestId('diagnostics-hook-hint').textContent).toContain(
      'eslint found 2 errors'
    );

    // Recent command log table + Errors filter + Refresh
    expect(view.getByTestId('diagnostics-cmd-row-cmd-1')).toBeTruthy();
    expect(view.getByTestId('diagnostics-cmd-row-cmd-2')).toBeTruthy();
    expect(view.getByTestId('diagnostics-cmd-row-cmd-3')).toBeTruthy();

    fireEvent.click(view.getByTestId('diagnostics-filter-errors'));
    expect(view.queryByTestId('diagnostics-cmd-row-cmd-1')).toBeNull();
    expect(view.getByTestId('diagnostics-cmd-row-cmd-2')).toBeTruthy();
    expect(view.getByTestId('diagnostics-cmd-row-cmd-3')).toBeTruthy();

    fireEvent.click(view.getByTestId('diagnostics-refresh-btn'));
    await waitFor(() => expect(fetchCount).toBe(2));
  });
});

it('opens clean-tree Amend in one click and submits with ⌘↵ only inside the box', async () => {
  const worktree = makeWorktree({ dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0 });
  mockInvokeImpl = async (cmd) => cmd === 'check_head_pushed' ? false : '123456789';
  const view = render(<EmbeddedCommitBox worktree={worktree} onMutated={() => {}} />);
  expect(view.queryByTestId('commit-summary-input')).toBeNull();
  fireEvent.click(view.getByTestId('commit-clean-strip'));
  expect((view.getByTestId('commit-amend-checkbox') as HTMLInputElement).checked).toBe(true);
  const input = view.getByTestId('commit-summary-input');
  typeIntoField(input, '修正摘要');
  await waitFor(() => expect((view.getByTestId('commit-submit-btn') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
  expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'commit_changes')).toBe(false);
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
  await waitFor(() => expect(invokeSpy.mock.calls.filter(([cmd]) => cmd === 'commit_changes'))
    .toEqual([['commit_changes', { worktreePath: worktree.path, message: '修正摘要', amend: true }]]));
});
