import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  DiffBundle,
  DiffFileEntry,
  ExternalEditor,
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
const { WorkspaceSettingsModal } = await import('./WorkspaceSettingsModal');
const { AllDirtyAggregator } = await import('./AllDirtyAggregator');
const { useRadarStore } = await import('./radarStore');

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
  useRadarStore.getState().reset();
});

afterEach(() => {
  cleanup();
  activeMock?.uninstall();
  activeMock = null;
});

describe('RadarSidebar, WorkspaceSettingsModal & AllDirtyAggregator (TASK-005)', () => {
  it('filters accurately across All, Dirty Only, Ahead/Behind, Has Notes, Conflicts and incremental search', async () => {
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

    // Verify filter chip live counts
    expect(view.getByTestId('radar-filter-count-all').textContent).toBe('4');
    expect(view.getByTestId('radar-filter-count-dirty').textContent).toBe('2');
    expect(view.getByTestId('radar-filter-count-ahead_behind').textContent).toBe('2');
    expect(view.getByTestId('radar-filter-count-has_notes').textContent).toBe('1');
    expect(view.getByTestId('radar-filter-count-conflicts').textContent).toBe('1');

    // Detached HEAD short SHA & non-local Manual refresh badge visible
    expect(view.getByText('detached@9f8e7d6')).toBeTruthy();
    expect(view.getByTestId('radar-nonlocal-badge-wt-beta-main').textContent).toContain(
      'Manual refresh'
    );

    // Clicking manual refresh on non-local worktree triggers refresh_workspace
    fireEvent.click(view.getByTestId('radar-manual-refresh-wt-beta-main'));
    await waitFor(() => {
      expect(activeMock!.calls.some((c) => c.cmd === 'refresh_workspace')).toBe(true);
    });

    // Dirty Only isolates wt-alpha-main & wt-alpha-feat
    fireEvent.click(view.getByTestId('radar-filter-dirty'));
    expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();

    // Ahead/Behind isolates wt-alpha-main (+2) & wt-beta-main (-4)
    fireEvent.click(view.getByTestId('radar-filter-ahead_behind'));
    expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('radar-worktree-wt-beta-main')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-feat')).toBeNull();

    // Has Notes isolates wt-alpha-main
    fireEvent.click(view.getByTestId('radar-filter-has_notes'));
    expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-feat')).toBeNull();
    expect(view.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();

    // Conflicts isolates wt-alpha-feat
    fireEvent.click(view.getByTestId('radar-filter-conflicts'));
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(view.getByTestId('radar-conflict-badge-wt-alpha-feat').textContent).toContain(
      'Conflict (1)'
    );
    expect(view.queryByTestId('radar-worktree-wt-alpha-main')).toBeNull();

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
        '5 dirty'
      );
    });
    expect(useRadarStore.getState().byWorktreeId['wt-beta-main']).toBe(prevBetaRef);
  });

  it('supports Missing on Disk inline Relocate flow preserving repo identity', async () => {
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
      if (cmd === 'relocate_repo') return relocatedSnapshot;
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
    const input = view.getByTestId('radar-relocate-input-repo-gamma');
    fireEvent.input(input, {
      target: { value: '/Users/lim/archive/gamma-moved' },
    });
    fireEvent.click(view.getByTestId('radar-relocate-submit-repo-gamma'));

    await waitFor(() => {
      expect(view.queryByTestId('radar-repo-missing-repo-gamma')).toBeNull();
    });

    const relocateCall = activeMock.calls.find((c) => c.cmd === 'relocate_repo');
    expect(relocateCall).toBeDefined();
    expect(relocateCall?.args).toEqual({
      repoId: 'repo-gamma',
      newPath: '/Users/lim/archive/gamma-moved',
    });
    expect(view.getByTestId('radar-notes-badge-wt-gamma-main').textContent).toContain('1');
  });

  it('lists detected editors and persists Default External Editor preference in WorkspaceSettingsModal (FR-021)', async () => {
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
      if (cmd === 'add_workspace_root') return snapshot;
      return null;
    });

    const onClose = mock(() => {});
    const view = render(<WorkspaceSettingsModal open={true} onClose={onClose} />);

    await waitFor(() => {
      expect(view.getByTestId('editor-card-vscode')).toBeTruthy();
    });

    const select = view.getByTestId('default-editor-select') as HTMLSelectElement;
    expect(select.value).toBe('intellij-idea');
    expect(view.getByText('OpenIDEA')).toBeTruthy();
    expect(view.getByText('Visual Studio Code')).toBeTruthy();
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
    expect(view.getByTestId('all-dirty-scope-badge').textContent).toContain(
      'scope: uncommitted'
    );

    // Viewed progress bar shows 1/3 viewed
    expect(view.getByTestId('all-dirty-viewed-progress').textContent).toContain(
      '1/3 viewed'
    );

    // Grouped across 2 repos and 3 worktrees (>= 2 repos & >= 2 worktrees)
    expect(view.getByTestId('all-dirty-group-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('all-dirty-group-wt-alpha-feat')).toBeTruthy();
    expect(view.getByTestId('all-dirty-group-wt-beta-main')).toBeTruthy();

    // Default wordWrap = true (GATE-001 WebKit memory optimization)
    expect(
      view.getByTestId('all-dirty-wrap-toggle').getAttribute('aria-pressed')
    ).toBe('true');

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
