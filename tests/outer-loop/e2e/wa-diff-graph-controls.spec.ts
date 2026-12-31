import { expect, test, type Page } from '@playwright/test';

const columns = ['refs', 'lanes', 'message', 'author', 'changes', 'date', 'sha'];
const header = (page: Page, key: string) => page.locator('.graph-columns [data-column="' + key + '"]');
const width = async (page: Page, key: string) => (await header(page, key).boundingBox())!.width;

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 860 });
  await page.addInitScript(() => {
    const key = 'wa-diff:ui-prefs:v2';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ graphSplitRatio: .62 }));
    const path = '/work/core-ai';
    const sha = 'a'.repeat(40);
    const scannedAt = '2026-12-30T12:00:00Z';
    const wt = { id: 'wt', name: 'core-ai', repoId: 'r', repoName: 'core-ai', repoCommonGitDir: path + '/.git',
      path, branch: 'master', ahead: 3, isMain: true, isLocalVolume: true, headShortSha: sha.slice(0, 7), dirtyFileCount: 0,
      stagedCount: 0, unstagedCount: 0, untrackedCount: 0, conflictState: { kind: 'none', conflictedFiles: [] } };
    const names = ['master', 'feature/search', 'fix/cache', 'origin/master', 'origin/feature/search'];
    const nodes = Array.from({ length: 401 }, (_, i) => ({
      sha: i ? i.toString(16).padStart(40, '0') : sha, shortSha: i ? i.toString(16).padStart(8, '0') : 'aaaaaaaa',
      parents: i === 400 ? [] : [(i+1).toString(16).padStart(40, '0')],
      subject: i === 0 ? 'feat(search): restore the selected file when switching branches' : 'Update index ' + i,
      timestamp: 1798512300 - 3600 * i, authorName: 'Alex', authorEmail: 'alex@example.test',
      changes: { insertions: 21, deletions: 3, files: 2 }, isHead: i === 0, isWip: false,
      refs: i === 0 ? ['HEAD','master','origin/master'] : [], worktreeNames: [],
    }));
    let next = 0;
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++next, unregisterCallback() {},
        async invoke(command: string, args: { handler: number; name: string; filter: { skip: number; limit: number } }) {
          if (command === 'refresh_workspace' && sessionStorage.getItem('failRefreshOnBranch') === wt.branch) {
            sessionStorage.removeItem('failRefreshOnBranch');
            throw new Error('刷新工作区失败');
          }
          if (command === 'git_push' || command === 'git_pull') {
            sessionStorage.setItem('lastSync', command + ' ' + wt.branch);
          }
          switch (command) {
            case 'plugin:event|listen': return args.handler;
            case 'get_workspace_snapshot':
            case 'refresh_workspace': return { roots: [], scannedAt, repos: [{ id: 'r', name: 'core-ai',
              commonGitDir: wt.repoCommonGitDir, rootPath: path, missingOnDisk: false, worktrees: [{ ...wt }] }] };
            case 'list_branches': return names.map(name => ({
              name, isCurrent: name === wt.branch, isRemote: name.startsWith('origin/'),
            }));
            case 'switch_branch': {
              const outcome = sessionStorage.getItem('heldCheckout');
              if (outcome !== 'rejected') {
                wt.branch = args.name;
                nodes[0].refs = ['HEAD', args.name];
              }
              // HEAD may already have moved while a post-checkout hook is still running.
              if (outcome) {
                sessionStorage.setItem('checkoutStarted', args.name);
                await new Promise<void>(resolve => window.addEventListener('releaseCheckout', () => resolve(), { once: true }));
                if (outcome !== 'success') throw new Error('切换失败');
              }
              return null;
            }
            case 'git_push':
              wt.ahead = 0;
              return null;
            case 'get_commit_graph': {
              sessionStorage.setItem('lastGraphRequest', JSON.stringify(args.filter));
              const { skip, limit } = args.filter;
              const nextSkip = Math.min(skip + limit, nodes.length);
              return { nodes: nodes.slice(skip, nextSkip), hasMore: nextSkip < nodes.length, nextSkip };
            }
            case 'get_worktree_diff': return { files: [], commitMeta: nodes[0], scopeKey: 'commit:' + sha };
            default: return [];
          }
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('.wa-graph-row').first()).toBeVisible();
});

test('graph headers drag, scroll with virtual rows, persist and reset', async ({ page }) => {
  const canvas = page.getByTestId('commit-graph-canvas');
  const grip = page.getByTestId('graph-resize-message');
  await expect(grip).toBeVisible({ timeout: 2000 });
  const start = await width(page, 'message');
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 220, box.y + 10, { steps: 8 });
  await page.mouse.up();
  expect(await width(page, 'message')).toBeCloseTo(start + 220, 0);
  expect(await page.locator('.wa-graph-row .graph-message > span').first()
    .evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await canvas.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect(await canvas.evaluate(el => el.scrollLeft)).toBeGreaterThan(100);
  await page.getByTestId('graph-scroll-viewport').evaluate(el => { el.scrollTop = 1500; });
  // Row 40 is already mounted in the initial overscan. Wait for the new visible rows before measuring.
  await expect(page.getByText('Update index 60', { exact: true })).toBeInViewport();
  await expect(page.locator('[data-commit-sha="' + (40).toString(16).padStart(40,'0') + '"]')).toBeAttached();
  for (const key of columns) {
    const cell = page.locator('.wa-graph-row [data-column="' + key + '"]').first();
    const cellBox = (await cell.boundingBox())!;
    const title = (await header(page, key).boundingBox())!;
    expect(Math.abs(cellBox.x - title.x)).toBeLessThan(1);
    expect(Math.abs(cellBox.width - title.width)).toBeLessThan(1);
  }
  await page.reload();
  expect(await width(page, 'message')).toBeCloseTo(start + 220, 0);
  await grip.dblclick();
  expect(await width(page, 'message')).toBeCloseTo(start, 0);
  for (const key of columns) {
    const slider = page.getByTestId('graph-resize-' + key);
    const before = await width(page, key);
    await slider.press('ArrowRight');
    expect(await width(page, key)).toBeGreaterThan(before);
    await slider.press('Home');
    expect(await width(page, key)).toBeCloseTo(before, 0);
  }
});

test('branch scope switches history without checking out or losing advanced filters', async ({ page }) => {
  const id = (key: string) => page.getByTestId(key);
  const scope = id('graph-scope-trigger');
  const request = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('lastGraphRequest')!));
  await expect(scope).toHaveText('master', { timeout: 2000 });
  await expect.poll(request).toEqual({ skip: 0, limit: 200, worktreePath: '/work/core-ai' });
  await id('graph-advanced-search').click();
  await id('graph-filter-author').fill('Alex');
  await id('graph-advanced-search').click();
  await scope.click();
  await id('graph-scope-worktree').click();
  await expect(scope).toContainText('master');
  await expect.poll(request).toEqual({ skip: 0, limit: 200, author: 'Alex', worktreePath: '/work/core-ai' });
  await scope.click();
  await id('graph-scope-query').fill('FEATURE');
  await expect(page.getByText('fix/cache', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'origin/feature/search', exact: true }).click();
  await expect.poll(request).toEqual({ skip: 0, limit: 200, author: 'Alex', branch: 'origin/feature/search' });
  await expect(scope).toContainText('origin/feature/search');
  await scope.click();
  await page.keyboard.press('Escape');
  await expect(scope).toBeFocused();
  await scope.click();
  await id('graph-scope-all').click();
  await expect(scope).toHaveText('全部分支');
  await expect.poll(request).toEqual({ skip: 0, limit: 200, author: 'Alex' });
  await id('graph-clear-filters').click();
  await expect(scope).toHaveText('master');
  await expect.poll(request).toEqual({ skip: 0, limit: 200, worktreePath: '/work/core-ai' });
});

test('scrolling continues the virtual history without resetting the viewport', async ({ page }) => {
  const viewport = page.getByTestId('graph-scroll-viewport');
  const lastSkip = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('lastGraphRequest')!).skip);
  await expect(page.getByTestId('graph-filter-bar')).not.toContainText(/条提交|再载入/);
  await expect(page.getByTestId('graph-load-more')).toHaveCount(0);
  await expect.poll(lastSkip).toBe(0);
  for (const offset of [200, 400]) {
    const bottom = await viewport.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    await expect.poll(lastSkip).toBe(offset);
    await expect(viewport.locator('[data-commit-sha="' + offset.toString(16).padStart(40, '0') + '"]')).toBeAttached();
    expect(await viewport.evaluate(el => el.scrollTop)).toBe(bottom);
  }
  await viewport.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(page.getByTestId('graph-end-of-history')).toBeInViewport();
  await expect(page.getByTestId('graph-end-of-history')).toHaveText('已到最早的提交');
  await page.getByTestId('graph-scope-trigger').click();
  await page.getByTestId('graph-scope-all').click();
  await expect.poll(lastSkip).toBe(0);
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(0);
});

test('switching branches at the same commit refreshes the toolbar, refs and Push count', async ({ page }) => {
  const id = (key: string) => page.getByTestId(key);
  await expect(id('graph-worktree')).toHaveAttribute('title', /\/work\/core-ai/);
  await expect(id('graph-push')).toContainText('3');
  await id('graph-scope-trigger').click();
  await page.getByRole('button', { name: '切换到 feature/search', exact: true }).click();
  await expect(id('graph-scope-trigger')).toHaveText('feature/search');
  await expect(page.locator('.wa-graph-row .graph-refs').first()).toContainText('feature/search');
  await expect(id('graph-push')).toHaveAttribute('title', /feature\/search/);
  await id('graph-push').click();
  await expect(id('graph-push')).toHaveText('Push');
  await expect(id('graph-fetch')).toBeEnabled();
});

for (const outcome of ['success', 'rejected', 'hook failure']) {
  test(`checkout blocks writes across views and resumes on the confirmed branch (${outcome})`, async ({ page }) => {
    const id = (key: string) => page.getByTestId(key);
    const lastSync = () => page.evaluate(() => sessionStorage.getItem('lastSync'));
    await page.evaluate(result => sessionStorage.setItem('heldCheckout', result), outcome);
    await expect(id('graph-push')).toHaveAttribute('title', 'Push · master');
    await id('graph-scope-trigger').click();
    await page.getByRole('button', { name: '切换到 feature/search', exact: true }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('checkoutStarted'))).toBe('feature/search');
    await expect(id('graph-push')).toBeDisabled();

    await id('mode-tab-diff').click();
    await expect(id('git-op-branches-btn')).not.toContainText('master');
    await expect(id('sync-primary')).toBeDisabled();
    await id('sync-dropdown').click();
    await expect(id('git-op-push')).toBeDisabled();
    await expect(id('git-op-pull')).toBeDisabled();
    await expect(id('git-op-force-push-lease')).toBeDisabled();
    await page.keyboard.press('Escape');

    await id('mode-tab-graph').click();
    await expect(id('graph-push')).toBeDisabled();
    await expect(id('graph-push')).not.toHaveAttribute('title', /master/);
    await id('sync-dropdown').click();
    await expect(id('git-op-pull')).toBeDisabled();
    await expect(id('git-op-force-push-lease')).toBeDisabled();
    await page.keyboard.press('Escape');
    expect(await lastSync()).toBeNull();

    await page.evaluate(() => { window.dispatchEvent(new Event('releaseCheckout')); });
    const branch = outcome === 'rejected' ? 'master' : 'feature/search';
    if (outcome !== 'success') await expect(id('git-ops-diagnostic-banner')).toBeVisible();
    await expect(id('graph-scope-trigger')).toHaveText(branch);
    await expect(id('graph-push')).toHaveAttribute('title', 'Push · ' + branch);
    await expect(id('graph-push')).toBeEnabled();
    await id('mode-tab-diff').click();
    await expect(id('git-op-branches-btn')).toContainText(branch);
    await id('sync-dropdown').click();
    await expect(id('git-op-push')).toBeEnabled();
    await expect(id('git-op-pull')).toBeEnabled();
    await expect(id('git-op-force-push-lease')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(id('sync-primary')).toHaveText('↑ Push 3');
    await id('sync-primary').click();
    await expect.poll(lastSync).toBe('git_push ' + branch);
  });
}

test('a failed refresh after checkout blocks Push and Pull until retry confirms the branch', async ({ page }) => {
  const id = (key: string) => page.getByTestId(key);
  const lastSync = () => page.evaluate(() => sessionStorage.getItem('lastSync'));
  await page.evaluate(() => sessionStorage.setItem('failRefreshOnBranch', 'feature/search'));
  await expect(id('graph-push')).toHaveAttribute('title', 'Push · master');
  await id('graph-scope-trigger').click();
  await page.getByRole('button', { name: '切换到 feature/search', exact: true }).click();
  await expect(page.locator('.wa-graph-row .graph-refs').first()).toContainText('feature/search');
  await expect(id('graph-branch-retry')).toBeEnabled();
  await expect(id('graph-push')).toBeDisabled();
  await expect(id('graph-push')).not.toHaveAttribute('title', /master/);
  await id('sync-dropdown').click();
  await expect(id('git-op-pull')).toBeDisabled();
  await expect(id('git-op-force-push-lease')).toBeDisabled();
  await page.keyboard.press('Escape');

  await id('mode-tab-diff').click();
  await expect(id('sync-primary')).toHaveText('Fetch');
  await id('sync-dropdown').click();
  await expect(id('git-op-push')).toBeDisabled();
  await expect(id('git-op-pull')).toBeDisabled();
  await expect(id('git-op-force-push-lease')).toBeDisabled();
  await page.keyboard.press('Escape');
  await id('mode-tab-graph').click();
  await expect(id('graph-push')).toBeDisabled();
  expect(await lastSync()).toBeNull();

  await id('graph-branch-retry').click();
  await expect(id('graph-scope-trigger')).toHaveText('feature/search');
  await expect(id('graph-push')).toHaveAttribute('title', 'Push · feature/search');
  await id('sync-dropdown').click();
  await expect(id('git-op-pull')).toBeEnabled();
  await page.keyboard.press('Escape');
  await id('graph-push').click();
  await expect.poll(lastSync).toBe('git_push feature/search');
  await expect(id('graph-push')).toHaveText('Push');
});
