import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  DiffBundle,
  DiffFileEntry,
  DiffScope,
  ExternalEditor,
  WorktreeSummary,
} from '../../types/ipc';
import type { ActiveWorkbenchMode } from '../../types/slots';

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
  CustomEvent: activeWin.CustomEvent,
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  customElements: activeWin.customElements,
});

const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

/**
 * Simulates typing into a controlled React text input reliably whether `react-dom` initialized
 * before or after `happy-dom` in a multi-file `bun test src/` run.
 */
function typeIntoInput(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.keyUp(element, { key: value.slice(-1) || 'Backspace' });
}

type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled invoke');
};

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { DiffWorkbench } = await import('./DiffWorkbench');
const { FallbackCards } = await import('./FallbackCards');
const { MAX_CACHED_REPOS, useDiffStore } = await import('./diffStore');
const { useBlameStore } = await import('../../components/diff/blameStore');
const { useReviewStore } = await import('../review/reviewStore');
const { patchUiPrefs, readUiPrefs } = await import('../../utils/uiPrefs');
const { canonicalScopeKey } = await import('../../types/ipc');

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-main',
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    name: 'main',
    path: '/tmp/repo-01',
    isMain: true,
    branch: 'feat/task-006',
    headShortSha: 'a1b2c3d',
    detached: false,
    unborn: false,
    dirtyFileCount: 2,
    stagedCount: 1,
    unstagedCount: 1,
    untrackedCount: 0,
    insertions: 6,
    deletions: 2,
    ahead: 1,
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
    lastRefreshedAt: '2026-12-26T00:00:00Z',
    ...overrides,
  };
}

function makeTextFile(path: string, overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    worktreeId: 'wt-main',
    worktreePath: '/tmp/repo-01',
    worktreeName: 'main',
    branchOrSha: 'feat/task-006',
    path,
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 3,
    deletions: 1,
    byteSize: 420,
    lineCount: 10,
    diffSha256: `sha-${path}`,
    patchText: [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -1,3 +1,4 @@',
      ' export function alpha() {',
      '-  return 1;',
      '+  const next = 2;',
      '+  return next;',
      ' }',
      '@@ -20,2 +21,3 @@',
      ' export function beta() {',
      '+  return true;',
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
        staged: true,
        lines: [
          { kind: 'context', oldLine: 1, newLine: 1, content: 'export function alpha() {' },
          { kind: 'del', oldLine: 2, content: '  return 1;' },
          { kind: 'add', newLine: 2, content: '  const next = 2;' },
          { kind: 'add', newLine: 3, content: '  return next;' },
          { kind: 'context', oldLine: 3, newLine: 4, content: '}' },
        ],
      },
      {
        index: 1,
        header: '@@ -20,2 +21,3 @@',
        oldStart: 20,
        oldLines: 2,
        newStart: 21,
        newLines: 3,
        staged: false,
        lines: [
          { kind: 'context', oldLine: 20, newLine: 21, content: 'export function beta() {' },
          { kind: 'add', newLine: 22, content: '  return true;' },
          { kind: 'context', oldLine: 21, newLine: 23, content: '}' },
        ],
      },
    ],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

function makeBundle(files: DiffFileEntry[], scopeKey = 'uncommitted'): DiffBundle {
  return {
    scopeKey,
    files,
    totalInsertions: files.reduce((a, f) => a + f.insertions, 0),
    totalDeletions: files.reduce((a, f) => a + f.deletions, 0),
    viewedCount: files.filter((f) => f.viewedStatus === 'viewed').length,
    totalFiles: files.length,
  };
}

beforeEach(() => {
  useDiffStore.getState().reset();
  useBlameStore.getState().evictAll();
  invokeSpy.mockClear();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args),
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  };
  mockInvokeImpl = async (cmd) => {
    if (cmd === 'list_annotations') return [];
    if (cmd === 'list_branches') return [];
    if (cmd === 'detect_external_editors') {
      const editors: ExternalEditor[] = [
        {
          id: 'vscode',
          name: 'Visual Studio Code',
          appPath: '/Applications/Visual Studio Code.app',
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
      ];
      return editors;
    }
    if (cmd === 'open_in_external_tool') return null;
    return makeBundle([]);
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

describe('diffStore LRU cache eviction (NFR-003)', () => {
  it('defaults wordWrap to true and strictly caps cached repos at 5 with LRU eviction', () => {
    const store = useDiffStore.getState();
    expect(MAX_CACHED_REPOS).toBe(5);
    expect(store.wordWrap).toBe(true);
    expect(store.layout).toBe('split');
    expect(store.collapseUnchanged).toBe(true);

    // Populate 5 distinct repos
    for (let i = 1; i <= 5; i += 1) {
      useDiffStore
        .getState()
        .putCachedBundle(`repo-${i}`, `wt-${i}::uncommitted`, makeBundle([]));
    }
    expect(Object.keys(useDiffStore.getState().cachedBundlesByRepo)).toHaveLength(5);
    expect(useDiffStore.getState().repoCacheOrder).toEqual([
      'repo-1',
      'repo-2',
      'repo-3',
      'repo-4',
      'repo-5',
    ]);

    // Access repo-1 -> promotes repo-1 to MRU; repo-2 is now least-recently-used
    useDiffStore.getState().touchRepoCache('repo-1');
    expect(useDiffStore.getState().repoCacheOrder[0]).toBe('repo-2');
    expect(useDiffStore.getState().repoCacheOrder[4]).toBe('repo-1');

    // Insert 6th repo -> must evict repo-2 and retain exactly 5 repos
    useDiffStore
      .getState()
      .putCachedBundle('repo-6', 'wt-6::uncommitted', makeBundle([]));
    const after6 = useDiffStore.getState();
    expect(Object.keys(after6.cachedBundlesByRepo)).toHaveLength(5);
    expect(after6.cachedBundlesByRepo['repo-2']).toBeUndefined();
    expect(after6.cachedBundlesByRepo['repo-1']).toBeDefined();
    expect(after6.cachedBundlesByRepo['repo-6']).toBeDefined();

    // Insert 7th and 8th repos -> cache must never exceed 5
    useDiffStore
      .getState()
      .putCachedBundle('repo-7', 'wt-7::uncommitted', makeBundle([]));
    useDiffStore
      .getState()
      .putCachedBundle('repo-8', 'wt-8::uncommitted', makeBundle([]));
    const after8 = useDiffStore.getState();
    expect(Object.keys(after8.cachedBundlesByRepo)).toHaveLength(5);
    expect(after8.repoCacheOrder).toEqual([
      'repo-5',
      'repo-1',
      'repo-6',
      'repo-7',
      'repo-8',
    ]);
  });
});

describe('DiffWorkbench scopes, toggles, keyboard navigation, and slots', () => {
  it('switches across all 4 diff scopes and workbench modes cleanly', async () => {
    const fileA = makeTextFile('src/diff/alpha.ts');
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([fileA]);
      if (cmd === 'list_annotations') return [];
      if (cmd === 'list_branches') return [];
      return null;
    };

    const scopes: DiffScope[] = [];
    const modes: ActiveWorkbenchMode[] = [];
    const wt = makeWorktree();

    const view = render(
      <DiffWorkbench
        mode="diff"
        worktree={wt}
        scope={{ kind: 'uncommitted' }}
        onScopeChange={(s) => scopes.push(s)}
        onModeChange={(m) => modes.push(m)}
        onRequestRefresh={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('diff-file-card-src/diff/alpha.ts')).toBeTruthy();
    });

    const topbar = view.getByTestId('workbench-topbar');
    expect(topbar.querySelectorAll('[data-anchor]')).toHaveLength(5);
    expect(view.queryByTestId('scope-btn-branch-base')).toBeNull();
    fireEvent.click(view.getByTestId('scope-dropdown'));
    // Switch to Branch vs Base
    fireEvent.click(view.getByTestId('scope-btn-branch-base'));
    expect(scopes.at(-1)).toEqual({ kind: 'branch_base', baseRef: 'main' });

    // Rerender in Branch vs Base and submit custom base ref
    view.rerender(
      <DiffWorkbench
        mode="diff"
        worktree={wt}
        scope={{ kind: 'branch_base', baseRef: 'main' }}
        onScopeChange={(s) => scopes.push(s)}
        onModeChange={(m) => modes.push(m)}
        onRequestRefresh={() => {}}
      />
    );
    typeIntoInput(view.getByTestId('input-base-ref'), 'develop');
    fireEvent.submit(view.getByTestId('scope-branch-base-form'));
    expect(scopes.at(-1)).toEqual({ kind: 'branch_base', baseRef: 'develop' });

    // Switch to Commits (single + range)
    fireEvent.click(view.getByTestId('scope-dropdown'));
    fireEvent.click(view.getByTestId('scope-btn-commits'));
    expect(scopes.at(-1)).toEqual({ kind: 'commit', sha: 'a1b2c3d' });

    view.rerender(
      <DiffWorkbench
        mode="diff"
        worktree={wt}
        scope={{ kind: 'commit', sha: 'a1b2c3d' }}
        onScopeChange={(s) => scopes.push(s)}
        onModeChange={(m) => modes.push(m)}
        onRequestRefresh={() => {}}
      />
    );
    typeIntoInput(view.getByTestId('input-commit-sha'), '1111aaa..2222bbb');
    fireEvent.submit(view.getByTestId('scope-commits-form'));
    expect(scopes.at(-1)).toEqual({
      kind: 'range',
      fromSha: '1111aaa',
      toSha: '2222bbb',
    });

    // Switch to Compare Refs
    fireEvent.click(view.getByTestId('scope-dropdown'));
    fireEvent.click(view.getByTestId('scope-btn-refs'));
    expect(scopes.at(-1)).toEqual({ kind: 'refs', refA: 'main', refB: 'HEAD' });

    view.rerender(
      <DiffWorkbench
        mode="diff"
        worktree={wt}
        scope={{ kind: 'refs', refA: 'main', refB: 'HEAD' }}
        onScopeChange={(s) => scopes.push(s)}
        onModeChange={(m) => modes.push(m)}
        onRequestRefresh={() => {}}
      />
    );
    typeIntoInput(view.getByTestId('input-ref-a'), 'v1.0');
    typeIntoInput(view.getByTestId('input-ref-b'), 'release');
    fireEvent.submit(view.getByTestId('scope-refs-form'));
    expect(scopes.at(-1)).toEqual({ kind: 'refs', refA: 'v1.0', refB: 'release' });

    // Mode tabs (Graph & Files)
    fireEvent.click(view.getByTestId('mode-tab-graph'));
    fireEvent.click(view.getByTestId('scope-dropdown'));
    fireEvent.click(view.getByTestId('mode-tab-files'));
    expect(modes).toEqual(['graph', 'files']);
  });

  it('toggles Split/Unified, Continuous/Single, collapse unchanged, whitespace, and word wrap', async () => {
    const fileA = makeTextFile('src/a.ts', { viewedStatus: 'viewed' });
    const fileB = makeTextFile('src/b.ts', { viewedStatus: 'stale' });
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([fileA, fileB]);
      if (cmd === 'list_annotations') return [];
      if (cmd === 'list_branches') return [];
      return null;
    };

    const view = render(
      <DiffWorkbench
        mode="diff"
        worktree={makeWorktree()}
        scope={{ kind: 'uncommitted' }}
        onScopeChange={() => {}}
        onModeChange={() => {}}
        onRequestRefresh={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('diff-file-card-src/a.ts')).toBeTruthy();
      expect(view.getByTestId('diff-file-card-src/b.ts')).toBeTruthy();
    });

    const firstRenderer = view.getAllByTestId('diff-renderer-fallback')[0];
    expect(firstRenderer.getAttribute('data-layout')).toBe('split');
    expect(firstRenderer.getAttribute('data-word-wrap')).toBe('true');
    expect(firstRenderer.getAttribute('data-collapse-unchanged')).toBe('true');
    expect(firstRenderer.getAttribute('data-show-whitespace')).toBe('false');

    fireEvent.click(view.getByTestId('view-options-btn'));
    // Toggle Unified, Collapse Unchanged, Whitespace, Wrap
    fireEvent.click(view.getByTestId('layout-btn-unified'));
    fireEvent.click(view.getByTestId('toggle-collapse-unchanged'));
    fireEvent.click(view.getByTestId('toggle-whitespace'));
    fireEvent.click(view.getByTestId('toggle-word-wrap'));

    const updatedRenderer = view.getAllByTestId('diff-renderer-fallback')[0];
    expect(updatedRenderer.getAttribute('data-layout')).toBe('unified');
    expect(updatedRenderer.getAttribute('data-collapse-unchanged')).toBe('false');
    expect(updatedRenderer.getAttribute('data-show-whitespace')).toBe('true');
    expect(updatedRenderer.getAttribute('data-word-wrap')).toBe('false');

    // Switch to Single-file focus mode -> only active file renders
    fireEvent.click(view.getByTestId('viewmode-btn-single'));
    expect(view.queryByTestId('diff-file-card-src/a.ts')).toBeTruthy();
    expect(view.queryByTestId('diff-file-card-src/b.ts')).toBeNull();

    const prefs = JSON.parse(localStorage.getItem('wa-diff:ui-prefs:v2') ?? '{}');
    expect(prefs).toMatchObject({
      layout: 'unified', viewMode: 'single', collapseUnchanged: false, showWhitespace: true, wordWrap: false,
    });
    fireEvent.keyDown(window, {key: 'Escape'});
    expect(view.queryByTestId('toggle-word-wrap')).toBeNull();

    // Verify file tree search & viewed/stale markers
    expect(view.getByTestId('tree-file-src/a.ts').getAttribute('data-viewed-status')).toBe('viewed');
    expect(view.getByTestId('tree-file-src/b.ts').getAttribute('data-viewed-status')).toBe('stale');

    typeIntoInput(view.getByTestId('file-tree-search'), 'b.ts');
    expect(Boolean(view.queryByTestId('tree-file-src/a.ts'))).toBe(false);
    expect(view.getByTestId('tree-file-src/b.ts')).toBeTruthy();
  });

  it('supports F7 / Shift+F7 hunk navigation and j / k file navigation', async () => {
    const fileA = makeTextFile('src/first.ts');
    const fileB = makeTextFile('src/second.ts');
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([fileA, fileB]);
      if (cmd === 'list_annotations') return [];
      if (cmd === 'list_branches') return [];
      return null;
    };

    const view = render(
      <DiffWorkbench
        mode="diff"
        worktree={makeWorktree()}
        scope={{ kind: 'uncommitted' }}
        onScopeChange={() => {}}
        onModeChange={() => {}}
        onRequestRefresh={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('diff-file-card-src/first.ts')).toBeTruthy();
    });

    // Initially at file 1/2, hunk 1/2
    expect(view.getByTestId('nav-file-position').textContent).toBe('1/2');
    expect(view.getByTestId('nav-hunk-position').textContent).toBe('H1/2');

    // F7 -> hunk 2/2 of first.ts
    fireEvent.keyDown(window, { key: 'F7' });
    expect(view.getByTestId('nav-hunk-position').textContent).toBe('H2/2');

    // F7 again -> advances across file boundary to second.ts hunk 1/2
    fireEvent.keyDown(window, { key: 'F7' });
    expect(view.getByTestId('nav-file-position').textContent).toBe('2/2');
    expect(view.getByTestId('nav-hunk-position').textContent).toBe('H1/2');

    // Shift+F7 -> steps back across file boundary to first.ts hunk 2/2
    fireEvent.keyDown(window, { key: 'F7', shiftKey: true });
    expect(view.getByTestId('nav-file-position').textContent).toBe('1/2');
    expect(view.getByTestId('nav-hunk-position').textContent).toBe('H2/2');

    // j -> second.ts, k -> first.ts
    fireEvent.keyDown(window, { key: 'j' });
    expect(view.getByTestId('nav-file-position').textContent).toBe('2/2');
    fireEvent.keyDown(window, { key: 'k' });
    expect(view.getByTestId('nav-file-position').textContent).toBe('1/2');

    // Pressing j inside search input must NOT steal focus / navigate files
    const searchInput = view.getByTestId('file-tree-search');
    fireEvent.keyDown(searchInput, { key: 'j' });
    expect(view.getByTestId('nav-file-position').textContent).toBe('1/2');
  });

  it('mounts ReviewOverlaySlot, HunkStageControls, FilesBlameSlot, and InlineEditSlot cleanly', async () => {
    const fileA = makeTextFile('src/slot_target.ts');
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([fileA]);
      if (cmd === 'list_annotations') return [];
      if (cmd === 'list_branches') return [];
      return null;
    };

    const view = render(
      <DiffWorkbench
        mode="diff"
        worktree={makeWorktree()}
        scope={{ kind: 'uncommitted' }}
        onScopeChange={() => {}}
        onModeChange={() => {}}
        onRequestRefresh={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('review-overlay-slot-src/slot_target.ts')).toBeTruthy();
    });

    // Per-hunk HunkStageControls slots mounted with accurate staged metadata
    const hunk0 = view.getByTestId('hunk-stage-slot-src/slot_target.ts-0');
    const hunk1 = view.getByTestId('hunk-stage-slot-src/slot_target.ts-1');
    expect(hunk0.getAttribute('data-hunk-staged')).toBe('true');
    expect(hunk1.getAttribute('data-hunk-staged')).toBe('false');

    // Both file action menus still open history, with no working-tree Blame shortcut.
    expect(view.queryByTestId('file-blame-btn-src/slot_target.ts')).toBeNull();
    fireEvent.contextMenu(view.getByTestId('tree-file-src/slot_target.ts'));
    expect(view.queryByRole('button', { name: 'Blame' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '查看文件历史' }));
    expect(view.queryByTestId('drawer-switch-blame')).toBeNull();
    expect(view.getByTestId('files-blame-slot-history_drawer')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(view.getByTestId('file-menu-src/slot_target.ts'));
    expect(view.queryByRole('button', { name: 'Blame' })).toBeNull();
    fireEvent.click(view.getByTestId('file-history-btn-src/slot_target.ts'));
    expect(view.getByTestId('diff-blame-drawer')).toBeTruthy();
    expect(view.getByTestId('files-blame-stub')).toBeTruthy();
    expect(view.queryByTestId('drawer-switch-blame')).toBeNull();
    expect(invokeSpy.mock.calls.filter(([cmd]) => cmd === 'get_file_history')).toHaveLength(2);
    expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'get_file_blame')).toBe(false);
    fireEvent.click(view.getByTestId('close-blame-drawer'));
    expect(view.queryByTestId('diff-blame-drawer')).toBeNull();

    // Edit button mounts InlineEditSlot
    fireEvent.click(view.getByTestId('file-edit-btn-src/slot_target.ts'));
    expect(view.getByTestId('inline-edit-host-src/slot_target.ts')).toBeTruthy();
    expect(view.getByTestId('inline-edit-stub')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: '取消' }));
    expect(view.queryByTestId('inline-edit-stub')).toBeNull();
  });

  it('loads oversized files via Load Anyway and transforms fallback card into diff view', async () => {
    const largeWithheld = makeTextFile('logs/huge.log', {
      kind: 'large',
      byteSize: 3 * 1024 * 1024,
      insertions: 12_000,
      deletions: 0,
      lineCount: 12_000,
      patchText: undefined,
      hunks: [],
      editable: false,
      readOnlyReason: 'Large file (> 2 MB or > 10,000 changed lines) is read-only',
    });

    const largeLoaded: DiffFileEntry = {
      ...largeWithheld,
      patchText: [
        'diff --git a/logs/huge.log b/logs/huge.log',
        '--- /dev/null',
        '+++ b/logs/huge.log',
        '@@ -0,0 +1,2 @@',
        '+oversized line 1',
        '+oversized line 2',
        '',
      ].join('\n'),
      hunks: [
        {
          index: 0,
          header: '@@ -0,0 +1,2 @@',
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          staged: false,
          lines: [
            { kind: 'add', newLine: 1, content: 'oversized line 1' },
            { kind: 'add', newLine: 2, content: 'oversized line 2' },
          ],
        },
      ],
    };

    mockInvokeImpl = async (cmd) => {
      if (cmd === 'get_worktree_diff') return makeBundle([largeWithheld]);
      if (cmd === 'load_oversized_file_diff') return largeLoaded;
      if (cmd === 'list_annotations') return [];
      if (cmd === 'list_branches') return [];
      return null;
    };

    const view = render(
      <DiffWorkbench
        mode="diff"
        worktree={makeWorktree()}
        scope={{ kind: 'uncommitted' }}
        onScopeChange={() => {}}
        onModeChange={() => {}}
        onRequestRefresh={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('fallback-card-large')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(view.getByTestId('fallback-load-anyway'));
    });

    await waitFor(() => {
      expect(view.queryByTestId('fallback-card-large')).toBeNull();
      expect(view.getByTestId('diff-renderer-fallback')).toBeTruthy();
      expect(view.getByText('oversized line 1')).toBeTruthy();
    });

    const loadCall = invokeSpy.mock.calls.find((c) => c[0] === 'load_oversized_file_diff');
    expect(loadCall).toBeTruthy();
  });
});

describe('FallbackCards variants (FR-007, BR-006)', () => {
  it('renders all 7 fallback variants with accurate metadata and actions', () => {
    const onLoadAnyway = mock(() => {});
    const onOpenExternal = mock(() => {});

    const cases: Array<{
      kind: DiffFileEntry['kind'];
      extra: Partial<DiffFileEntry>;
      expectedText: RegExp;
    }> = [
      {
        kind: 'large',
        extra: { byteSize: 2_600_000, insertions: 11_000, lineCount: 11_000 },
        expectedText: /大文件 Diff 已折叠/i,
      },
      {
        kind: 'minified',
        extra: { byteSize: 64_000 },
        expectedText: /检测到压缩文件/i,
      },
      {
        kind: 'binary',
        extra: { byteSize: 16_384 },
        expectedText: /二进制文件已改动/i,
      },
      {
        kind: 'image',
        extra: {
          path: 'assets/logo.png',
          byteSize: 8_192,
          newContent: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        },
        expectedText: /图片资源/i,
      },
      {
        kind: 'symlink',
        extra: {
          path: 'bin/current',
          symlinkTarget: '../releases/v2',
          readOnlyReason: 'Symlink is read-only',
        },
        expectedText: /\.\.\/releases\/v2/,
      },
      {
        kind: 'lfs',
        extra: { path: 'models/weights.bin', byteSize: 132 },
        expectedText: /Git LFS 指针/i,
      },
      {
        kind: 'submodule',
        extra: {
          path: 'vendor/core',
          status: 'submodule',
          submoduleStatus: 'Pointer 1a2b3c4 → 9f8e7d6 · Modified content',
          readOnlyReason: 'Submodule pointer is read-only',
        },
        expectedText: /Pointer 1a2b3c4 → 9f8e7d6/,
      },
    ];

    for (const c of cases) {
      const file = makeTextFile(c.extra.path ?? `file.${c.kind}`, {
        kind: c.kind,
        patchText: undefined,
        hunks: [],
        editable: false,
        ...c.extra,
      });

      const view = render(
        <FallbackCards
          file={file}
          onLoadAnyway={c.kind === 'large' || c.kind === 'minified' ? onLoadAnyway : undefined}
          onOpenExternal={onOpenExternal}
        />
      );

      expect(view.getByTestId(`fallback-card-${c.kind}`)).toBeTruthy();
      expect(view.getByText(c.expectedText)).toBeTruthy();

      if (c.kind === 'large' || c.kind === 'minified') {
        fireEvent.click(view.getByTestId('fallback-load-anyway'));
      }
      if (c.kind === 'image') {
        expect(view.getByTestId('fallback-image-preview')).toBeTruthy();
      }
      if (c.kind === 'symlink') {
        expect(view.getByTestId('fallback-symlink-target')).toBeTruthy();
        fireEvent.click(view.getByTestId('fallback-open-terminal'));
      }
      if (c.kind === 'submodule') {
        expect(view.getByTestId('fallback-submodule-status')).toBeTruthy();
        expect(view.getByText(/Submodule 只读/i)).toBeTruthy();
        fireEvent.click(view.getByTestId('fallback-open-editor'));
      }

      cleanup();
    }

    expect(onLoadAnyway).toHaveBeenCalledTimes(2);
    expect(onOpenExternal).toHaveBeenCalledTimes(2);
  });
});

it('exposes collapsed Commit in one click, auto-expands and strips comments for a ready Revert', async () => {
  const worktree = makeWorktree();
  const props = {
    mode: 'diff' as const, worktree, scope: {kind:'uncommitted' as const},
    onScopeChange: () => {}, onModeChange: () => {}, onRequestRefresh: () => {},
  };
  mockInvokeImpl = async (cmd) => cmd === 'get_worktree_diff'
    ? makeBundle([makeTextFile('test.ts', { staged: true })]) : [];
  const { useCommitStore } = await import('../commit-drawer/commitStore');
  useCommitStore.getState().reset();
  useDiffStore.getState().setFileTreeCollapsed(true);
  const view = render(<DiffWorkbench {...props} />);
  await view.findByTestId('diff-file-card-test.ts');
  expect(view.getByTestId('expand-file-tree').textContent).toContain('已暂存 1');
  expect(view.queryByTestId('embedded-commit-box')).toBeNull();
  fireEvent.click(view.getByTestId('expand-file-tree'));
  expect(view.getByTestId('diff-file-tree').contains(view.getByTestId('embedded-commit-box'))).toBe(true);
  fireEvent.click(view.getByTestId('view-options-btn'));
  fireEvent.click(view.getByTestId('toggle-file-tree'));
  expect(view.queryByTestId('embedded-commit-box')).toBeNull();
  view.rerender(<DiffWorkbench {...props} worktree={{ ...worktree, conflictState: {
    kind: 'revert', readyToComplete: true, canAbort: true, conflictedFiles: [],
    preparedMessage: '# Revert\n撤销提交\n\n保留正文\n# 冲突\n# src/main.ts',
  }}} />);
  expect((view.getByTestId('commit-summary-input') as HTMLInputElement).value).toBe('撤销提交');
  expect((view.getByTestId('commit-description-input') as HTMLTextAreaElement).value).toBe('保留正文');
  expect(view.getByTestId('commit-submit-btn').textContent).toContain('完成 Revert Commit');
});

it('refreshes staged counts after writes and honors invalidation while the Worktree is unchanged', async () => {
  const worktree = makeWorktree({stagedCount:0});
  const onRequestRefresh = mock(() => undefined);
  let staged = false;
  let fetches = 0;
  mockInvokeImpl = async (cmd) => {
    if (cmd === 'get_worktree_diff') {
      fetches += 1;
      return makeBundle([makeTextFile('change.ts', { staged, unstaged: !staged })]);
    }
    if (cmd === 'stage_files') staged = true;
    return [];
  };
  const view = render(<DiffWorkbench mode="diff" worktree={worktree} scope={{kind:'uncommitted'}}
    onScopeChange={() => {}} onModeChange={() => {}} onRequestRefresh={onRequestRefresh} />);
  fireEvent.click(await view.findByTestId('stage-file-change.ts'));
  await waitFor(() => expect(view.getByTestId('staged-file-count').textContent).toBe('已暂存 1 个文件'));
  expect(view.getByTestId('unstage-file-change.ts')).toBeTruthy();
  expect(onRequestRefresh).toHaveBeenCalledTimes(1);
  const previous = fetches;
  useDiffStore.getState().invalidateRepoCache();
  await waitFor(() => expect(fetches).toBeGreaterThan(previous));
});

describe('Main Diff Blame', () => {
  const oldRef = 'a'.repeat(40);
  const newRef = 'b'.repeat(40);
  const authorSha = 'c'.repeat(40);
  const blameCalls = () => invokeSpy.mock.calls
    .filter(([cmd]) => cmd === 'get_diff_file_blame').map(([, args]) => args);

  function renderDiff(files: DiffFileEntry[], scope: DiffScope = { kind: 'uncommitted' }) {
    const onScopeChange = mock((_scope: DiffScope) => {});
    const worktree = makeWorktree();
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'get_worktree_diff') {
        return {
          ...makeBundle(files, canonicalScopeKey(scope)),
          oldRef, newRef: scope.kind === 'uncommitted' ? null : newRef,
        };
      }
      if (cmd === 'get_diff_file_blame') {
        return {
          kind: 'loaded', isShallow: false, hasShallowBoundary: false,
          lines: [1, 2, 3, 4].map(lineNumber => ({
            lineNumber, author: args?.rev === oldRef ? '原作者' : '新作者',
            sha: authorSha, shortSha: authorSha.slice(0, 7),
            timestamp: 1700000000, summary: '添加计算方法', isUncommitted: false, content: '',
          })),
        };
      }
      if (cmd === 'open_inline_edit') {
        return {
          worktreePath: worktree.path, filePath: args?.filePath,
          content: 'let n = 1;\n', contentSha256: 'opening-sha', lineEnding: 'lf',
          baseContent: 'let n = 0;\n', hasStagedHunks: false,
        };
      }
      return [];
    };
    const view = render(<DiffWorkbench mode="diff" worktree={worktree} scope={scope}
      onScopeChange={onScopeChange} onModeChange={() => {}} onRequestRefresh={() => {}} />);
    return { ...view, onScopeChange };
  }

  it('guides a missing selection back to the project tree without loading a Diff', () => {
    const view = render(<DiffWorkbench mode="diff" worktree={null} scope={{ kind: 'uncommitted' }}
      onScopeChange={() => {}} onModeChange={() => {}} onRequestRefresh={() => {}} />);
    const guidance = view.getByTestId('diff-no-worktree');
    expect(guidance.textContent).toContain('项目树');
    expect(guidance.textContent).not.toContain('收件箱');
    expect(guidance.querySelector('button')).toBeNull();
    expect(invokeSpy).not.toHaveBeenCalled();
  });

  it('starts off, saves its own preference and loads only the file activated by click or keyboard', async () => {
    patchUiPrefs({ commitDetailBlameEnabled: false });
    const view = renderDiff(['a.ts', 'b.ts', 'c.ts'].map(path => makeTextFile(path)));
    await view.findByTestId('diff-file-card-a.ts');
    expect(useDiffStore.getState().diffBlameEnabled).toBe(false);
    expect(view.queryByTestId('blame-diff-renderer')).toBeNull();
    expect(view.queryByText('聚焦并加载 Blame')).toBeNull();
    expect(blameCalls()).toHaveLength(0);

    fireEvent.click(view.getByTestId('view-options-btn'));
    const toggle = view.getByTestId('toggle-diff-blame');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.textContent).toContain('行提交者 (Blame)');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(readUiPrefs()).toMatchObject({ diffBlameEnabled: true, commitDetailBlameEnabled: false });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(blameCalls()).toHaveLength(2));
    expect(blameCalls()).toEqual([
      { worktreePath: '/tmp/repo-01', filePath: 'a.ts', rev: oldRef, allowLarge: false },
      { worktreePath: '/tmp/repo-01', filePath: 'a.ts', rev: null, allowLarge: false },
    ]);
    expect(view.getByTestId('blame-diff-renderer').getAttribute('data-scroll')).toBe('flow');
    expect(view.getByTestId('diff-file-card-b.ts').querySelector('[data-testid="diff-renderer-fallback"]')).toBeTruthy();
    expect(view.getAllByText('聚焦并加载 Blame')).toHaveLength(2);

    fireEvent.click(view.getByTestId('focus-blame-b.ts'));
    await waitFor(() => expect(blameCalls().map(c => c?.filePath)).toEqual(['a.ts', 'a.ts', 'b.ts', 'b.ts']));
    expect(view.getByTestId('diff-file-card-b.ts').contains(view.getByTestId('blame-diff-renderer'))).toBe(true);
    expect(view.getByTestId('focus-blame-a.ts')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(blameCalls().slice(4).map(c => c?.filePath)).toEqual(['c.ts', 'c.ts']));
    fireEvent.keyDown(window, { key: 'k' });
    expect(view.getByTestId('diff-file-card-b.ts').contains(view.getByTestId('blame-diff-renderer'))).toBe(true);
    expect(blameCalls()).toHaveLength(6);

    fireEvent.click(view.getByTestId('view-options-btn'));
    fireEvent.click(view.getByTestId('viewmode-btn-single'));
    expect(view.getByTestId('blame-diff-renderer').getAttribute('data-scroll')).toBe('single');
    expect(view.queryByText('聚焦并加载 Blame')).toBeNull();
    patchUiPrefs({ commitDetailBlameEnabled: true });
    fireEvent.click(view.getByTestId('toggle-diff-blame'));
    expect(readUiPrefs()).toMatchObject({ diffBlameEnabled: false, commitDetailBlameEnabled: true });
    expect(view.queryByTestId('blame-diff-renderer')).toBeNull();
    expect(useBlameStore.getState().cache.size).toBe(6);
    await act(async () => useDiffStore.getState().invalidateRepoCache('/tmp/repo-01/.git'));
    expect(useBlameStore.getState().cache.size).toBe(0);
    expect(blameCalls()).toHaveLength(6);
  });

  const scopes: DiffScope[] = [
    { kind: 'branch_base', baseRef: 'main' },
    { kind: 'commit', sha: '123abcd' },
    { kind: 'range', fromSha: '1'.repeat(7), toSha: '2'.repeat(7) },
    { kind: 'refs', refA: 'main', refB: 'HEAD' },
  ];
  for (const scope of scopes) {
    it(`uses the resolved bundle revisions in ${scope.kind} and inspects a commit via the popover`, async () => {
      useDiffStore.getState().setDiffBlameEnabled(true);
      const view = renderDiff([makeTextFile('renamed.ts', { oldPath: 'old.ts', status: 'renamed' })], scope);
      const renderer = await view.findByTestId('blame-diff-renderer');
      await waitFor(() => expect(renderer.querySelector('button.blame-cell')).toBeTruthy());
      expect(blameCalls()).toEqual([
        { worktreePath: '/tmp/repo-01', filePath: 'old.ts', rev: oldRef, allowLarge: false },
        { worktreePath: '/tmp/repo-01', filePath: 'renamed.ts', rev: newRef, allowLarge: false },
      ]);
      expect(view.queryByTestId('hunk-stage-controls-0')).toBeNull();
      fireEvent.click(renderer.querySelector('button.blame-cell')!);
      expect(view.getByTestId('commit-blame-popover').textContent).toContain(authorSha);
      expect(view.onScopeChange).not.toHaveBeenCalled();
      fireEvent.click(view.getByText('查看此提交'));
      expect(view.onScopeChange).toHaveBeenCalledWith({ kind: 'commit', sha: authorSha });
      expect(view.queryByTestId('commit-blame-popover')).toBeNull();
    });
  }

  it('shows the combined patch once and stages the original index-relative hunk', async () => {
    useDiffStore.getState().setDiffBlameEnabled(true);
    const file = makeTextFile('mixed.ts', { staged: true, unstaged: true,
      patchText: '@@ -1,2 +1,2 @@\n export function alpha() {\n-  return 1;\n+  return 42;\n',
    });
    const view = renderDiff([file]);
    const renderer = await view.findByTestId('blame-diff-renderer');
    await waitFor(() => expect(renderer.textContent).toContain('新作者'));
    expect(renderer.textContent).toContain('return 42;');
    expect(renderer.textContent).not.toContain('const next');
    expect(renderer.textContent).not.toContain('return true;');
    expect(renderer.querySelector('[data-side="new"][data-line-number="2"] .blame-cell')?.textContent).toBe('未提交');
    expect(view.getByTestId('unstage-hunk-btn-0')).toBeTruthy();
    expect(view.getByTestId('discard-hunk-1')).toBeTruthy();
    expect(renderer.querySelector('.blame-rows .wb-hunk')).toBeNull();
    fireEvent.click(view.getByTestId('stage-hunk-btn-1'));
    await waitFor(() => expect(blameCalls()).toHaveLength(4));
    const stage = invokeSpy.mock.calls.find(([cmd]) => cmd === 'stage_hunk');
    expect(stage?.[1]?.patch).toContain('+  return true;');
    expect(stage?.[1]?.patch).not.toContain('return 42;');
  });

  it('preserves inline controls, Viewed state, range annotations and unsaved editing while Blame is enabled', async () => {
    useDiffStore.getState().setDiffBlameEnabled(true);
    const view = renderDiff([makeTextFile('edit.ts', { viewedStatus: 'stale' }), makeTextFile('other.ts')]);
    const renderer = await view.findByTestId('blame-diff-renderer');
    expect(renderer.querySelectorAll('.blame-header .wb-hunk')).toHaveLength(2);
    expect(view.getByTestId('viewed-badge-edit.ts').getAttribute('data-viewed-status')).toBe('stale');
    fireEvent.click(renderer.querySelector('[data-side="new"][data-line-number="2"] code')!);
    fireEvent.click(renderer.querySelector('[data-side="new"][data-line-number="3"] code')!, { shiftKey: true });
    expect(useReviewStore.getState().composerDraft).toMatchObject({
      side: 'new', startLine: 2, endLine: 3, snippetText: '  const next = 2;\n  return next;',
    });
    expect(view.getByTestId('review-overlay-panel-edit.ts')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(view.getByTestId('file-edit-btn-edit.ts'));
    const editor = await view.findByTestId('inline-editor-textarea') as HTMLTextAreaElement;
    expect(view.queryByTestId('blame-diff-renderer')).toBeNull();
    fireEvent.focus(editor);
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.input(editor, { target: { value: 'unsaved' } });
    fireEvent.keyUp(editor, { key: 'd' });
    await view.findByTestId('inline-edit-dirty-badge');
    fireEvent.click(view.getByTestId('focus-blame-other.ts'));
    expect(view.getByTestId('unsaved-draft-guard')).toBeTruthy();
    fireEvent.click(view.getByTestId('unsaved-draft-keep'));
    expect(editor.value).toBe('unsaved');
    expect(blameCalls().some(call => call?.filePath === 'other.ts')).toBe(false);
    fireEvent.click(view.getByTestId('focus-blame-other.ts'));
    fireEvent.click(view.getByTestId('unsaved-draft-discard'));
    await waitFor(() => expect(blameCalls().filter(c => c?.filePath === 'other.ts')).toHaveLength(2));
    expect(view.queryByTestId('inline-editor-textarea')).toBeNull();
    expect(view.getByTestId('diff-file-card-other.ts').contains(view.getByTestId('blame-diff-renderer'))).toBe(true);
  });
});
