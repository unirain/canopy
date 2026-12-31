import { expect, test } from '@playwright/test';

// Match the 420-line case from the WebKit release audit. Only IPC is simulated.
for (const view of ['continuous', 'single', 'graph']) {
  test('UX v3 End reaches the final wrapped row on the first press in ' + view, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', e => { if (e.type() === 'error') errors.push(e.text()); });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript((mode) => {
      localStorage.setItem('wa-diff:ui-prefs:v2', JSON.stringify({
        layout: 'split', viewMode: mode === 'single' ? mode : 'continuous', wordWrap: true, diffBlameEnabled: true,
      }));
      const sha = 'a'.repeat(40);
      const parent = 'b'.repeat(40);
      const date = '2026-12-29T01:00:00Z';
      const wt = {
        id: 'wt', repoId: 'r', repoName: 'alpha', repoCommonGitDir: '/work/alpha/.git', name: 'alpha',
        path: '/work/alpha', isMain: true, branch: 'main', headShortSha: sha.slice(0, 7), isLocalVolume: true,
        dirtyFileCount: 1, stagedCount: 0, unstagedCount: 1, untrackedCount: 0, insertions: 105, deletions: 105,
        ahead: 0, behind: 0, openNoteCount: 0, outdatedNoteCount: 0, missingOnDisk: false, lastRefreshedAt: date,
        conflictState: { kind: 'none', conflictedFiles: [], readyToComplete: false, canAbort: false },
      };
      const node = { sha, shortSha: sha.slice(0, 7), subject: '修改缓存上限', parents: [parent],
        authorName: 'Lin', authorEmail: 'lin@example.test', timestamp: 1798275000, refs: ['HEAD', 'main'],
        worktreeNames: [], isHead: true, isWip: false };
      const lines = [];
      for (let i = 1; i <= 420; i++) {
        if (i % 4 === 3) {
          lines.push({ kind: 'del', oldLine: i, content: 'const limit' + i + ' = 10;' },
            { kind: 'add', newLine: i, content: 'const limit' + i + ' = 20;' });
        } else {
          lines.push({ kind: 'context', oldLine: i, newLine: i,
            content: 'const value' + i + ' = ' + i + ';' + (i % 4 === 1 ? ' // ' + '滚动复核'.repeat(6) : '') });
        }
      }
      const header = '@@ -1,420 +1,420 @@';
      const file = { repoId: 'r', repoName: 'alpha', repoCommonGitDir: wt.repoCommonGitDir,
        worktreeId: wt.id, worktreeName: wt.name, worktreePath: wt.path, branchOrSha: 'main',
        path: 'cache.ts', status: 'modified', kind: 'text', staged: false, unstaged: true,
        insertions: 105, deletions: 105, lineCount: 420, byteSize: 15600, diffSha256: 'long', viewedStatus: 'unviewed',
        hunks: [{ index: 0, oldStart: 1, newStart: 1, oldLines: 420, newLines: 420, header, lines, staged: false }],
        patchText: ['diff --git a/cache.ts b/cache.ts', '--- a/cache.ts', '+++ b/cache.ts', header,
          ...lines.map(l => (l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ') + l.content), ''].join('\n') };
      let next = 0;
      Object.assign(window, {
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __TAURI_INTERNALS__: {
          transformCallback: () => ++next, unregisterCallback() {},
          async invoke(cmd: string, args: { scope?: { kind: string }; handler?: number }) {
            switch (cmd) {
              case 'plugin:event|listen': return args.handler;
              case 'get_workspace_snapshot':
              case 'refresh_workspace': return { roots: [], scannedAt: date, repos: [{ id: 'r', name: 'alpha',
                commonGitDir: wt.repoCommonGitDir, rootPath: wt.path, missingOnDisk: false, worktrees: [wt] }] };
              case 'get_commit_graph': return { nodes: [node], hasMore: false, nextSkip: 1 };
              case 'get_worktree_diff': {
                const commit = args.scope?.kind === 'commit';
                return { files: [file], scopeKey: commit ? 'commit:' + sha : 'uncommitted',
                  oldRef: parent, newRef: commit ? sha : null, commitMeta: commit ? { ...node, body: '' } : null,
                  totalFiles: 1, totalInsertions: 105, totalDeletions: 105, viewedCount: 0 };
              }
              case 'get_diff_file_blame': return { kind: 'loaded', lines: Array.from({ length: 420 }, (_, i) => ({
                lineNumber: i + 1, author: 'Author ' + (i + 1), timestamp: node.timestamp, summary: node.subject,
                sha, shortSha: node.shortSha, content: '', isUncommitted: false })) };
              default: return [];
            }
          },
        },
      });
    }, view);
    await page.goto('/');
    if (view === 'graph') {
      await page.getByTestId('mode-tab-graph').click();
      await page.getByRole('button', { name: '展开提交详情' }).click();
      await page.getByTestId('commit-detail-file-0').click();
    }
    const host = page.getByTestId('blame-diff-renderer');
    await expect(host.locator('button.blame-cell').first()).toBeVisible();
    const rail = host.locator('xpath=following-sibling::input[1]');
    const position = () => host.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const rows = Array.from(el.querySelectorAll<HTMLElement>('.blame-side[data-side="old"]'))
        .filter(row => row.getBoundingClientRect().top < rect.bottom && row.getBoundingClientRect().bottom > rect.top);
      return { first: rows[0]?.dataset.lineNumber, last: rows.at(-1)?.dataset.lineNumber,
        atStart: el.scrollTop === 0, atEnd: Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1 };
    });
    await expect.poll(position).toMatchObject({ first: '1', atStart: true });
    const toggle = async () => {
      if (view === 'graph') await page.getByTestId('commit-detail-wrap').click();
      else {
        await page.getByTestId('view-options-btn').click();
        await page.getByTestId('toggle-word-wrap').click();
        await page.keyboard.press('Escape');
      }
    };
    for (let pass = 0; pass < 2; pass++) {
      if (pass) {
        await toggle();
        await expect(host).toHaveAttribute('data-wrap', 'false');
        await toggle();
        await page.setViewportSize({ width: 1024, height: 680 });
      }
      await expect(rail).toBeVisible();
      await rail.press('End');
      await expect.poll(position, { timeout: 2500 }).toMatchObject({ last: '420', atEnd: true });
      // A resize may transiently put the estimated bottom in view.
      await page.waitForTimeout(320);
      expect(await position()).toMatchObject({ last: '420', atEnd: true });
      await rail.press('Home');
      await expect.poll(position).toMatchObject({ first: '1', atStart: true });
      await host.hover();
      await page.mouse.wheel(0, 510);
      await expect.poll(position).toMatchObject({ atStart: false, atEnd: false });
      await rail.press('Home');
      await expect.poll(position).toMatchObject({ first: '1', atStart: true });
    }
    expect(errors).toEqual([]);
  });
}
