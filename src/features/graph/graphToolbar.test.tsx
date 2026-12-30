import { afterEach, beforeEach, expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import type { CommitGraphFilter, WorktreeSummary } from '../../types/ipc';

const win = typeof window === 'undefined' ? new Window({ url: 'http://localhost/' }) : window;
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'Event', 'Node', 'Element', 'MouseEvent', 'KeyboardEvent', 'customElements', 'localStorage'] as const) {
  if (!(name in globalThis)) Object.assign(globalThis, { [name]: win[name] });
}
Object.assign(globalThis, { window: win });
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');
const { CommitGraphView } = await import('./CommitGraphView');

const path = '/work/linked-search';
const tree: WorktreeSummary = {
  id: 'wt', name: 'linked-search', path, repoName: 'core-ai', repoId: 'repo',
  repoCommonGitDir: '/work/core-ai/.git', branch: 'feature/search', isMain: false,
  headShortSha: 'abcdef0', ahead: 3, behind: 0, detached: false, unborn: false,
  conflictState: { kind: 'none', conflictedFiles: [], canAbort: false, readyToComplete: false },
  dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0, untrackedCount: 0, insertions: 0, deletions: 0,
  openNoteCount: 0, outdatedNoteCount: 0, missingOnDisk: false, isLocalVolume: true, manualRefreshOnly: false,
  hasSubmodules: false, lastRefreshedAt: '2026-12-30T12:00:00Z',
};
const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const filters = () => calls.filter(c => c.cmd === 'get_commit_graph').map(c => c.args.filter as CommitGraphFilter);
const sha = (i: number) => i.toString(16).padStart(40, '0');
const host = window as unknown as Record<string, unknown>;
let original: unknown;
let nextPage: () => Promise<void>;

beforeEach(() => {
  calls.length = 0;
  nextPage = async () => {};
  original = host.__TAURI_INTERNALS__;
  host.__TAURI_INTERNALS__ = {
    async invoke(cmd: string, args: Record<string, unknown>) {
      calls.push({ cmd, args });
      if (cmd === 'list_branches') return [
        { name: 'feature/search', isCurrent: true }, { name: 'main' }, { name: 'origin/main', isRemote: true },
      ];
      if (cmd === 'get_commit_graph') {
        const { skip, limit } = args.filter as CommitGraphFilter;
        if (skip) await nextPage();
        const nodes = Array.from({ length: Math.min(limit, 401 - skip) }, (_, i) => ({
          sha: sha(skip + i), shortSha: String(skip + i), parents: [sha(skip + i + 1)],
          subject: 'Change ' + (skip + i), authorName: 'Lin', timestamp: 1234567890,
          refs: [], worktreeNames: [], isHead: skip + i === 0, isWip: false,
        }));
        return { nodes, hasMore: skip < 400, nextSkip: skip + nodes.length };
      }
      if (cmd === 'get_worktree_diff') return { files: [], scopeKey: 'commit:' + sha(0) };
      return null;
    },
  };
});

afterEach(() => {
  cleanup();
  if (original === undefined) delete host.__TAURI_INTERNALS__;
  else host.__TAURI_INTERNALS__ = original;
});

async function graph() {
  const view = render(<CommitGraphView worktree={tree} onSelectCommit={() => {}} />);
  const viewport = await view.findByTestId('graph-scroll-viewport');
  Object.defineProperties(viewport, { clientHeight: { value: 600 }, scrollHeight: { value: 7600 } });
  return { ...view, viewport };
}

it('shows the linked worktree and current branch, and syncs that worktree without forcing', async () => {
  const view = await graph();
  const bar = view.getByTestId('graph-filter-bar');
  expect(bar.textContent).toContain(tree.name);
  expect(view.getByTestId('graph-scope-trigger').textContent).toBe(tree.branch!);
  expect(filters()).toEqual([{ skip: 0, limit: 200, worktreePath: path }]);
  expect(bar.textContent).not.toMatch(/条提交|再载入/);
  expect(view.queryByTestId('graph-load-more')).toBeNull();
  await act(async () => { fireEvent.click(view.getByTestId('graph-push')); });
  await act(async () => { fireEvent.click(view.getByTestId('graph-fetch')); });
  expect(calls.filter(c => c.cmd.startsWith('git_'))).toEqual([
    { cmd: 'git_push', args: { worktreePath: path, forceWithLease: false } },
    { cmd: 'git_fetch', args: { worktreePath: path } },
  ]);
  expect(filters()).toHaveLength(3);
  await act(async () => {
    view.rerender(<CommitGraphView worktree={{ ...tree, branch: undefined, detached: true }} onSelectCommit={() => {}} />);
  });
  expect(view.getByTestId('graph-scope-trigger').textContent).toContain('abcdef0');
  expect(view.getByTestId('graph-push').hasAttribute('disabled')).toBe(true);
  expect(view.getByTestId('graph-fetch').hasAttribute('disabled')).toBe(false);
});

it('separates history previews from an explicit local branch switch', async () => {
  const view = await graph();
  const open = () => fireEvent.click(view.getByTestId('graph-scope-trigger'));
  open();
  fireEvent.click(view.getByText('origin/main'));
  await waitFor(() => expect(filters().at(-1)?.branch).toBe('origin/main'));
  expect(calls.some(c => c.cmd === 'switch_branch')).toBe(false);
  expect(view.getByTestId('graph-push').hasAttribute('disabled')).toBe(true);
  open();
  expect(view.queryByLabelText('切换到 origin/main')).toBeNull();
  await act(async () => { fireEvent.click(view.getByLabelText('切换到 main')); });
  expect(calls.filter(c => c.cmd === 'switch_branch')).toEqual([
    { cmd: 'switch_branch', args: { worktreePath: path, name: 'main' } },
  ]);
  expect(filters().at(-1)).toEqual({ skip: 0, limit: 200, worktreePath: path });
});

it('loads one page per scroll boundary and retries a failed page without losing earlier rows', async () => {
  const { viewport, getByTestId, findByTestId } = await graph();
  const scroll = (top: number) => { viewport.scrollTop = top; fireEvent.scroll(viewport); };
  scroll(200);
  expect(filters()).toHaveLength(1);
  let release!: () => void;
  nextPage = () => new Promise<void>(resolve => { release = resolve; });
  act(() => { scroll(7000); scroll(7000); });
  expect(filters().map(f => f.skip)).toEqual([0, 200]);
  await act(async () => release());
  expect(viewport.scrollTop).toBe(7000);
  nextPage = async () => { throw new Error('读取失败'); };
  scroll(7000);
  await findByTestId('graph-error-banner');
  expect(getByTestId('graph-scroll-viewport')).toBe(viewport);
  nextPage = async () => {};
  fireEvent.click(getByTestId('graph-error-banner').querySelector('button')!);
  await findByTestId('graph-end-of-history');
  scroll(7000);
  expect(filters()).toEqual([0, 200, 400, 400].map(skip => ({ skip, limit: 200, worktreePath: path })));
});

it('ignores an old page when the user changes scope at the bottom', async () => {
  const { viewport, getByTestId, queryByTestId } = await graph();
  let release!: () => void;
  nextPage = () => new Promise<void>(resolve => { release = resolve; });
  viewport.scrollTop = 7000;
  fireEvent.scroll(viewport);
  expect(filters().at(-1)?.skip).toBe(200);
  fireEvent.click(getByTestId('graph-scope-trigger'));
  await act(async () => { fireEvent.click(getByTestId('graph-scope-all')); });
  expect(filters().at(-1)).toEqual({ skip: 0, limit: 200 });
  expect(getByTestId('graph-scroll-viewport').scrollTop).toBe(0);
  await act(async () => release());
  expect(queryByTestId('graph-end-of-history')).toBeNull();
  expect(filters().map(f => f.skip)).toEqual([0, 200, 0]);
});
