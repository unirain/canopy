import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1024, height: 680 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const path = '/work/project';
    const sha = 'a'.repeat(40);
    const scannedAt = '2026-12-29T12:00:00Z';
    const wt = { id: 'wt', name: 'project', repoId: 'r', repoName: 'project', repoCommonGitDir: path + '/.git',
      path, branch: 'main', isMain: true, isLocalVolume: true, headShortSha: sha.slice(0, 7), dirtyFileCount: 0,
      stagedCount: 0, unstagedCount: 0, untrackedCount: 0, conflictState: { kind: 'none', conflictedFiles: [] } };
    const node = { sha, shortSha: sha.slice(0, 7), parents: [], refs: ['HEAD', 'main'], worktreeNames: [],
      subject: 'Initial commit', authorName: 'Lin', timestamp: 1798275000, isHead: true, isWip: false };
    let next = 0;
    localStorage.setItem('wa-diff:ui-prefs:v2', JSON.stringify({ graphSplitRatio: 0.28 }));
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++next, unregisterCallback() {},
        async invoke(cmd: string, args: { handler: number }) {
          switch (cmd) {
            case 'plugin:event|listen': return args.handler;
            case 'get_workspace_snapshot':
            case 'refresh_workspace': return { roots: [], scannedAt, repos: [{ id: 'r', name: 'project',
              commonGitDir: wt.repoCommonGitDir, rootPath: path, missingOnDisk: false, worktrees: [wt] }] };
            case 'get_commit_graph':
              if (location.search && !sessionStorage.getItem('retry')) throw new Error('读取历史失败');
              return { nodes: location.search ? [] : [node], hasMore: false, nextSkip: 1 };
            case 'get_worktree_diff': return { files: [], commitMeta: node, scopeKey: 'commit:' + sha };
            default: return [];
          }
        },
      },
    });
  });
});

test('the narrowest graph keeps its commit markers round', async ({ page }) => {
  await page.goto('/');
  const markers = page.locator('.wa-graph-row .graph-lanes circle');
  await expect(markers.first()).toBeVisible();
  await page.getByRole('button', { name: '展开提交详情' }).click();
  expect((await page.getByTestId('graph-master-pane').boundingBox())!.width).toBe(240);
  const distortion = await markers.evaluateAll(dots => dots.map(dot => {
    const rect = dot.getBoundingClientRect();
    return Math.abs(rect.width - rect.height);
  }));
  expect(Math.max(...distortion)).toBeLessThan(0.5);
});

test('failed history only reports an empty repository after successful retry', async ({ page }) => {
  await page.goto('/?readError');
  const banner = page.getByTestId('graph-error-banner');
  const empty = page.getByTestId('graph-empty-state');
  await expect(banner).toBeVisible();
  await expect(empty).toHaveCount(0, { timeout: 1000 });
  await page.evaluate(() => sessionStorage.setItem('retry', '1'));
  await banner.getByRole('button', { name: '重试' }).click();
  await expect(banner).toBeHidden();
  await expect(empty).toContainText('仓库还没有提交');
});
