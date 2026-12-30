import { afterEach, beforeEach, expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import { StrictMode } from 'react';
import type { AppMenuAction, WorkspaceSnapshot, WorktreeSummary } from './types/ipc';
import { WA_DIFF_CREATE_ANNOTATION_EVENT } from './types/slots';

const win = typeof window === 'undefined' ? new Window({url: 'http://localhost/'}) : window;
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement',
  'HTMLTextAreaElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent',
  'KeyboardEvent', 'CustomEvent', 'InputEvent', 'customElements', 'localStorage'] as const) {
  if (!(name in globalThis)) Object.assign(globalThis, { [name]: win[name] });
}
Object.assign(globalThis, {
  window: win,
  requestAnimationFrame: win.requestAnimationFrame.bind(win),
  cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
});
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');
const { App } = await import('./App');
const { useRadarStore } = await import('./features/radar/radarStore');
const { useReviewStore } = await import('./features/review/reviewStore');
const { useDiffStore } = await import('./features/diff/diffStore');

const worktree: WorktreeSummary = {
  id: 'wt', path: '/tmp/sample', branch: 'main', repoName: 'sample', repoId: 'repo',
  repoCommonGitDir: '/tmp/sample/.git', name: 'main', isMain: true, detached: false,
  unborn: false, dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0, untrackedCount: 0,
  insertions: 0, deletions: 0, ahead: 1, behind: 0, openNoteCount: 0, outdatedNoteCount: 0,
  conflictState: {kind:'none', conflictedFiles:[], readyToComplete:false, canAbort:false},
  missingOnDisk: false, isLocalVolume: true, manualRefreshOnly: false, hasSubmodules: false,
  lastRefreshedAt: new Date().toISOString(),
};
const snapshot: WorkspaceSnapshot = {
  roots: [], scannedAt: worktree.lastRefreshedAt, repos: [{
    id:'repo', name:'sample', rootPath:worktree.path, commonGitDir:worktree.repoCommonGitDir,
    worktrees:[worktree], missingOnDisk:false,
  }],
};

const host = window as unknown as Record<string, unknown>;
const callbacks = new Map<number, (e: unknown) => void>();
const listeners = new Map<number, string>();
const calls: string[] = [];
let noteFilter: unknown;
let current: WorkspaceSnapshot;
let editable = false;
const bridge = {
  transformCallback(cb: (e: unknown) => void) {
    const id = callbacks.size + 1;
    callbacks.set(id, cb);
    return id;
  },
  async invoke(cmd: string, args: {event:string;handler:number}) {
    calls.push(cmd);
    switch (cmd) {
      case 'plugin:event|listen': listeners.set(args.handler, args.event); return args.handler;
      case 'refresh_workspace':
      case 'get_workspace_snapshot': return current;
      case 'get_commit_graph':
        return { nodes: [{ sha: 'WIP', shortSha: 'WIP', parents: [], isWip: true,
          refs: [], worktreeNames: [], subject: '未提交改动', authorName: '', authorEmail: '', timestamp: 0 }],
          hasMore: false, nextSkip: 1 };
      case 'open_inline_edit':
        return { worktreePath: worktree.path, filePath: 'file.ts', content: 'let x = 1;',
          contentSha256: 'sha', baseContent: 'let x = 0;', lineEnding: 'lf', hasStagedHunks: false };
      case 'get_worktree_diff':
        if (editable) return {
          scopeKey: 'uncommitted', totalFiles: 1, totalInsertions: 1, totalDeletions: 1, viewedCount: 0,
          files: [{ repoId: worktree.repoId, repoName: worktree.repoName,
            repoCommonGitDir: worktree.repoCommonGitDir, worktreePath: worktree.path, worktreeId: worktree.id,
            worktreeName: 'main', branchOrSha: 'main', path: 'file.ts', status: 'modified',
            kind: 'text', hunks: [], staged: false, unstaged: true, insertions: 1, deletions: 1,
            oldContent: 'let x = 0;', newContent: 'let x = 1;', lineCount: 1, byteSize: 10,
            diffSha256: 'sha', editable: true, viewedStatus: 'unviewed' }],
        };
        return {scopeKey:'uncommitted', files:[], totalFiles:0, viewedCount:0, totalInsertions:0, totalDeletions:0};
      case 'list_annotations': noteFilter = args; return [];
      case 'list_repo_files':
      case 'detect_external_editors': return [];
      default: return null;
    }
  },
};
function emit(event: string, payload: unknown) {
  act(() => {
    for (const [id, name] of listeners) {
      if (name === event) callbacks.get(id)?.({event, id, payload});
    }
  });
}
const menu = (action: AppMenuAction) => emit('app-menu-action', action);
const count = (command: string) => calls.filter(c => c === command).length;

beforeEach(() => {
  current = snapshot;
  editable = false;
  localStorage.clear();
  calls.length = 0;
  host.__TAURI_INTERNALS__ = bridge;
  host.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event: string, id: number) { listeners.delete(id); },
  };
  useRadarStore.getState().reset();
  useReviewStore.getState().reset();
  useDiffStore.getState().reset();
});
afterEach(async () => {
  cleanup();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  callbacks.clear();
  listeners.clear();
  delete host.__TAURI_INTERNALS__;
  delete host.__TAURI_EVENT_PLUGIN_INTERNALS__;
  window.history.replaceState(null, '', window.location.pathname || '/');
});

it('shows honest onboarding, previews a drop and routes a single native repo to its Worktree', async () => {
  current = {...snapshot, repos:[]};
  const view = render(<App />);
  await view.findByTestId('onboarding-empty-state');
  expect(view.queryByTestId('radar-sidebar')).toBeNull();
  expect(view.queryByTestId('inbox-topbar')).toBeNull();
  expect(view.container.textContent).not.toContain('干净');
  emit('workspace-drag-state', {active:true});
  expect(view.getByTestId('workspace-drop-overlay')).toBeTruthy();
  emit('workspace-drop-intake', {
    kind:'needs_confirmation', intakeToken:'ticket', skippedItems:[], autoCommittedRepoIds:[],
    parentCandidates:[{name:'sample',path:'/tmp',repos:['/tmp/sample'],worktreeCount:1,truncated:false}],
  });
  expect(view.queryByTestId('workspace-drop-overlay')).toBeNull();
  expect(view.getByTestId('intake-confirm-sheet')).toBeTruthy();
  fireEvent.click(view.getByTestId('intake-cancel'));
  expect(count('cancel_workspace_intake')).toBe(1);
  current = snapshot;
  emit('workspace-drop-intake', {
    kind:'committed', snapshot, addedRepoIds:['repo'], addedRootIds:[], focusWorktreeId:'wt', skippedItems:[],
  });
  await view.findByTestId('workbench-topbar');
  expect(view.getByTestId('commit-graph-view')).toBeTruthy();
  fireEvent.click(view.getByTestId('mode-tab-diff'));
  expect(await view.findByTestId('commit-clean-strip')).toBeTruthy();
  expect(view.queryByTestId('inbox-topbar')).toBeNull();
});

it('routes all native actions exactly once under StrictMode and respects editing focus', async () => {
  const view = render(<StrictMode><App /></StrictMode>);
  await view.findByTestId('workbench-topbar');
  expect(view.getByTestId('wa-diff-shell').getAttribute('data-mode')).toBe('graph');
  fireEvent.click(view.getByTestId('mode-tab-diff'));
  expect(view.getByTestId('wa-diff-shell').getAttribute('data-mode')).toBe('diff');
  expect(count('get_diff_file_blame')).toBe(0);
  expect([...listeners.values()].filter(v => v==='app-menu-action')).toHaveLength(1);
  expect(count('list_stashes')).toBe(0);
  expect(view.queryByTestId('bench-harness')).toBeNull();
  expect(view.container.querySelector('.app-bottom-dock, [data-testid="git-ops-toolbar"]')).toBeNull();
  expect(view.container.textContent).not.toMatch(/Bench|Diagnostics|scope: uncommitted|\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}/);
  fireEvent.keyDown(window, {key:'o', metaKey:true});
  expect(count('pick_folders_for_intake')).toBe(0);
  menu('open_intake');
  await waitFor(() => expect(count('pick_folders_for_intake')).toBe(1));
  menu('open_preferences');
  expect(view.getByTestId('preferences-tab-repos').getAttribute('aria-selected')).toBe('true');
  menu('open_diagnostics');
  expect(view.getByTestId('preferences-tab-diagnostics').getAttribute('aria-selected')).toBe('true');
  fireEvent.click(view.getByTestId('settings-close'));
  menu('refresh_workspace');
  await waitFor(() => expect(count('refresh_workspace')).toBe(1));
  fireEvent.click(view.getByTestId('radar-worktree-wt'));
  await view.findByTestId('workbench-topbar');
  expect(view.getByTestId('commit-graph-view')).toBeTruthy();
  fireEvent.click(view.getByTestId('mode-tab-diff'));
  expect(view.container.querySelectorAll('[data-anchor]')).toHaveLength(5);
  menu('browse_repo_files');
  expect(view.getByTestId('files-blame-slot-files_tab')).toBeTruthy();
  fireEvent.keyDown(window, {key:'Escape'});
  expect(view.getByTestId('diff-workbench')).toBeTruthy();
  menu('toggle_notes');
  expect(view.getByTestId('notes-drawer')).toBeTruthy();
  menu('toggle_notes');
  expect(view.queryByTestId('notes-drawer')).toBeNull();
  let received = 0;
  const receive = () => { received++; };
  window.addEventListener(WA_DIFF_CREATE_ANNOTATION_EVENT, receive);
  try {
    view.getByTestId('radar-search-input').focus();
    menu('create_annotation');
    expect(received).toBe(0);
    view.getByTestId('radar-search-input').blur();
    menu('create_annotation');
    fireEvent.keyDown(window, {key:'A', metaKey:true, shiftKey:true});
    expect(received).toBe(1);
  } finally {
    window.removeEventListener(WA_DIFF_CREATE_ANNOTATION_EVENT, receive);
  }
  await act(async () => { menu('toggle_dirty_filter'); });
  expect(view.getByTestId('radar-dirty-only-btn').getAttribute('aria-pressed')).toBe('true');
  expect(view.getByTestId('workbench-topbar')).toBeTruthy();
  expect(useRadarStore.getState().lastSelectedWorktreeId).toBe('wt');
});

it('keeps web shortcuts available without the menu bridge', () => {
  delete host.__TAURI_INTERNALS__;
  const view = render(<App />);
  fireEvent.keyDown(window, {key:'1', metaKey:true});
  expect(useRadarStore.getState().dirtyOnly).toBe(true);
  fireEvent.keyDown(window, {key:',', metaKey:true});
  expect(view.getByTestId('preferences-modal')).toBeTruthy();
  fireEvent.click(view.getByTestId('settings-close'));
  fireEvent.keyDown(window, {key:'o', metaKey:true});
  expect(view.container.textContent).toContain('请在 macOS 应用中选择文件夹');
});

it('isolates the prototype launch from the production store and watcher', async () => {
  window.history.replaceState(null, '', '?mode=prototype');
  const view = render(<App />);
  expect(view.getByTestId('bench-harness')).toBeTruthy();
  await waitFor(() => expect(count('run_bench_scan')).toBe(1));
  expect(count('get_workspace_snapshot')).toBe(0);
  expect(view.queryByTestId('radar-sidebar')).toBeNull();
});

const other = { ...worktree, id: 'linked', path: '/tmp/linked', name: 'linked', branch: 'other', isMain: false, dirtyFileCount: 1, unstagedCount: 1 };
const root = { id: 'root', path: '/tmp', label: '项目', addedAt: worktree.lastRefreshedAt };

it('restores a linked Worktree on launch and recovers to main when it disappears', async () => {
  current = { ...snapshot, repos: [{ ...snapshot.repos[0], worktrees: [worktree, other] }] };
  useRadarStore.getState().setLastSelectedWorktreeId(other.id);
  const view = render(<App />);
  await view.findByTestId('diff-workbench');
  expect(view.getByTestId('radar-worktree-linked').getAttribute('aria-current')).toBe('true');
  fireEvent.click(view.getByTestId('mode-tab-graph'));
  await view.findByTestId('graph-row-WIP');
  fireEvent.doubleClick(view.getByTestId('graph-row-WIP'));
  await view.findByTestId('diff-workbench');
  expect(view.getByTestId('scope-dropdown').textContent).toContain('未提交');
  current = snapshot;
  menu('refresh_workspace');
  await waitFor(() => expect(useRadarStore.getState().lastSelectedWorktreeId).toBe(worktree.id));
  expect(view.getByTestId('radar-worktree-wt').getAttribute('aria-current')).toBe('true');
});

for (const empty of [true, false]) {
  it('keeps all-repository notes reachable for ' + (empty ? 'empty monitored roots' : 'missing repositories'), async () => {
    current = { ...snapshot, roots: [root], repos: empty ? [] : [{ ...snapshot.repos[0], missingOnDisk: true }] };
    const view = render(<App />);
    const recovery = await view.findByTestId(empty ? 'empty-monitored-root' : 'missing-repos');
    expect(recovery.textContent).toContain(empty ? '监控目录中暂未发现 Git 仓库' : '所有已添加仓库当前均找不到');
    expect(count('get_worktree_diff')).toBe(0);
    noteFilter = undefined;
    useReviewStore.getState().setScopeFilter('current_worktree');
    fireEvent.click(view.getByText('批注 (⌘⇧N)'));
    expect(view.getByTestId('notes-drawer')).toBeTruthy();
    expect(useReviewStore.getState().scopeFilter).toBe('all');
    expect(noteFilter).toMatchObject({ worktreePath: null, scopeKey: null });
    menu('toggle_notes');
    expect(view.queryByTestId('notes-drawer')).toBeNull();
    if (empty) {
      fireEvent.click(view.getByText('管理监控目录 (⌘,)'));
      expect(view.getByTestId('preferences-modal')).toBeTruthy();
      fireEvent.click(view.getByTestId('settings-close'));
      current = snapshot;
      fireEvent.click(view.getByText('重新扫描'));
      await view.findByTestId('commit-graph-view');
      fireEvent.click(view.getByTestId('mode-tab-diff'));
      await view.findByTestId('diff-workbench');
    }
  });
}

for (const alternative of [true, false]) {
  it('guards an unavailable draft before ' + (alternative ? 'switching trees' : 'returning to onboarding'), async () => {
    editable = true;
    current = { ...snapshot, repos: [{ ...snapshot.repos[0], worktrees: [
      { ...worktree, dirtyFileCount: 1, unstagedCount: 1 },
    ] }] };
    const view = render(<App />);
    fireEvent.click(await view.findByTestId('file-edit-btn-file.ts'));
    const editor = await view.findByTestId('inline-editor-textarea') as HTMLTextAreaElement;
    fireEvent.focus(editor);
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.input(editor, { target: { value: 'unsaved' } });
    fireEvent.keyUp(editor, { key: 'd' });
    await view.findByTestId('inline-edit-dirty-badge');
    current = { ...snapshot, repos: alternative ? [{ ...snapshot.repos[0], worktrees: [other] }] : [] };
    editable = false;
    menu('refresh_workspace');
    await view.findByTestId('draft-worktree-missing');
    const action = view.getByText(alternative ? '切换到其他 Worktree' : '放弃草稿并返回引导态');
    fireEvent.click(action);
    fireEvent.click(view.getByTestId('unsaved-draft-keep'));
    expect(editor.value).toBe('unsaved');
    expect(view.getByTestId('inline-editor-textarea')).toBe(editor);
    fireEvent.click(action);
    fireEvent.click(view.getByTestId('unsaved-draft-discard'));
    await view.findByTestId(alternative ? 'workbench-topbar' : 'onboarding-empty-state');
    expect(useDiffStore.getState().draftOwner).toBeNull();
    expect(count('save_inline_edit')).toBe(0);
  });
}

it('leaves manual navigation alone when status updates, then recalculates on selection', async () => {
  const view = render(<App />);
  await view.findByTestId('commit-graph-view');
  const updated = { ...worktree, dirtyFileCount: 1, untrackedCount: 1 };
  act(() => useRadarStore.getState().applyWorktreeUpdate(updated));
  expect(view.getByTestId('commit-graph-view')).toBeTruthy();
  fireEvent.click(view.getByTestId('radar-worktree-wt'));
  await view.findByTestId('diff-workbench');
  act(() => useRadarStore.getState().applyWorktreeUpdate(worktree));
  expect(view.getByTestId('diff-workbench')).toBeTruthy();
  fireEvent.click(view.getByTestId('radar-worktree-wt'));
  expect(view.getByTestId('commit-graph-view')).toBeTruthy();
});
