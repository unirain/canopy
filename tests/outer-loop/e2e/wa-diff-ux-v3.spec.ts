import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { DiffScope, DiffChangeStatus, WorktreeSummary } from '../../../src/types/ipc';

const screenshots = resolve(
  execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(),
  '../.codex/tickets/reviews/screenshots'
);
const sha = { merge: 'a'.repeat(40), first: 'b'.repeat(40), outside: 'c'.repeat(40), root: 'd'.repeat(40) };
const prefs = 'wa-diff:ui-prefs:v2';
type Args = Record<string, unknown>;
type Scenario = {
  start?: 'empty-root' | 'missing' | 'only' | 'clean' | 'intake';
  files?: string[];
  saved?: Args;
  hold?: 'diff' | 'blame';
  fail?: 'graph' | 'blame' | 'context';
};
type Bridge = {
  calls: { cmd: string; args: Args }[];
  emit: (event: string, payload: unknown) => number;
  intake: (clean: boolean) => void;
  lose: () => void;
  release: () => void;
  clipboard: string[];
  ranges: unknown[];
  inflight: number;
  max: number;
};
declare global {
  interface Window { ux3: Bridge }
}

// Only the native IPC and clipboard endpoints are provided by the fixture.
// No production component, navigation handler, renderer or store is imported.
async function launch(page: Page, options: Scenario = {}) {
  await page.addInitScript(({ opts, sha, prefs }) => {
    if (!localStorage.getItem(prefs) && opts.saved) localStorage.setItem(prefs, JSON.stringify(opts.saved));
    const now = '2026-12-29T01:00:00Z';
    const callbacks = new Map<number, (data: unknown) => void>();
    const listeners = new Map<number, string>();
    let index = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let failure = sessionStorage.getItem('failure-injected') ? undefined : opts.fail;
    let missing = true;
    let removed = false;
    let imported = false;
    let pristine = false;
    let unavailable = false;
    const tree = (repoId: string, id: string, changes: Partial<WorktreeSummary> = {}): WorktreeSummary => ({
      id, repoId, name: id, path: '/work/' + id, repoName: repoId,
      repoCommonGitDir: '/work/' + repoId + '/.git',
      isMain: id === repoId, branch: 'main', headShortSha: sha.merge.slice(0, 7), detached: false,
      unborn: false, dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0, untrackedCount: 0,
      insertions: 0, deletions: 0, ahead: 0, behind: 0, openNoteCount: 0, outdatedNoteCount: 0,
      conflictState: { kind: 'none', conflictedFiles: [], canAbort: false, readyToComplete: false },
      isLocalVolume: true, manualRefreshOnly: false, hasSubmodules: false, missingOnDisk: false,
      lastRefreshedAt: now, ...changes,
    });
    const repo = (id: string, worktrees: WorktreeSummary[], missingOnDisk = false) => ({
      id, name: id, commonGitDir: '/work/' + id + '/.git', rootPath: '/work/' + id, worktrees, missingOnDisk,
    });
    const snapshot = () => {
      const primary = tree('alpha', 'alpha', { dirtyFileCount: opts.files?.length ?? 2,
        openNoteCount: 1, insertions: 12, deletions: 7, unstagedCount: 2, missingOnDisk: unavailable });
      const mixed = repo('alpha', [tree('alpha', 'review', { branch: 'feature/audit' }), primary]);
      const offline = repo('offline', missing ? [] : [tree('offline', 'offline')], missing);
      const general = [
        repo('push', [tree('push', 'push', { ahead: 4 })]),
        repo('sync', [tree('sync', 'sync', { manualRefreshOnly: true, isLocalVolume: false,
          conflictState: { kind: 'merge', conflictedFiles: ['index.ts'], readyToComplete: false, canAbort: true } })]),
        mixed, repo('notes', [tree('notes', 'notes', { outdatedNoteCount: 1 })]),
        ...(removed ? [] : [offline]),
      ];
      const repos = opts.start === 'empty-root' ? [] : opts.start === 'missing' ? (removed ? [] : [offline])
        : opts.start === 'only' ? [repo('alpha', [primary], unavailable)]
        : opts.start === 'clean' ? [repo('clean', [tree('clean', 'clean')])]
        : opts.start === 'intake' ? [mixed, ...(imported ? [
          repo('zulu', [tree('zulu', 'zulu', { dirtyFileCount: pristine ? 0 : 1 })]),
          repo('beta', [tree('beta', 'beta')]),
        ] : [])] : general;
      return { repos, roots: [{ id: 'root', path: '/work', label: '开发', addedAt: now }], scannedAt: now };
    };
    const completed = () => ({ kind: 'committed', addedRootIds: [], addedRepoIds: ['zulu', 'beta'],
      snapshot: snapshot(), skippedItems: [] });
    const bridge: Bridge = {
      calls: [], clipboard: [], ranges: [], inflight: 0, max: 0, release,
      emit(event, payload) {
        const ids = [...listeners].filter(([, name]) => name === event);
        for (const [id] of ids) callbacks.get(id)?.({ event, id, payload });
        return ids.length;
      },
      intake(clean) {
        pristine = clean;
        imported = true;
        bridge.emit('workspace-drop-intake', completed());
      },
      lose() {
        unavailable = true;
        bridge.emit('worktree-changed', { isOverflowRescan: true });
      },
    };
    window.ux3 = bridge;
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { async writeText(value: string) { bridge.clipboard.push(value); } } });
    window.addEventListener('wa-diff:select-line-range', e => bridge.ranges.push((e as CustomEvent).detail));
    const node = (key: string, subject: string, parents: string[]) => ({
      sha: key, shortSha: key.slice(0, 7), subject, parents,
      authorName: 'Lin Q.', authorEmail: 'lin@example.test', timestamp: 1798275000,
      isWip: key === 'wip', isHead: key === sha.merge, refs: key === sha.merge ? ['HEAD', 'main'] : [],
      worktreeNames: [],
    });
    const nodes = [
      node('wip', '待提交', [sha.merge]),
      node(sha.merge, '合并缓存优化', [sha.first, sha.outside]),
      node(sha.first, '修正缓存更新', [sha.root]),
      node(sha.root, '初始化项目', []),
    ];
    const detached = node(sha.outside, '另一个分支的提交', [sha.root]);
    const files = opts.files ?? ['cache.ts', 'clock.ts'];
    const context = 'const active = true;';
    const before = 'export const limit = 10;';
    const after = 'export const limit = 20; // ' + '换行验证'.repeat(6);
    const entry = (path: string, rev?: string) => {
      const mixed = !rev && ['mixed.ts', 'reverted.ts'].includes(path);
      const status: DiffChangeStatus = path === 'untracked.ts' ? 'untracked' : path === 'conflict.ts' ? 'conflicted'
        : path === 'deleted.ts' ? 'deleted' : path === 'renamed.ts' ? 'renamed'
        : path === 'added.ts' || rev === sha.root ? 'added' : 'modified';
      const kind = path.endsWith('.bin') ? 'binary' : path === 'asset.lfs' ? 'lfs'
        : path === 'link' ? 'symlink' : path === 'module' ? 'submodule' : 'text';
      const added = status === 'untracked' || status === 'added';
      const deleted = status === 'deleted';
      const header = added ? '@@ -0,0 +1,1 @@' : deleted ? '@@ -1,1 +0,0 @@' : '@@ -2,2 +2,2 @@';
      const content = path === 'reverted.ts' ? 'const staged = true;' : after;
      const lines = [
        ...(!added && !deleted ? [{ kind: 'context', oldLine: 2, newLine: 2, content: context }] : []),
        ...(!added ? [{ kind: 'del', oldLine: deleted ? 1 : 3, content: before }] : []),
        ...(!deleted ? [{ kind: 'add', newLine: added ? 1 : 3, content }] : []),
      ];
      const base = { index: 0, staged: status === 'added' && !rev, header, lines,
        oldStart: added ? 0 : deleted ? 1 : 2, oldLines: added ? 0 : deleted ? 1 : 2,
        newStart: deleted ? 0 : added ? 1 : 2, newLines: deleted ? 0 : added ? 1 : 2 };
      const hunks = mixed ? [
        { ...base, staged: true, lines: lines.map(line => line.kind === 'add' ? { ...line, content: 'indexVersion' } : line) },
        { ...base, index: 1, lines: lines.map(line => line.kind === 'del' ? { ...line, content: 'indexVersion' } : line) },
      ] : [base];
      return {
        path, oldPath: status === 'renamed' ? 'previous.ts' : undefined, status, kind,
        repoId: 'alpha', repoName: 'alpha', repoCommonGitDir: '/work/alpha/.git', worktreeId: 'alpha',
        worktreePath: '/work/alpha', worktreeName: 'alpha', branchOrSha: 'main',
        staged: mixed || base.staged, unstaged: !rev && !base.staged, insertions: +!deleted, deletions: +!added,
        byteSize: 154, lineCount: 4, diffSha256: (rev ?? 'wt') + path,
        editable: !rev && kind === 'text', viewedStatus: 'unviewed', hunks: kind === 'text' ? hunks : [],
        patchText: kind !== 'text' ? undefined : ['diff --git a/' + path + ' b/' + path,
          added ? '--- /dev/null' : '--- a/' + path, deleted ? '+++ /dev/null' : '+++ b/' + path, header,
          ...lines.map(line => (line.kind === 'context' ? ' ' : line.kind === 'add' ? '+' : '-') + line.content),
          ''].join('\n'),
      };
    };
    const blameLines = (file: string, rev: unknown) => Array.from({ length: 4 }, (_, i) => {
      const owner = file === 'clock.ts' ? 'Clock Author' : rev === sha.merge ? 'Lin Q.' : 'Chen';
      const source = rev === sha.merge ? sha.merge : sha.outside;
      return { lineNumber: i + 1, sha: source, shortSha: (source === sha.outside ? '^' : '') + source.slice(0, 7),
        author: owner, timestamp: 1798275000, summary: '缓存上限 <em>原文</em>',
        content: [file, context, rev === sha.merge ? after : before, '// end'][i], isUncommitted: false };
    });
    const invoke = async (cmd: string, args: Args = {}) => {
      if (cmd === 'plugin:event|listen') { listeners.set(Number(args.handler), String(args.event)); return args.handler; }
      if (cmd === 'plugin:event|unlisten') return listeners.delete(Number(args.eventId));
      bridge.calls.push({ cmd, args });
      const file = String(args.filePath);
      switch (cmd) {
        case 'get_workspace_snapshot':
        case 'refresh_workspace': return snapshot();
        case 'pick_folder_for_relocate': missing = false; return snapshot();
        case 'remove_repo': removed = true; return snapshot();
        case 'confirm_workspace_intake': imported = true; return completed();
        case 'get_worktree_diff': {
          const scope = args.scope as DiffScope;
          const commit = scope.kind === 'commit'
            ? Object.values(sha).find(full => full.startsWith(scope.sha)) ?? scope.sha : undefined;
          if (commit === sha.merge && opts.hold === 'diff') await gate;
          if (commit === sha.merge && failure === 'graph') {
            sessionStorage.setItem('failure-injected', '1'); failure = undefined;
            throw { code: 'GIT_ERROR', message: 'SEC-001 /private/secret' };
          }
          const meta = commit ? [...nodes, detached].find(n => n.sha === commit) : undefined;
          const scopeKey = scope.kind === 'commit' ? 'commit:' + commit :
            scope.kind === 'branch_base' ? 'branch_base:' + scope.baseRef :
              scope.kind === 'range' ? 'range:' + scope.fromSha + '..' + scope.toSha :
                scope.kind === 'refs' ? 'refs:' + scope.refA + '..' + scope.refB : 'uncommitted';
          const paths = commit === sha.first ? ['first.ts'] : commit === sha.outside ? ['branch.ts'] : files;
          return { scopeKey, oldRef: meta ? meta.parents[0] : scope.kind === 'uncommitted' ? sha.merge : sha.first,
            newRef: scope.kind === 'uncommitted' ? undefined : commit ?? sha.merge,
            commitMeta: meta && { ...meta, body: '逐行核对\n第二行 <b>原文</b>' },
            files: paths.map(path => entry(path, commit)), totalFiles: paths.length, viewedCount: 0,
            totalInsertions: 2, totalDeletions: 2 };
        }
        case 'get_diff_file_blame': {
          ++bridge.inflight;
          bridge.max = Math.max(bridge.max, bridge.inflight);
          try {
            if (opts.hold === 'blame' && file === files[0]) await gate;
            if (args.rev === null) {
              if (failure === 'blame') {
                failure = undefined;
                throw { code: 'GIT_ERROR', message: 'FR-009 /private/secret', stderr: 'SEC-001' };
              }
              if (file === 'manual.ts' && !args.allowLarge) return { kind: 'needs_manual_load', lineCount: 5001, byteSize: 31000 };
              if (file === 'bytes.ts') return { kind: 'blocked_too_large', lineCount: null, byteSize: 2097153 };
              if (file === 'lines.ts') return { kind: 'blocked_too_large', lineCount: 20001, byteSize: 60003 };
            }
            return { kind: 'loaded', lines: blameLines(file, args.rev), isShallow: true, hasShallowBoundary: true };
          } finally { --bridge.inflight; }
        }
        case 'load_oversized_file_diff':
          if (failure === 'context') throw { code: 'GIT_ERROR' };
          return { ...entry(file), oldContent: ['// start', context, before, '// end', ''].join('\n'),
            newContent: ['// start', context, after, '// end', ''].join('\n') };
        case 'get_commit_graph': return { nodes, nextSkip: nodes.length, hasMore: false };
        case 'open_inline_edit': return { worktreePath: '/work/alpha', filePath: file, content: after + '\n',
          lineEnding: 'lf', dev: 1, ino: 42, mtimeNs: 1798276000000000, baseContent: before + '\n',
          byteSize: 96, contentSha256: 'f'.repeat(64), hasStagedHunks: false };
        case 'list_annotations': return ['alpha', 'sync'].filter(name =>
          !args.worktreePath || args.worktreePath === '/work/' + name).map(name => ({
          id: name, repoName: name, repoCommonGitDir: '/work/' + name + '/.git', worktreeName: name,
          worktreePath: '/work/' + name, branchOrSha: 'main', scopeKey: 'uncommitted', filePath: 'note.ts',
          side: 'new', startLine: 1, endLine: 1, snippetText: context, snippetHash: 'h',
          bodyMarkdown: '来自 ' + name + ' 的批注', status: 'open', createdAt: now, updatedAt: now,
        }));
        case 'export_annotations_markdown': return { markdown: '## alpha\n## sync', repoCount: 2,
          fileCount: 2, noteCount: 2, copiedToClipboard: true };
        case 'list_repo_files': return ['cache.ts'];
        case 'read_repo_file': return [file, context, after, '// end'].join('\n');
        case 'get_file_blame': return blameLines(file, sha.merge);
        case 'get_file_history':
        case 'get_line_history': return [{ sha: sha.merge, shortSha: 'aaaaaaa', author: 'Lin Q.',
          timestamp: 1798275000, subject: '合并缓存优化' }];
        case 'copy_to_clipboard': bridge.clipboard.push(String(args.text)); return null;
        case 'stage_hunk': return null;
        case 'list_branches':
        case 'list_stashes':
        case 'detect_external_editors': return [];
        case 'run_review_housekeeping': return 0;
        default: throw new Error('Unexpected IPC ' + cmd);
      }
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: { invoke, transformCallback(fn: (payload: unknown) => void) {
        callbacks.set(++index, fn); return index;
      }, unregisterCallback(id: number) { callbacks.delete(id); } },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(_: string, id: number) { listeners.delete(id); } },
    });
  }, { opts: options, sha, prefs });
  await page.goto('/');
  await expect(page.getByTestId('radar-sidebar')).toBeVisible();
  return (id: string) => page.getByTestId(id);
}

const calls = (page: Page, command = 'get_diff_file_blame') => page.evaluate(cmd =>
  window.ux3.calls.filter(c => c.cmd === cmd).map(c => c.args), command);
const menu = async (page: Page, action: string) => expect(await page.evaluate(value =>
  window.ux3.emit('app-menu-action', value), action)).toBe(1);
async function option(page: Page, key = 'toggle-diff-blame') {
  await page.getByTestId('view-options-btn').click();
  await page.getByTestId(key).click();
  await page.keyboard.press('Escape');
}
async function audit(page: Page) {
  const labels = await page.evaluate(() => [document.body.innerText, ...Array.from(
    document.querySelectorAll('[title],[aria-label],[placeholder],[alt],[aria-description]'), element =>
      ['title','aria-label','placeholder','alt','aria-description'].map(key => element.getAttribute(key)).join('\n')
  )].join('\n'));
  expect(labels).not.toMatch(/\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b|scope:\s*uncommitted|\/private\/secret/);
  await expect(page.locator('[data-testid="error-boundary-fallback"],[data-testid="inbox-topbar"],' +
    '[data-testid="radar-all-dirty-btn"],[data-testid="radar-sidebar"] .radar-segment,[data-testid^="file-blame-btn-"]')).toHaveCount(0);
}
async function capture(page: Page, name: string) {
  await audit(page);
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: resolve(screenshots, 'wa-diff-ux-v3-stage1-' + name + '.png') });
}
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const failures: string[] = [];
  errors.set(page, failures);
  page.on('console', msg => { if (msg.type() === 'error') failures.push(msg.text()); });
  page.on('pageerror', err => failures.push(err.message));
  page.on('response', r => { if (r.status() >= 400) failures.push(r.status() + ' ' + r.url()); });
  page.on('request', r => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') failures.push(r.url());
  });
});
test.afterEach(async ({ page }, info) => {
  if (info.status !== 'passed') {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: resolve(screenshots, 'wa-diff-ux-v3-stage1-failure-' + info.testId + '.png') });
  }
  await audit(page);
  expect(await calls(page, 'get_all_dirty_diff')).toEqual([]);
  expect(await page.evaluate(() => window.ux3.max)).toBeLessThanOrEqual(2);
  expect(errors.get(page)).toEqual([]);
});

test('UX v3 AC-001/007 tree hierarchy, transient search, restoration and both Cmd+1 paths', async ({ page }) => {
  const id = await launch(page, { saved: { lastSelectedWorktreeId: 'removed', sidebarFilter: 'pending' } });
  const filter = id('radar-dirty-only-btn');
  const rows = page.locator('[data-testid^="radar-project-"],[data-testid^="radar-repo-missing-"],[data-testid^="radar-worktree-"]');
  const order = () => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')!.replace(/^radar-/, '')));
  await expect(id('radar-worktree-alpha')).toHaveAttribute('aria-current', 'true');
  await expect(id('radar-worktree-alpha')).not.toContainText('alpha');
  await expect(filter).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(order).toEqual(['project-alpha', 'worktree-alpha', 'worktree-review', 'project-notes', 'worktree-notes',
    'repo-missing-offline', 'project-push', 'worktree-push', 'project-sync', 'worktree-sync']);
  await id('radar-worktree-review').click();
  await id('radar-project-alpha').click();
  await expect(id('radar-project-alpha')).toHaveAttribute('aria-expanded', 'false');
  await expect(id('radar-project-alpha')).toContainText('2');
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(id('radar-project-alpha')).toHaveAttribute('aria-expanded', 'false');
  await id('radar-search-input').fill('AUDIT');
  await expect.poll(order).toEqual(['project-alpha', 'worktree-review']);
  await expect(id('radar-worktree-review')).toHaveAttribute('aria-current', 'true');
  await id('radar-search-clear').click();
  await expect(id('radar-worktree-review')).toHaveCount(0);
  await id('radar-project-alpha').click();
  await menu(page, 'toggle_dirty_filter');
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(order).toEqual(['project-sync', 'worktree-sync', 'repo-missing-offline', 'project-alpha',
    'worktree-alpha', 'project-notes', 'worktree-notes', 'project-push', 'worktree-push']);
  await id('radar-manual-refresh-sync').click();
  await expect.poll(() => calls(page, 'refresh_workspace')).toHaveLength(1);
  // The browser fallback is intentionally disabled while Tauri is present.
  // Detach the bridge only during the actual keyboard event.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const native = w.__TAURI_INTERNALS__;
    window.addEventListener('keydown', e => {
      if (e.key !== '1') return;
      delete w.__TAURI_INTERNALS__;
      window.addEventListener('keydown', () => { w.__TAURI_INTERNALS__ = native; }, { once: true });
    }, true);
  });
  await page.keyboard.press('Meta+1');
  await expect(filter).toHaveAttribute('aria-pressed', 'false');
  await expect(id('radar-worktree-review')).toBeVisible();
  await id('radar-relocate-open-offline').click();
  await id('radar-remove-missing-offline').click();
  await expect.poll(() => calls(page, 'remove_repo')).toEqual([{ repoId: 'offline' }]);
  await expect(id('radar-repo-missing-offline')).toHaveCount(0);
});

test('UX v3 AC-001 clean filter leaves the selected workbench usable', async ({ page }) => {
  const id = await launch(page, { start: 'clean' });
  await id('radar-dirty-only-btn').click();
  await expect(id('radar-empty-filter')).toContainText('暂无有改动的仓库');
  await expect(id('mode-tab-graph')).toBeEnabled();
});

for (const clean of [true, false]) {
  test('UX v3 AC-002 standalone intake prefers ' + (clean ? 'first new project' : 'new dirty project'), async ({ page }) => {
    const id = await launch(page, { start: 'intake' });
    await expect(id('radar-worktree-alpha')).toHaveAttribute('aria-current', 'true');
    await page.evaluate(value => window.ux3.intake(value), clean);
    await expect(id('radar-worktree-' + (clean ? 'beta' : 'zulu'))).toHaveAttribute('aria-current', 'true');
    if (clean) {
      await expect(id('commit-graph-view')).toBeVisible();
      await id('mode-tab-diff').click();
    }
    await expect(id('diff-workbench')).toHaveAttribute('data-scope-key', 'uncommitted');
  });
}

test('UX v3 AC-002 parent-folder confirmation targets newly dirty Worktree', async ({ page }) => {
  const id = await launch(page, { start: 'intake' });
  await page.evaluate(() => window.ux3.emit('workspace-drop-intake', {
    kind: 'needs_confirmation', intakeToken: 'drop', autoCommittedRepoIds: [], skippedItems: [],
    expiresAt: '2027-12-29T01:00:00Z', parentCandidates: [
      { path: '/work', name: 'work', repos: ['/work/beta', '/work/zulu'], worktreeCount: 2, truncated: false },
    ],
  }));
  await id('intake-confirm').click();
  await expect(id('radar-worktree-zulu')).toHaveAttribute('aria-current', 'true');
  expect(await calls(page, 'confirm_workspace_intake')).toEqual([{ intakeToken: 'drop', choices: [{ parentIndex: 0, addAsRoot: true }] }]);
});

for (const start of ['empty-root', 'missing'] as const) {
  test('UX v3 AC-002/007 recovery, global notes and export ' + start, async ({ page }) => {
    const id = await launch(page, { start });
    const guide = id(start === 'empty-root' ? 'empty-monitored-root' : 'missing-repos');
    await expect(guide).toContainText(start === 'empty-root' ? '暂未发现 Git 仓库' : '所有已添加仓库当前均找不到');
    await expect(guide.getByRole('button', { name: /选择文件夹或仓库/ })).toBeVisible();
    await capture(page, start);
    await guide.getByRole('button', { name: /批注.*⌘⇧N/ }).click();
    await expect(id('notes-drawer')).toBeVisible();
    for (const repo of ['alpha', 'sync']) await expect(id('drawer-note-' + repo)).toContainText('来自 ' + repo);
    await id('export-notes-btn').click();
    await expect.poll(() => calls(page, 'export_annotations_markdown')).toEqual([
      { worktreePath: null, annotationIds: null, markResolved: false },
    ]);
    await expect(id('notes-drawer-toast')).toContainText('2 个仓库');
    await id('notes-drawer-close').click();
    if (start === 'missing') {
      await id('radar-relocate-open-offline').click();
      await id('radar-relocate-submit-offline').click();
      await expect(id('radar-worktree-offline')).toHaveAttribute('aria-current', 'true');
      expect(await calls(page, 'pick_folder_for_relocate')).toEqual([{ repoId: 'offline' }]);
    } else {
      await guide.getByRole('button', { name: '重新扫描' }).click();
      await expect.poll(() => calls(page, 'refresh_workspace')).toHaveLength(1);
      await guide.getByRole('button', { name: /管理监控目录/ }).click();
      await expect(id('preferences-modal')).toBeVisible();
    }
  });
}

test('UX v3 AC-002 last draft remains editable until explicit abandonment', async ({ page }) => {
  const id = await launch(page, { start: 'only', saved: { diffBlameEnabled: true } });
  await expect(id('blame-diff-renderer')).toBeVisible();
  await id('file-edit-btn-cache.ts').click();
  const editor = id('inline-codemirror-host').locator('.cm-content');
  await editor.click();
  await page.keyboard.insertText('保留草稿');
  await expect(id('inline-edit-dirty-badge')).toBeVisible();
  await expect(id('blame-diff-renderer')).toHaveCount(0);
  const original = await editor.innerText();
  expect(original).toContain('保留草稿');
  await page.evaluate(() => window.ux3.lose());
  const leave = id('draft-worktree-missing').getByRole('button', { name: '放弃草稿并返回引导态' });
  await expect(id('inline-edit-save-btn')).toBeDisabled();
  await leave.click();
  await id('unsaved-draft-keep').click();
  expect(await editor.innerText()).toBe(original);
  await leave.click();
  await id('unsaved-draft-discard').click();
  await expect(id('missing-repos')).toBeVisible();
  expect(await calls(page, 'save_inline_edit')).toEqual([]);
});

const writeControls = [
  '[data-testid^="stage-"]', '[data-testid^="unstage-"]', '[data-testid^="discard-"]', '.cm-editor',
  '[data-testid="embedded-commit-box"]', '[data-testid^="file-edit-"]', '[data-testid^="annotate-"]',
  '[data-testid^="review-overlay-"]', '[data-testid^="annotation-"]',
].join(',');

test('UX v3 AC-003/004/005 graph merge, keyboard, detached parent and Blame navigation', async ({ page }) => {
  const id = await launch(page);
  await id('mode-tab-graph').click();
  await id('graph-row-' + sha.merge).click();
  const detail = id('commit-detail-pane');
  await expect(id('commit-detail-file-0')).toHaveAttribute('aria-pressed', 'true');
  await expect(id('commit-detail-file-0')).toContainText('cache.ts');
  await expect(detail.locator(writeControls)).toHaveCount(0);
  await expect(id('commit-detail-blame-toggle')).toHaveCount(0);
  await expect(id('graph-revert-commit')).toBeEnabled();
  await id('graph-copy-sha').click();
  await expect.poll(() => page.evaluate(() => window.ux3.clipboard)).toEqual([sha.merge]);
  await detail.locator('summary').click();
  await expect(detail).toContainText('第二行 <b>原文</b>');
  await expect(detail.locator('.graph-description b')).toHaveCount(0);
  await expect(detail).toContainText('lin@example.test');
  await detail.locator('summary').click();
  await id('commit-detail-file-0').click();
  await expect(id('commit-detail-blame-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await calls(page)).map(c => c.rev).sort()).toEqual([sha.merge, sha.first]);
  expect((await calls(page)).map(c => c.filePath)).toEqual(['cache.ts', 'cache.ts']);
  await id('commit-diff-next').click();
  await expect(id('commit-diff-dialog').locator('button.blame-cell').first()).toContainText('Clock Author');
  await id('commit-diff-close').click();
  await id('graph-advanced-search').click();
  await id('graph-filter-author').fill('Lin');
  await id('graph-filter-apply').click();
  await expect.poll(async () => (await calls(page, 'get_commit_graph')).filter(c =>
    (c.filter as { author?: string }).author === 'Lin')).toEqual([{
      filter: { author: 'Lin', limit: 200, skip: 0, worktreePath: '/work/alpha' }, worktreePath: '/work/alpha',
    }]);
  const scroll = await id('graph-scroll-viewport').evaluate(el => el.scrollTop);
  await id('commit-detail-parent-' + sha.first).click();
  await expect(id('commit-detail-file-0')).toContainText('first.ts');
  await expect(id('graph-row-' + sha.first)).toHaveAttribute('data-selected', 'true');
  await id('graph-row-' + sha.merge).click();
  await id('commit-detail-parent-' + sha.outside).click();
  await expect(id('commit-detail-detached')).toContainText('此提交不在当前提交图视图中');
  await expect(detail).toContainText('另一个分支的提交');
  await expect(id('commit-detail-file-0')).toContainText('branch.ts');
  await id('commit-detail-return').click();
  await expect(id('commit-detail-file-0')).toContainText('cache.ts');
  await id('commit-detail-file-0').click();
  const old = id('commit-diff-dialog').locator('[data-side="old"] button.blame-cell').first();
  await expect(old).toHaveAttribute('title', /缓存上限 .*Chen.*\^ccccccc.*浅克隆边界/);
  await old.click();
  const pop = id('commit-blame-popover');
  await expect(pop).toContainText(sha.outside);
  await expect(pop).toContainText('<em>原文</em>');
  await expect(pop.locator('em')).toHaveCount(0);
  await pop.getByText('复制 SHA').click();
  await expect.poll(() => page.evaluate(() => window.ux3.clipboard)).toEqual([sha.merge, sha.outside]);
  await pop.getByText('查看此提交').click();
  await expect(id('commit-detail-detached')).toBeVisible();
  await expect(id('commit-detail-file-0')).toContainText('branch.ts');
  await expect(id('graph-filter-author')).toHaveValue('Lin');
  expect(await id('graph-scroll-viewport').evaluate(el => el.scrollTop)).toBe(scroll);
  await id('commit-detail-return').click();
  await id('commit-graph-view').focus();
  for (const [key, target] of [['j', sha.first], ['ArrowDown', sha.root], ['k', sha.first], ['ArrowUp', sha.merge]]) {
    await page.keyboard.press(key);
    await expect(id('graph-row-' + target)).toHaveAttribute('data-selected', 'true');
  }
  await page.keyboard.press('Enter');
  await expect(id('diff-workbench')).toHaveAttribute('data-scope-key', 'commit:' + sha.merge);
  await expect(id('diff-renderer-pierre').first()).toBeVisible();
});

test('UX v3 AC-003/004 WIP and historical expansion keep the graph strictly read only', async ({ page }) => {
  const id = await launch(page, { files: ['mixed.ts'] });
  for (const target of ['wip', sha.first]) {
    for (const method of ['button', 'double', 'keyboard']) {
      await id('mode-tab-graph').click();
      const row = id('graph-row-' + target);
      await row.click();
      await expect(id('commit-detail-pane').locator(writeControls)).toHaveCount(0);
      await expect(id('commit-detail-file-0')).toContainText(target === 'wip' ? 'mixed.ts' : 'first.ts');
      if (target === 'wip') {
        await expect(id('graph-revert-commit')).toHaveCount(0);
        await expect(id('graph-copy-sha')).toHaveCount(0);
        await id('commit-detail-file-0').click();
        await expect(id('commit-diff-dialog').locator(writeControls)).toHaveCount(0);
        await expect(id('commit-detail-preview')).toContainText('export const limit = 20;');
        await expect(id('commit-detail-preview')).not.toContainText('indexVersion');
        await id('commit-diff-close').click();
      }
      if (method === 'button') await id('commit-detail-expand').click();
      else if (method === 'double') await row.dblclick();
      else await row.press('Enter');
      await expect(id('diff-workbench')).toHaveAttribute('data-scope-key', target === 'wip' ? 'uncommitted' : 'commit:' + target);
    }
  }
  expect(await page.evaluate(() => window.ux3.calls.filter(c => /^(stage|discard|commit|revert|save|create)_/.test(c.cmd)))).toEqual([]);
});

test('UX v3 AC-003 stale graph requests never replace a more recent selection', async ({ page }) => {
  const id = await launch(page, { hold: 'diff' });
  await id('mode-tab-graph').click();
  await id('graph-row-' + sha.merge).click();
  await expect.poll(async () => (await calls(page, 'get_worktree_diff')).some(c =>
    (c.scope as { sha?: string }).sha === sha.merge)).toBe(true);
  await id('graph-row-' + sha.first).click();
  await expect(id('commit-detail-file-0')).toContainText('first.ts');
  await page.evaluate(async () => {
    window.ux3.release();
    await new Promise<void>(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  });
  await expect(id('commit-detail-file-0')).toContainText('first.ts');
  await expect(id('commit-detail-pane')).not.toContainText('合并缓存优化');
});

test('UX v3 AC-003 retry graph errors and persist the two independent Blame switches', async ({ page }) => {
  const id = await launch(page, { fail: 'graph' });
  await id('mode-tab-graph').click();
  await id('graph-row-' + sha.merge).click();
  await expect(id('commit-detail-retry')).toBeVisible();
  await capture(page, 'graph-error');
  await id('commit-detail-retry').click();
  await id('commit-detail-file-0').click();
  await expect(id('blame-diff-renderer')).toBeVisible();
  await id('commit-detail-blame-toggle').click();
  await expect(id('diff-renderer-pierre')).toBeVisible();
  await id('commit-diff-close').click();
  await id('commit-detail-expand').click();
  await option(page);
  await expect(id('blame-diff-renderer')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(id('blame-diff-renderer')).toBeVisible();
  await id('mode-tab-graph').click();
  await id('graph-row-' + sha.merge).click();
  await id('commit-detail-file-0').click();
  await expect(id('commit-detail-blame-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(id('diff-renderer-pierre')).toBeVisible();
});

test('UX v3 AC-005 default OFF, continuous focus, cache and commit jump', async ({ page }) => {
  const id = await launch(page);
  await expect(id('diff-renderer-pierre')).toHaveCount(2);
  expect(await calls(page)).toEqual([]);
  await option(page);
  const renderer = id('blame-diff-renderer');
  await expect(renderer).toHaveAttribute('data-scroll', 'flow');
  await expect(id('diff-file-card-clock.ts').getByTestId('diff-renderer-pierre')).toBeVisible();
  await expect.poll(() => calls(page)).toHaveLength(2);
  const expected = (filePath: string) => [sha.merge, null].map(rev => ({
    filePath, worktreePath: '/work/alpha', rev, allowLarge: false,
  }));
  expect(await calls(page)).toEqual(expected('cache.ts'));
  await expect(id('focus-blame-clock.ts')).toContainText('聚焦并加载 Blame');
  await id('focus-blame-clock.ts').click();
  await expect(renderer.locator('button.blame-cell').first()).toContainText('Clock Author');
  await expect(id('focus-blame-cache.ts')).toBeVisible();
  await page.keyboard.press('k');
  await expect(id('diff-file-card-cache.ts').getByTestId('blame-diff-renderer')).toBeVisible();
  await page.keyboard.press('j');
  await expect(id('diff-file-card-clock.ts').getByTestId('blame-diff-renderer')).toBeVisible();
  expect(await calls(page)).toEqual([...expected('cache.ts'), ...expected('clock.ts')]);
  await renderer.locator('[data-side="old"] .blame-cell').first().click();
  await id('commit-blame-popover').getByText('查看此提交').click();
  await expect(id('diff-workbench')).toHaveAttribute('data-scope-key', 'commit:' + sha.merge);
  await expect(id('mode-tab-diff')).toHaveAttribute('aria-pressed', 'true');
});

test('UX v3 AC-005 all historical scopes use immutable sides and preserve main Diff controls', async ({ page }) => {
  const id = await launch(page, { files: ['cache.ts'] });
  for (const kind of ['branch-base', 'commits', 'range', 'refs']) {
    await id('scope-dropdown').click();
    await id('scope-btn-' + (kind === 'range' ? 'commits' : kind)).click();
    if (kind === 'branch-base') {
      await id('input-base-ref').fill('trunk');
      await id('input-base-ref').press('Enter');
    } else if (kind === 'refs') {
      await id('input-ref-a').fill('base');
      await id('input-ref-b').fill('tip');
      await id('input-ref-b').press('Enter');
    } else {
      await id('input-commit-sha').fill(kind === 'range' ? sha.first + '..' + sha.merge : sha.merge);
      await id('input-commit-sha').press('Enter');
    }
    const key = kind === 'branch-base' ? 'branch_base:trunk' : kind === 'commits' ? 'commit:' + sha.merge
      : kind === 'range' ? 'range:' + sha.first + '..' + sha.merge : 'refs:base..tip';
    await expect(id('diff-workbench')).toHaveAttribute('data-scope-key', key);
    if (kind === 'branch-base') await option(page);
    const renderer = id('blame-diff-renderer');
    await expect(renderer.locator('[data-kind="del"] .blame-cell')).toContainText('Chen');
    await expect(renderer.locator('[data-kind="add"] .blame-cell')).toContainText('Lin Q.');
    await expect(renderer.locator(writeControls)).toHaveCount(0);
    expect((await calls(page)).map(c => c.rev).sort()).toEqual([sha.merge, sha.first]);
  }
  await option(page);
  await expect(id('diff-renderer-pierre')).toBeVisible();
  await menu(page, 'refresh_workspace');
  await expect.poll(() => calls(page, 'refresh_workspace')).toHaveLength(1);
  expect(await calls(page)).toHaveLength(2);
  await option(page);
  await expect.poll(() => calls(page)).toHaveLength(4);
});

test('UX v3 AC-005 mixed index coordinates, staged revert, selection and Stage patch', async ({ page }) => {
  const id = await launch(page, { files: ['mixed.ts', 'reverted.ts'], saved: { diffBlameEnabled: true } });
  const renderer = id('blame-diff-renderer');
  await expect(renderer).toHaveCount(1);
  await expect(renderer.locator('.blame-header')).toHaveCount(1);
  await expect(renderer).not.toContainText('indexVersion');
  await expect(renderer.locator('[data-kind="del"] .blame-cell')).toContainText('Lin Q.');
  await expect(renderer.locator('[data-kind="add"] .blame-cell')).toHaveText('未提交');
  await expect(renderer.getByTestId('unstage-hunk-btn-0')).toBeEnabled();
  await expect(renderer.getByTestId('discard-hunk-1')).toBeEnabled();
  const side = renderer.locator('[data-side="new"] code');
  await side.first().click();
  await side.last().click({ modifiers: ['Shift'] });
  await expect.poll(() => page.evaluate(() => window.ux3.ranges.at(-1))).toEqual({
    worktreePath: '/work/alpha', filePath: 'mixed.ts', side: 'new', startLine: 2, endLine: 3,
    snippetText: 'const active = true;\nexport const limit = 20; // ' + '换行验证'.repeat(6),
  });
  await id('focus-blame-reverted.ts').click();
  await expect(renderer).toContainText('const staged = true;');
  await expect(renderer.locator('[data-kind="add"] .blame-cell')).toHaveText('未提交');
  await id('focus-blame-mixed.ts').click();
  await renderer.getByTestId('stage-hunk-btn-1').click();
  await expect.poll(() => calls(page, 'stage_hunk')).toEqual([
    { worktreePath: '/work/alpha', patch: expect.stringContaining('-indexVersion') },
  ]);
});

for (const fail of [false, true]) {
  test('UX v3 AC-005 context hydration ' + (fail ? 'failure preserves Diff' : 'includes unchanged lines'), async ({ page }) => {
    const id = await launch(page, { files: ['cache.ts'], saved: { diffBlameEnabled: true }, fail: fail ? 'context' : undefined });
    await option(page, 'toggle-collapse-unchanged');
    const renderer = id('blame-diff-renderer');
    await expect.poll(() => calls(page, 'load_oversized_file_diff')).toContainEqual({
      worktreePath: '/work/alpha', filePath: 'cache.ts', scope: { kind: 'uncommitted' },
    });
    if (fail) await expect(id('diff-workbench')).toContainText('无法载入完整上下文');
    else {
      await expect(renderer.locator('[data-line-number="1"] code')).toHaveText(['// start', '// start']);
      await expect(renderer.locator('[data-line-number="4"] code')).toHaveText(['// end', '// end']);
      await expect(renderer.locator('[data-line-number="4"] button.blame-cell')).toHaveCount(2);
    }
    await expect(renderer.locator('[data-kind="add"] .blame-cell')).toHaveText('未提交');
    await expect(renderer.locator('[data-kind="del"] .blame-cell')).toContainText('Lin Q.');
  });
}

test('UX v3 AC-006 staged-added, untracked, conflict and non-text fallbacks skip Blame', async ({ page }) => {
  const files = ['added.ts', 'untracked.ts', 'conflict.ts', 'asset.bin', 'asset.lfs', 'link', 'module'];
  const id = await launch(page, { files, hold: 'diff', saved: { diffBlameEnabled: true } });
  for (const [file, text] of [['added.ts', '未提交'], ['untracked.ts', '未跟踪文件'], ['conflict.ts', '冲突文件暂不显示 Blame']]) {
    await id('tree-file-' + file).click();
    const card = id('diff-file-card-' + file);
    await expect(card.getByTestId('blame-diff-renderer')).toContainText(text);
    if (file === 'added.ts') await expect(card).not.toContainText('未跟踪文件');
  }
  for (const kind of ['binary', 'lfs', 'symlink', 'submodule']) await expect(id('fallback-card-' + kind)).toBeAttached();
  expect(await calls(page)).toEqual([]);
  await id('mode-tab-graph').click();
  await id('graph-row-' + sha.root).click();
  await id('commit-detail-file-0').click();
  await expect(id('commit-detail-preview').locator('[data-kind="add"] button.blame-cell')).toContainText('Chen');
  await expect(id('commit-detail-preview').locator('[data-side="old"]')).toHaveCount(0);
  await page.evaluate(() => window.ux3.release());
  expect(await calls(page)).toEqual([{ worktreePath: '/work/alpha', rev: sha.root, filePath: 'added.ts', allowLarge: false }]);
});

test('UX v3 AC-006 renamed old path and deleted one-sided Blame', async ({ page }) => {
  const id = await launch(page, { files: ['renamed.ts', 'deleted.ts'], saved: { diffBlameEnabled: true } });
  await id('focus-blame-deleted.ts').click();
  await expect(id('blame-diff-renderer').locator('[data-side="old"] button.blame-cell')).toBeVisible();
  await expect(id('blame-diff-renderer').locator('[data-side="new"]')).toHaveCount(0);
  expect((await calls(page)).map(c => [c.filePath, c.rev])).toEqual([
    ['previous.ts', sha.merge], ['renamed.ts', null], ['deleted.ts', sha.merge],
  ]);
});

test('UX v3 AC-006 manual loading overwrites LRU, both hard caps have no bypass', async ({ page }) => {
  const id = await launch(page, { files: ['manual.ts', 'bytes.ts', 'lines.ts'], saved: { diffBlameEnabled: true } });
  const renderer = id('blame-diff-renderer');
  const manual = renderer.getByRole('button', { name: /5001 行.*按需加载 Blame/ });
  await manual.click();
  await expect(renderer.locator('[data-side="new"] button.blame-cell')).toContainText('Chen');
  for (const [file, hint] of [['bytes.ts', '超过 2 MiB'], ['lines.ts', '20001 行']]) {
    await id('focus-blame-' + file).click();
    await expect(renderer).toContainText('超大文件（' + hint + '）已跳过 Blame 以保护内存');
    await expect(renderer.locator('.blame-notice button')).toHaveCount(0);
  }
  await id('focus-blame-manual.ts').click();
  await expect(manual).toHaveCount(0);
  await expect(renderer.locator('[data-side="new"] button.blame-cell')).toContainText('Chen');
  const reads = (await calls(page)).filter(c => c.filePath === 'manual.ts');
  expect(reads.map(c => [c.rev, c.allowLarge])).toEqual([[sha.merge, false], [null, false], [null, true]]);
});

test('UX v3 AC-006 redacted error, retry and continuous file cancellation', async ({ page }) => {
  const id = await launch(page, { hold: 'blame', fail: 'blame', saved: { diffBlameEnabled: true } });
  await expect.poll(() => page.evaluate(() => window.ux3.inflight)).toBe(2);
  const renderer = id('blame-diff-renderer');
  await expect(renderer).toContainText('export const limit = 20;');
  await capture(page, 'blame-loading');
  await id('focus-blame-clock.ts').click();
  await expect(id('diff-file-card-clock.ts').getByTestId('blame-diff-renderer')).toBeVisible();
  await page.evaluate(() => window.ux3.release());
  await expect(renderer.locator('button.blame-cell').first()).toContainText('Clock Author');
  await expect(renderer).not.toContainText('Lin Q.');
  await expect(renderer.getByText('重试')).toHaveCount(0);
  await id('focus-blame-cache.ts').click();
  await expect(renderer.locator('button.blame-cell').first()).toContainText('Lin Q.');
});

test('UX v3 AC-006 retry only the failed Blame side with code still visible', async ({ page }) => {
  const id = await launch(page, { fail: 'blame', saved: { diffBlameEnabled: true } });
  const renderer = id('blame-diff-renderer');
  await expect(renderer.getByText('重试')).toBeVisible();
  await expect(renderer).toContainText('export const limit = 20;');
  await capture(page, 'blame-error');
  await renderer.getByText('重试').click();
  await expect(renderer.locator('[data-side="new"] button.blame-cell')).toContainText('Chen');
  expect((await calls(page)).map(c => c.rev)).toEqual([sha.merge, null, null]);
});

test('UX v3 AC-007 history drawer, Cmd+P Blame, line history and cross-repo notes', async ({ page }) => {
  const id = await launch(page);
  await id('file-menu-cache.ts').click();
  await expect(page.getByRole('button', { name: /^Blame$/ })).toHaveCount(0);
  await id('file-history-btn-cache.ts').click();
  await expect(id('files-blame-slot-history_drawer')).toBeVisible();
  await expect(id('history-entry-' + sha.merge)).toBeVisible();
  await expect(id('drawer-switch-blame')).toHaveCount(0);
  await id('close-blame-drawer').click();
  await menu(page, 'browse_repo_files');
  await id('repo-file-cache.ts').click();
  await id('toggle-blame-btn').click();
  await expect(id('blame-gutter-1')).toContainText('Lin Q.');
  await id('open-file-history-btn').click();
  await id('history-tab-line').click();
  await id('line-history-start-input').fill('1');
  await id('line-history-end-input').fill('2');
  await id('line-history-apply-btn').click();
  await expect(id('history-entry-' + sha.merge)).toBeVisible();
  expect(await calls(page, 'get_line_history')).toContainEqual(expect.objectContaining({
    worktreePath: '/work/alpha', filePath: 'cache.ts', startLine: 1, endLine: 2,
  }));
  await menu(page, 'toggle_notes');
  await id('notes-scope-worktree').click();
  await expect(id('drawer-note-sync')).toHaveCount(0);
  await id('notes-scope-all').click();
  await expect(id('drawer-note-sync')).toBeVisible();
  await id('export-notes-btn').click();
  await expect.poll(() => calls(page, 'export_annotations_markdown')).toContainEqual(expect.objectContaining({ worktreePath: null }));
  expect(await calls(page)).toEqual([]);
});

// The scroll viewport deliberately supports horizontal scrolling with wrap OFF.
// In either mode the document must fit and the author/code cells must share
// the full measured row box, including after a split drag and relayout.
async function geometry(page: Page, graph: boolean, layout: string, wrap: boolean) {
  const renderer = page.getByTestId('blame-diff-renderer');
  await expect(renderer).toHaveAttribute('data-layout', layout);
  await expect(renderer).toHaveAttribute('data-wrap', String(wrap));
  await expect(renderer.locator('button.blame-cell').first()).toBeVisible();
  const problems = await page.evaluate(async ({ graph, layout, wrap }) => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const errors: string[] = [];
    const selectors = ['[data-testid="radar-sidebar"]', '[data-testid="workbench-topbar"]',
      ...(graph ? ['.graph-master', '.graph-splitter', '.graph-detail'] : ['[data-testid="diff-file-tree"]', '[aria-label="Diff 正文"]'])];
    const boxes = selectors.map(selector => document.querySelector(selector)!.getBoundingClientRect());
    if (document.documentElement.scrollWidth > innerWidth) errors.push('document overflow');
    for (const [i, a] of boxes.entries()) {
      if (a.left < -0.5 || a.top < -0.5 || a.right > innerWidth + 0.5 || a.bottom > innerHeight + 0.5 ||
          !a.width || !a.height) errors.push('clipped ' + selectors[i]);
      for (const b of boxes.slice(i + 1)) {
        if (Math.min(a.right,b.right) - Math.max(a.left,b.left) > 0.5 &&
            Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 0.5) errors.push('overlap ' + selectors[i]);
      }
    }
    // A modal makes the background inert. Check its controls here and the graph controls after closing.
    const buttons = document.querySelectorAll<HTMLElement>(graph
      ? '.graph-diff-toolbar button, .graph-diff-title button'
      : '[data-testid="workbench-topbar"] button, [data-testid="radar-dirty-only-btn"]');
    for (const button of buttons) {
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height || !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
        errors.push('unreachable ' + (button.dataset.testid ?? button.innerText));
      }
    }
    const viewport = document.querySelector('.blame-viewport')!;
    if (wrap && viewport.scrollWidth > viewport.clientWidth + 1) errors.push('wrapped Diff overflow');
    const lines = viewport.querySelectorAll('.blame-line');
    if (lines.length !== (layout === 'split' ? 2 : 3)) errors.push('unexpected line count ' + lines.length);
    for (const line of lines) {
      const sides = line.querySelectorAll('.blame-side');
      if (sides.length !== (layout === 'split' ? 2 : 1)) errors.push('incorrect side count');
      for (const side of sides) {
        const gutter = side.querySelector('.blame-cell')!.getBoundingClientRect();
        const code = side.querySelector('code')!.getBoundingClientRect();
        if (Math.abs(gutter.top - code.top) > 0.5 || Math.abs(gutter.bottom - code.bottom) > 0.5 ||
            gutter.right > code.left || !code.width) errors.push('row geometry mismatch');
        if (innerWidth === 1024 && gutter.width > 110) errors.push('compact width ' + gutter.width);
      }
    }
    return errors;
  }, { graph, layout, wrap });
  expect(problems).toEqual([]);
}

for (const [width, height] of [[1024, 680], [1280, 800], [1440, 900]]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    const matrix = width + 'x' + height + '-' + colorScheme;
    test('UX v3 AC-009 ' + matrix + ' pixel alignment, primary actions and divider bounds', async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      const id = await launch(page);
      await expect(id('diff-renderer-pierre')).toHaveCount(2);
      await capture(page, matrix + '-startup');
      await option(page);
      for (const graph of [false, true]) {
        if (graph) {
          await id('mode-tab-graph').click();
          await id('graph-row-' + sha.merge).click();
          await id('commit-detail-file-0').click();
        }
        const toggle = async (what: string) => {
          if (graph) await id('commit-detail-' + what).click();
          else await option(page, what === 'wrap' ? 'toggle-word-wrap' : 'layout-btn-' + what);
        };
        for (const layout of ['split', 'unified']) {
          await toggle(layout);
          for (const wrap of [true, false]) {
            if (!wrap) await toggle('wrap');
            await geometry(page, graph, layout, wrap);
            await capture(page, [matrix, graph ? 'graph' : 'main', layout, wrap ? 'wrap' : 'nowrap'].join('-'));
          }
          await toggle('wrap');
        }
        await toggle('split');
        if (!graph) {
          await option(page, 'toggle-file-tree');
          await expect(id('diff-file-tree')).toHaveCount(0);
          await id('expand-file-tree').click();
          await expect(id('diff-file-tree')).toBeVisible();
        }
      }
      await id('commit-diff-close').click();
      const controls = page.locator('[data-testid="workbench-topbar"] button, [data-testid="radar-dirty-only-btn"], ' +
        '.graph-detail-header button, .graph-file, .graph-splitter, .graph-filter-actions button');
      expect(await controls.evaluateAll(buttons => buttons.filter(button => {
        const r = button.getBoundingClientRect();
        return !r.width || !r.height || !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }).map(button => button.getAttribute('data-testid')))).toEqual([]);
      const separator = id('graph-splitter');
      const bounds = (attr: string) => separator.getAttribute('aria-value' + attr).then(Number);
      const min = await bounds('min');
      const max = await bounds('max');
      const available = (await id('commit-graph-view').boundingBox())!.width - (await separator.boundingBox())!.width;
      expect(await bounds('now')).toBe(Math.min(max, Math.round(available * 0.66)));
      expect(min).toBeGreaterThanOrEqual(width >= 1280 ? 260 : 240);
      expect(available - max).toBeGreaterThanOrEqual(width >= 1280 ? 360 : 320);
      for (const [x, edge, key] of [[1, min, 'ArrowLeft'], [width - 1, max, 'ArrowRight']] as const) {
        const box = (await separator.boundingBox())!;
        const y = box.y + box.height / 2;
        await page.mouse.move(box.x + box.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(x, y, { steps: 4 });
        await page.mouse.up();
        await expect.poll(() => bounds('now')).toBe(edge);
        await separator.press(key);
        expect(await bounds('now')).toBe(edge);
        await id('commit-detail-file-0').click();
        await geometry(page, true, 'split', true);
        await id('commit-diff-close').click();
      }
      await separator.press('ArrowLeft');
      expect(await bounds('now')).toBe(max - 16);
      const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).graphSplitRatio, prefs);
      expect(saved).toBeCloseTo((max - 16) / available, 3);
      await id('mode-tab-diff').click();
      await id('mode-tab-graph').click();
      await id('graph-row-' + sha.merge).click();
      await expect.poll(() => bounds('now')).toBe(max - 16);
    });
  }
}

// AC-009. Wrapped rows can be aligned while actions in a non-wrapped row
// have already disappeared. Check the initial painted toolbar without letting
// Playwright scroll it into view as a side effect of clicking a button.
for (const [width, height] of [[1024, 680], [1280, 800], [1440, 900]]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    const matrix = width + 'x' + height + '-' + colorScheme;
    test('UX v3 AC-009 Hunk actions remain visible without wrapping at ' + matrix, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      const id = await launch(page, { saved: { diffBlameEnabled: true, wordWrap: false } });
      const renderer = id('blame-diff-renderer');
      const clipped: string[] = [];
      for (const layout of ['split', 'unified']) {
        if (layout === 'unified') await option(page, 'layout-btn-unified');
        await expect(renderer).toHaveAttribute('data-layout', layout);
        await expect(renderer).toHaveAttribute('data-wrap', 'false');
        await expect(renderer.locator('button.blame-cell').first()).toBeVisible();
        await capture(page, matrix + '-hunk-' + layout);
        const controls = id('diff-file-card-cache.ts').getByTestId('hunk-stage-controls-0').locator('button');
        await expect(controls).toHaveCount(4);
        clipped.push(...await controls.evaluateAll((buttons, layout) => {
          const viewport = document.querySelector('[data-testid="diff-file-card-cache.ts"]')!.getBoundingClientRect();
          return buttons.flatMap(button => {
            const r = button.getBoundingClientRect();
            const hit = button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            return !hit || r.left < viewport.left - 0.5 || r.right > viewport.right + 0.5
              ? [layout + ' ' + button.getAttribute('data-testid') + ' x=' + Math.round(r.left) +
                '..' + Math.round(r.right) + ' cardRight=' + Math.round(viewport.right) + ' hit=' + hit] : [];
          });
        }, layout));
      }
      expect(clipped, 'Hunk actions must be visible and clickable before horizontal scrolling').toEqual([]);
    });
  }
}

test('UX appearance applies to an open Diff and preserves unsaved editor text', async ({ page }) => {
  const id = await launch(page, { files: ['cache.ts'], saved: { theme: 'github-light' } });
  const changeTheme = async (choice: string) => {
    await id('radar-settings-btn').click();
    await id('preferences-tab-appearance').click();
    await id('theme-' + choice).click();
    await id('settings-close').click();
  };
  const diff = page.locator('diffs-container').first();
  await expect(diff).toHaveCSS('color-scheme', 'light');
  await changeTheme('nord');
  await expect(diff).toHaveCSS('color-scheme', 'dark');
  await expect(diff.locator('code').first()).toHaveCSS('font-family', /SFMono-Regular/);
  await id('file-edit-btn-cache.ts').click();
  const editor = id('inline-codemirror-host').locator('.cm-content');
  await editor.click();
  await page.keyboard.insertText('保留草稿');
  const before = await editor.innerText();
  expect(before).toContain('保留草稿');
  await changeTheme('solarized-light');
  expect(await editor.innerText()).toBe(before);
  await expect(id('inline-edit-dirty-badge')).toBeVisible();
  expect(await calls(page, 'open_inline_edit')).toHaveLength(1);
  expect(await calls(page, 'save_inline_edit')).toEqual([]);
});
