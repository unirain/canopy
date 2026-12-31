import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const repo = (name: string) => {
      const path = '/work/' + name;
      const wt = { id: name, repoId: name, name, repoName: name, repoCommonGitDir: path + '/.git',
        path, branch: 'main', ahead: 0, behind: 2, isMain: true, isLocalVolume: true, headShortSha: 'aaaaaaa',
        dirtyFileCount: 0, stagedCount: 0, unstagedCount: 0, untrackedCount: 0, openNoteCount: 0, outdatedNoteCount: 0,
        conflictState: { kind: 'none', conflictedFiles: [] } };
      return { id: name, name, commonGitDir: wt.repoCommonGitDir, rootPath: path, worktrees: [wt] };
    };
    const repos = ['core-ai', 'dashboard', '数据工具'].map(repo);
    const sha = (i: number) => (0xaaaaaaa - i * 13917).toString(16).padEnd(40, '0');
    const subjects = ['Fix cache invalidation when changing the active workspace', 'Merge feature/search into main',
      'Add workspace search', 'Reuse the selected file after a refresh', 'Update release notes', 'Initial commit'];
    const nodes = subjects.map((subject, i) => ({
      sha: sha(i), shortSha: sha(i).slice(0, 7), subject, isHead: !i, isWip: false,
      parents: i === 1 ? [sha(3), sha(2)] : i === 5 ? [] : [sha(i + 1)],
      refs: !i ? ['HEAD', 'main', 'origin/main'] : i === 2 ? ['feature/search'] : i === 4 ? ['tag: v1.0'] : [],
      worktreeNames: [], timestamp: 1798512300 - 3600 * i, authorName: i % 2 ? 'Lin' : 'Alex',
      authorEmail: 'dev@example.test', changes: { insertions: 18, deletions: 4, files: 4 },
    }));
    let next = 0;
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++next, unregisterCallback() {},
        async invoke(cmd: string, args: { handler: number; scope: { sha: string }; filter: object }) {
          switch (cmd) {
            case 'plugin:event|listen': return args.handler;
            case 'get_workspace_snapshot':
            case 'refresh_workspace': return { roots: [], repos, scannedAt: '2026-12-30T12:00:00Z' };
            case 'list_branches': return ['main', 'feature/search', 'fix/scroll', 'origin/main'].map(name =>
              ({ name, isCurrent: name === 'main', isRemote: name.startsWith('origin/') }));
            case 'switch_branch': sessionStorage.setItem('switched', 'yes'); return null;
            case 'get_commit_graph':
              sessionStorage.setItem('filter', JSON.stringify(args.filter));
              return { nodes, hasMore: false, nextSkip: nodes.length };
            case 'get_worktree_diff': {
              const commitMeta = nodes.find(n => n.sha === args.scope.sha)!;
              const paths = ['src/cache/client.ts', 'src/cache/store.ts', 'src/view/panel.tsx', 'README.md'];
              const files = paths.map((path, index) => ({
                path, repoName: 'core-ai', worktreePath: '/work/core-ai', kind: index === 2 ? 'binary' : 'text',
                status: ['modified', 'added', 'deleted', 'modified'][index], insertions: index + 1, deletions: 1,
                hunks: [], diffSha256: path, patchText: '@@ -1 +1 @@\n-old\n+updated ' + path + '\n',
              }));
              return { files, commitMeta, scopeKey: 'commit:' + args.scope.sha,
                oldRef: commitMeta.parents[0], newRef: commitMeta.sha };
            }
            case 'get_diff_file_blame':
              sessionStorage.setItem('blame', 'yes');
              return { kind: 'loaded', lines: [] };
            default: return [];
          }
        },
      },
    });
  });
  await page.goto('/');
  // The localized ordering may put the Chinese name first.
  await page.getByTestId('radar-worktree-core-ai').click();
});

test('commit files stay separate from the editor and restore focus on close', async ({ page }) => {
  const id = (key: string) => page.getByTestId(key);
  const pane = id('commit-detail-pane');
  const file = id('commit-detail-file-0');
  const modal = id('commit-diff-dialog');
  await page.locator('.wa-graph-row').first().click();
  await expect(file).toContainText('client.ts');
  await expect(pane.getByTestId('commit-detail-preview')).toHaveCount(0);
  await expect(id('commit-detail-blame-toggle')).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('blame'))).toBeNull();
  const folder = id('commit-detail-dir-src/cache');
  await folder.click();
  await expect(file).toBeHidden();
  await folder.click();
  await file.click();
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('updated src/cache/client.ts');
  await expect(pane).not.toContainText('updated src/cache/client.ts');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('blame'))).toBe('yes');
  await id('commit-diff-next').click();
  await expect(modal).toContainText('updated src/cache/store.ts');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(id('commit-detail-file-1')).toBeFocused();
  await id('commit-detail-file-2').press('Enter');
  await expect(modal.getByTestId('fallback-card-binary')).toBeVisible();
  await id('commit-diff-close').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.wa-graph-row').first()).toHaveAttribute('data-selected', 'true');
  await id('commit-detail-close').click();
  await expect(id('commit-detail-open').locator('.repo-glyph')).toHaveText('CA');
  await id('commit-detail-open').click();
  await expect(file).toBeVisible();
  await expect(modal).toHaveCount(0);
});

test('repository icons stay consistent in the compact sidebar and ref browsing only filters history', async ({ page }) => {
  const id = (key: string) => page.getByTestId(key);
  const badge = id('radar-project-core-ai').locator('.repo-glyph');
  await expect(badge).toHaveText('CA');
  const color = await badge.evaluate(el => getComputedStyle(el).backgroundColor);
  await id('graph-ref-search').fill('feature');
  await id('graph-tree-branch-feature/search').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('filter')!)))
    .toMatchObject({ branch: 'feature/search' });
  expect(await page.evaluate(() => sessionStorage.getItem('switched'))).toBeNull();
  const width = async () => (await id('radar-sidebar').boundingBox())!.width;
  const before = await width();
  await id('radar-collapse').click();
  await expect(id('radar-repo-core-ai')).toBeVisible();
  expect(await width()).toBeLessThan(before / 2);
  expect(await id('radar-repo-core-ai').locator('.repo-glyph').evaluate(el => getComputedStyle(el).backgroundColor)).toBe(color);
  await id('radar-repo-dashboard').click();
  await expect(id('graph-worktree')).toHaveText('dashboard');
  await page.reload();
  await expect(id('radar-repo-dashboard')).toHaveAttribute('aria-current', 'true');
  await id('radar-expand').click();
  await expect(id('radar-worktree-dashboard')).toHaveAttribute('aria-current', 'true');
});
