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
      path, branch: 'master', isMain: true, isLocalVolume: true, headShortSha: sha.slice(0, 7), dirtyFileCount: 0,
      stagedCount: 0, unstagedCount: 0, untrackedCount: 0, conflictState: { kind: 'none', conflictedFiles: [] } };
    const names = ['master', 'feature/search', 'fix/cache', 'origin/master', 'origin/feature/search'];
    const nodes = Array.from({ length: 65 }, (_, i) => ({
      sha: i ? i.toString(16).padStart(40, '0') : sha, shortSha: i ? i.toString(16).padStart(8, '0') : 'aaaaaaaa',
      parents: i === 64 ? [] : [(i+1).toString(16).padStart(40, '0')],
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
        async invoke(command: string, args: { handler: number; filter: unknown }) {
          switch (command) {
            case 'plugin:event|listen': return args.handler;
            case 'get_workspace_snapshot':
            case 'refresh_workspace': return { roots: [], scannedAt, repos: [{ id: 'r', name: 'core-ai',
              commonGitDir: wt.repoCommonGitDir, rootPath: path, missingOnDisk: false, worktrees: [wt] }] };
            case 'list_branches': return names.map(name => ({ name, isRemote: name.startsWith('origin/') }));
            case 'get_commit_graph':
              sessionStorage.setItem('lastGraphRequest', JSON.stringify(args.filter));
              return { nodes, hasMore: false, nextSkip: nodes.length };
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
  await expect(scope).toContainText('全部分支', { timeout: 2000 });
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
  await expect.poll(request).toEqual({ skip: 0, limit: 200, author: 'Alex' });
  await id('graph-clear-filters').click();
  await expect.poll(request).toEqual({ skip: 0, limit: 200 });
});
