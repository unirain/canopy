import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {
  AppMenuAction, DiffFileEntry, IntakePreview, WorktreeSummary, WorkspaceSnapshot,
} from '../../../src/types/ipc';

const screenshots = path.resolve(
  execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(),
  '../.codex/tickets/reviews/screenshots'
);
const sha = 'dd5bb070279a4dfb17e4dfdaa113832969093a99';
type Args = Record<string, unknown>;
type Bridge = {
  calls: { cmd: string; args: Args }[];
  annotations: number;
  emit: (name: string, payload: unknown) => number;
  release: () => void;
};
declare global {
  interface Window { uxTest: Bridge }
}

// Only the native boundary is simulated. No production stores or components are
// imported. The companion Rust suite drives real Git, APFS, and SQLite.
async function host(page: Page, start: 'empty' | 'loading' | 'worktree') {
  await page.addInitScript(({ start, sha }) => {
    const date = '2026-12-29T03:00:00Z';
    const callbacks = new Map<number, (value: unknown) => void>();
    const listeners = new Map<number, string>();
    let next = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const bridge: Bridge = {
      calls: [], annotations: 0, release,
      emit(name, payload) {
        const targets = [...listeners].filter(([, type]) => type === name);
        for (const [id] of targets) callbacks.get(id)?.({ event: name, id, payload });
        return targets.length;
      },
    };
    window.uxTest = bridge;
    window.addEventListener('wa-diff:create-annotation', () => { bridge.annotations++; });
    const staged = new Set<string>();
    const viewed = new Set<string>();
    let committed = false;
    let attempts = 0;
    let mode: 'empty' | 'single' | 'full' = start === 'empty' ? 'empty' : 'full';
    const paths = ['src/cache.ts', 'src/check.ts', 'src/clock.ts', 'src/config.ts',
      'src/diff.ts', 'src/main.ts', 'src/review.ts', 'src/start.ts', 'src/time.ts',
      'src/tmp.ts', 'tmp/scratch.ts', 'trace.bin'];
    const tree = (id: string, changes: Partial<WorktreeSummary> = {}): WorktreeSummary => ({
      id, repoName: id, repoId: id, repoCommonGitDir: `/repos/${id}/.git`, name: id, path: `/repos/${id}`,
      isMain: true, branch: 'main', headShortSha: sha.slice(0, 7), detached: false, unborn: false,
      dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0, untrackedCount: 0, insertions: 0,
      deletions: 0, ahead: 0, behind: 0, openNoteCount: 0, outdatedNoteCount: 0,
      conflictState: { kind: 'none', conflictedFiles: [], readyToComplete: false, canAbort: false },
      missingOnDisk: false, isLocalVolume: true, manualRefreshOnly: false, hasSubmodules: false,
      lastRefreshedAt: date, ...changes,
    });
    const snapshot = (): WorkspaceSnapshot => {
      const alpha = tree('alpha', {
        hasSubmodules: true, dirtyFileCount: paths.length - Number(committed), stagedCount: staged.size,
        untrackedCount: 2, unstagedCount: paths.length - 2 - staged.size - Number(committed),
        insertions: 11, deletions: 9, ahead: Number(committed),
      });
      const trees = mode === 'empty' ? [] : mode === 'single' ? [alpha] : [
        tree('quiet'), tree('ahead', { ahead: 4 }), tree('notes', { openNoteCount: 1, behind: 3 }),
        tree('offline', { missingOnDisk: true }), alpha,
        tree('ready', { conflictState: { kind: 'merge', conflictedFiles: [], canAbort: true,
          readyToComplete: true, preparedMessage: 'Merge branch stable\n\n同步配置\n# Git' } }),
        tree('stash', { isLocalVolume: false, manualRefreshOnly: true, dirtyFileCount: 1,
          conflictState: { kind: 'stash', conflictedFiles: ['conflict.ts'], readyToComplete: false, canAbort: false } }),
      ];
      return {
        scannedAt: date, defaultEditorId: 'code',
        roots: mode === 'full' ? [{ id: 'workspace', path: '/repos', label: '本地开发', addedAt: date }] : [],
        repos: trees.map(wt => ({
          id: wt.id, name: wt.name, rootPath: wt.path, commonGitDir: wt.repoCommonGitDir,
          missingOnDisk: wt.missingOnDisk, worktrees: [wt],
        })),
      };
    };
    function file(p: string): DiffFileEntry {
      const binary = p === 'trace.bin';
      const untracked = p === 'tmp/scratch.ts' || p === 'src/tmp.ts';
      const header = untracked ? '@@ -0,0 +1 @@' : '@@ -1 +1 @@';
      const old = 'export const limit = 12;';
      const added = 'export const limit = 16;';
      const lines = untracked ? [] : [{ kind: 'del' as const, oldLine: 1, content: old }];
      return {
        repoId: 'alpha', repoName: 'alpha', repoCommonGitDir: '/repos/alpha/.git',
        worktreeId: 'alpha', worktreeName: 'alpha', worktreePath: '/repos/alpha', branchOrSha: 'main',
        path: p, status: untracked ? 'untracked' : 'modified', kind: binary ? 'binary' : 'text',
        staged: staged.has(p), unstaged: !staged.has(p), insertions: +!binary,
        deletions: Number(!untracked && !binary), byteSize: 25, lineCount: 1, diffSha256: 'a'.repeat(64),
        viewedStatus: viewed.has(p) ? 'viewed' : 'unviewed', editable: !binary,
        hunks: binary ? [] : [{ index: 0, staged: staged.has(p), header, oldStart: +!untracked,
          oldLines: +!untracked, newStart: 1, newLines: 1,
          lines: [...lines, { kind: 'add', newLine: 1, content: added }] }],
        patchText: binary ? undefined : [`diff --git a/${p} b/${p}`, untracked ? '--- /dev/null' : `--- a/${p}`,
          `+++ b/${p}`, header, ...lines.map(line => '-' + line.content), '+' + added, ''].join('\n'),
      };
    }
    const invoke = async (cmd: string, args: Args = {}) => {
      if (cmd === 'plugin:event|listen') {
        listeners.set(Number(args.handler), String(args.event));
        return args.handler;
      }
      if (cmd === 'plugin:event|unlisten') return listeners.delete(Number(args.eventId));
      bridge.calls.push({ cmd, args });
      switch (cmd) {
        case 'get_workspace_snapshot':
        case 'refresh_workspace': return snapshot();
        case 'pick_folders_for_intake':
          mode = 'single';
          return { kind: 'committed', addedRepoIds: ['alpha'], addedRootIds: [], focusWorktreeId: 'alpha',
            snapshot: snapshot(), skippedItems: [] };
        case 'confirm_workspace_intake':
          mode = 'full';
          return { snapshot: snapshot(), addedRootIds: ['workspace'], addedRepoIds: ['ready', 'stash'] };
        case 'get_diff_file_blame':
          return { kind: 'loaded', isShallow: false, hasShallowBoundary: false, lines: [
            { lineNumber: 1, sha, shortSha: sha.slice(0, 7), timestamp: 1798275000, author: 'Wei',
              summary: '调整缓存上限', isUncommitted: false, content: 'export const limit = 16;' },
          ] };
        case 'get_worktree_diff': {
          if (start === 'loading') await gate;
          const files = args.worktreePath && args.worktreePath !== '/repos/alpha' ? [] :
            paths.filter(p => !committed || p !== paths[0]).map(file);
          const scope = args.scope as { kind: string; sha: string } | undefined;
          const scopeKey = scope?.kind === 'commit' ? 'commit:' + scope.sha : 'uncommitted';
          return { scopeKey, untrackedDirs: ['tmp'], files,
            oldRef: scope?.kind === 'commit' ? undefined : sha,
            newRef: scope?.sha,
            commitMeta: scope?.kind === 'commit' ? {
              sha, shortSha: sha.slice(0, 7), parents: [], body: '调整缓存配置',
              authorName: 'Wei', authorEmail: 'wei@example.test', timestamp: 1798275000, subject: '调整缓存上限',
            } : undefined, totalFiles: files.length,
            viewedCount: viewed.size, totalInsertions: 11, totalDeletions: 9 };
        }
        case 'set_file_viewed':
          if (args.viewed) viewed.add(String(args.filePath));
          else viewed.delete(String(args.filePath));
          return { ...args, status: 'viewed', updatedAt: date };
        case 'stage_files':
        case 'unstage_files':
          for (const p of args.paths as string[]) {
            if (cmd === 'stage_files') staged.add(p);
            else staged.delete(p);
          }
          return null;
        case 'stage_hunk': staged.add(paths[0]); return null;
        case 'check_head_pushed': return true;
        case 'commit_changes':
          if (++attempts === 1) throw { code: 'HOOK_REJECTED', message: 'Git hook failed',
            stderr: 'pre-commit: missing review' };
          staged.clear();
          committed = true;
          return '1122334455667788';
        case 'list_stashes': return [{ index: 0, refName: 'stash@{0}', message: '工作区调整',
          branch: 'main', createdAt: date }];
        case 'list_branches': return [
          { name: 'main', isCurrent: true, isRemote: false, upstream: 'fork/main',
            ahead: Number(committed), behind: 0, headSha: committed ? '11223344'.repeat(5) : sha, merged: true },
          { name: 'fork/main', isCurrent: false, isRemote: true, ahead: 0, behind: 0, headSha: sha, merged: true },
        ];
        case 'get_commit_graph': return { nodes: [{ sha, shortSha: sha.slice(0, 7), parents: [],
          authorName: 'Wei', authorEmail: 'wei@example.test', timestamp: 1798275000, subject: '调整缓存上限',
          refs: ['main'], worktreeNames: ['alpha'], isHead: true, isWip: false }], hasMore: false, nextSkip: 1 };
        case 'detect_external_editors': return [{ id: 'code', kind: 'editor', available: true,
          name: 'Visual Studio Code', appPath: '/Applications/Visual Studio Code.app' }];
        case 'get_diagnostics_snapshot': return { recentCommands: [], watchedRepoCount: 6,
          memory: { processes: [], totalMb: 187, totalPhysFootprintBytes: 187 * 1024 ** 2,
            attributionMethod: 'responsible_pid', capturedAt: date },
          envHints: { shell: '/bin/zsh', pathPresent: true, sshAuthSockPresent: true,
            gnupgHomePresent: false, probeDurationMs: 4, probeTimedOut: false },
          dbPath: '/local/state.db', logDir: '/local/logs' };
        case 'list_annotations': return [];
        case 'load_oversized_file_diff': {
          // Full contents are optional. The first text file can be hydrated,
          // while a second one exercises recovery from a patch-only reply.
          const entry = file(String(args.filePath));
          if (entry.path !== paths[0]) return entry;
          return { ...entry, oldContent: 'export const limit = 12;\n', newContent: 'export const limit = 16;\n' };
        }
        case 'read_repo_file': return 'export const limit = 16;\n';
        case 'list_repo_files': return ['src/cache.ts', 'src/unchanged.ts'];
        case 'run_review_housekeeping': return 0;
        case 'open_in_external_tool':
        case 'cancel_workspace_intake':
        case 'revert_commit':
        case 'copy_to_clipboard': return null;
        default: console.error('Unexpected IPC', cmd); return null;
      }
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke, transformCallback(fn: (value: unknown) => void) { callbacks.set(++next, fn); return next; },
        unregisterCallback(id: number) { callbacks.delete(id); },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(_: string, id: number) { listeners.delete(id); } },
    });
  }, { start, sha });
  await page.goto('/');
}

async function calls(page: Page, command: string) {
  return page.evaluate(cmd => window.uxTest.calls.filter(call => call.cmd === cmd).map(call => call.args), command);
}

async function emit(page: Page, event: string, payload: unknown) {
  const delivered = await page.evaluate(({ event, payload }) => window.uxTest.emit(event, payload), { event, payload });
  expect(delivered, event).toBe(1);
}

async function menu(page: Page, action: AppMenuAction) {
  await emit(page, 'app-menu-action', action);
}

async function audit(page: Page, name: string) {
  const result = await page.evaluate(() => {
    const text = [
      document.body.innerText,
      ...Array.from(document.querySelectorAll('[title],[aria-label],[placeholder]'), el =>
        ['title', 'aria-label', 'placeholder'].map(attr => el.getAttribute(attr)).join('\n')),
    ].join('\n');
    const issues: string[] = [];
    const panels = document.querySelectorAll(
      '[data-testid="radar-sidebar"], [data-testid="inbox-topbar"], [data-testid="all-dirty-file-tree"], ' +
      '[data-testid="workbench-topbar"], [data-testid="diff-file-tree"], [aria-label="Diff 正文"], ' +
      '[data-testid="notes-drawer"], [data-testid="conflict-banner"]'
    );
    // At minimum width Notes temporarily replaces the navigation pane. Verify
    // the absent and restored states explicitly, and audit every rendered box.
    const compactNotes = innerWidth === 1024 && document.querySelector('[data-testid="notes-drawer"]');
    const navigation = document.querySelector('[data-testid="radar-sidebar"]');
    if (navigation && Boolean(compactNotes) === Boolean(navigation.getClientRects().length)) {
      issues.push('Sidebar visibility does not match available width');
    }
    const rendered = Array.from(panels).filter(el => !(compactNotes && el === navigation));
    const boxes = rendered.map(el => ({
      id: el.getAttribute('data-testid') || el.getAttribute('aria-label'), rect: el.getBoundingClientRect(),
    }));
    for (const [i, { id, rect }] of boxes.entries()) {
      if (!rect.width || !rect.height || rect.left < -0.5 || rect.right > innerWidth + 0.5 ||
          rect.top < -0.5 || rect.bottom > innerHeight + 0.5) issues.push(`${id} clipped`);
      for (const other of boxes.slice(i + 1)) {
        if (Math.min(rect.bottom, other.rect.bottom) - Math.max(rect.top, other.rect.top) > 0.5 &&
            Math.min(rect.right, other.rect.right) - Math.max(rect.left, other.rect.left) > 0.5) {
          issues.push(`${id} overlaps ${other.id}`);
        }
      }
    }
    const modal = document.querySelector('dialog[open], [aria-modal=true]');
    const buttons = modal?.querySelectorAll('footer button, [role="tab"]') ??
      document.querySelectorAll('[data-testid="workbench-topbar"] button,[data-testid="inbox-topbar"] button');
    if (!document.querySelector('.wb-menu')) {
      for (const button of buttons) {
        const { x, y, width, height } = button.getBoundingClientRect();
        if (!button.contains(document.elementFromPoint(x + width / 2, y + height / 2))) {
          issues.push(`${button.getAttribute('data-testid')} obscured`);
        }
      }
    }
    return { text, issues, overflow: document.documentElement.scrollWidth - innerWidth };
  });
  expect(result.issues, name).toEqual([]);
  expect(result.overflow, name).toBeLessThanOrEqual(0);
  expect(result.text, name).not.toMatch(/\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b|scope:\s*uncommitted/);
  expect(result.text, name).not.toMatch(/\b(?:Bench|Diagnostics|All Dirty Overview|Commit Drawer|Configure Workspaces)\b/);
  await expect(page.locator('.app-bottom-dock,[data-testid="git-ops-toolbar"],[data-testid="bench-harness"]')).toHaveCount(0);
}

async function checkCommit(page: Page, expanded: boolean) {
  const tree = page.getByTestId('diff-file-tree');
  await expect(tree.getByTestId('embedded-commit-box')).toBeVisible();
  const geometry = await tree.evaluate(el => {
    const frame = el.getBoundingClientRect();
    const commit = el.querySelector('[data-testid="embedded-commit-box"]')!.getBoundingClientRect();
    const list = el.querySelector('[role="tree"]')!.getBoundingClientRect();
    const rows = [...el.querySelectorAll('[data-testid*="-file-row-"]')].filter(row => {
      const box = row.getBoundingClientRect();
      return box.top >= list.top && box.bottom <= Math.min(list.bottom, commit.top) && box.height > 0 &&
        row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    return { ratio: commit.height / frame.height, rows: rows.length, gap: frame.bottom - commit.bottom,
      inside: commit.left >= frame.left && commit.right <= frame.right && list.bottom <= commit.top };
  });
  expect(geometry.inside).toBe(true);
  expect(Math.abs(geometry.gap)).toBeLessThanOrEqual(1);
  expect(geometry.ratio).toBeLessThanOrEqual(expanded ? 0.55 : 0.42);
  expect(geometry.rows).toBeGreaterThanOrEqual(5);
  return geometry;
}

const preview: IntakePreview = {
  kind: 'needs_confirmation', intakeToken: 'drop-2', expiresAt: '2026-12-29T03:05:00Z',
  autoCommittedRepoIds: ['alpha'],
  parentCandidates: [
    { path: '/repos', name: 'repos', repos: ['/repos/stash', '/repos/ready'], worktreeCount: 2, truncated: false },
    { path: '/tools', name: 'tools', repos: ['/tools/a', '/tools/b'], worktreeCount: 3, truncated: false },
  ],
  skippedItems: [{ path: '/notes.txt', reason: '不是文件夹' }],
};

for (const [width, height] of [[1024, 680], [1280, 800], [1440, 900]]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    const matrix = `${width}x${height}-${colorScheme}`;
    test.describe(matrix, () => {
      test.use({ viewport: { width, height }, colorScheme });
      const errors = new WeakMap<Page, string[]>();
      test.beforeEach(async ({ page }) => {
        const list: string[] = [];
        errors.set(page, list);
        page.on('console', msg => { if (msg.type() === 'error') list.push(msg.text()); });
        page.on('pageerror', e => list.push(e.message));
        page.on('response', r => { if (r.status() >= 400) list.push(`${r.status()} ${r.url()}`); });
        page.on('request', r => {
          if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') list.push(r.url());
        });
      });
      test.afterEach(async ({ page }, info) => {
        if (info.status !== info.expectedStatus || errors.get(page)?.length) {
          mkdirSync(screenshots, { recursive: true });
          await page.screenshot({ path: path.join(screenshots,
            `wa-diff-ux-v3-v2-regression-outer-loop-${matrix}-error-${info.testId}.png`) });
        }
        expect(errors.get(page)).toEqual([]);
      });

      async function capture(page: Page, state: string) {
        mkdirSync(screenshots, { recursive: true });
        await page.screenshot({ path: path.join(screenshots, `wa-diff-ux-v3-v2-regression-outer-loop-${matrix}-${state}.png`) });
        await audit(page, state);
      }

      test('AC-001 zero-form picker, drag overlay, mixed drop, consent and truncation', async ({ page }) => {
        const id = (key: string) => page.getByTestId(key);
        await host(page, 'empty');
        await expect(id('onboarding-empty-state')).toContainText('添加你的第一个仓库');
        await expect(page.locator('input, select, [data-testid$="-topbar"], [data-testid="radar-sidebar"]')).toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(/干净|clean|编辑器/i);
        await capture(page, 'onboarding');
        await emit(page, 'workspace-drag-state', { active: true });
        await expect(id('workspace-drop-overlay')).toContainText('松开');
        await capture(page, 'drag');
        await emit(page, 'workspace-drop-intake', { kind: 'empty', skippedItems: [{ path: '/bad', reason: '仓库元数据无效' }] });
        await expect(id('workspace-drop-overlay')).toHaveCount(0);
        await expect(id('onboarding-empty-state')).toContainText('已跳过 bad · 仓库元数据无效');
        await capture(page, 'skipped');
        await page.keyboard.press('Meta+o');
        expect(await calls(page, 'pick_folders_for_intake')).toHaveLength(0);
        await menu(page, 'open_intake');
        await expect(id('workbench-topbar')).toContainText('alpha');
        expect(await calls(page, 'pick_folders_for_intake')).toEqual([{}]);
        await expect(id('intake-confirm-sheet')).toHaveCount(0);
        await emit(page, 'workspace-drop-intake', preview);
        const sheet = id('intake-confirm-sheet');
        await expect(sheet).toContainText('已直接添加 1 个仓库');
        await expect(sheet).toContainText('2 个仓库 · 3 个 Worktree');
        await expect(sheet).toContainText('已跳过 notes.txt · 不是文件夹');
        await expect(sheet.locator('input:not([type="checkbox"])')).toHaveCount(0);
        await expect(id('intake-root-0')).toBeChecked();
        await expect(id('intake-root-1')).toBeChecked();
        await capture(page, 'mixed');
        await id('intake-cancel').click();
        expect(await calls(page, 'cancel_workspace_intake')).toEqual([{ intakeToken: 'drop-2' }]);
        await expect(id('radar-worktree-alpha')).toBeVisible();
        await emit(page, 'workspace-drop-intake', { ...preview, intakeToken: 'drop-3', autoCommittedRepoIds: [],
          skippedItems: [], parentCandidates: [{ ...preview.parentCandidates[0], truncated: true, worktreeCount: 100,
            repos: Array.from({ length: 100 }, (_, index) => `/repos/r${index}`) }] });
        await expect(sheet).toContainText('已达到扫描上限，仅显示前 100 个仓库');
        await id('intake-cancel').click();
        await emit(page, 'workspace-drop-intake', { ...preview, intakeToken: 'drop-4',
          autoCommittedRepoIds: [], skippedItems: [] });
        await id('intake-root-1').uncheck();
        await id('intake-repo-1-1').uncheck();
        await expect(id('intake-confirm')).toHaveText('添加 3 个仓库');
        await id('intake-confirm').click();
        expect(await calls(page, 'confirm_workspace_intake')).toEqual([{ intakeToken: 'drop-4', choices: [
          { parentIndex: 0, addAsRoot: true }, { parentIndex: 1, addAsRoot: false, selectedRepoIndices: [0] },
        ] }]);
        await expect(id('workbench-topbar')).toBeVisible();
        await expect(id('radar-worktree-stash')).toHaveAttribute('aria-current', 'true');
        await expect(sheet).toHaveCount(0);
      });


      test('AC-003/004/005/007/008 Direct landing, Notes and embedded Commit including Hook recovery', async ({ page }) => {
        const id = (key: string) => page.getByTestId(key);
        await host(page, 'loading');
        await id('radar-worktree-alpha').click();
        await expect(id('radar-worktree-alpha')).toHaveAttribute('aria-current', 'true');
        await expect(id('diff-loading')).toContainText('正在加载 Diff');
        await capture(page, 'loading');
        await page.evaluate(() => window.uxTest.release());
        await expect(id('diff-renderer-pierre').first()).toBeVisible();
        await expect(id('inbox-topbar')).toHaveCount(0);
        const dirty = id('radar-dirty-only-btn');
        await expect(dirty).toHaveAttribute('aria-pressed', 'false');
        await dirty.click();
        await expect(dirty).toHaveAttribute('aria-pressed', 'true');
        const rows = page.locator('[data-testid^="radar-worktree-"], [data-testid^="radar-repo-missing-"]');
        expect(await rows.evaluateAll(els => els.map(el => el.getAttribute('data-testid')))).toEqual([
          'radar-worktree-ready', 'radar-worktree-stash', 'radar-repo-missing-offline', 'radar-worktree-alpha',
          'radar-worktree-notes', 'radar-worktree-ahead',
        ]);
        await expect(id('radar-notes-badge-notes')).toHaveAttribute('aria-label', '1 条批注');
        await expect(id('radar-manual-refresh-stash')).toBeVisible();
        await expect(id('radar-sidebar').locator('[data-testid^="stage-"], [data-testid^="discard-"], [data-testid="embedded-commit-box"]')).toHaveCount(0);
        await expect(id('embedded-commit-box')).toBeVisible();
        await expect(id('workbench-topbar')).toBeVisible();
        await capture(page, 'worktree');
        await dirty.click();
        await expect(id('radar-worktree-quiet')).toBeVisible();
        await dirty.click();
        await id('viewed-badge-src/cache.ts').click();
        await expect(id('file-tree-progress')).toContainText('1/12');
        await id('radar-worktree-notes').click();
        await expect(id('commit-graph-view')).toBeVisible();
        await id('mode-tab-diff').click();
        await expect(id('commit-clean-strip')).toBeVisible();
        await id('radar-worktree-alpha').click();
        await expect(id('file-tree-progress')).toContainText('1/12');
        await expect(id('sync-primary')).toHaveText('Fetch');
        await expect(id('scope-dropdown')).toHaveText('未提交改动');
        await expect(id('file-blame-btn-src/cache.ts')).toHaveCount(0);
        await id('view-options-btn').click();
        await expect(id('toggle-diff-blame')).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('Escape');
        expect(await calls(page, 'get_diff_file_blame')).toEqual([]);
        await expect(id('file-edit-btn-src/cache.ts')).toBeVisible();
        await expect(id('file-external-btn-src/cache.ts')).toBeVisible();
        await expect(id('fallback-card-binary')).toBeAttached();
        const anchors = await id('workbench-topbar').locator('[data-anchor]').evaluateAll(els =>
          els.map(el => ({ group: el.getAttribute('data-anchor'), rect: el.getBoundingClientRect().toJSON() })));
        expect(anchors.map(a => a.group)).toEqual(['branch', 'mode', 'scope', 'review', 'sync']);
        for (const [index, { rect }] of anchors.entries()) {
          expect(rect.width).toBeGreaterThan(0);
          expect(rect.height).toBeGreaterThan(0);
          expect(Math.abs(rect.y + rect.height / 2 - anchors[0].rect.y - anchors[0].rect.height / 2)).toBeLessThan(2);
          if (index) expect(rect.left).toBeGreaterThanOrEqual(anchors[index - 1].rect.right - 0.5);
        }
        const initial = await checkCommit(page, false);
        await capture(page, 'review');
        await id('commit-summary-input').focus();
        await menu(page, 'create_annotation');
        await page.keyboard.press('Meta+Shift+a');
        expect(await page.evaluate(() => window.uxTest.annotations)).toBe(0);
        await id('commit-summary-input').blur();
        await page.keyboard.press('Meta+Shift+a');
        await expect(id('annotation-composer')).toHaveCount(0);
        await menu(page, 'create_annotation');
        await expect(id('annotation-composer')).toHaveCount(1);
        expect(await page.evaluate(() => window.uxTest.annotations)).toBe(1);
        await id('composer-body-textarea').fill('检查缓存上限');
        await menu(page, 'create_annotation');
        expect(await page.evaluate(() => window.uxTest.annotations)).toBe(1);
        await menu(page, 'toggle_notes');
        await expect(id('notes-drawer')).toBeVisible();
        await id('notes-tab-outdated').click();
        await expect(id('composer-body-textarea')).toHaveValue('检查缓存上限');
        await checkCommit(page, false);
        await capture(page, 'notes');
        await menu(page, 'toggle_notes');
        await expect(id('radar-sidebar')).toBeVisible();
        await id('annotation-thread-close-btn').click();
        await id('stage-file-src/check.ts').check();
        await expect(id('staged-file-count')).toHaveText('已暂存 1 个文件');
        await id('unstage-file-src/check.ts').uncheck();
        await expect(id('staged-file-count')).toHaveText('已暂存 0 个文件');
        await id('hunk-controls-bar-src/cache.ts').getByTestId('stage-hunk-btn-0').click();
        await expect(id('staged-file-count')).toHaveText('已暂存 1 个文件');
        await expect(id('viewed-badge-src/cache.ts')).toHaveAttribute('aria-pressed', 'true');
        expect(await calls(page, 'stage_hunk')).toEqual([{
          worktreePath: '/repos/alpha', patch: expect.stringContaining('+++ b/src/cache.ts'),
        }]);
        await id('commit-summary-input').fill('调整缓存');
        await id('commit-description-toggle').click();
        await id('commit-description-input').fill('保留旧版本的行为');
        await id('commit-amend-checkbox').check();
        await expect(id('amend-pushed-warning')).toContainText('改写已 Push 的 HEAD');
        await expect(id('commit-submit-btn')).toBeDisabled();
        await id('amend-confirm-checkbox').check();
        await expect(id('commit-submit-btn')).toBeEnabled();
        await id('commit-summary-input').press('Meta+Enter');
        await expect(id('hook-rejected-panel')).toContainText('已保留草稿与暂存内容');
        await expect(id('commit-summary-input')).toHaveValue('调整缓存');
        await expect(id('commit-description-input')).toHaveValue('保留旧版本的行为');
        await expect(id('unstage-file-src/cache.ts')).toBeChecked();
        expect(await calls(page, 'commit_changes')).toEqual([{
          worktreePath: '/repos/alpha', message: '调整缓存\n\n保留旧版本的行为', amend: true,
        }]);
        const hook = await checkCommit(page, true);
        console.log(matrix, { initial, hook });
        await capture(page, 'hook');
        await id('show-hook-output').click();
        await expect(id('hook-rejected-output')).toHaveText('pre-commit: missing review');
        await audit(page, 'hook-output');
        await page.keyboard.press('Escape');
        await id('commit-amend-checkbox').uncheck();
        await id('commit-submit-btn').click();
        await expect(id('sync-primary')).toHaveText('↑ Push 1');
        expect(await calls(page, 'commit_changes')).toHaveLength(2);
        await expect(id('commit-summary-input')).toHaveValue('');
        await expect(id('staged-file-count')).toHaveText('已暂存 0 个文件');
      });

      test('AC-004/005/007/008/009 modes, sync, preferences, clean Amend and persisted options', async ({ page }) => {
        const id = (key: string) => page.getByTestId(key);
        await host(page, 'worktree');
        await id('radar-worktree-notes').click();
        await expect(id('commit-graph-view')).toBeVisible();
        await id('mode-tab-diff').click();
        await expect(id('sync-primary')).toHaveText('↓ Pull 3');
        await expect(id('commit-clean-strip')).toContainText('Amend');
        await capture(page, 'clean');
        await id('commit-clean-strip').click();
        await expect(id('commit-amend-checkbox')).toBeChecked();
        await id('commit-summary-input').fill('只修改说明');
        await expect(id('commit-submit-btn')).toBeDisabled();
        await id('amend-confirm-checkbox').check();
        await expect(id('commit-submit-btn')).toBeEnabled();
        await id('radar-worktree-ahead').click();
        await expect(id('graph-push')).toContainText('4');
        await expect(id('graph-fetch')).toBeEnabled();
        await id('mode-tab-diff').click();
        await expect(id('sync-primary')).toHaveText('↑ Push 4');
        await id('radar-worktree-alpha').click();
        await id('git-op-branches-btn').click();
        await expect(id('branch-row-main')).toBeVisible();
        await audit(page, 'branch');
        await id('bw-tab-worktrees').click();
        await expect(id('worktree-row-alpha')).toBeVisible();
        await audit(page, 'worktree');
        await page.keyboard.press('Escape');
        expect(await calls(page, 'list_stashes')).toHaveLength(0);
        await id('sync-dropdown').click();
        await expect(id('git-op-stashes-btn')).toContainText('1');
        expect(await calls(page, 'list_stashes')).toEqual([{ worktreePath: '/repos/alpha' }]);
        await expect(id('sync-open-terminal')).toHaveText('在终端打开');
        await expect(id('sync-open-finder')).toHaveText('在 Finder 显示');
        await capture(page, 'sync');
        await id('git-op-stashes-btn').click();
        await expect(id('stash-row-0')).toContainText('工作区调整');
        await audit(page, 'stash');
        await page.keyboard.press('Escape');
        await id('sync-dropdown').click();
        await id('sync-open-editor').click();
        await expect.poll(() => calls(page, 'open_in_external_tool')).toEqual([{
          targetPath: '/repos/alpha', editorId: 'code', line: null,
        }]);
        await id('sync-dropdown').click();
        await id('git-op-force-push-lease').click();
        await expect(id('confirm-modal')).toHaveAttribute('data-confirm-tier', 'strong');
        await expect(id('strong-confirm-impact')).toContainText('--force-with-lease');
        await expect(id('strong-confirm-impact')).toContainText('fork/main');
        await expect(id('strong-confirm-impact')).not.toContainText('origin/');
        await expect(id('confirm-modal-submit')).toBeDisabled();
        await id('strong-confirm-checkbox').check();
        await expect(id('confirm-modal-submit')).toBeEnabled();
        await audit(page, 'lease');
        await id('confirm-modal-cancel').click();
        expect(await calls(page, 'git_push')).toHaveLength(0);
        await menu(page, 'browse_repo_files');
        await expect(id('files-exit')).toContainText('仓库文件 · 返回改动');
        await expect(id('repo-file-src/unchanged.ts')).toBeVisible();
        await audit(page, 'files');
        await id('files-exit').click();
        await id('scope-dropdown').click();
        for (const scope of ['uncommitted', 'branch-base', 'commits', 'refs']) {
          await expect(id('scope-btn-' + scope)).toBeVisible();
        }
        await audit(page, 'scopes');
        await page.keyboard.press('Escape');
        await id('view-options-btn').click();
        await id('layout-btn-unified').click();
        await id('viewmode-btn-single').click();
        await id('toggle-word-wrap').click();
        await id('toggle-collapse-unchanged').click();
        await expect(id('diff-renderer-pierre').first()).toHaveAttribute('data-collapse-unchanged', 'false');
        await expect(id('error-boundary-fallback')).toHaveCount(0);
        await id('toggle-whitespace').click();
        await capture(page, 'options');
        await page.keyboard.press('Escape');
        await menu(page, 'toggle_dirty_filter');
        await expect(id('radar-dirty-only-btn')).toHaveAttribute('aria-pressed', 'true');
        await expect(id('radar-worktree-quiet')).toHaveCount(0);
        await expect(id('workbench-topbar')).toBeVisible();
        await expect(id('radar-worktree-alpha')).toHaveAttribute('aria-current', 'true');
        await menu(page, 'refresh_workspace');
        await expect.poll(() => calls(page, 'refresh_workspace')).toHaveLength(1);
        await menu(page, 'open_preferences');
        await expect(id('preferences-tab-repos')).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tab')).toHaveText(['仓库与监控目录', '外观', '外部编辑器', '运行状态与日志']);
        await capture(page, 'repositories');
        await id('preferences-tab-editor').click();
        await expect(id('default-editor-saved')).toHaveText('Visual Studio Code');
        await capture(page, 'editor');
        await page.keyboard.press('Escape');
        await expect(id('preferences-modal')).toHaveCount(0);
        await menu(page, 'open_diagnostics');
        await expect(id('preferences-tab-diagnostics')).toHaveAttribute('aria-selected', 'true');
        await expect(id('diagnostics-memory-pill')).toHaveText('187.0 MB');
        await capture(page, 'diagnostics');
        await page.keyboard.press('Escape');
        await page.reload();
        await expect(id('workbench-topbar')).toBeVisible();
        await expect(id('radar-worktree-alpha')).toHaveAttribute('aria-current', 'true');
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wa-diff:ui-prefs:v2')!))).toMatchObject({
          layout: 'unified', viewMode: 'single', wordWrap: false, collapseUnchanged: false, showWhitespace: true,
        });
        await id('radar-worktree-alpha').click();
        await id('view-options-btn').click();
        await expect(id('layout-btn-unified')).toHaveAttribute('aria-pressed', 'true');
        await expect(id('viewmode-btn-single')).toHaveAttribute('aria-pressed', 'true');
      });


      test('AC-005/006 contextual Discard, Revert and conflict handoff', async ({ page }) => {
        const id = (key: string) => page.getByTestId(key);
        await host(page, 'worktree');
        await id('radar-worktree-alpha').click();
        await id('file-menu-src/cache.ts').click();
        await expect(id('file-history-btn-src/cache.ts')).toHaveText('查看文件历史');
        await audit(page, 'file-menu');
        await id('discard-item-btn-src/cache.ts').click();
        await expect(id('confirm-modal')).toHaveAttribute('data-confirm-kind', 'discard_tracked_file');
        await expect(id('confirm-modal')).toContainText('src/cache.ts');
        await capture(page, 'discard-file');
        await id('confirm-modal-cancel').click();
        await id('hunk-controls-bar-src/cache.ts').getByTestId('discard-hunk-0').click();
        await expect(id('confirm-modal')).toHaveAttribute('data-confirm-kind', 'discard_tracked_hunk');
        await expect(id('confirm-partial-staged-notice')).toContainText('已暂存的 Hunk 会保留');
        await capture(page, 'discard-hunk');
        await id('confirm-modal-cancel').click();
        await id('tree-file-tmp/scratch.ts').click({ button: 'right' });
        await id('discard-item-btn-tmp/scratch.ts').click();
        await expect(id('confirm-modal')).toContainText('tmp/scratch.ts');
        await expect(id('confirm-macos-trash-notice')).toContainText('macOS 废纸篓');
        await id('confirm-modal-cancel').click();
        await expect(id('directory-menu-src')).toHaveCount(0);
        await id('directory-menu-tmp').click();
        await id('discard-directory-tmp').click();
        await expect(id('confirm-modal')).toHaveAttribute('data-confirm-kind', 'discard_untracked_path');
        await expect(id('confirm-modal')).toContainText('未跟踪目录及其全部内容');
        await expect(id('confirm-macos-trash-notice')).toContainText('不会永久删除');
        await capture(page, 'discard-directory');
        await id('confirm-modal-cancel').click();
        for (const command of ['discard_tracked_file', 'discard_tracked_hunk', 'discard_untracked_path']) {
          expect(await calls(page, command)).toHaveLength(0);
        }
        await id('mode-tab-graph').click();
        // Activation opens Commit Inspect (v1). Selection alone shows details.
        await id('graph-row-' + sha).click();
        await expect(id('commit-detail-pane')).toContainText('调整缓存上限');
        await id('commit-detail-file-0').click();
        await expect(id('commit-detail-blame-toggle')).toHaveAttribute('aria-pressed', 'true');
        await id('commit-diff-close').click();
        await id('commit-detail-expand').click();
        await expect(id('scope-dropdown')).toHaveText('Commit ' + sha.slice(0, 8));
        await expect(id('diff-renderer-pierre').first()).toBeVisible();
        expect(await calls(page, 'get_worktree_diff')).toContainEqual(expect.objectContaining({
          scope: { kind: 'commit', sha }, worktreePath: '/repos/alpha',
        }));
        await id('mode-tab-graph').click();
        await id('graph-row-' + sha).focus();
        await expect(id('graph-row-' + sha)).toHaveAttribute('data-selected', 'true');
        await page.keyboard.press('Space');
        await expect(id('commit-detail-pane')).toContainText('调整缓存上限');
        await capture(page, 'graph');
        await id('graph-revert-commit').click();
        await expect(id('confirm-modal')).toHaveAttribute('data-confirm-kind', 'revert_commit');
        await expect(id('confirm-modal')).toContainText(sha);
        await expect(id('confirm-modal')).toContainText('调整缓存上限');
        await expect(id('confirm-modal').locator('input')).toHaveCount(0);
        expect(await calls(page, 'revert_commit')).toHaveLength(0);
        await capture(page, 'revert');
        await id('confirm-modal-submit').click();
        await expect.poll(() => calls(page, 'revert_commit')).toEqual([{ worktreePath: '/repos/alpha', sha }]);
        await id('radar-worktree-stash').click();
        await expect(id('conflict-banner-title')).toContainText('Stash 冲突');
        await expect(id('conflict-abort-btn')).toBeDisabled();
        await expect(id('conflict-open-ide-btn')).toBeEnabled();
        await expect(id('conflict-open-terminal-btn')).toBeEnabled();
        await menu(page, 'toggle_notes');
        await expect(id('notes-drawer')).toBeVisible();
        await capture(page, 'conflict');
        await menu(page, 'toggle_notes');
        await id('view-options-btn').click();
        await id('toggle-file-tree').click();
        await page.keyboard.press('Escape');
        await expect(id('expand-file-tree')).toContainText('展开文件与 Commit');
        await id('expand-file-tree').click();
        await expect(id('diff-file-tree')).toBeVisible();
        await id('view-options-btn').click();
        await id('toggle-file-tree').click();
        await page.keyboard.press('Escape');
        await expect(id('diff-file-tree')).toHaveCount(0);
        await id('radar-worktree-ready').click();
        await expect(id('commit-summary-input')).toHaveValue('Merge branch stable');
        await expect(id('commit-description-input')).toHaveValue('同步配置');
        await expect(id('commit-submit-btn')).toBeEnabled();
        await expect(id('conflict-abort-btn')).toBeEnabled();
        await capture(page, 'ready');
      });
    });
  }
}
