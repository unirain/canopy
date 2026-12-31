import { expect, test } from '@playwright/test';

test('commit details open on demand and leave the full graph and selection intact when closed', async ({ page }) => {
  await page.addInitScript(() => {
    const path = '/work/project';
    const wt = { id: 'wt', name: 'project', repoId: 'repo', repoName: 'project', repoCommonGitDir: path + '/.git',
      path, branch: 'main', isMain: true, isLocalVolume: true, headShortSha: 'aaaaaaa', dirtyFileCount: 0,
      stagedCount: 0, unstagedCount: 0, untrackedCount: 0, conflictState: { kind: 'none', conflictedFiles: [] } };
    const nodes = ['Update cache settings', 'Add cache'].map((subject, i) => ({
      sha: 'ab'[i].repeat(40), shortSha: 'ab'[i].repeat(7), parents: i ? [] : ['b'.repeat(40)],
      refs: i ? [] : ['HEAD', 'main'], worktreeNames: [], subject, authorName: 'Lin', timestamp: 1798275000,
      isHead: !i, isWip: false, changes: { insertions: 4, deletions: 1, files: 1 },
    }));
    let next = 0;
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++next, unregisterCallback() {},
        async invoke(cmd: string, args: { handler: number; scope: { sha: string } }) {
          switch (cmd) {
            case 'plugin:event|listen': return args.handler;
            case 'get_workspace_snapshot':
            case 'refresh_workspace': return { roots: [], scannedAt: '2026-12-29T12:00:00Z', repos: [{ id: 'repo',
              name: wt.name, commonGitDir: wt.repoCommonGitDir, rootPath: path, missingOnDisk: false, worktrees: [wt] }] };
            case 'get_commit_graph': return { nodes, hasMore: false, nextSkip: nodes.length };
            case 'get_worktree_diff': {
              const sha = args.scope.sha;
              sessionStorage.setItem('requestedCommit', sha);
              return { files: [], commitMeta: nodes.find(n => n.sha === sha), scopeKey: 'commit:' + sha };
            }
            default: return [];
          }
        },
      },
    });
  });
  await page.goto('/');
  const id = (name: string) => page.getByTestId(name);
  const head = id('graph-row-' + 'a'.repeat(40));
  const parent = id('graph-row-' + 'b'.repeat(40));
  const pane = id('commit-detail-pane');
  const open = page.getByRole('button', { name: '展开提交详情' });
  const close = page.getByRole('button', { name: '关闭提交详情' });
  const requested = () => page.evaluate(() => sessionStorage.getItem('requestedCommit'));
  const width = async (name: string) => (await id(name).boundingBox())!.width;
  const fullWidth = async () => {
    await expect(pane).toHaveCount(0);
    await expect(id('graph-splitter')).toHaveCount(0);
    await expect(open).toBeEnabled();
    expect(await width('graph-master-pane')).toBe(await width('commit-graph-view'));
    await expect(id('commit-graph-canvas')).toHaveAttribute('data-columns', '7');
  };

  await expect(head).toHaveAttribute('data-selected', 'true');
  await fullWidth();
  await head.press('ArrowDown');
  await expect(parent).toHaveAttribute('data-selected', 'true');
  await page.waitForLoadState('networkidle');
  expect(await requested()).toBeNull();
  await fullWidth();
  await parent.click();
  await expect(pane).toContainText('Add cache');
  await expect.poll(requested).toBe('b'.repeat(40));
  await id('graph-splitter').press('ArrowRight');
  const splitWidth = await width('graph-master-pane');
  expect(splitWidth).toBeLessThan(await width('commit-graph-view'));
  await close.click();
  await fullWidth();
  await expect(parent).toHaveAttribute('data-selected', 'true');
  await open.click();
  await expect(pane).toContainText('Add cache');
  expect(await width('graph-master-pane')).toBe(splitWidth);
  await close.click();
  await head.click();
  await expect(pane).toContainText('Update cache settings');
  await expect.poll(requested).toBe('a'.repeat(40));
  await page.reload();
  await fullWidth();
});
