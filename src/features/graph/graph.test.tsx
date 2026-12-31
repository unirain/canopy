import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  BranchInfo,
  CommitGraphFilter,
  CommitGraphNode,
  CommitGraphPage,
  DiffBundle,
  DiffFileEntry,
  DiffScope,
  WorktreeSummary,
} from '../../types/ipc';

// Register happy-dom globals BEFORE importing React / @testing-library/react, and backfill
// DOM constructors when running inside a multi-file `bun test src/` suite.
const activeWin =
  typeof window !== 'undefined' && 'document' in window
    ? (window as unknown as Window)
    : new Window();
Object.assign(globalThis, {
  window: activeWin,
  document: activeWin.document,
  navigator: activeWin.navigator,
  HTMLElement: activeWin.HTMLElement,
  HTMLInputElement: activeWin.HTMLInputElement,
  HTMLTextAreaElement: activeWin.HTMLTextAreaElement,
  HTMLSelectElement: activeWin.HTMLSelectElement,
  HTMLButtonElement: activeWin.HTMLButtonElement,
  SVGElement: activeWin.SVGElement,
  Element: activeWin.Element,
  Node: activeWin.Node,
  Event: activeWin.Event,
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  PointerEvent: activeWin.PointerEvent,
  localStorage: activeWin.localStorage,
  customElements: activeWin.customElements,
});

const { act, cleanup, fireEvent, render, waitFor, within } = await import(
  '@testing-library/react'
);

const { readUiPrefs, patchUiPrefs, UI_PREFS_KEY } = await import('../../utils/uiPrefs');
const { useBlameStore } = await import('../../components/diff/blameStore');
const { useDiffStore } = await import('../diff/diffStore');
const { computeGraphLayout } = await import('./laneLayout');
import type { ComputedGraphLayout } from './laneLayout';
const { CommitGraphView } = await import('./CommitGraphView');

function typeIntoInput(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.keyUp(element, { key: value.slice(-1) || 'Backspace' });
}

function makeNode(
  sha: string,
  parents: string[],
  overrides: Partial<CommitGraphNode> = {}
): CommitGraphNode {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    parents,
    authorName: 'Alice Engineer',
    authorEmail: 'alice@wa-diff.local',
    timestamp: 1_700_000_000,
    subject: `commit ${sha}`,
    refs: [],
    worktreeNames: [],
    isHead: false,
    isWip: false,
    ...overrides,
  };
}

function makeWorktree(
  overrides: Partial<WorktreeSummary> = {}
): WorktreeSummary {
  return {
    id: 'wt-main',
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/wa-diff-repo/.git',
    repoName: 'wa-diff',
    name: 'wa-diff-main',
    path: '/tmp/wa-diff-repo',
    isMain: true,
    branch: 'main',
    headShortSha: 'a1b2c3d',
    detached: false,
    unborn: false,
    dirtyFileCount: 1,
    stagedCount: 0,
    unstagedCount: 1,
    untrackedCount: 0,
    insertions: 4,
    deletions: 1,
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

/**
 * Verifies strict topological lane invariants across every row of a computed graph layout:
 * 1. Zero active column collisions (passing lanes unique and disjoint from `row.column`).
 * 2. Strict row-to-row boundary continuity (`rows[i].activeColumnsAfter == rows[i+1].activeColumnsBefore`).
 * 3. Every incoming/outgoing edge anchors validly onto occupied boundary columns and `row.column`.
 * 4. `maxColumns` strictly bounds all used column indices.
 */
function assertLayoutInvariants(layout: ComputedGraphLayout): void {
  for (let i = 0; i < layout.rows.length; i += 1) {
    const row = layout.rows[i];

    // All column indices strictly within [0, maxColumns)
    expect(row.column).toBeGreaterThanOrEqual(0);
    expect(row.column).toBeLessThan(layout.maxColumns);

    // Passing lanes: strictly unique columns, none overlapping `row.column`
    const passingCols = row.passingLanes.map((l) => l.column);
    expect(new Set(passingCols).size).toBe(passingCols.length);
    expect(passingCols).not.toContain(row.column);
    for (const col of passingCols) {
      expect(col).toBeGreaterThanOrEqual(0);
      expect(col).toBeLessThan(layout.maxColumns);
    }

    // Active boundary arrays must contain unique sorted indices
    expect(new Set(row.activeColumnsBefore).size).toBe(
      row.activeColumnsBefore.length
    );
    expect(new Set(row.activeColumnsAfter).size).toBe(
      row.activeColumnsAfter.length
    );

    const beforeSet = new Set(row.activeColumnsBefore);
    const afterSet = new Set(row.activeColumnsAfter);

    // Every passing lane must exist on both top and bottom boundaries of this row
    for (const col of passingCols) {
      expect(beforeSet.has(col)).toBe(true);
      expect(afterSet.has(col)).toBe(true);
    }

    // Validate edge geometry bindings
    for (const edge of row.edges) {
      if (edge.direction === 'in') {
        expect(beforeSet.has(edge.fromColumn)).toBe(true);
        expect(edge.toColumn).toBe(row.column);
      } else {
        expect(edge.fromColumn).toBe(row.column);
        expect(afterSet.has(edge.toColumn)).toBe(true);
      }
    }

    // Continuity invariant across adjacent rows
    if (i < layout.rows.length - 1) {
      expect(row.activeColumnsAfter).toEqual(
        layout.rows[i + 1].activeColumnsBefore
      );
    }
  }
}

type InvokeHandler = (
  cmd: string,
  args?: Record<string, unknown>
) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled invoke');
};
const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;
let previousPrefs: string | null;

beforeEach(() => {
  invokeSpy.mockClear();
  previousPrefs = localStorage.getItem(UI_PREFS_KEY);
  localStorage.removeItem(UI_PREFS_KEY);
  useDiffStore.getState().reset();
  useBlameStore.getState().evictAll();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) =>
      invokeSpy(cmd, args),
    convertFileSrc: (path: string) =>
      `asset://localhost/${encodeURIComponent(path)}`,
  };
  mockInvokeImpl = async (cmd) => {
    if (cmd === 'list_branches') {
      const branches: BranchInfo[] = [
        {
          name: 'main',
          isCurrent: true,
          isRemote: false,
          ahead: 0,
          behind: 0,
          headSha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
          merged: true,
        },
        {
          name: 'feat/graph',
          isCurrent: false,
          isRemote: false,
          ahead: 2,
          behind: 0,
          headSha: 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222',
          merged: false,
        },
        {
          name: 'origin/main',
          isCurrent: false,
          isRemote: true,
          ahead: 0,
          behind: 0,
          headSha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
          merged: true,
        },
      ];
      return branches;
    }
    if (cmd === 'copy_to_clipboard') return null;
    return { nodes: [], hasMore: false, nextSkip: 0 } satisfies CommitGraphPage;
  };
});

afterEach(() => {
  cleanup();
  if (previousPrefs === null) localStorage.removeItem(UI_PREFS_KEY);
  else localStorage.setItem(UI_PREFS_KEY, previousPrefs);
  useDiffStore.getState().reset();
  useBlameStore.getState().evictAll();
  const winRecord = window as unknown as Record<string, unknown>;
  if (prevTauriInternals === undefined) {
    delete winRecord.__TAURI_INTERNALS__;
  } else {
    winRecord.__TAURI_INTERNALS__ = prevTauriInternals;
  }
});

describe('laneLayout pure topological layout (DEC-007)', () => {
  it('keeps linear history in column 0 and terminates cleanly at root commit', () => {
    const nodes = [
      makeNode('c3', ['c2'], { isHead: true, refs: ['HEAD', 'main'] }),
      makeNode('c2', ['c1']),
      makeNode('c1', ['c0']),
      makeNode('c0', []),
    ];

    const layout = computeGraphLayout(nodes);
    assertLayoutInvariants(layout);
    expect(layout.maxColumns).toBe(1);
    expect(layout.rows.map((r) => r.column)).toEqual([0, 0, 0, 0]);
    expect(layout.rows[3].activeColumnsAfter).toEqual([]);
  });

  it('handles branch forks and 2-parent merges in both topo orderings without shifting trunk', () => {
    // Ordering 1: secondary parent P2 appears before primary parent P1
    const diamondA = [
      makeNode('M', ['P1', 'P2']),
      makeNode('P2', ['B0']),
      makeNode('P1', ['B0']),
      makeNode('B0', []),
    ];
    const layoutA = computeGraphLayout(diamondA);
    assertLayoutInvariants(layoutA);
    expect(layoutA.rows[0].column).toBe(0); // M
    expect(layoutA.rows[1].column).toBe(1); // P2
    expect(layoutA.rows[2].column).toBe(0); // P1 stays on trunk col 0
    expect(layoutA.rows[3].column).toBe(0); // B0 stays on trunk col 0
    expect(
      layoutA.rows[3].edges.filter((e) => e.direction === 'in')
    ).toHaveLength(2);
    expect(layoutA.rows[3].activeColumnsAfter).toEqual([]);

    // Ordering 2: primary parent P1 appears before secondary parent P2
    const diamondB = [
      makeNode('M', ['P1', 'P2']),
      makeNode('P1', ['B0']),
      makeNode('P2', ['B0']),
      makeNode('B0', []),
    ];
    const layoutB = computeGraphLayout(diamondB);
    assertLayoutInvariants(layoutB);
    expect(layoutB.rows[0].column).toBe(0); // M
    expect(layoutB.rows[1].column).toBe(0); // P1
    expect(layoutB.rows[2].column).toBe(1); // P2
    expect(layoutB.rows[3].column).toBe(0); // B0
    // P2 curves left into col 0 immediately since B0 is already expected in col 0
    const p2Out = layoutB.rows[2].edges.find((e) => e.direction === 'out');
    expect(p2Out?.fromColumn).toBe(1);
    expect(p2Out?.toColumn).toBe(0);
    expect(layoutB.rows[3].activeColumnsAfter).toEqual([]);
  });

  it('lays out 3-parent and 4-parent octopus merges with zero active column collisions', () => {
    const octopus3 = [
      makeNode('OCT3', ['P1', 'P2', 'P3'], { isHead: true }),
      makeNode('P3', ['BASE']),
      makeNode('P2', ['BASE']),
      makeNode('P1', ['BASE']),
      makeNode('BASE', []),
    ];

    const layout3 = computeGraphLayout(octopus3);
    assertLayoutInvariants(layout3);
    expect(layout3.maxColumns).toBe(3);

    const outEdges3 = layout3.rows[0].edges.filter((e) => e.direction === 'out');
    expect(outEdges3.map((e) => e.toColumn)).toEqual([0, 1, 2]);
    expect(layout3.rows[1].column).toBe(2);
    expect(layout3.rows[2].column).toBe(1);
    expect(layout3.rows[3].column).toBe(0);
    expect(layout3.rows[4].column).toBe(0);
    expect(layout3.rows[4].edges.filter((e) => e.direction === 'in')).toHaveLength(3);

    const octopus4 = [
      makeNode('OCT4', ['A', 'B', 'C', 'D']),
      makeNode('A', ['ROOT']),
      makeNode('B', ['ROOT']),
      makeNode('C', ['ROOT']),
      makeNode('D', ['ROOT']),
      makeNode('ROOT', []),
    ];
    const layout4 = computeGraphLayout(octopus4);
    assertLayoutInvariants(layout4);
    expect(layout4.maxColumns).toBe(4);
    expect(layout4.rows[0].activeColumnsAfter).toEqual([0, 1, 2, 3]);
    expect(layout4.rows[5].column).toBe(0);
    expect(layout4.rows[5].activeColumnsAfter).toEqual([]);
  });

  it('handles orphan branches, detached HEAD, WIP node, and truncated page boundaries cleanly', () => {
    const complex = [
      makeNode('WIP', ['H1'], {
        shortSha: 'WIP',
        isWip: true,
        refs: ['WIP'],
        worktreeNames: ['repo-main'],
      }),
      makeNode('DET', ['A1'], {
        refs: ['HEAD'],
        worktreeNames: ['wt-detached'],
      }),
      makeNode('H1', ['A1'], { isHead: true, refs: ['HEAD', 'main'] }),
      makeNode('ORPHAN_TIP', ['ORPHAN_ROOT'], { refs: ['gh-pages'] }),
      makeNode('A1', ['A0']),
      makeNode('ORPHAN_ROOT', []),
      makeNode('A0', ['BEYOND_PAGE_PARENT']),
    ];

    const layout = computeGraphLayout(complex);
    assertLayoutInvariants(layout);

    // Deterministic output across invocations
    expect(computeGraphLayout(complex)).toEqual(layout);

    // WIP connects to H1 via dashed lane even with detached tip interleaved
    const wipRow = layout.rows[0];
    expect(wipRow.column).toBe(0);
    expect(wipRow.edges[0].isDashed).toBe(true);
    expect(wipRow.edges[0].targetSha).toBe('H1');

    // Detached commit gets its own lane (col 1) while WIP lane passes cleanly through col 0
    expect(layout.rows[1].column).toBe(1);
    expect(layout.rows[1].passingLanes).toEqual([
      { column: 0, colorIndex: 0, isWip: true },
    ]);

    // H1 receives dashed incoming edge from WIP at col 0
    expect(layout.rows[2].column).toBe(0);
    expect(layout.rows[2].edges.some((e) => e.direction === 'in' && e.isDashed)).toBe(true);

    // Orphan root terminates its lane cleanly without affecting main trunk's truncated continuation
    const orphanRootRow = layout.rows[5];
    expect(orphanRootRow.edges.filter((e) => e.direction === 'out')).toHaveLength(0);

    // Truncated bottom commit keeps a single continuing outgoing edge to BEYOND_PAGE_PARENT
    const bottomRow = layout.rows[6];
    expect(bottomRow.activeColumnsAfter).toHaveLength(1);
    expect(bottomRow.edges.some((e) => e.targetSha === 'BEYOND_PAGE_PARENT')).toBe(true);
  });

  it('maintains zero active column collisions across a 300-commit multi-branch stress graph', () => {
    const nodes: CommitGraphNode[] = [];
    // Build a 300-commit graph with interleaved forks, 2-way merges, and periodic 3-way octopus merges.
    for (let i = 0; i < 300; i += 1) {
      const sha = `c${String(i).padStart(4, '0')}`;
      const parents: string[] = [];
      if (i + 1 < 300) parents.push(`c${String(i + 1).padStart(4, '0')}`);
      if (i % 15 === 0 && i + 4 < 300) {
        parents.push(`c${String(i + 4).padStart(4, '0')}`);
      }
      if (i % 30 === 0 && i + 7 < 300) {
        parents.push(`c${String(i + 7).padStart(4, '0')}`);
      }
      nodes.push(makeNode(sha, parents));
    }

    const layout = computeGraphLayout(nodes);
    assertLayoutInvariants(layout);
    expect(layout.rows).toHaveLength(300);
  });
});

describe('CommitGraphView functional pagination, 5 filters, and commit inspect', () => {
  it('loads page 1, paginates page 2 on scroll, and renders refs, WIP, and worktree pills', async () => {
    const headSha = '1111111111111111111111111111111111111111';
    const parentSha = '2222222222222222222222222222222222222222';
    const page2Sha = '3333333333333333333333333333333333333333';

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'list_branches') return [];
      if (cmd === 'get_commit_graph') {
        const filter = args?.filter as CommitGraphFilter;
        if (filter.skip === 0) {
          return {
            nodes: [
              makeNode('WIP', [headSha], {
                shortSha: 'WIP',
                authorName: 'Working Tree',
                authorEmail: '',
                subject: 'Uncommitted changes (1 unstaged)',
                refs: ['WIP'],
                worktreeNames: ['wa-diff-main'],
                isWip: true,
              }),
              makeNode(headSha, [parentSha], {
                subject: 'feat(graph): initial virtualized lanes',
                refs: ['HEAD', 'main', 'tag: v1.0.0'],
                worktreeNames: ['wa-diff-main', 'wt-alpha'],
                isHead: true,
              }),
              makeNode(parentSha, [page2Sha], {
                subject: 'chore: base commit',
                refs: ['origin/main'],
              }),
            ],
            hasMore: true,
            nextSkip: 200,
          } satisfies CommitGraphPage;
        }
        if (filter.skip === 200) {
          return {
            nodes: [
              makeNode(page2Sha, [], {
                subject: 'chore: root commit from page 2',
              }),
            ],
            hasMore: false,
            nextSkip: 201,
          } satisfies CommitGraphPage;
        }
      }
      return null;
    };

    const selectedCommits: string[] = [];
    const view = render(
      <CommitGraphView
        worktree={makeWorktree()}
        onSelectCommit={(sha) => selectedCommits.push(sha)}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId(`graph-row-${headSha}`)).toBeTruthy();
    });

    // WIP pill, HEAD pill, tag pill, and linked worktree pointer pill rendered
    expect(view.getByTestId('graph-row-WIP')).toBeTruthy();
    expect(view.getByTestId('graph-ref-wip')).toBeTruthy();
    expect(view.getByTestId('graph-ref-head')).toBeTruthy();
    expect(view.getByTestId('graph-ref-tag-v1.0.0')).toBeTruthy();
    expect(view.getByTestId('graph-wt-pill-wt-alpha')).toBeTruthy();

    // Scrolling requests nextSkip from Git, independent of the WIP row count.
    const viewport = view.getByTestId('graph-scroll-viewport');
    Object.defineProperties(viewport, { clientHeight: { value: 80 }, scrollHeight: { value: 114 } });
    viewport.scrollTop = 34;
    fireEvent.scroll(viewport);

    await waitFor(() => {
      expect(view.getByTestId(`graph-row-${page2Sha}`)).toBeTruthy();
      expect(view.getByTestId('graph-end-of-history')).toBeTruthy();
    });

    const graphCalls = invokeSpy.mock.calls.filter(
      (c) => c[0] === 'get_commit_graph'
    );
    expect(graphCalls).toHaveLength(2);
    expect(graphCalls[1][1]).toEqual({
      worktreePath: '/tmp/wa-diff-repo',
      filter: { skip: 200, limit: 200, worktreePath: '/tmp/wa-diff-repo' },
    });

    // Revert must still open the existing confirmation flow without expanding.
    const requests: unknown[] = [];
    const request = (event: Event) => requests.push((event as CustomEvent).detail);
    window.addEventListener('wa-diff:git-op', request);
    try {
      fireEvent.click(view.getByTestId(`graph-row-revert-${headSha}`));
      expect(selectedCommits).toEqual([]);
      expect(view.queryByTestId('commit-detail-pane')).toBeNull();
      fireEvent.click(view.getByTestId(`graph-row-${headSha}`));
      fireEvent.click(view.getByTestId('graph-revert-commit'));
      expect(view.queryByTestId('graph-row-revert-WIP')).toBeNull();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({
        type: 'revert_commit', sha: headSha, worktreePath: '/tmp/wa-diff-repo',
        subject: expect.any(String),
      });
      expect(requests[1]).toEqual(requests[0]);
      expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'revert_commit')).toBe(false);
    } finally {
      window.removeEventListener('wa-diff:git-op', request);
    }
    fireEvent.click(view.getByTestId(`graph-row-${headSha}`));
    expect(selectedCommits).toEqual([]);
    fireEvent.doubleClick(view.getByTestId(`graph-row-${headSha}`));
    expect(selectedCommits).toEqual([headSha]);

    // With an older host, WIP can still inspect its parent in place.
    fireEvent.click(view.getByTestId('graph-row-WIP'));
    expect(selectedCommits).toEqual([headSha]);
    expect(view.getByTestId('commit-detail-expand').hasAttribute('disabled')).toBe(true);
    fireEvent.click(view.getByTestId('commit-detail-parent-' + headSha));
    expect(view.getByTestId('graph-row-' + headSha).dataset.selected).toBe('true');
    expect(selectedCommits).toEqual([headSha]);
  });

  it('forwards all 5 filter controls accurately to get_commit_graph and clears cleanly', async () => {
    const receivedFilters: CommitGraphFilter[] = [];
    const targetSha = '9999999999999999999999999999999999999999';

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'list_branches') return [];
      if (cmd === 'get_commit_graph') {
        receivedFilters.push(args?.filter as CommitGraphFilter);
        return {
          nodes: [
            makeNode(targetSha, [], {
              subject: 'fix(auth): rotate session key',
              authorName: 'Alice Engineer',
              refs: ['feat/auth'],
            }),
          ],
          hasMore: false,
          nextSkip: 1,
        } satisfies CommitGraphPage;
      }
      if (cmd === 'copy_to_clipboard') return null;
      return null;
    };

    const wt = makeWorktree({ path: '/tmp/repo-wt-a', name: 'wt-a' });
    const onSelect = mock(() => {});

    const view = render(
      <CommitGraphView worktree={wt} onSelectCommit={onSelect} />
    );

    await waitFor(() => {
      expect(receivedFilters.length).toBeGreaterThanOrEqual(1);
    });
    expect(receivedFilters[0]).toEqual({ skip: 0, limit: 200, worktreePath: wt.path });

    // Apply all 5 filter controls: branch, author, message, path, and worktree scope
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    fireEvent.click(view.getByTestId('graph-scope-worktree'));
    fireEvent.click(view.getByTestId('graph-advanced-search'));
    typeIntoInput(view.getByTestId('graph-filter-branch'), 'feat/auth');
    typeIntoInput(view.getByTestId('graph-filter-author'), 'Alice');
    typeIntoInput(view.getByTestId('graph-filter-message'), 'rotate session');
    typeIntoInput(view.getByTestId('graph-filter-path'), 'src/auth.rs');
    fireEvent.submit(view.getByTestId('graph-filter-form'));

    await waitFor(() => {
      const last = receivedFilters.at(-1);
      expect(last).toEqual({
        skip: 0,
        limit: 200,
        branch: 'feat/auth',
        author: 'Alice',
        message: 'rotate session',
        path: 'src/auth.rs',
        worktreePath: '/tmp/repo-wt-a',
      });
    });

    // Copy and expand use the selected commit
    expect(view.queryByTestId('commit-detail-pane')).toBeNull();
    fireEvent.click(view.getByTestId('graph-row-' + targetSha));
    fireEvent.click(view.getByTestId('graph-copy-sha'));
    await waitFor(() => {
      const copyCall = invokeSpy.mock.calls.find(
        (c) => c[0] === 'copy_to_clipboard'
      );
      expect(copyCall?.[1]).toEqual({ text: targetSha });
    });

    fireEvent.click(view.getByTestId('commit-detail-expand'));
    expect(onSelect).toHaveBeenCalledWith(targetSha);

    // Clear Filters resets all 5 controls to the current worktree’s HEAD
    fireEvent.click(view.getByTestId('graph-clear-filters'));
    await waitFor(() => {
      expect(receivedFilters.at(-1)).toEqual({ skip: 0, limit: 200, worktreePath: wt.path });
    });
  });

  it('renders clean empty states for unborn repositories and zero-match filters', async () => {
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'list_branches') return [];
      if (cmd === 'get_commit_graph') {
        return { nodes: [], hasMore: false, nextSkip: 0 } satisfies CommitGraphPage;
      }
      return null;
    };

    const view = render(
      <CommitGraphView worktree={makeWorktree({ unborn: true })} onSelectCommit={() => {}} />
    );

    await waitFor(() => {
      expect(view.getByTestId('graph-empty-state')).toBeTruthy();
      expect(view.getByText(/仓库还没有提交/i)).toBeTruthy();
      expect(view.queryByTestId('commit-detail-pane')).toBeNull();
      expect(view.queryByTestId('graph-splitter')).toBeNull();
    });

    // Apply a filter -> empty message reflects active filters with Clear Filters recovery
    typeIntoInput(view.getByTestId('graph-filter-author'), 'Nobody');
    fireEvent.submit(view.getByTestId('graph-filter-form'));

    await waitFor(() => {
      expect(view.getByText(/没有匹配的提交/i)).toBeTruthy();
    });
  });
});

const HEAD = '1'.repeat(40);
const BASE = '2'.repeat(40);
const REMOTE = '3'.repeat(40);
const HISTORY = '4'.repeat(40);
const merge = makeNode(HEAD, [BASE, REMOTE], { isHead: true, subject: 'Merge topic' });
const base = makeNode(BASE, [], { subject: 'Base' });
const wip = makeNode('WIP', [HEAD], { isWip: true, refs: ['WIP'] });

function fileFor(path: string, overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  const wt = makeWorktree();
  return {
    repoId: wt.repoId, repoCommonGitDir: wt.repoCommonGitDir, repoName: wt.repoName,
    worktreeId: wt.id, worktreePath: wt.path, worktreeName: wt.name, branchOrSha: 'main',
    path, status: 'modified', kind: 'text', staged: false, unstaged: false,
    insertions: 1, deletions: 1, byteSize: 100, lineCount: 2, diffSha256: path,
    patchText: '@@ -1,2 +1,2 @@\n context\n-old line\n+new line\n',
    hunks: [], viewedStatus: 'unviewed', editable: true, ...overrides,
  };
}

function bundleFor(node: CommitGraphNode, files = [fileFor(node.shortSha + '.ts')]): DiffBundle {
  return {
    scopeKey: node.isWip ? 'uncommitted' : 'commit:' + node.sha,
    oldRef: node.parents[0] ?? null, newRef: node.isWip ? null : node.sha,
    commitMeta: node.isWip ? null : {
      ...node, subject: '详情 ' + node.subject, body: '第一段\n\n第二段',
    },
    files, totalFiles: files.length, totalInsertions: 1, totalDeletions: 1, viewedCount: 0,
  };
}

function loadedBlame(sha: string) {
  return {
    kind: 'loaded', isShallow: false, hasShallowBoundary: false,
    lines: [{
      lineNumber: 1, sha, shortSha: sha.slice(0, 7), author: 'Bob', timestamp: 1_700_000_000,
      summary: 'Older change', isUncommitted: false, content: 'context',
    }],
  };
}

async function renderGraphWithDetail(options: {
  nodes?: CommitGraphNode[];
  resolve?: (node: CommitGraphNode) => DiffBundle | Promise<DiffBundle>;
  blame?: (path: string) => Promise<unknown>;
} = {}) {
  const nodes = options.nodes ?? [wip, merge, base];
  const expand = mock((_sha: string) => {});
  const expandWip = mock(() => {});
  const requests: DiffScope[] = [];
  mockInvokeImpl = async (cmd, args) => {
    if (cmd === 'list_branches') return [];
    if (cmd === 'get_commit_graph') return { nodes, hasMore: false, nextSkip: nodes.length };
    if (cmd === 'get_worktree_diff') {
      const scope = args?.scope as DiffScope;
      requests.push(scope);
      const sha = scope.kind === 'commit' ? scope.sha : 'WIP';
      const node = nodes.find(item => item.sha === sha) ?? makeNode(sha, [], { subject: 'Older commit' });
      return (options.resolve ?? bundleFor)(node);
    }
    if (cmd === 'get_diff_file_blame') return options.blame?.(String(args?.filePath)) ?? loadedBlame(HISTORY);
    if (cmd === 'copy_to_clipboard') return null;
    return null;
  };
  const view = render(<CommitGraphView worktree={makeWorktree()} onSelectCommit={expand} onExpandWip={expandWip} />);
  fireEvent.click(await view.findByTestId('graph-row-' + HEAD));
  const detail = within(view.getByTestId('commit-detail-pane'));
  return { view, detail, expand, expandWip, requests };
}

describe('Commit Graph split and read-only detail', () => {
  it('uses the available pane width, clamps pointer and keyboard changes, and restores the saved ratio', async () => {
    const original = window.innerWidth;
    const setWidth = (width: number) => {
      act(() => activeWin.happyDOM.setInnerWidth(width));
      fireEvent(window, new Event('resize'));
    };
    try {
      patchUiPrefs({ graphSplitRatio: 0.4 });
      const { view } = await renderGraphWithDetail();
      const host = view.getByTestId('commit-graph-view');
      const separator = view.getByRole('separator');
      const left = () => parseFloat(view.getByTestId('graph-master-pane').style.width);
      const drag = (clientX: number) => {
        fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 400 });
        fireEvent.pointerMove(separator, { pointerId: 1, clientX });
        fireEvent.pointerUp(separator, { pointerId: 1, clientX });
      };
      let available = 800;
      host.getBoundingClientRect = () => ({ width: available + 7 } as DOMRect);
      setWidth(1024);
      await view.findByTestId('graph-row-' + HEAD);
      expect(separator.getAttribute('aria-orientation')).toBe('vertical');
      expect(left()).toBe(320);
      fireEvent.keyDown(separator, { key: 'ArrowRight' });
      expect(left()).toBe(336);
      fireEvent.keyDown(separator, { key: 'ArrowLeft' });
      expect(left()).toBe(320);
      drag(-1000);
      expect(left()).toBe(240);
      fireEvent.keyDown(separator, { key: 'ArrowLeft' });
      expect(left()).toBe(240);
      drag(2000);
      expect(available - left()).toBe(320);
      expect(readUiPrefs().graphSplitRatio).toBe(0.6);

      setWidth(1280);
      drag(-1000);
      expect(left()).toBe(260);
      drag(2000);
      expect(available - left()).toBe(360);
      available = 1200;
      setWidth(1440);
      drag(-1000);
      expect(readUiPrefs().graphSplitRatio).toBeCloseTo(0.28);
      drag(2000);
      expect(readUiPrefs().graphSplitRatio).toBeCloseTo(0.68);
      expect(separator.getAttribute('aria-valuenow')).toBe(String(left()));
      view.unmount();
      const second = await renderGraphWithDetail();
      await second.view.findByTestId('graph-row-' + HEAD);
      expect(second.view.getByRole('separator').getAttribute('aria-valuenow')).toBe(String(Math.round((1440 - 7) * 0.68)));
    } finally {
      setWidth(original);
    }
  });

  it('uses compactable matching columns and retains the full lane viewBox on wide merges', async () => {
    const parents = Array.from({ length: 24 }, (_, i) => 'parent-' + i);
    const { view } = await renderGraphWithDetail({ nodes: [makeNode(HEAD, parents, { subject: '多分支合并' })] });
    const row = await view.findByTestId('graph-row-' + HEAD);
    const columns = view.container.querySelector('.graph-columns')!;
    for (const selector of ['.graph-author', '.graph-date', '.graph-sha', '.graph-lanes']) {
      expect((row.querySelector(selector) as HTMLElement).style.flexShrink).toBe('');
      expect(columns.querySelector(selector)).toBeTruthy();
    }
    const svg = row.querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('100%');
    expect(Number(svg.getAttribute('viewBox')?.split(' ')[2])).toBeGreaterThan(24 * 16);
    expect(row.querySelector('.graph-message')?.textContent).toContain('多分支合并');
  });

  it('shows merge metadata, highlights the first file and loads Blame only when opening its Diff', async () => {
    const files = [fileFor('after.ts', { status: 'renamed', oldPath: 'before.ts' }), fileFor('other.ts')];
    const { view, detail, requests } = await renderGraphWithDetail({ resolve: node => bundleFor(node, files) });
    fireEvent.click(await detail.findByTestId('commit-detail-file-0'));
    const renderer = await view.findByTestId('blame-diff-renderer');
    expect(requests).toEqual([{ kind: 'commit', sha: HEAD }]);
    expect(detail.getByText('详情 Merge topic')).toBeTruthy();
    expect(detail.getByText(/Alice Engineer <alice@wa-diff.local>/)).toBeTruthy();
    expect(detail.getByText('提交说明').parentElement?.textContent).toContain('第一段\n\n第二段');
    expect(detail.getByTestId('commit-detail-parent-' + BASE)).toBeTruthy();
    expect(detail.getByTestId('commit-detail-parent-' + REMOTE)).toBeTruthy();
    expect(detail.getByTestId('graph-copy-sha').textContent).toBe('复制 SHA');
    expect(detail.getByTestId('graph-revert-commit').textContent).toContain('Revert');
    expect(detail.getByTestId('commit-detail-file-0').getAttribute('aria-pressed')).toBe('true');
    expect(detail.getByTestId('commit-detail-file-0').textContent).toContain('before.ts → after.ts+1−1');
    const calls = () => invokeSpy.mock.calls.filter(([cmd]) => cmd === 'get_diff_file_blame');
    await waitFor(() => expect(calls()).toHaveLength(2));
    expect(calls().map(([, args]) => [args?.filePath, args?.rev])).toEqual([['before.ts', BASE], ['after.ts', HEAD]]);
    expect(renderer.dataset.layout).toBe('split');
    expect(renderer.dataset.compact).toBe('true');
    expect(view.getByTestId('commit-detail-blame-toggle').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByTestId('commit-detail-unified'));
    fireEvent.click(view.getByTestId('commit-detail-wrap'));
    fireEvent.click(view.getByTestId('commit-detail-whitespace'));
    expect(renderer.dataset.layout).toBe('unified');
    expect(renderer.dataset.wrap).toBe('false');
    expect(renderer.textContent).toContain('new·line');
    fireEvent.click(view.getByTestId('commit-diff-next'));
    await waitFor(() => expect(calls()).toHaveLength(4));
    expect(calls()[2][1]?.filePath).toBe('other.ts');
    fireEvent.click(view.getByTestId('commit-detail-collapse'));
    await waitFor(() => expect(invokeSpy.mock.calls).toContainEqual(['load_oversized_file_diff', {
      worktreePath: makeWorktree().path, filePath: 'other.ts', scope: { kind: 'commit', sha: HEAD },
    }]));
    fireEvent.click(view.getByTestId('commit-detail-blame-toggle'));
    expect(view.getByTestId('diff-renderer-fallback')).toBeTruthy();
    expect(readUiPrefs().commitDetailBlameEnabled).toBe(false);
    expect(readUiPrefs().diffBlameEnabled).toBe(false);
    fireEvent.click(view.getByTestId('graph-row-' + BASE));
    expect(view.queryByTestId('commit-diff-dialog')).toBeNull();
    fireEvent.click(await detail.findByTestId('commit-detail-file-0'));
    expect(view.getByTestId('commit-detail-blame-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(detail.getByTestId('commit-detail-file-0').getAttribute('aria-pressed')).toBe('true');
    expect(calls()).toHaveLength(4);
  });

  it('navigates on entry and after a row click, keeping the scroll and filters until explicit expansion', async () => {
    const { view, detail, expand, expandWip, requests } = await renderGraphWithDetail();
    const head = await view.findByTestId('graph-row-' + HEAD);
    expect(view.getByTestId('commit-graph-view').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(view.getByTestId('graph-row-' + BASE).dataset.selected).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(head.dataset.selected).toBe('true');

    const viewport = view.getByTestId('graph-scroll-viewport');
    const filter = view.getByTestId('graph-filter-author') as HTMLInputElement;
    typeIntoInput(filter, 'Alice');
    fireEvent.submit(view.getByTestId('graph-filter-form'));
    await waitFor(() => expect(invokeSpy.mock.calls.filter(([cmd]) => cmd === 'get_commit_graph')).toHaveLength(2));
    viewport.scrollTop = 40;
    fireEvent.click(head);
    act(() => head.focus());
    fireEvent.keyDown(head, { key: 'j' });
    await detail.findByText('详情 Base');
    expect(detail.queryByText('详情 Merge topic')).toBeNull();
    expect(document.activeElement).toBe(view.getByTestId('graph-row-' + BASE));
    fireEvent.keyDown(document.activeElement!, { key: 'k' });
    await detail.findByText('详情 Merge topic');
    expect(requests.slice(-2)).toEqual([{ kind: 'commit', sha: BASE }, { kind: 'commit', sha: HEAD }]);
    expect(filter.value).toBe('Alice');
    expect(viewport.scrollTop).toBe(40);
    expect(expand).not.toHaveBeenCalled();
    expect(expandWip).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    fireEvent.doubleClick(head);
    fireEvent.click(detail.getByTestId('commit-detail-expand'));
    expect(expand.mock.calls).toEqual([[HEAD], [HEAD], [HEAD]]);
  });

  it('navigates loaded and detached parents, then follows a Blame link without changing filters or expanding', async () => {
    const { view, detail, expand, requests } = await renderGraphWithDetail();
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    fireEvent.click(view.getByTestId('graph-scope-worktree'));
    await detail.findByText('详情 Merge topic');
    fireEvent.click(detail.getByTestId('commit-detail-parent-' + BASE));
    await detail.findByText('详情 Base');
    expect(view.getByTestId('graph-row-' + BASE).dataset.selected).toBe('true');
    expect(detail.queryByTestId('commit-detail-detached')).toBeNull();
    fireEvent.click(view.getByTestId('graph-row-' + HEAD));
    fireEvent.click(detail.getByTestId('commit-detail-parent-' + REMOTE));
    await detail.findByText('详情 Older commit');
    const banner = detail.getByTestId('commit-detail-detached');
    expect(banner.textContent).toContain('此提交不在当前提交图视图中');
    expect(banner.textContent).toContain('清空筛选');
    expect(detail.getByTestId('graph-copy-sha')).toBeTruthy();
    expect(requests.at(-1)).toEqual({ kind: 'commit', sha: REMOTE });
    expect(view.getByTestId('graph-row-' + HEAD).dataset.selected).toBe('true');
    fireEvent.click(detail.getByTestId('commit-detail-return'));
    await detail.findByText('详情 Merge topic');
    expect(detail.queryByTestId('commit-detail-detached')).toBeNull();

    fireEvent.click(detail.getByTestId('commit-detail-file-0'));
    const cell = (await view.findByTestId('blame-diff-renderer')).querySelector('button[data-sha]')!;
    fireEvent.click(cell);
    fireEvent.click(within(view.getByTestId('commit-blame-popover')).getByText('查看此提交'));
    await detail.findByText('详情 Older commit');
    expect(requests.at(-1)).toEqual({ kind: 'commit', sha: HISTORY });
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    expect(view.getByTestId('graph-scope-worktree').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    expect(expand).not.toHaveBeenCalled();
    fireEvent.click(within(detail.getByTestId('commit-detail-detached')).getByText('清空筛选'));
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    await waitFor(() => expect(view.getByTestId('graph-scope-all').getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(view.getByTestId('graph-scope-trigger'));
    expect(detail.getByTestId('commit-detail-detached').textContent).not.toContain('清空筛选');
    fireEvent.click(detail.getByTestId('commit-detail-expand'));
    expect(expand).toHaveBeenCalledWith(HISTORY);
  });

  it('shows the combined working patch with no write controls for staged modifications, additions and renames', async () => {
    const mixed = (['modified', 'added', 'renamed'] as const).map(status => fileFor(status + '.ts', {
      status, staged: true, unstaged: true,
      patchText: '@@ -3 +3 @@\n-before\n+working_' + status + '\n',
      hunks: [{
        index: 0, staged: true, header: '@@ -1 +1 @@', oldStart: 1, newStart: 1, oldLines: 1, newLines: 1,
        lines: [{ kind: 'add', content: 'index_only', newLine: 1 }],
      }],
    }));
    const { view, detail, expand, expandWip, requests } = await renderGraphWithDetail({ resolve: node => bundleFor(node, mixed) });
    const row = await view.findByTestId('graph-row-WIP');
    fireEvent.click(row);
    await detail.findByTestId('commit-detail-file-0');
    expect(requests).toEqual([{ kind: 'uncommitted' }]);
    expect(detail.queryByTestId('graph-revert-commit')).toBeNull();
    expect(detail.queryByTestId('graph-copy-sha')).toBeNull();
    expect(detail.getByText('未提交改动')).toBeTruthy();
    for (const [index, file] of mixed.entries()) {
      if (index) fireEvent.click(view.getByTestId('commit-diff-close'));
      fireEvent.click(detail.getByTestId('commit-detail-file-' + index));
      const preview = view.getByTestId('commit-detail-preview');
      expect(preview.textContent).toContain('working_' + file.status);
      expect(preview.textContent).toContain('未提交');
      expect(preview.textContent).not.toContain('index_only');
      fireEvent.click(preview.querySelector('code')!);
      expect(preview.querySelector('[data-selected=true]')).toBeNull();
      expect(within(view.getByTestId('commit-diff-dialog')).queryByRole('textbox')).toBeNull();
      expect(within(view.getByTestId('commit-diff-dialog')).queryByText(/Stage|Unstage|Discard|Commit|暂存|丢弃|批注|编辑/)).toBeNull();
    }
    fireEvent.click(view.getByTestId('commit-detail-blame-toggle'));
    expect(view.getByTestId('diff-renderer-fallback').textContent).toContain('working_renamed');
    fireEvent.click(view.getByTestId('commit-diff-close'));
    expect(expandWip).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.doubleClick(row);
    fireEvent.click(detail.getByTestId('commit-detail-expand'));
    expect(expandWip).toHaveBeenCalledTimes(3);
    expect(expand).not.toHaveBeenCalled();
  });

  it('debounces successive selections, hides obsolete rows immediately and ignores late Diff and Blame', async () => {
    let resolveHead!: (bundle: DiffBundle) => void;
    const pendingHead = new Promise<DiffBundle>(resolve => { resolveHead = resolve; });
    let resolveBlame!: (blame: unknown) => void;
    const pendingBlame = new Promise(resolve => { resolveBlame = resolve; });
    const { view, detail, requests } = await renderGraphWithDetail({
      resolve: node => node === merge ? pendingHead : bundleFor(node),
      blame: async path => path === base.shortSha + '.ts' ? pendingBlame : loadedBlame(HISTORY),
    });
    await waitFor(() => expect(requests).toEqual([{ kind: 'commit', sha: HEAD }]));
    const select = (sha: string) => fireEvent.click(view.getByTestId('graph-row-' + sha));
    select(BASE);
    select('WIP');
    select(BASE);
    await detail.findByText('详情 Base');
    expect(requests).toEqual([{ kind: 'commit', sha: HEAD }, { kind: 'commit', sha: BASE }]);
    await act(async () => { resolveHead(bundleFor(merge)); });
    expect(detail.getByText('详情 Base')).toBeTruthy();
    expect(detail.queryByText('详情 Merge topic')).toBeNull();
    fireEvent.click(detail.getByTestId('commit-detail-file-0'));
    await view.findByTestId('blame-diff-renderer');
    select('WIP');
    expect(detail.queryByTestId('commit-detail-files')).toBeNull();
    expect(view.queryByTestId('blame-diff-renderer')).toBeNull();
    fireEvent.click(await detail.findByTestId('commit-detail-file-0'));
    const renderer = await view.findByTestId('blame-diff-renderer');
    await act(async () => { resolveBlame(loadedBlame(REMOTE)); });
    await waitFor(() => expect(renderer.querySelector('button[data-sha="' + HISTORY + '"]')).toBeTruthy());
    expect(renderer.querySelector('button[data-sha="' + REMOTE + '"]')).toBeNull();
    expect(detail.getByTestId('commit-detail-file-0').textContent).toContain('WIP.ts');
  });

  it('redacts raw errors and retries only the detail request', async () => {
    let fail = true;
    const { view, detail, requests } = await renderGraphWithDetail({ resolve: node => {
      if (fail) throw { code: 'GIT_ERROR', message: '失败 /private/secret.ts FR-007', stderr: 'private' };
      return bundleFor(node);
    } });
    const error = await detail.findByRole('alert');
    expect(error.textContent).toBe('Git 操作失败重试');
    expect(view.getByTestId('graph-row-' + HEAD).dataset.selected).toBe('true');
    fail = false;
    fireEvent.click(detail.getByTestId('commit-detail-retry'));
    await detail.findByText('详情 Merge topic');
    expect(detail.queryByRole('alert')).toBeNull();
    expect(requests).toEqual([{ kind: 'commit', sha: HEAD }, { kind: 'commit', sha: HEAD }]);
    expect(invokeSpy.mock.calls.filter(([cmd]) => cmd === 'get_commit_graph')).toHaveLength(1);
  });
});
