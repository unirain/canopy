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
const { useRadarStore, buildRadarTreeRows, resolveTargetWorktree } = await import('./radarStore');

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
  patchUiPrefs({
    layout: 'split', wordWrap: true, dirtyOnly: false, collapsedRepoIds: [], lastSelectedWorktreeId: null,
  });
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

    const view = render(
      <RadarSidebar
        selectedWorktreeId={null}
        onSelectWorktree={onSelectWorktree}
        refreshNonce={0}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    });

    expect(view.queryByTestId('radar-all-dirty-btn')).toBeNull();
    expect(view.queryByTestId('radar-all-dirty-count')).toBeNull();
    expect(view.queryByTestId('radar-filter-all')).toBeNull();
    expect(view.queryByTestId('radar-filter-pending')).toBeNull();
    expect(view.container.querySelector('.radar-segment')).toBeNull();
    const filter = view.getByTestId('radar-dirty-only-btn');
    expect(filter.getAttribute('aria-pressed')).toBe('false');
    expect(filter.getAttribute('aria-label')).toBe('仅看有改动');
    for (const word of ['未提交改动', '冲突', '待处理', '已过期批注', '未推送提交', '磁盘']) {
      expect(filter.title).toContain(word);
    }
    const ids = () => view.getAllByTestId(/^radar-(?:project|worktree|repo-missing)-/)
      .map(elem => elem.getAttribute('data-testid'));
    const alphabetical = [
      'radar-project-repo-alpha', 'radar-worktree-wt-alpha-main', 'radar-worktree-wt-alpha-feat',
      'radar-project-repo-beta', 'radar-worktree-wt-beta-main', 'radar-repo-missing-repo-gamma',
    ];
    expect(ids()).toEqual(alphabetical);
    expect(view.getByTestId('radar-project-repo-alpha').textContent).toBe('alpha');
    expect(view.getByTestId('radar-project-repo-beta').textContent).toBe('beta-nas');
    const main = view.getByTestId('radar-worktree-wt-alpha-main');
    expect(main.textContent).not.toContain('alpha');
    expect(main.textContent).toContain('main');
    expect(main.textContent).toContain('+42');
    expect(main.textContent).toContain('−11');
    expect(view.getByTestId('radar-dirty-badge-wt-alpha-main').textContent).toBe('3');
    expect(view.getByTestId('radar-worktree-wt-alpha-feat').textContent).toContain('feat/radar-filters');
    expect(view.getByText('alpha-wt-feat').title).toBe('/Users/lim/code/alpha-wt-feat');
    expect(view.getByTestId('radar-worktree-wt-beta-main').textContent).not.toContain('beta-nas');
    expect(view.getByTestId('radar-conflict-badge-wt-alpha-feat').title).toContain('1');
    expect(view.getByTestId('radar-notes-badge-wt-alpha-main').title).toContain('2');
    expect(view.getByTestId('radar-worktree-wt-alpha-main').textContent).toContain('↑2');
    expect(view.getByText('9f8e7d6')).toBeTruthy();
    expect(view.getByTestId('radar-worktree-wt-beta-main').textContent).toContain('↓4');
    expect(view.getByTestId('radar-manual-refresh-wt-beta-main').title).toContain('手动刷新');

    // Clicking manual refresh on non-local worktree triggers refresh_workspace
    fireEvent.click(view.getByTestId('radar-manual-refresh-wt-beta-main'));
    await waitFor(() => {
      expect(activeMock!.calls.some((c) => c.cmd === 'refresh_workspace')).toBe(true);
    });

    expect(onSelectWorktree).not.toHaveBeenCalled();
    fireEvent.click(filter);
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(readUiPrefs().dirtyOnly).toBe(true);
    expect(ids()).toEqual([
      'radar-project-repo-alpha', 'radar-worktree-wt-alpha-feat', 'radar-worktree-wt-alpha-main',
      'radar-repo-missing-repo-gamma',
    ]);
    expect(view.queryByTestId('radar-project-repo-beta')).toBeNull();
    expect(view.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();

    // Reset to All and test incremental search by branch name
    fireEvent.click(filter);
    expect(readUiPrefs().dirtyOnly).toBe(false);
    expect(ids()).toEqual(alphabetical);
    const searchInput = view.getByTestId('radar-search-input');
    fireEvent.input(searchInput, { target: { value: 'radar-filters' } });
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-main') === null).toBe(true);
    expect(view.queryByTestId('radar-worktree-wt-beta-main') === null).toBe(true);
    fireEvent.click(view.getByTestId('radar-worktree-wt-alpha-feat'));
    expect(onSelectWorktree).toHaveBeenCalledWith(snapshot.repos[0].worktrees[1]);
    expect(view.container.innerHTML).not.toMatch(/(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}|scope:\s*uncommitted/);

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
    const view = render(<>
      <AllDirtyAggregator refreshNonce={0} onSelectWorktree={select} />
      <RadarOverlays onSelectWorktree={select} />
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
    expect(select).toHaveBeenCalledTimes(1);
    await act(async () => useRadarStore.getState().handleDropIntake({
      kind: 'committed', snapshot, addedRepoIds: ['repo-alpha', 'repo-beta'], addedRootIds: [], skippedItems: [],
    }));
    expect(select).toHaveBeenCalledTimes(2);
    expect(select.mock.calls[1][0]).toEqual(snapshot.repos[0].worktrees[0]);
  });

  it('combines a directly added dirty repo with confirmed parent choices before navigating', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock((cmd) => cmd === 'confirm_workspace_intake' ? {
      snapshot, addedRepoIds: ['repo-beta'], addedRootIds: ['root-code'], focusWorktreeId: 'wt-beta-main',
    } : null);
    const select = mock((_wt: WorktreeSummary) => {});
    const view = render(<RadarOverlays onSelectWorktree={select} />);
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
    await waitFor(() => expect(select).toHaveBeenCalledTimes(1));
    expect(select).toHaveBeenCalledWith(snapshot.repos[0].worktrees[0]);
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
    const view = render(<RadarOverlays onSelectWorktree={() => {}} />);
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
    const state = useRadarStore.getState();
    const rows = buildRadarTreeRows({ ...state, dirtyOnly: true }).filter(row => row.kind !== 'worktree');
    expect(rows.map((row) => row.tier)).toEqual([0, 1, 2, 2, 2, 3]);
    expect(rows.map((row) => row.repo.name)).toEqual([
      'zz-conflicted', 'z-missing', 'a-notes', 'b-outdated', 'c-dirty', 'q-ahead',
    ]);
    expect(buildRadarTreeRows(state).filter(row => row.kind !== 'worktree')).toHaveLength(7);
    expect(buildRadarTreeRows(state).filter(row => row.kind === 'worktree')).toHaveLength(6);
    patchUiPrefs({ layout: 'unified' });
    useRadarStore.getState().toggleDirtyOnly();
    useRadarStore.getState().reset();
    expect(useRadarStore.getState().dirtyOnly).toBe(true);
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

function renderTree(snapshot: WorkspaceSnapshot) {
  const select = mock((_wt: WorktreeSummary) => {});
  useRadarStore.getState().applySnapshot(snapshot);
  const view = render(<RadarSidebar managed refreshNonce={0}
    selectedWorktreeId="wt-alpha-main" onSelectWorktree={select} />);
  return { ...view, select };
}

describe('Project tree', () => {
  it('persists collapsed projects independently and updates their summary as worktrees change', () => {
    const snapshot = makeRichSnapshot();
    const view = renderTree(snapshot);
    const alpha = view.getByTestId('radar-project-repo-alpha');
    const beta = view.getByTestId('radar-project-repo-beta');
    expect(alpha.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByTestId('radar-worktree-wt-alpha-main').getAttribute('aria-current')).toBe('true');
    fireEvent.click(alpha);
    expect(alpha.getAttribute('aria-expanded')).toBe('false');
    expect(alpha.getAttribute('data-active')).toBe('true');
    expect(view.queryByTestId('radar-worktree-wt-alpha-main')).toBeNull();
    expect(view.queryByTestId('radar-worktree-wt-alpha-feat')).toBeNull();
    expect(view.getByTestId('radar-worktree-wt-beta-main')).toBeTruthy();
    expect(view.getByTitle('1 个 Worktree 存在冲突')).toBeTruthy();
    expect(view.getByTitle('2 条批注')).toBeTruthy();
    expect(view.getByTitle('4 个改动文件').textContent).toBe('4');
    expect(view.select).not.toHaveBeenCalled();
    act(() => useRadarStore.getState().applyWorktreeUpdate({
      ...snapshot.repos[0].worktrees[1], dirtyFileCount: 7, outdatedNoteCount: 2,
      conflictState: makeWorktree().conflictState,
    }));
    expect(view.queryByTitle('1 个 Worktree 存在冲突')).toBeNull();
    expect(view.getByTitle('4 条批注')).toBeTruthy();
    expect(view.getByTitle('10 个改动文件').textContent).toBe('10');

    fireEvent.click(beta);
    expect(readUiPrefs().collapsedRepoIds).toEqual(['repo-alpha', 'repo-beta']);
    fireEvent.click(alpha);
    expect(readUiPrefs().collapsedRepoIds).toEqual(['repo-beta']);
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(alpha.textContent).toBe('alpha');
    view.unmount();
    useRadarStore.getState().reset();
    const restored = renderTree(snapshot);
    expect(restored.getByTestId('radar-project-repo-beta').getAttribute('aria-expanded')).toBe('false');
    expect(restored.queryByTestId('radar-worktree-wt-beta-main')).toBeNull();
    expect(restored.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
  });

  it('expands only during a nonblank search, preserving collapse preferences through edits and clear', () => {
    const view = renderTree(makeRichSnapshot());
    const input = view.getByTestId('radar-search-input');
    const search = (value: string) => fireEvent.input(input, { target: { value } });
    fireEvent.click(view.getByTestId('radar-project-repo-alpha'));
    search('   ');
    expect(view.queryByTestId('radar-worktree-wt-alpha-main')).toBeNull();
    search('  RADAR-FiLTERs  ');
    const parent = view.getByTestId('radar-project-repo-alpha');
    expect(parent.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-main')).toBeNull();
    expect(view.queryByTestId('radar-project-repo-beta')).toBeNull();
    fireEvent.click(parent);
    expect(readUiPrefs().collapsedRepoIds).toEqual(['repo-alpha']);
    search('alpha');
    expect(view.getAllByTestId(/^radar-worktree-/)).toHaveLength(2);
    search('unknown');
    expect(view.getByTestId('radar-empty-filter').textContent).toBe('没有匹配的仓库');
    fireEvent.click(view.getByTestId('radar-search-clear'));
    expect(view.getByTestId('radar-project-repo-alpha').getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByTestId('radar-worktree-wt-alpha-feat')).toBeNull();
    expect(view.getByTestId('radar-worktree-wt-beta-main')).toBeTruthy();
  });

  it('searches each parent and child field case-insensitively and retains the matching header', () => {
    const snapshot = makeRichSnapshot();
    snapshot.repos[0].name = 'Project Zebra';
    snapshot.repos[0].rootPath = '/Volumes/Workspaces/Top';
    snapshot.repos[0].worktrees[1].name = 'Linked folder';
    snapshot.repos[0].worktrees[1].path = '/Volumes/External/Hotfix';
    useRadarStore.getState().applySnapshot(snapshot);
    const matches = (query: string) => buildRadarTreeRows({ ...useRadarStore.getState(), query })
      .map(row => row.kind === 'worktree' ? row.wt.id : row.repo.id);
    expect(matches('ZEBRA')).toEqual(['repo-alpha', 'wt-alpha-main', 'wt-alpha-feat']);
    expect(matches('/WORKSPACES/')).toEqual(['repo-alpha', 'wt-alpha-main', 'wt-alpha-feat']);
    expect(matches('LINKED FOLDER')).toEqual(['repo-alpha', 'wt-alpha-feat']);
    expect(matches('FeAt/RADAR')).toEqual(['repo-alpha', 'wt-alpha-feat']);
    expect(matches('EXTERNAL/HOTFIX')).toEqual(['repo-alpha', 'wt-alpha-feat']);
    expect(matches('9F8E7D')).toEqual(['repo-beta', 'wt-beta-main']);
    expect(matches('MOVED')).toEqual(['repo-gamma']);
  });

  it('excludes clean siblings even on a parent match and reacts to incremental conflict resolution', () => {
    const snapshot = makeRichSnapshot();
    const [alpha] = snapshot.repos;
    alpha.worktrees[0] = makeWorktree({ behind: 2 });
    const view = renderTree(snapshot);
    const toggle = view.getByTestId('radar-dirty-only-btn');
    fireEvent.click(toggle);
    expect(view.getByTestId('radar-project-repo-alpha')).toBeTruthy();
    expect(view.queryByTestId('radar-worktree-wt-alpha-main')).toBeNull();
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
    const input = view.getByTestId('radar-search-input');
    fireEvent.input(input, { target: { value: 'alpha' } });
    expect(view.getAllByTestId(/^radar-worktree-/)).toHaveLength(1);
    fireEvent.input(input, { target: { value: 'main' } });
    expect(view.queryByTestId('radar-project-repo-alpha')).toBeNull();
    fireEvent.click(view.getByTestId('radar-search-clear'));
    const linked = { ...alpha.worktrees[1], dirtyFileCount: 0, insertions: 0, deletions: 0 };
    const clear = makeWorktree().conflictState;
    act(() => useRadarStore.getState().applyWorktreeUpdate({
      ...linked, conflictState: { ...clear, readyToComplete: true },
    }));
    expect(view.getByTestId('radar-conflict-badge-wt-alpha-feat').title).toContain('等待完成');
    act(() => useRadarStore.getState().applyWorktreeUpdate({ ...linked, conflictState: clear }));
    expect(view.queryByTestId('radar-project-repo-alpha')).toBeNull();
    expect(view.getByTestId('radar-repo-missing-repo-gamma')).toBeTruthy();
    fireEvent.click(toggle);
    expect(view.getByTestId('radar-worktree-wt-alpha-main')).toBeTruthy();
    expect(view.getByTestId('radar-worktree-wt-alpha-feat')).toBeTruthy();
  });

  it('shows a distinct empty filter message for clean projects without changing the selected worktree', () => {
    const snapshot = makeRichSnapshot();
    snapshot.repos = [snapshot.repos[0]];
    snapshot.repos[0].worktrees = [makeWorktree()];
    const view = renderTree(snapshot);
    fireEvent.click(view.getByTestId('radar-dirty-only-btn'));
    expect(view.getByTestId('radar-empty-filter').textContent).toBe('暂无有改动的仓库');
    expect(view.queryByTestId('radar-project-repo-alpha')).toBeNull();
    act(() => useRadarStore.getState().toggleDirtyOnly());
    expect(view.getByTestId('radar-worktree-wt-alpha-main').getAttribute('aria-current')).toBe('true');
    expect(view.select).not.toHaveBeenCalled();
  });

  it('uses repo IDs to break equal-name ties and orders linked children alphabetically after main', () => {
    const snapshot = makeRichSnapshot();
    const [alpha, beta] = snapshot.repos;
    beta.name = alpha.name;
    const [main, linked] = alpha.worktrees;
    main.name = 'zz-main';
    alpha.worktrees = [
      { ...linked, id: 'tail', name: 'Zulu' },
      { ...linked, id: 'head', name: 'Alpha' },
      main,
    ];
    snapshot.repos = [beta, alpha];
    useRadarStore.getState().applySnapshot(snapshot);
    const rows = buildRadarTreeRows(useRadarStore.getState());
    expect(rows.map(row => row.kind === 'worktree' ? row.wt.id : row.repo.id)).toEqual([
      alpha.id, main.id, 'head', 'tail', beta.id, 'wt-beta-main',
    ]);
    expect(alpha.worktrees.map(wt => wt.id)).toEqual(['tail', 'head', main.id]);
  });

  it('orders children by attention, flags missing linked worktrees and prevents their selection', () => {
    const snapshot = makeRichSnapshot();
    const [alpha] = snapshot.repos;
    const linked = alpha.worktrees[1];
    alpha.worktrees.push(
      makeWorktree({ id: 'lost', name: 'lost', isMain: false, missingOnDisk: true }),
      makeWorktree({ id: 'ahead', name: 'ahead', isMain: false, ahead: 1 }),
      makeWorktree({ id: 'notes', name: 'aa-notes', isMain: false, outdatedNoteCount: 1 }),
    );
    const view = renderTree(snapshot);
    fireEvent.click(view.getByTestId('radar-dirty-only-btn'));
    const rows = buildRadarTreeRows(useRadarStore.getState());
    expect(rows[0]).toMatchObject({ kind: 'project', tier: 0 });
    expect(rows.flatMap(row => row.kind === 'worktree' ? [row.wt.id] : [])).toEqual([
      linked.id, 'lost', 'notes', 'wt-alpha-main', 'ahead',
    ]);
    const missing = view.getByTestId('radar-worktree-lost') as HTMLButtonElement;
    expect(missing.disabled).toBe(true);
    fireEvent.click(missing);
    expect(view.select).not.toHaveBeenCalled();
  });

  it('removes missing projects through the existing menu while the filter is active', async () => {
    const snapshot = makeRichSnapshot();
    activeMock = installTauriMock(cmd => cmd === 'remove_repo'
      ? { ...snapshot, repos: snapshot.repos.slice(0, 2) } : null);
    const view = renderTree(snapshot);
    fireEvent.click(view.getByTestId('radar-dirty-only-btn'));
    fireEvent.click(view.getByTestId('radar-relocate-open-repo-gamma'));
    expect(view.getByTestId('radar-relocate-submit-repo-gamma').textContent).toContain('重新定位');
    await act(async () => { fireEvent.click(view.getByTestId('radar-remove-missing-repo-gamma')); });
    expect(activeMock.calls).toEqual([{ cmd: 'remove_repo', args: { repoId: 'repo-gamma' } }]);
    expect(view.queryByTestId('radar-repo-missing-repo-gamma')).toBeNull();
    expect(view.select).not.toHaveBeenCalled();
  });

  it('keeps virtual row offsets in sync through collapse, status updates and search', () => {
    const snapshot = makeRichSnapshot();
    const repo = snapshot.repos[0];
    const view = renderTree({ ...snapshot, repos: [] });
    const list = view.getByTestId('radar-virtual-list');
    Object.defineProperty(list, 'clientHeight', { value: 140 });
    const repos = Array.from({ length: 36 }, (_, i) => {
      const id = String(i).padStart(2, '0');
      return {
        ...repo, id, name: id,
        worktrees: [makeWorktree({ id, repoId: id, ahead: i === 0 ? 1 : 0 })],
      };
    });
    act(() => useRadarStore.getState().applySnapshot({ ...snapshot, repos }));
    expect(view.getAllByTestId(/^radar-project-/).length).toBeLessThan(repos.length);
    const offset = (id: string) => view.getByTestId(id).closest<HTMLElement>('[style*="absolute"]')!.style.top;
    expect(offset('radar-worktree-00')).toBe('30px');
    expect(offset('radar-project-01')).toBe('74px');
    fireEvent.click(view.getByTestId('radar-project-00'));
    expect(offset('radar-project-01')).toBe('30px');
    expect(view.queryByTestId('radar-worktree-00')).toBeNull();
    fireEvent.click(view.getByTestId('radar-project-00'));
    act(() => useRadarStore.getState().applyWorktreeUpdate({ ...repos[0].worktrees[0], ahead: 0 }));
    expect(offset('radar-project-01')).toBe('60px');
    act(() => useRadarStore.getState().applyWorktreeUpdate({
      ...repos[0].worktrees[0], isMain: false, manualRefreshOnly: true,
      insertions: 567890, deletions: 432198, ahead: 987, behind: 999,
    }));
    expect(offset('radar-project-01')).toBe('90px');
    expect(view.getByTitle('+567890').textContent).toBe('+568K');
    expect(view.getByTestId('radar-manual-refresh-00')).toBeTruthy();
    fireEvent.input(view.getByTestId('radar-search-input'), { target: { value: '35' } });
    expect(view.getByTestId('radar-worktree-35')).toBeTruthy();
    fireEvent.click(view.getByTestId('radar-search-clear'));
    expect(offset('radar-project-01')).toBe('90px');
  });
});

describe('Target worktree selection', () => {
  it('restores a persisted selection regardless of filter, collapse state and search', () => {
    const store = useRadarStore.getState();
    store.setLastSelectedWorktreeId('wt-beta-main');
    store.toggleDirtyOnly();
    store.toggleRepoCollapsed('repo-beta');
    expect(readUiPrefs().lastSelectedWorktreeId).toBe('wt-beta-main');
    store.reset();
    store.applySnapshot(makeRichSnapshot());
    store.setQuery('alpha');
    const state = useRadarStore.getState();
    expect(state.dirtyOnly).toBe(true);
    expect(state.collapsedRepoIds).toEqual(['repo-beta']);
    expect(buildRadarTreeRows(state).some(row => row.repo.id === 'repo-beta')).toBe(false);
    expect(resolveTargetWorktree(state)).toBe(state.byWorktreeId['wt-beta-main']);
  });

  it('falls back to the first available main, then linked worktree, ignoring snapshot order', () => {
    const snapshot = makeRichSnapshot();
    const [alpha, beta, missing] = snapshot.repos;
    const [main, linked] = alpha.worktrees;
    alpha.worktrees.reverse();
    snapshot.repos = [missing, beta, alpha];
    const store = useRadarStore.getState();
    store.setLastSelectedWorktreeId('wt-gamma-main');
    store.applySnapshot(snapshot);
    expect(resolveTargetWorktree(useRadarStore.getState())?.id).toBe(main.id);
    store.setLastSelectedWorktreeId(main.id);
    store.applyWorktreeUpdate({ ...main, missingOnDisk: true });
    expect(resolveTargetWorktree(useRadarStore.getState())?.id).toBe(linked.id);
    store.applyWorktreeUpdate({ ...linked, missingOnDisk: true });
    expect(resolveTargetWorktree(useRadarStore.getState())?.id).toBe(beta.worktrees[0].id);
  });

  it('returns null for empty roots and missing projects even with stale child data', () => {
    const snapshot = makeRichSnapshot();
    const store = useRadarStore.getState();
    store.applySnapshot({ ...snapshot, repos: [] });
    expect(resolveTargetWorktree(useRadarStore.getState())).toBeNull();
    snapshot.repos.forEach(repo => { repo.missingOnDisk = true; });
    store.setLastSelectedWorktreeId('wt-alpha-main');
    const select = mock((_wt: WorktreeSummary) => {});
    render(<RadarOverlays onSelectWorktree={select} />);
    act(() => store.handleDropIntake({
      kind: 'committed', addedRepoIds: ['repo-alpha', 'repo-beta'], addedRootIds: [], skippedItems: [], snapshot,
    }));
    expect(resolveTargetWorktree(useRadarStore.getState())).toBeNull();
    expect(select).not.toHaveBeenCalled();
    expect(useRadarStore.getState().intakeNavigation).toBeNull();
  });

  it('honors single-repo focus only within that repository and skips a missing main', () => {
    const snapshot = makeRichSnapshot();
    const select = mock((_wt: WorktreeSummary) => {});
    render(<RadarOverlays onSelectWorktree={select} />);
    const drop = (focusWorktreeId?: string) => act(() => useRadarStore.getState().handleDropIntake({
      kind: 'committed', addedRepoIds: ['repo-alpha'], addedRootIds: [], skippedItems: [], snapshot, focusWorktreeId,
    }));
    drop('wt-alpha-feat');
    drop('wt-beta-main');
    drop('not-registered');
    snapshot.repos[0].worktrees[0].missingOnDisk = true;
    drop('wt-alpha-main');
    expect(select.mock.calls.map(([wt]) => wt.id)).toEqual([
      'wt-alpha-feat', 'wt-alpha-main', 'wt-alpha-main', 'wt-alpha-feat',
    ]);
  });

  it('uses current selection, persisted selection, then startup order when added repositories are unavailable', () => {
    useRadarStore.getState().applySnapshot(makeRichSnapshot());
    useRadarStore.getState().setLastSelectedWorktreeId('wt-beta-main');
    const state = useRadarStore.getState();
    const addedRepoIds = ['repo-gamma', 'not-in-snapshot'];
    expect(resolveTargetWorktree(state, {
      addedRepoIds, selectedWorktreeId: 'wt-alpha-feat',
    })?.id).toBe('wt-alpha-feat');
    expect(resolveTargetWorktree(state, {
      addedRepoIds, selectedWorktreeId: 'wt-gamma-main',
    })?.id).toBe('wt-beta-main');
    expect(resolveTargetWorktree({ ...state, lastSelectedWorktreeId: 'unknown' }, {
      addedRepoIds, selectedWorktreeId: null,
    })?.id).toBe('wt-alpha-main');
  });

  for (const source of ['parent confirmation', 'standalone drop', 'standalone picker'] as const) {
    it(`routes ${source} by new dirty files, then new availability, independently of display order`, async () => {
      const snapshot = makeRichSnapshot();
      const [alpha, beta, gamma] = snapshot.repos;
      alpha.worktrees[0] = makeWorktree({ openNoteCount: 1, ahead: 2 });
      beta.worktrees[0].dirtyFileCount = 2;
      gamma.name = 'already-registered';
      gamma.missingOnDisk = false;
      gamma.worktrees[0].missingOnDisk = false;
      gamma.worktrees[0].dirtyFileCount = 3;
      snapshot.repos = [gamma, beta, alpha];
      const result = {
        kind: 'committed' as const, snapshot, addedRepoIds: [beta.id, alpha.id], addedRootIds: [],
        focusWorktreeId: 'wt-beta-main', skippedItems: [],
      };
      activeMock = installTauriMock(cmd =>
        cmd === 'pick_folders_for_intake' || cmd === 'confirm_workspace_intake' ? result : null
      );
      const store = useRadarStore.getState();
      store.toggleDirtyOnly();
      store.toggleRepoCollapsed(alpha.id);
      store.setLastSelectedWorktreeId('wt-gamma-main');
      const select = mock((_wt: WorktreeSummary) => {});
      render(<RadarOverlays selectedWorktreeId="wt-gamma-main" onSelectWorktree={select} />);
      const intake = () => act(async () => {
        store.setQuery('no matches');
        if (source === 'parent confirmation') {
          store.handleDropIntake({ ...preview, autoCommittedRepoIds: [] });
          await store.confirmWorkspaceIntake([{ parentIndex: 0, addAsRoot: true }]);
        } else if (source === 'standalone picker') {
          await store.pickFoldersForIntake();
        } else {
          store.handleDropIntake(result);
        }
      });

      await intake();
      expect(select.mock.calls[0][0].id).toBe('wt-alpha-feat');
      alpha.worktrees[1].missingOnDisk = true;
      await intake();
      expect(select.mock.calls[1][0].id).toBe('wt-beta-main');
      beta.worktrees[0].dirtyFileCount = 0;
      await intake();
      expect(select.mock.calls[2][0].id).toBe('wt-alpha-main');
      expect(select).toHaveBeenCalledTimes(3);
      expect(useRadarStore.getState().intakeNavigation).toBeNull();
      expect(useRadarStore.getState().query).toBe('');
      expect(readUiPrefs().collapsedRepoIds).toEqual(['repo-alpha']);
      expect(readUiPrefs().dirtyOnly).toBe(true);
      // A draft guard in the shell may still decline navigation.
      expect(readUiPrefs().lastSelectedWorktreeId).toBe('wt-gamma-main');
    });
  }
});
