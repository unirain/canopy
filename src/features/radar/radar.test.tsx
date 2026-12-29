import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  DiffBundle,
  DiffFileEntry,
  ExternalEditor,
  IntakePreview,
  WorkspaceSnapshot,
  WorktreeSummary,
} from '../../types/ipc';

{
  const win =
    typeof window !== 'undefined' && 'HTMLInputElement' in window
      ? (window as unknown as Window)
      : new Window();
  const g = globalThis as Record<string, unknown>;
  const bindings: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Node: win.Node,
    Event: win.Event,
    InputEvent: win.InputEvent,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    customElements: win.customElements,
  };
  for (const [key, val] of Object.entries(bindings)) {
    if (g[key] === undefined) {
      g[key] = val;
    }
  }
}

const { act, cleanup, fireEvent, render, waitFor } = await import(
  '@testing-library/react'
);
const { RadarSidebar } = await import('./RadarSidebar');
const { PreferencesModal } = await import('./PreferencesModal');
const { RadarOverlays } = await import('./IntakeConfirmSheet');
const { useReviewStore } = await import('../review/reviewStore');
const { readUiPrefs, patchUiPrefs } = await import('../../utils/uiPrefs');
const { AllDirtyAggregator } = await import('./AllDirtyAggregator');
const { useRadarStore, buildRadarRows } = await import('./radarStore');

type InvokeHandler = (
  cmd: string,
  args?: Record<string, unknown>
) => unknown | Promise<unknown>;

interface InstalledTauriMock {
  calls: Array<{ cmd: string; args?: Record<string, unknown> }>;
  emit: (eventName: string, payload: unknown) => void;
  uninstall: () => void;
}

function installTauriMock(handler: InvokeHandler): InstalledTauriMock {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const callbacks = new Map<number, (payload: unknown) => void>();
  const listenersByEvent = new Map<string, Map<number, (event: { event: string; id: number; payload: unknown }) => void>>();
  let nextCbId = 1;
  let nextEventId = 1;

  const winRecord = window as unknown as Record<string, unknown>;
  const prevInternals = winRecord.__TAURI_INTERNALS__;
  const prevEventInternals = winRecord.__TAURI_EVENT_PLUGIN_INTERNALS__;

  winRecord.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' },
    },
    transformCallback: (cb: (payload: unknown) => void) => {
      const id = nextCbId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => {
      callbacks.delete(id);
    },
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'plugin:event|listen') {
        const eventName = String(args?.event ?? '');
        const cbId = Number(args?.handler ?? 0);
        const cb = callbacks.get(cbId);
        const eventId = nextEventId++;
        if (cb) {
          let map = listenersByEvent.get(eventName);
          if (!map) {
            map = new Map();
            listenersByEvent.set(eventName, map);
          }
          map.set(eventId, cb as (e: { event: string; id: number; payload: unknown }) => void);
        }
        return eventId;
      }
      if (cmd === 'plugin:event|unlisten') {
        const eventName = String(args?.event ?? '');
        const eventId = Number(args?.eventId ?? 0);
        listenersByEvent.get(eventName)?.delete(eventId);
        return null;
      }
      calls.push({ cmd, args });
      return await handler(cmd, args);
    },
  };

  winRecord.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (eventName: string, eventId: number) => {
      listenersByEvent.get(eventName)?.delete(eventId);
    },
  };

  return {
    calls,
    emit: (eventName: string, payload: unknown) => {
      const map = listenersByEvent.get(eventName);
      if (!map) return;
      for (const [id, cb] of map.entries()) {
        cb({ event: eventName, id, payload });
      }
    },
    uninstall: () => {
      if (prevInternals === undefined) {
        delete winRecord.__TAURI_INTERNALS__;
      } else {
        winRecord.__TAURI_INTERNALS__ = prevInternals;
      }
      if (prevEventInternals === undefined) {
        delete winRecord.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        winRecord.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    },
  };
}

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-alpha-main',
    repoId: 'repo-alpha',
    repoCommonGitDir: '/Users/lim/code/alpha/.git',
    repoName: 'alpha',
    name: 'alpha',
    path: '/Users/lim/code/alpha',
    isMain: true,
    branch: 'main',
    headShortSha: 'a1b2c3d',
    detached: false,
    unborn: false,
    dirtyFileCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    insertions: 0,
    deletions: 0,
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
    lastRefreshedAt: '2026-12-26T00:00:00Z',
    ...overrides,
  };
}

function makeRichSnapshot(): WorkspaceSnapshot {
  const alphaMain = makeWorktree({
    id: 'wt-alpha-main',
    repoId: 'repo-alpha',
    repoName: 'alpha',
    name: 'alpha',
    path: '/Users/lim/code/alpha',
    isMain: true,
    branch: 'main',
    dirtyFileCount: 3,
    unstagedCount: 2,
    untrackedCount: 1,
    insertions: 42,
    deletions: 11,
    ahead: 2,
    behind: 0,
    openNoteCount: 2,
  });

  const alphaLinked = makeWorktree({
    id: 'wt-alpha-feat',
    repoId: 'repo-alpha',
    repoName: 'alpha',
    name: 'alpha-wt-feat',
    path: '/Users/lim/code/alpha-wt-feat',
    isMain: false,
    branch: 'feat/radar-filters',
    dirtyFileCount: 1,
    unstagedCount: 1,
    insertions: 9,
    deletions: 3,
    conflictState: {
      kind: 'merge',
      conflictedFiles: ['src/conflict.ts'],
      readyToComplete: false,
      canAbort: true,
    },
  });

  const betaClean = makeWorktree({
    id: 'wt-beta-main',
    repoId: 'repo-beta',
    repoCommonGitDir: '/Volumes/NAS/beta/.git',
    repoName: 'beta-nas',
    name: 'beta-nas',
    path: '/Volumes/NAS/beta',
    isMain: true,
    branch: undefined,
    headShortSha: '9f8e7d6',
    detached: true,
    dirtyFileCount: 0,
    behind: 4,
    isLocalVolume: false,
    manualRefreshOnly: true,
  });

  const gammaMissing = makeWorktree({
    id: 'wt-gamma-main',
    repoId: 'repo-gamma',
    repoCommonGitDir: '/Users/lim/code/gamma/.git',
    repoName: 'gamma-moved',
    name: 'gamma-moved',
    path: '/Users/lim/code/gamma',
    isMain: true,
    missingOnDisk: true,
  });

  return {
    roots: [
      {
        id: 'root-code',
        path: '/Users/lim/code',
        label: 'Code Workspace',
        addedAt: '2026-12-26T00:00:00Z',
      },
    ],
    repos: [
      {
        id: 'repo-alpha',
        commonGitDir: '/Users/lim/code/alpha/.git',
        name: 'alpha',
        rootPath: '/Users/lim/code/alpha',
        rootId: 'root-code',
        worktrees: [alphaMain, alphaLinked],
        missingOnDisk: false,
      },
      {
        id: 'repo-beta',
        commonGitDir: '/Volumes/NAS/beta/.git',
        name: 'beta-nas',
        rootPath: '/Volumes/NAS/beta',
        rootId: undefined,
        worktrees: [betaClean],
        missingOnDisk: false,
      },
      {
        id: 'repo-gamma',
        commonGitDir: '/Users/lim/code/gamma/.git',
        name: 'gamma-moved',
        rootPath: '/Users/lim/code/gamma',
        rootId: 'root-code',
        worktrees: [gammaMissing],
        missingOnDisk: true,
      },
    ],
    defaultEditorId: 'intellij-idea',
    scannedAt: '2026-12-26T00:00:00Z',
  };
}

function makeDiffFile(overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-alpha',
    repoCommonGitDir: '/Users/lim/code/alpha/.git',
    repoName: 'alpha',
    worktreeId: 'wt-alpha-main',
    worktreePath: '/Users/lim/code/alpha',
    worktreeName: 'main',
    branchOrSha: 'main',
    path: 'src/index.ts',
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 5,
    deletions: 2,
    byteSize: 420,
    lineCount: 14,
    diffSha256: 'sha-1',
    patchText: [
      'diff --git a/src/index.ts b/src/index.ts',
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -1,3 +1,4 @@',
      ' export const a = 1;',
      '-export const b = 2;',
      '+export const b = 3;',
      '+export const c = 4;',
      '',
    ].join('\n'),
    hunks: [],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

let activeMock: InstalledTauriMock | null = null;

beforeEach(() => {
  patchUiPrefs({ layout: 'split', sidebarFilter: 'pending', wordWrap: true });
  useRadarStore.getState().reset();
  useReviewStore.getState().reset();
});

afterEach(async () => {
  cleanup();
  // Tauri resolves its unlisten function asynchronously. Keep the bridge installed
  // until the effect has detached its listener, including a late registration.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  activeMock?.uninstall();
  activeMock = null;
});

describe('RadarSidebar, PreferencesModal & AllDirtyAggregator', () => {
  it('filters by attention, tracks conflict, note, dirty and ahead/behind indicators and searches incrementally', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock((cmd) => {
      if (cmd === 'get_workspace_snapshot' || cmd === 'refresh_workspace') {
        return snapshot;
      }
      return null;
    });

    const onSelectWorktree = mock((_wt: WorktreeSummary) => {});
    const onSelectAllDirty = mock(() => {});

    const view = render(
      <RadarSidebar
        selectedWorktreeId={null}
        onSelectWorktree={onSelectWorktree}
        onSelectAllDirty={onSelectAllDirty}
        refreshNonce={0}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    });

    const ids = () => Array.from(view.container.querySelectorAll('[data-testid^="radar-worktree-"],[data-testid^="radar-repo-missing-"]'))
      .map((elem) => elem.getAttribute('data-testid'));
    expect(ids()).toEqual(['radar-worktree-wt-alpha-feat', 'radar-repo-missing-repo-gamma', 'radar-worktree-wt-alpha-main']);
    expect(view.getByTestId('radar-all-dirty-count').textContent).toBe('4');
    expect(view.getByTestId('radar-conflict-badge-wt-alpha-feat').title).toContain('1');
    expect(view.getByTestId('radar-notes-badge-wt-alpha-main').title).toContain('2');
    expect(view.getByTestId('radar-worktree-wt-alpha-main').textContent).toContain('↑2');
    expect(view.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();

    fireEvent.click(view.getByTestId('radar-filter-all'));
    expect(ids()).toHaveLength(4);
    expect(readUiPrefs().sidebarFilter).toBe('all');
    expect(view.getByText('9f8e7d6')).toBeTruthy();
    expect(view.getByTestId('radar-worktree-wt-beta-main').textContent).toContain('↓4');
    expect(view.getByTestId('radar-manual-refresh-wt-beta-main').title).toContain('手动刷新');

    // Clicking manual refresh on non-local worktree triggers refresh_workspace
    fireEvent.click(view.getByTestId('radar-manual-refresh-wt-beta-main'));
    await waitFor(() => {
      expect(activeMock!.calls.some((c) => c.cmd === 'refresh_workspace')).toBe(true);
    });

    fireEvent.click(view.getByTestId('radar-filter-pending'));
    expect(view.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();

    // Reset to All and test incremental search by branch name
    fireEvent.click(view.getByTestId('radar-filter-all'));
    const searchInput = view.getByTestId('radar-search-input');
    fireEvent.input(searchInput, { target: { value: 'radar-filters' } });
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-main') === null).toBe(true);
    expect(view.queryByTestId('radar-worktree-wt-beta-main') === null).toBe(true);

    // Incremental worktree-changed event updates only targeted worktree while keeping sibling ref stable
    const prevBetaRef = useRadarStore.getState().byWorktreeId['wt-beta-main'];
    act(() => {
      activeMock!.emit('worktree-changed', {
        worktreePath: '/Users/lim/code/alpha-wt-feat',
        isOverflowRescan: false,
        worktree: {
          ...useRadarStore.getState().byWorktreeId['wt-alpha-feat'],
          dirtyFileCount: 5,
        },
      });
    });
    await waitFor(() => {
      expect(view.getByTestId('radar-dirty-badge-wt-alpha-feat').textContent).toContain(
        '5'
      );
    });
    expect(useRadarStore.getState().byWorktreeId['wt-beta-main']).toBe(prevBetaRef);
  });

  it('supports Missing on Disk native Relocate flow preserving repo identity', async () => {
    const initial = makeRichSnapshot();
    const relocatedSnapshot: WorkspaceSnapshot = {
      ...initial,
      repos: initial.repos.map((repo) =>
        repo.id === 'repo-gamma'
          ? {
              ...repo,
              rootPath: '/Users/lim/archive/gamma-moved',
              commonGitDir: '/Users/lim/archive/gamma-moved/.git',
              missingOnDisk: false,
              worktrees: [
                {
                  ...repo.worktrees[0],
                  path: '/Users/lim/archive/gamma-moved',
                  repoCommonGitDir: '/Users/lim/archive/gamma-moved/.git',
                  missingOnDisk: false,
                  dirtyFileCount: 2,
                  openNoteCount: 1,
                },
              ],
            }
          : repo
      ),
    };

    activeMock = installTauriMock((cmd) => {
      if (cmd === 'get_workspace_snapshot') return initial;
      if (cmd === 'pick_folder_for_relocate') return relocatedSnapshot;
      return initial;
    });

    const view = render(
      <RadarSidebar
        selectedWorktreeId={null}
        onSelectWorktree={() => {}}
        onSelectAllDirty={() => {}}
        refreshNonce={0}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('radar-repo-missing-repo-gamma')).toBeTruthy();
    });

    fireEvent.click(view.getByTestId('radar-relocate-open-repo-gamma'));
    await act(async () => {
      fireEvent.click(view.getByTestId('radar-relocate-submit-repo-gamma'));
    });

    await waitFor(() => {
      expect(view.queryByTestId('radar-repo-missing-repo-gamma')).toBeNull();
    });

    const relocateCall = activeMock.calls.find((c) => c.cmd === 'pick_folder_for_relocate');
    expect(relocateCall).toBeDefined();
    expect(relocateCall?.args).toEqual({
      repoId: 'repo-gamma',
    });
    expect(view.getByTestId('radar-notes-badge-wt-gamma-main').title).toContain('1');
  });

  it('lists detected editors and persists Default External Editor preference in Preferences', async () => {
    const detectedEditors: ExternalEditor[] = [
      {
        id: 'intellij-idea',
        name: 'IntelliJ IDEA',
        appPath: '/Applications/IntelliJ IDEA.app',
        cliPath: '/Applications/IntelliJ IDEA.app/Contents/MacOS/idea',
        kind: 'editor',
        available: true,
      },
      {
        id: 'openidea',
        name: 'OpenIDEA',
        appPath: '/Applications/OpenIDEA.app',
        cliPath: '/Applications/OpenIDEA.app/Contents/Resources/bin/openidea',
        kind: 'editor',
        available: true,
      },
      {
        id: 'vscode',
        name: 'Visual Studio Code',
        appPath: '/Applications/Visual Studio Code.app',
        cliPath: '/usr/local/bin/code',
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

    const snapshot = makeRichSnapshot();
    useRadarStore.getState().applySnapshot(snapshot);

    activeMock = installTauriMock((cmd) => {
      if (cmd === 'detect_external_editors') return detectedEditors;
      if (cmd === 'set_default_editor') return null;
      return null;
    });

    const onClose = mock(() => {});
    const view = render(<PreferencesModal initialTab="editor" onClose={onClose} />);

    await waitFor(() => {
      expect(view.getByTestId('editor-card-vscode')).toBeTruthy();
    });

    const select = view.getByTestId('default-editor-select') as HTMLSelectElement;
    expect(select.value).toBe('intellij-idea');
    expect(view.getByTestId('editor-card-openidea').textContent).toContain('OpenIDEA');
    expect(view.getByTestId('editor-card-vscode').textContent).toContain('Visual Studio Code');
    expect(view.getByTestId('editor-card-vscode').title).toBe('/Applications/Visual Studio Code.app');
    expect(view.container.textContent).not.toContain('/Applications/');
    expect(view.getByText('iTerm 2')).toBeTruthy();

    fireEvent.change(select, { target: { value: 'vscode' } });

    await waitFor(() => {
      expect(view.getByTestId('default-editor-saved').textContent).toContain(
        'Visual Studio Code'
      );
    });

    const setEditorCall = activeMock.calls.find((c) => c.cmd === 'set_default_editor');
    expect(setEditorCall?.args).toEqual({ editorId: 'vscode' });
    expect(useRadarStore.getState().defaultEditorId).toBe('vscode');
  });

  it('aggregates and groups dirty files across >= 2 repos & >= 2 worktrees under canonical scope_key = uncommitted', async () => {
    const initial = makeRichSnapshot();
    initial.repos[1].worktrees[0].path = '/Users/lim/code/beta';
    initial.repos[1].worktrees[0].dirtyFileCount = 1;
    useRadarStore.getState().applySnapshot(initial);
    const bundle: DiffBundle = {
      scopeKey: 'uncommitted',
      totalInsertions: 25,
      totalDeletions: 8,
      viewedCount: 1,
      totalFiles: 3,
      files: [
        makeDiffFile({
          repoId: 'repo-alpha',
          repoName: 'alpha',
          worktreeId: 'wt-alpha-main',
          worktreePath: '/Users/lim/code/alpha',
          worktreeName: 'main',
          branchOrSha: 'main',
          path: 'src/app.ts',
          insertions: 10,
          deletions: 3,
          viewedStatus: 'viewed',
        }),
        makeDiffFile({
          repoId: 'repo-alpha',
          repoName: 'alpha',
          worktreeId: 'wt-alpha-feat',
          worktreePath: '/Users/lim/code/alpha-wt-feat',
          worktreeName: 'alpha-wt-feat',
          branchOrSha: 'feat/radar',
          path: 'src/radar.ts',
          insertions: 8,
          deletions: 2,
          viewedStatus: 'stale',
        }),
        makeDiffFile({
          repoId: 'repo-beta',
          repoCommonGitDir: '/Users/lim/code/beta/.git',
          repoName: 'beta',
          worktreeId: 'wt-beta-main',
          worktreePath: '/Users/lim/code/beta',
          worktreeName: 'beta',
          branchOrSha: 'fix/perf',
          path: 'Cargo.toml',
          insertions: 7,
          deletions: 3,
          viewedStatus: 'unviewed',
        }),
      ],
    };

    activeMock = installTauriMock((cmd) => {
      if (cmd === 'get_all_dirty_diff') return bundle;
      return null;
    });

    const onSelectWorktree = mock((_wt: WorktreeSummary) => {});
    const view = render(
      <AllDirtyAggregator refreshNonce={0} onSelectWorktree={onSelectWorktree} />
    );

    await waitFor(() => {
      expect(view.getByTestId('all-dirty-file-tree')).toBeTruthy();
    });

    // Canonical scope_key = uncommitted verified
    expect(
      view.getByTestId('all-dirty-aggregator').getAttribute('data-scope-key')
    ).toBe('uncommitted');
    expect(view.queryByTestId('all-dirty-scope-badge')).toBeNull();
    expect(view.container.textContent).not.toMatch(/uncommitted|Stage|Discard|Commit/);
    expect(view.getByTestId('viewed-badge-src/app.ts').getAttribute('data-viewed-status')).toBe('viewed');
    expect(view.getByTestId('viewed-badge-src/radar.ts').getAttribute('data-viewed-status')).toBe('stale');

    // Viewed progress bar shows 1/3 viewed
    expect(view.getByTestId('all-dirty-viewed-progress').textContent).toContain(
      '已审阅 1/3'
    );

    // Grouped across 2 repos and 3 worktrees (>= 2 repos & >= 2 worktrees)
    expect(view.getByTestId('all-dirty-group-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('all-dirty-group-wt-alpha-feat')).toBeTruthy();
    expect(view.getByTestId('all-dirty-group-wt-beta-main')).toBeTruthy();

    fireEvent.click(view.getByTestId('inbox-view-options'));
    expect(
      view.getByTestId('all-dirty-wrap-toggle').getAttribute('aria-pressed')
    ).toBe('true');

    fireEvent.click(view.getByTestId('all-dirty-layout-unified'));
    fireEvent.click(view.getByTestId('all-dirty-wrap-toggle'));
    expect(readUiPrefs().layout).toBe('unified');
    expect(readUiPrefs().wordWrap).toBe(false);
    expect(view.getAllByTestId('diff-renderer-fallback')[0].getAttribute('data-layout')).toBe('unified');
    fireEvent.click(view.getByTestId('inbox-view-options'));

    // Repo filter pill isolates beta only
    fireEvent.click(view.getByTestId('all-dirty-repo-pill-repo-beta'));
    await waitFor(() => {
      expect(view.queryByTestId('all-dirty-group-wt-alpha-main')).toBeNull();
    });
    expect(view.getByTestId('all-dirty-group-wt-beta-main')).toBeTruthy();
    expect(view.queryByTestId('all-dirty-group-wt-alpha-feat')).toBeNull();

    // Clicking Open Worktree jumps into single-worktree diff view
    fireEvent.click(view.getByTestId('all-dirty-open-wt-wt-beta-main'));
    expect(onSelectWorktree).toHaveBeenCalledTimes(1);
    expect(onSelectWorktree.mock.calls[0][0].path).toBe('/Users/lim/code/beta');
  });

  it('degrades gracefully when get_all_dirty_diff returns NOT_IMPLEMENTED', async () => {
    useRadarStore.getState().applySnapshot(makeRichSnapshot());
    activeMock = installTauriMock((cmd) => {
      if (cmd === 'get_all_dirty_diff') {
        return Promise.reject({
          code: 'NOT_IMPLEMENTED',
          message: 'get_all_dirty_diff is not yet implemented',
        });
      }
      return null;
    });

    const onSelectWorktree = mock((_wt: WorktreeSummary) => {});
    const view = render(
      <AllDirtyAggregator refreshNonce={0} onSelectWorktree={onSelectWorktree} />
    );

    await waitFor(() => {
      expect(view.getByTestId('all-dirty-fallback-summary')).toBeTruthy();
    });
    expect(view.getByTestId('all-dirty-fallback-wt-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('all-dirty-fallback-wt-wt-alpha-feat')).toBeTruthy();
  });
});

const preview: IntakePreview = {
  kind: 'needs_confirmation',
  intakeToken: 'single-use',
  expiresAt: '2027-01-01T00:00:00Z',
  autoCommittedRepoIds: ['repo-alpha'],
  parentCandidates: [
    { path: '/dev/work', name: 'work', repos: ['/dev/work/a', '/dev/work/b'], worktreeCount: 3, truncated: true },
    { path: '/dev/apps', name: 'apps', repos: ['/dev/apps/c'], worktreeCount: 1, truncated: false },
  ],
  skippedItems: [{ path: '/dev/log.md', reason: '不是文件夹' }],
};

describe('Native intake and preferences', () => {
  it('shows only honest onboarding and navigates immediately to a single added main Worktree', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock((cmd) => cmd === 'pick_folders_for_intake' ? {
      kind: 'committed', snapshot, addedRepoIds: ['repo-alpha'], addedRootIds: [], skippedItems: preview.skippedItems,
    } : null);
    const select = mock((_tree: WorktreeSummary) => {});
    const all = mock(() => {});
    const view = render(<>
      <AllDirtyAggregator refreshNonce={0} onSelectWorktree={select} />
      <RadarOverlays onSelectWorktree={select} onSelectAllDirty={all} />
    </>);
    expect(view.queryByTestId('inbox-topbar')).toBeNull();
    expect(view.queryByTestId('all-dirty-clean-empty')).toBeNull();
    expect(view.container.textContent).not.toMatch(/干净|clean|暂无未提交改动|编辑器/);
    expect(activeMock.calls).toHaveLength(0);
    expect(view.getAllByRole('button')).toHaveLength(1);
    await act(async () => { fireEvent.click(view.getByText('选择文件夹或仓库…')); });
    await waitFor(() => expect(select).toHaveBeenCalledWith(snapshot.repos[0].worktrees[0]));
    expect(activeMock.calls[0].cmd).toBe('pick_folders_for_intake');
    expect(activeMock.calls[0].args).toEqual({});
    expect(view.queryByTestId('intake-confirm-sheet')).toBeNull();
    expect(view.getByTestId('intake-skipped-items').textContent).toContain('不是文件夹');
    expect(all).not.toHaveBeenCalled();
    await act(async () => useRadarStore.getState().handleDropIntake({
      kind: 'committed', snapshot, addedRepoIds: ['repo-alpha', 'repo-beta'], addedRootIds: [], skippedItems: [],
    }));
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('commits direct mixed items before confirmation, lets each parent choose monitoring or subset and goes to Inbox', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock((cmd) => cmd === 'confirm_workspace_intake' ? {
      snapshot, addedRepoIds: ['repo-alpha'], addedRootIds: ['root-code'], focusWorktreeId: 'wt-alpha-main',
    } : null);
    const all = mock(() => {});
    const view = render(<RadarOverlays onSelectWorktree={() => {}} onSelectAllDirty={all} />);
    act(() => useRadarStore.getState().handleDropIntake({ ...preview, autoCommittedSnapshot: snapshot }));
    expect(useRadarStore.getState().repoIds).toContain('repo-alpha');
    expect(view.container.textContent).toContain('3 个 Worktree');
    expect(view.container.textContent).toContain('前 100 个仓库');
    expect(view.getByTestId('intake-skipped-items').textContent).toContain('不是文件夹');
    expect((view.getByTestId('intake-root-0') as HTMLInputElement).checked).toBe(true);
    expect((view.getByTestId('intake-root-1') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(view.getByTestId('intake-root-0'));
    fireEvent.click(view.getByTestId('intake-repo-0-1'));
    fireEvent.click(view.getByTestId('intake-confirm'));
    await waitFor(() => expect(all).toHaveBeenCalledTimes(1));
    expect(view.queryByTestId('intake-confirm-sheet')).toBeNull();
    expect(activeMock.calls).toEqual([{ cmd: 'confirm_workspace_intake', args: {
      intakeToken: 'single-use', choices: [
        { parentIndex: 0, addAsRoot: false, selectedRepoIndices: [0] },
        { parentIndex: 1, addAsRoot: true },
      ],
    } }]);
  });

  it('cancels the token on Escape, preserves auto-commits and ignores null picker results', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock(() => null);
    const view = render(<RadarOverlays onSelectWorktree={() => {}} onSelectAllDirty={() => {}} />);
    act(() => useRadarStore.getState().handleDropIntake({ ...preview, autoCommittedSnapshot: snapshot }));
    fireEvent.keyDown(view.getByTestId('intake-confirm-sheet'), { key: 'Escape' });
    expect(activeMock.calls[0]).toEqual({ cmd: 'cancel_workspace_intake', args: { intakeToken: 'single-use' } });
    expect(view.queryByTestId('intake-confirm-sheet')).toBeNull();
    await act(() => useRadarStore.getState().pickFoldersForIntake());
    expect(useRadarStore.getState().repoIds).toContain('repo-alpha');
    expect(useRadarStore.getState().intakeNavigation).toBeNull();
  });

  it('shows skipped reasons inline after an empty drop and localizes invalid token errors', async () => {
    const view = render(<AllDirtyAggregator refreshNonce={0} onSelectWorktree={() => {}} />);
    const radar = useRadarStore.getState();
    act(() => radar.handleDropIntake({ kind: 'empty', skippedItems: preview.skippedItems }));
    expect(view.getByTestId('intake-skipped-items').textContent).toContain('不是文件夹');
    expect(useRadarStore.getState().repoIds).toHaveLength(0);
    activeMock = installTauriMock(() => Promise.reject({ code: 'INVALID_PATH', message: 'expired' }));
    act(() => radar.handleDropIntake(preview));
    await act(() => radar.confirmWorkspaceIntake([{ parentIndex: 0, addAsRoot: true }]));
    expect(useRadarStore.getState().intakePreview).toBeNull();
    expect(view.getByTestId('radar-error-banner').textContent).toContain('路径无效');
  });

  it('orders conflicts, missing entries without Worktrees, dirty or annotated trees, and ahead-only items before idle', () => {
    const names = ['zz-conflicted', 'q-ahead', 'aaa-behind', 'b-outdated', 'c-dirty', 'a-notes', 'z-missing'];
    const snapshot = makeRichSnapshot();
    snapshot.repos = names.map((name, index) => ({
      ...snapshot.repos[0], id: name, name, missingOnDisk: index === 6,
      worktrees: index === 6 ? [] : [makeWorktree({
        id: name, repoId: name, repoName: name, dirtyFileCount: Number(index === 4),
        outdatedNoteCount: Number(index === 3), openNoteCount: Number(index === 5),
        ahead: Number(index === 1 || index === 4), behind: Number(index === 2),
        conflictState: { ...makeWorktree().conflictState, conflictedFiles: index === 0 ? ['file.ts'] : [] },
      })],
    }));
    useRadarStore.getState().applySnapshot(snapshot);
    const rows = buildRadarRows(useRadarStore.getState(), 'pending', '');
    expect(rows.map((row) => row.tier)).toEqual([0, 1, 2, 2, 2, 3]);
    expect(rows.map((row) => row.repo.name)).toEqual([
      'zz-conflicted', 'z-missing', 'a-notes', 'b-outdated', 'c-dirty', 'q-ahead',
    ]);
    expect(buildRadarRows(useRadarStore.getState(), 'all', '')).toHaveLength(7);
    patchUiPrefs({ layout: 'unified' });
    useRadarStore.getState().setFilter('all');
    useRadarStore.getState().reset();
    expect(useRadarStore.getState().filter).toBe('all');
    expect(readUiPrefs().layout).toBe('unified');
  });

  it('manages roots and repos, routes native add, opens the diagnostics tab and copies stderr', async () => {
    useRadarStore.getState().applySnapshot(makeRichSnapshot());
    activeMock = installTauriMock((cmd) => {
      if (cmd === 'get_diagnostics_snapshot') return {
        envHints: { shell: '/bin/zsh', pathPresent: true, sshAuthSockPresent: false, probeDurationMs: 12 },
        watchedRepoCount: 3, memory: { totalMb: 130, processes: [], attributionMethod: 'responsible_pid' },
        recentCommands: [{ id: 'cmd', timestamp: '2026-01-01', args: ['status'], repoPath: '/dev/work', exitCode: 1, stderrPreview: 'test failure' }],
      };
      if (cmd.startsWith('remove_')) return makeRichSnapshot();
      return null;
    });
    const view = render(<PreferencesModal initialTab="repos" onClose={() => {}} />);
    expect(view.getAllByRole('tab')).toHaveLength(3);
    expect(view.queryByTestId('default-editor-select')).toBeNull();
    expect(view.queryByRole('textbox')).toBeNull();
    await act(async () => { fireEvent.click(view.getByTestId('settings-add')); });
    await act(async () => { fireEvent.click(view.getByLabelText('移除仓库 alpha')); });
    await act(async () => { fireEvent.click(view.getByLabelText('移除监控目录 Code Workspace')); });
    expect(activeMock.calls.map((c) => c.cmd)).toEqual(['pick_folders_for_intake', 'remove_repo', 'remove_workspace_root']);
    view.rerender(<PreferencesModal initialTab="diagnostics" onClose={() => {}} />);
    await waitFor(() => expect(view.getByTestId('diagnostics-memory-pill').textContent).toContain('130.0 MB'));
    expect(view.getByTestId('diagnostics-watched-count').textContent).toBe('正在监控 3 个仓库');
    expect(view.getByTestId('env-hint-ssh').textContent).toContain('未设置');
    const log = view.getByTestId('diagnostics-cmd-row-cmd');
    fireEvent.click(log.querySelector('summary')!);
    fireEvent.click(view.getByTestId('diagnostics-copy-cmd'));
    await waitFor(() => expect(view.getByText('已复制')).toBeTruthy());
    expect(activeMock.calls.at(-1)).toEqual({ cmd: 'copy_to_clipboard', args: { text: 'test failure' } });
    expect(view.container.innerHTML).not.toMatch(/(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}|scope:\s*uncommitted/);
  });

  it('shares file-specific Viewed and inline notes with the Worktree and opens the external file target', async () => {
    const snapshot = makeRichSnapshot();
    useRadarStore.getState().applySnapshot(snapshot);
    const notes: Record<string, unknown>[] = [];
    activeMock = installTauriMock((cmd, args) => {
      if (cmd === 'get_all_dirty_diff') return {
        files: [makeDiffFile()], totalFiles: 1, scopeKey: 'uncommitted',
      };
      if (cmd === 'list_annotations') return [...notes];
      if (cmd === 'create_annotation') {
        const created = { ...(args?.input as object), status: 'open', id: 'new-note', createdAt: '2026-12-29' };
        notes.push(created);
        return created;
      }
      if (cmd === 'detect_external_editors') return [
        { kind: 'editor', available: true, id: 'vscode' },
        { kind: 'editor', available: true, id: 'intellij-idea' },
      ];
      return null;
    });
    const toggle = mock(() => {});
    const selected = mock((_tree: WorktreeSummary) => {});
    const view = render(<AllDirtyAggregator refreshNonce={0} onSelectWorktree={selected} onToggleNotes={toggle} />);
    await waitFor(() => expect(view.getByTestId('viewed-badge-src/index.ts')).toBeTruthy());
    fireEvent.click(view.getByTestId('inbox-notes'));
    expect(toggle).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(view.getByTestId('viewed-badge-src/index.ts')); });
    expect(activeMock.calls.find((c) => c.cmd === 'set_file_viewed')?.args).toMatchObject({
      worktreePath: '/Users/lim/code/alpha', filePath: 'src/index.ts', scopeKey: 'uncommitted', diffSha256: 'sha-1', viewed: true,
    });
    fireEvent.click(view.getByTestId('review-add-note-btn-src/index.ts'));
    fireEvent.change(view.getByTestId('composer-body-textarea'), { target: { value: '这里需要复核' } });
    fireEvent.click(view.getByTestId('composer-submit-btn'));
    await waitFor(() => expect(view.getByTestId('annotation-card-new-note')).toBeTruthy());
    expect(notes[0]).toMatchObject({
      worktreePath: '/Users/lim/code/alpha', filePath: 'src/index.ts', scopeKey: 'uncommitted', bodyMarkdown: '这里需要复核',
    });
    fireEvent.click(view.getByTestId('annotation-thread-close-btn'));
    fireEvent.click(view.getByTestId('inbox-external-wt-alpha-main-src/index.ts'));
    await waitFor(() => expect(activeMock!.calls.find((c) => c.cmd === 'open_in_external_tool')?.args)
      .toMatchObject({ editorId: 'intellij-idea', targetPath: '/Users/lim/code/alpha/src/index.ts' }));
    fireEvent.click(view.getByTestId('all-dirty-card-jump-wt-alpha-main-src/index.ts'));
    expect(selected).toHaveBeenCalledWith(snapshot.repos[0].worktrees[0]);
  });
});
