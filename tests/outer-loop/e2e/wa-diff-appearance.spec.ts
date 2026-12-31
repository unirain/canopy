import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const shots = resolve(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(),
  '../docs/plans/wa-diff-graph-appearance/local/screenshots', process.env.WA_VISUAL_ROUND ?? 'release');
const themes = ['github-light', 'github-dark', 'nord', 'solarized-light', 'catppuccin', 'ide-dark', 'system'];
const ids = ['refs', 'lanes', 'message', 'author', 'changes', 'date', 'sha'];
test.describe('UX appearance', () => {
  test.beforeEach(async ({ page }) => {
    mkdirSync(shots, { recursive: true });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.addInitScript(() => {
      const prefs = 'wa-diff:ui-prefs:v2';
      if (!localStorage.getItem(prefs)) localStorage.setItem(prefs, JSON.stringify({ graphSplitRatio: 0.65 }));
      const date = '2026-12-29T14:32:01Z';
      const sha = '4fac9b61'.repeat(5);
      const tree = (id: string, count: number) => ({
        id, repoId: id, repoName: id, repoCommonGitDir: '/work/' + id + '/.git', name: id, path: '/work/' + id,
        isMain: true, branch: 'master', headShortSha: sha.slice(0, 7), detached: false, unborn: false,
        dirtyFileCount: count, stagedCount: 0, unstagedCount: count, untrackedCount: 0, insertions: count * 4,
        deletions: count, ahead: id === 'core-ai' ? 3 : 0, behind: 0, openNoteCount: 0, outdatedNoteCount: 0,
        conflictState: { kind: 'none', conflictedFiles: [], readyToComplete: false, canAbort: false },
        missingOnDisk: false, isLocalVolume: true, manualRefreshOnly: false, lastRefreshedAt: date,
      });
      const trees = [tree('core-ai', 0), tree('dashboard', 2), tree('infra', 0)];
      const subjects = ['修复工具调用超时后的重试逻辑', 'Merge pull request #87 from feature/cache',
        '缓存模型配置并记录响应耗时', '更新依赖与发布说明', 'Refactor workspace routing', 'Add model selector',
        '统一请求日志格式', '修复离线状态提示', 'Adjust retry delay', 'Initial commit'];
      const nodes = subjects.map((subject, i) => ({
        sha: i ? String(i).repeat(40) : sha, shortSha: i ? String(i).repeat(7) : sha.slice(0, 7),
        parents: i === 1 ? ['2'.repeat(40), '3'.repeat(40)] : i === 2 ? ['4'.repeat(40)] :
          i === subjects.length - 1 ? [] : [String(i + 1).repeat(40)],
        authorName: ['Lin Chen','Mia Zhou','Avery'][i % 3], authorEmail: 'dev@example.test',
        timestamp: 1798512300 - 3600 * i, committedAt: 1798515900 - 3600 * i,
        refs: i === 0 ? ['HEAD', 'master', 'origin/master'] : i === 3 ? ['feature/cache'] : i === 5 ? ['tag: v1.3.0'] : [],
        changes: { insertions: 4 + i, deletions: i + 1, files: 1 }, isHead: i === 0, isWip: false,
        worktreeNames: i === 0 ? ['core-ai'] : [], subject,
      }));
      const text = 'export const timeout = 10;';
      let next = 0;
      Object.assign(window, {
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __TAURI_INTERNALS__: {
          transformCallback() { return ++next; }, unregisterCallback() {},
          async invoke(cmd: string, args: { worktreePath: string; scope: { kind: string; sha: string }; handler: number }) {
            switch (cmd) {
              case 'plugin:event|listen': return args.handler;
              case 'refresh_workspace':
              case 'get_workspace_snapshot': return { roots: [], scannedAt: date, repos: trees.map(wt => ({
                id: wt.id, name: wt.name, rootPath: wt.path, commonGitDir: wt.repoCommonGitDir, worktrees: [wt], missingOnDisk: false,
              })) };
              case 'get_commit_graph': return { nodes, nextSkip: nodes.length, hasMore: false };
              case 'get_worktree_diff': {
                const wt = trees.find(t => t.path === args.worktreePath)!;
                const meta = nodes.find(n => n.sha === args.scope?.sha);
                const file = { repoId: wt.id, repoName: wt.name, repoCommonGitDir: wt.repoCommonGitDir, worktreeId: wt.id,
                  worktreeName: wt.name, worktreePath: wt.path, branchOrSha: wt.branch, path: 'src/config.ts',
                  status: 'modified', kind: 'text', staged: false, unstaged: !meta, editable: !meta,
                  insertions: 1, deletions: 1, lineCount: 1, byteSize: 44, viewedStatus: 'unviewed', diffSha256: 'abc',
                  patchText: 'diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n@@ -1 +1 @@\n-' +
                    text + '\n+export const timeout = 20;\n', hunks: [] };
                const files = meta || wt.dirtyFileCount ? [file] : [];
                return { files, scopeKey: meta ? 'commit:' + meta.sha : 'uncommitted', oldRef: '1'.repeat(40), newRef: meta?.sha,
                  commitMeta: meta && { ...meta, body: '' }, totalFiles: files.length, totalInsertions: files.length,
                  totalDeletions: files.length, viewedCount: 0 };
              }
              case 'get_diff_file_blame': return { kind: 'loaded', lines: [{ lineNumber: 1, sha, shortSha: sha.slice(0,7),
                author: 'Lin Chen', timestamp: 1798515900, summary: subjects[0], content: text, isUncommitted: false }] };
              default: return [];
            }
          },
        },
      });
    });
    await page.goto('/');
  });

  test('clean and dirty entries, manual choice and collapsed filters', async ({ page }) => {
    const id = (key: string) => page.getByTestId(key);
    await expect(id('commit-graph-view')).toBeVisible();
    await expect(id('graph-filter-author')).toBeHidden();
    const toggle = id('graph-advanced-search');
    await toggle.click();
    await id('graph-filter-author').fill('Lin');
    await toggle.click();
    await expect(id('graph-filter-author')).toBeHidden();
    await expect(toggle).toContainText('1');
    await toggle.click();
    await expect(id('graph-filter-author')).toHaveValue('Lin');
    await id('graph-clear-filters').click();
    await expect(id('graph-filter-author')).toHaveValue('');
    await id('radar-worktree-dashboard').click();
    await expect(id('diff-workbench')).toBeVisible();
    await id('mode-tab-graph').click();
    await expect(id('commit-graph-view')).toBeVisible();
    await id('radar-worktree-infra').click();
    await expect(id('commit-graph-view')).toBeVisible();
    await id('mode-tab-diff').click();
    await expect(id('diff-workbench')).toBeVisible();
    await page.reload();
    await expect(id('commit-graph-view')).toBeVisible();
  });

  test('seven ordered columns collapse from the right', async ({ page }) => {
    await page.getByTestId('mode-tab-graph').click();
    const row = page.locator('.wa-graph-row').first();
    await expect(row).toBeVisible();
    const columns = page.locator('.graph-columns > [data-column]');
    await expect(columns).toHaveCount(7);
    await expect(row.locator('.graph-changes')).toContainText('+4');
    await expect(row.locator('.graph-changes')).toContainText('−1');
    await expect(row.locator('.graph-date')).toHaveText(/\d\d:\d\d/);
    await expect(row.locator('.graph-refs')).toContainText('master');
    await row.click();
    const handle = page.getByTestId('graph-splitter');
    for (const [width, count] of [[850,7],[690,6],[550,5],[425,4],[310,3]]) {
      const box = (await handle.boundingBox())!;
      const left = (await page.getByTestId('graph-master-pane').boundingBox())!.x;
      await page.mouse.move(box.x + 3, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(left + width + 3, box.y + 12);
      await page.mouse.up();
      await expect.poll(() => columns.evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().width)
        .map(n => n.getAttribute('data-column')))).toEqual(ids.slice(0, count));
      const fields = row.locator(':scope > [data-column]');
      expect(await fields.evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().width)
        .map(n => n.getAttribute('data-column')))).toEqual(ids.slice(0, count));
      await page.screenshot({ path: resolve(shots, 'graph-' + width + '.png') });
    }
  });

  test('desktop type and theme preview stay in sync with saved choices', async ({ page }) => {
    const id = (key: string) => page.getByTestId(key);
    await id('radar-settings-btn').click();
    await id('preferences-tab-appearance').click();
    await expect(page.locator('body')).toHaveCSS('font-family', /system-ui/);
    await expect(page.locator('body')).toHaveCSS('font-size', '12px');
    await expect(page.locator('.mono').first()).toHaveCSS('font-family', /SFMono-Regular/);
    const colors = new Set<string>();
    for (const theme of themes) {
      await id('theme-' + theme).click();
      await expect(id('theme-' + theme)).toBeChecked();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      if (theme !== 'system') colors.add(await page.locator('.app-sidebar').evaluate(el => getComputedStyle(el).backgroundColor));
      await page.screenshot({ path: resolve(shots, 'settings-' + theme + '.png') });
    }
    expect(colors.size).toBe(6);
    await id('theme-nord').click();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme','nord');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveCSS('color-scheme','dark');
    await id('radar-settings-btn').click();
    await id('preferences-tab-appearance').click();
    await id('theme-system').click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveCSS('color-scheme','dark');
  });
});
