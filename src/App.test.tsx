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
let current: WorkspaceSnapshot;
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
      case 'get_all_dirty_diff':
      case 'get_worktree_diff':
        return {scopeKey:'uncommitted', files:[], totalFiles:0, viewedCount:0, totalInsertions:0, totalDeletions:0};
      case 'list_annotations':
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
  expect(view.getByTestId('commit-clean-strip')).toBeTruthy();
  expect(view.queryByTestId('inbox-topbar')).toBeNull();
});

it('routes all native actions exactly once under StrictMode and respects editing focus', async () => {
  const view = render(<StrictMode><App /></StrictMode>);
  await view.findByTestId('inbox-topbar');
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
  await act(async () => { menu('focus_inbox'); });
  expect(view.getByTestId('inbox-topbar')).toBeTruthy();
});

it('keeps web shortcuts available without the menu bridge', () => {
  delete host.__TAURI_INTERNALS__;
  const view = render(<App />);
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
