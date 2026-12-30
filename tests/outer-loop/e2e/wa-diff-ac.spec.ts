import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(
  execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(),
  '../.codex/tickets/reviews/screenshots'
);

function ensureScreenshotDir(): void {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

function screenshotPath(name: string): string {
  ensureScreenshotDir();
  return path.join(SCREENSHOT_DIR, `wa-diff-ux-v3-outer-loop-regression-${name}.png`);
}

interface E2eHarnessOptions {
  failFirstTreeWithMalformedRender?: boolean;
  failCommitWithHook?: boolean;
  failInlineSaveWithConflict?: boolean;
  viewedEngineVolume?: 'local' | 'nonlocal';
}

type Availability = 'present' | 'missing' | 'overflow';
declare global {
  interface Window {
    safetyTest: {
      calls: { cmd: string; args?: Record<string, unknown> }[];
      upstream?: string;
      forkTip: string;
      editEngineOnDisk: () => void;
      notify: (state: Availability | 'rescan') => number;
    };
  }
}

/**
 * Installs a stateful Tauri IPC bridge in the live WebKit browser context so the real Vite +
 * React 19 + `@pierre/diffs` Shiki Worker + CodeMirror 6 + Canvas Commit Graph bundle executes
 * full cross-feature journeys end-to-end with zero production code modifications.
 */
async function installStatefulTauriBridge(
  page: Page,
  options: E2eHarnessOptions = {}
): Promise<void> {
  await page.addInitScript((opts: E2eHarnessOptions) => {
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listeners = new Map<
      string,
      Map<number, (event: { event: string; id: number; payload: unknown }) => void>
    >();
    let nextCbId = 1;
    let nextEventId = 1;

    let defaultEditorId = 'vscode';
    let missingRelocated = false;
    let engineStaged = false;
    let engineChanged = false;
    const factorLine = () => `  const factor = ${engineChanged ? 9 : 2};`;
    const engineContent = () =>
      `export function runEngine(input: number): number {\n${factorLine()}\n  return input * factor;\n}\n`;
    const scanTime = () => engineChanged ? '2026-12-26T09:41:00Z' : '2026-12-26T09:40:00Z';
    let commitAttempts = 0;
    let inlineSaveAttempts = 0;
    let availability: Availability = 'present';
    const removedRepos = new Set<string>();
    const removedRoots = new Set<string>();
    const crashStorageKey = '__wa_diff_outer_e2e_crashed_once__';

    const makeWorktrees = () => {
      const wtAlphaMain = {
        id: 'wt-alpha-main',
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        name: 'alpha',
        path: '/Users/lim/code/alpha',
        isMain: true,
        branch: 'feat/review-v1',
        headShortSha: 'a1b2c3d',
        detached: false,
        unborn: false,
        dirtyFileCount: 6,
        stagedCount: engineStaged ? 2 : 1,
        unstagedCount: 5,
        untrackedCount: 1,
        insertions: 48,
        deletions: 12,
        ahead: 2,
        behind: 1,
        openNoteCount: annotations.filter(
          (a) => a.worktreePath === '/Users/lim/code/alpha' && a.status === 'open'
        ).length,
        outdatedNoteCount: annotations.filter(
          (a) => a.worktreePath === '/Users/lim/code/alpha' && a.status === 'outdated'
        ).length,
        conflictState: {
          kind: 'none',
          conflictedFiles: [],
          readyToComplete: false,
          canAbort: false,
        },
        missingOnDisk: false,
        isLocalVolume: opts.viewedEngineVolume !== 'nonlocal',
        manualRefreshOnly: opts.viewedEngineVolume === 'nonlocal',
        hasSubmodules: true,
        lastRefreshedAt: scanTime(),
      };

      const wtAlphaDetached = {
        id: 'wt-alpha-detached',
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        name: 'alpha-detached',
        path: '/Users/lim/worktrees/alpha-detached',
        isMain: false,
        headShortSha: '9f8e7d6',
        detached: true,
        unborn: false,
        dirtyFileCount: 1,
        stagedCount: 0,
        unstagedCount: 1,
        untrackedCount: 0,
        insertions: 6,
        deletions: 2,
        ahead: 0,
        behind: 0,
        openNoteCount: annotations.filter(
          (a) =>
            a.worktreePath === '/Users/lim/worktrees/alpha-detached' && a.status === 'open'
        ).length,
        outdatedNoteCount: 0,
        conflictState: {
          kind: 'none',
          conflictedFiles: [],
          readyToComplete: false,
          canAbort: false,
        },
        missingOnDisk: false,
        isLocalVolume: true,
        manualRefreshOnly: false,
        hasSubmodules: false,
        lastRefreshedAt: '2026-12-26T09:40:00Z',
      };

      const wtMergeConflict = {
        id: 'wt-merge-conflict',
        repoId: 'repo-beta',
        repoCommonGitDir: '/Users/lim/code/beta/.git',
        repoName: 'beta',
        name: 'beta-merge',
        path: '/Users/lim/code/beta',
        isMain: true,
        branch: 'feat/merge-sync',
        headShortSha: '4455667',
        detached: false,
        unborn: false,
        dirtyFileCount: 1,
        stagedCount: 0,
        unstagedCount: 1,
        untrackedCount: 0,
        insertions: 4,
        deletions: 4,
        ahead: 1,
        behind: 2,
        openNoteCount: 0,
        outdatedNoteCount: 0,
        conflictState: {
          kind: 'merge',
          conflictedFiles: ['src/router.ts'],
          readyToComplete: false,
          preparedMessage: "Merge branch 'origin/feat/merge-sync' into feat/merge-sync",
          canAbort: true,
        },
        missingOnDisk: false,
        isLocalVolume: true,
        manualRefreshOnly: false,
        hasSubmodules: false,
        lastRefreshedAt: '2026-12-26T09:40:00Z',
      };

      const wtStashConflict = {
        id: 'wt-stash-conflict',
        repoId: 'repo-beta',
        repoCommonGitDir: '/Users/lim/code/beta/.git',
        repoName: 'beta',
        name: 'beta-stash-wt',
        path: '/Users/lim/worktrees/beta-stash-wt',
        isMain: false,
        branch: 'feat/stash-apply',
        headShortSha: '778899a',
        detached: false,
        unborn: false,
        dirtyFileCount: 1,
        stagedCount: 0,
        unstagedCount: 1,
        untrackedCount: 0,
        insertions: 3,
        deletions: 1,
        ahead: 0,
        behind: 0,
        openNoteCount: 0,
        outdatedNoteCount: 0,
        conflictState: {
          kind: 'stash',
          conflictedFiles: ['src/cache.ts'],
          readyToComplete: false,
          canAbort: false,
        },
        missingOnDisk: false,
        isLocalVolume: false,
        manualRefreshOnly: true,
        hasSubmodules: false,
        lastRefreshedAt: '2026-12-26T09:40:00Z',
      };

      const wtMoved = {
        id: 'wt-gamma-moved',
        repoId: 'repo-gamma',
        repoCommonGitDir: missingRelocated
          ? '/Users/lim/code/gamma-relocated/.git'
          : '/Users/lim/code/gamma-old/.git',
        repoName: missingRelocated ? 'gamma-relocated' : 'gamma-old',
        name: missingRelocated ? 'gamma-relocated' : 'gamma-old',
        path: missingRelocated ? '/Users/lim/code/gamma-relocated' : '/Users/lim/code/gamma-old',
        isMain: true,
        branch: 'main',
        headShortSha: '1122334',
        detached: false,
        unborn: false,
        dirtyFileCount: 0,
        stagedCount: 0,
        unstagedCount: 0,
        untrackedCount: 0,
        insertions: 0,
        deletions: 0,
        ahead: 0,
        behind: 0,
        openNoteCount: 0,
        outdatedNoteCount: 0,
        conflictState: {
          kind: 'none',
          conflictedFiles: [],
          readyToComplete: false,
          canAbort: false,
        },
        missingOnDisk: !missingRelocated,
        isLocalVolume: true,
        manualRefreshOnly: false,
        hasSubmodules: false,
        lastRefreshedAt: '2026-12-26T09:40:00Z',
      };

      return { wtAlphaMain, wtAlphaDetached, wtMergeConflict, wtStashConflict, wtMoved };
    };

    const viewedMap: Record<string, 'unviewed' | 'viewed' | 'stale'> = {
      '/Users/lim/code/alpha::uncommitted::src/engine.ts': opts.viewedEngineVolume ? 'viewed' : 'unviewed',
      '/Users/lim/code/alpha::uncommitted::src/utils.ts': 'stale',
      '/Users/lim/worktrees/alpha-detached::uncommitted::src/worker.ts': 'viewed',
    };

    const annotations = [
      {
        id: 'ann-outdated-1',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        scopeKey: 'uncommitted',
        filePath: 'src/utils.ts',
        side: 'new',
        startLine: 2,
        endLine: 3,
        snippetText: 'export const timeoutMs = 2000;',
        snippetHash: 'hash-old',
        bodyMarkdown: 'Previous snippet changed externally; verify timeout.',
        status: 'outdated',
        createdAt: '2026-12-26T08:00:00Z',
        updatedAt: '2026-12-26T08:15:00Z',
      },
      {
        id: 'ann-detached-1',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreePath: '/Users/lim/worktrees/alpha-detached',
        worktreeName: 'alpha-detached',
        branchOrSha: '9f8e7d6',
        scopeKey: 'uncommitted',
        filePath: 'src/worker.ts',
        side: 'new',
        startLine: 1,
        endLine: 2,
        snippetText: 'export function poll() { return true; }',
        snippetHash: 'hash-det',
        bodyMarkdown: 'Check detached HEAD retry jitter.',
        status: 'open',
        createdAt: '2026-12-26T08:30:00Z',
        updatedAt: '2026-12-26T08:30:00Z',
      },
    ];

    const enginePatch = () => [
      'diff --git a/src/engine.ts b/src/engine.ts',
      '--- a/src/engine.ts',
      '+++ b/src/engine.ts',
      '@@ -1,3 +1,4 @@',
      ' export function runEngine(input: number): number {',
      '-  return input + 1;',
      '+' + factorLine(),
      '+  return input * factor;',
      ' }',
      '@@ -12,3 +13,4 @@',
      ' export function stopEngine(): boolean {',
      '-  return false;',
      '+  return true;',
      '+  // clean shutdown',
      ' }',
      '',
    ].join('\n');

    const utilsPatch = [
      'diff --git a/src/utils.ts b/src/utils.ts',
      '--- a/src/utils.ts',
      '+++ b/src/utils.ts',
      '@@ -1,3 +1,3 @@',
      ' export const appName = "wa-diff";',
      '-export const timeoutMs = 1500;',
      '+export const timeoutMs = 2000;',
      ' export const maxWorkers = 8;',
      '',
    ].join('\n');

    const workerPatch = [
      'diff --git a/src/worker.ts b/src/worker.ts',
      '--- a/src/worker.ts',
      '+++ b/src/worker.ts',
      '@@ -1,3 +1,4 @@',
      ' export function poll() {',
      '+  // detached worktree edit',
      '   return true;',
      ' }',
      '',
    ].join('\n');

    const makeAlphaFiles = (scopeKey: string) => [
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'src/engine.ts',
        status: 'modified',
        kind: 'text',
        staged: engineStaged,
        unstaged: !engineStaged,
        insertions: 4,
        deletions: 2,
        byteSize: 412,
        lineCount: 16,
        diffSha256: engineChanged ? 'sha-engine-v2' : 'sha-engine-v1',
        patchText: enginePatch(),
        oldContent:
          'export function runEngine(input: number): number {\n  return input + 1;\n}\n',
        newContent: engineContent(),
        hunks: [
          {
            index: 0,
            header: '@@ -1,3 +1,4 @@',
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 4,
            staged: engineStaged,
            lines: [
              {
                kind: 'context',
                oldLine: 1,
                newLine: 1,
                content: 'export function runEngine(input: number): number {',
              },
              { kind: 'del', oldLine: 2, content: '  return input + 1;' },
              { kind: 'add', newLine: 2, content: factorLine() },
              { kind: 'add', newLine: 3, content: '  return input * factor;' },
              { kind: 'context', oldLine: 3, newLine: 4, content: '}' },
            ],
          },
          {
            index: 1,
            header: '@@ -12,3 +13,4 @@',
            oldStart: 12,
            oldLines: 3,
            newStart: 13,
            newLines: 4,
            staged: engineStaged,
            lines: [
              {
                kind: 'context',
                oldLine: 12,
                newLine: 13,
                content: 'export function stopEngine(): boolean {',
              },
              { kind: 'del', oldLine: 13, content: '  return false;' },
              { kind: 'add', newLine: 14, content: '  return true;' },
              { kind: 'add', newLine: 15, content: '  // clean shutdown' },
              { kind: 'context', oldLine: 14, newLine: 16, content: '}' },
            ],
          },
        ],
        viewedStatus:
          viewedMap[`/Users/lim/code/alpha::${scopeKey}::src/engine.ts`] ?? 'unviewed',
        editable: scopeKey === 'uncommitted',
      },
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'src/utils.ts',
        status: 'modified',
        kind: 'text',
        staged: true,
        unstaged: false,
        insertions: 1,
        deletions: 1,
        byteSize: 180,
        lineCount: 4,
        diffSha256: 'sha-utils-v2',
        patchText: utilsPatch,
        hunks: [
          {
            index: 0,
            header: '@@ -1,3 +1,3 @@',
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 3,
            staged: true,
            lines: [
              { kind: 'context', oldLine: 1, newLine: 1, content: 'export const appName = "wa-diff";' },
              { kind: 'del', oldLine: 2, content: 'export const timeoutMs = 1500;' },
              { kind: 'add', newLine: 2, content: 'export const timeoutMs = 2000;' },
              { kind: 'context', oldLine: 3, newLine: 3, content: 'export const maxWorkers = 8;' },
            ],
          },
        ],
        viewedStatus:
          viewedMap[`/Users/lim/code/alpha::${scopeKey}::src/utils.ts`] ?? 'stale',
        editable: scopeKey === 'uncommitted',
      },
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'assets/huge-dump.log',
        status: 'modified',
        kind: 'large',
        staged: false,
        unstaged: true,
        insertions: 12000,
        deletions: 0,
        byteSize: 2_621_440,
        lineCount: 12000,
        diffSha256: 'sha-large',
        hunks: [],
        viewedStatus: 'unviewed',
        editable: false,
        readOnlyReason: 'File exceeds 2 MB safe inline edit limit',
      },
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'assets/model.bin',
        status: 'modified',
        kind: 'binary',
        staged: false,
        unstaged: true,
        insertions: 0,
        deletions: 0,
        byteSize: 4096,
        lineCount: 0,
        diffSha256: 'sha-bin',
        hunks: [],
        viewedStatus: 'unviewed',
        editable: false,
        readOnlyReason: 'Binary file is read-only',
      },
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'links/config-link.json',
        status: 'modified',
        kind: 'symlink',
        staged: false,
        unstaged: true,
        insertions: 0,
        deletions: 0,
        byteSize: 24,
        lineCount: 1,
        diffSha256: 'sha-sym',
        symlinkTarget: '../shared/config.json',
        hunks: [],
        viewedStatus: 'unviewed',
        editable: false,
        readOnlyReason: 'Symlinks are strictly read-only',
      },
      {
        repoId: 'repo-alpha',
        repoCommonGitDir: '/Users/lim/code/alpha/.git',
        repoName: 'alpha',
        worktreeId: 'wt-alpha-main',
        worktreePath: '/Users/lim/code/alpha',
        worktreeName: 'alpha',
        branchOrSha: 'feat/review-v1',
        path: 'deps/core-sub',
        status: 'submodule',
        kind: 'submodule',
        staged: false,
        unstaged: true,
        insertions: 0,
        deletions: 0,
        byteSize: 0,
        lineCount: 0,
        diffSha256: 'sha-sub',
        submoduleStatus: 'Dirty working tree (read-only indicator)',
        hunks: [],
        viewedStatus: 'unviewed',
        editable: false,
        readOnlyReason: 'Submodules are read-only in v1 (BR-006)',
      },
    ];

    const makeDetachedWorkerFile = () => ({
      repoId: 'repo-alpha',
      repoCommonGitDir: '/Users/lim/code/alpha/.git',
      repoName: 'alpha',
      worktreeId: 'wt-alpha-detached',
      worktreePath: '/Users/lim/worktrees/alpha-detached',
      worktreeName: 'alpha-detached',
      branchOrSha: '9f8e7d6',
      path: 'src/worker.ts',
      status: 'modified',
      kind: 'text',
      staged: false,
      unstaged: true,
      insertions: 1,
      deletions: 0,
      byteSize: 120,
      lineCount: 4,
      diffSha256: 'sha-worker',
      patchText: workerPatch,
      hunks: [
        {
          index: 0,
          header: '@@ -1,3 +1,4 @@',
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 4,
          staged: false,
          lines: [
            { kind: 'context', oldLine: 1, newLine: 1, content: 'export function poll() {' },
            { kind: 'add', newLine: 2, content: '  // detached worktree edit' },
            { kind: 'context', oldLine: 2, newLine: 3, content: '  return true;' },
            { kind: 'context', oldLine: 3, newLine: 4, content: '}' },
          ],
        },
      ],
      viewedStatus:
        viewedMap['/Users/lim/worktrees/alpha-detached::uncommitted::src/worker.ts'] ?? 'viewed',
      editable: true,
    });

    const makeBetaRouterFile = () => ({
      repoId: 'repo-beta',
      repoCommonGitDir: '/Users/lim/code/beta/.git',
      repoName: 'beta',
      worktreeId: 'wt-merge-conflict',
      worktreePath: '/Users/lim/code/beta',
      worktreeName: 'beta-merge',
      branchOrSha: 'feat/merge-sync',
      path: 'src/router.ts',
      status: 'conflicted',
      kind: 'text',
      staged: false,
      unstaged: true,
      insertions: 4,
      deletions: 4,
      byteSize: 220,
      lineCount: 10,
      diffSha256: 'sha-router',
      patchText: [
        'diff --git a/src/router.ts b/src/router.ts',
        '--- a/src/router.ts',
        '+++ b/src/router.ts',
        '@@ -1,1 +1,4 @@',
        ' export const route = "/api";',
        '+<<<<<<< HEAD',
        '+export const version = 2;',
        '+>>>>>>> origin/feat/merge-sync',
        '',
      ].join('\n'),
      hunks: [],
      viewedStatus: 'unviewed',
      editable: true,
    });

    const editors = [
      {
        id: 'intellij-idea',
        name: 'IntelliJ IDEA',
        appPath: '/Applications/IntelliJ IDEA.app',
        cliPath: '/Applications/IntelliJ IDEA.app/Contents/MacOS/idea',
        kind: 'editor',
        available: true,
      },
      {
        id: 'vscode',
        name: 'Visual Studio Code',
        appPath: '/Applications/Visual Studio Code.app',
        cliPath: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
        kind: 'editor',
        available: true,
      },
      {
        id: 'iterm2',
        name: 'iTerm 2',
        appPath: '/Users/lim/Applications/iTerm.app',
        kind: 'terminal',
        available: true,
      },
      {
        id: 'finder',
        name: 'Finder',
        appPath: '/System/Library/CoreServices/Finder.app',
        kind: 'finder',
        available: true,
      },
    ];

    const graphNodesPage1 = [
      {
        sha: 'wip-local-changes',
        shortSha: 'WIP',
        parents: ['a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'],
        authorName: 'Working Tree',
        authorEmail: 'wip@wa-diff.local',
        timestamp: 1798278000,
        subject: 'Uncommitted changes (6 dirty files)',
        refs: ['WIP'],
        worktreeNames: ['alpha'],
        isHead: false,
        isWip: true,
      },
      {
        sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        shortSha: 'a1b2c3d',
        parents: ['b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3'],
        authorName: 'Alice Reviewer',
        authorEmail: 'alice@wa-diff.local',
        timestamp: 1798275000,
        subject: 'feat(engine): double engine factor',
        refs: ['HEAD', 'feat/review-v1', 'tag: v1.0.0'],
        worktreeNames: ['alpha'],
        isHead: true,
        isWip: false,
      },
      {
        sha: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
        shortSha: 'b2c3d4e',
        parents: ['c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4'],
        authorName: 'Bob Maintainer',
        authorEmail: 'bob@wa-diff.local',
        timestamp: 1798270000,
        subject: 'fix(utils): raise timeout to 2000ms',
        refs: ['main', 'origin/main'],
        worktreeNames: ['alpha-detached'],
        isHead: false,
        isWip: false,
      },
    ];

    const graphNodesPage2 = [
      {
        sha: 'c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
        shortSha: 'c3d4e5f',
        parents: [],
        authorName: 'Alice Reviewer',
        authorEmail: 'alice@wa-diff.local',
        timestamp: 1798260000,
        subject: 'chore: initial repository scaffold',
        refs: [],
        worktreeNames: [],
        isHead: false,
        isWip: false,
      },
    ];

    const buildWorkspaceSnapshot = () => {
      const { wtAlphaMain, wtAlphaDetached, wtMergeConflict, wtStashConflict, wtMoved } =
        makeWorktrees();
      wtAlphaMain.missingOnDisk = availability === 'missing';
      return {
        roots: [
          {
            id: 'root-code',
            path: '/Users/lim/code',
            label: 'Code',
            addedAt: '2026-12-25T10:00:00Z',
          },
        ].filter(root => !removedRoots.has(root.id)),
        repos: [
          {
            id: 'repo-alpha',
            commonGitDir: '/Users/lim/code/alpha/.git',
            name: 'alpha',
            rootPath: '/Users/lim/code/alpha',
            rootId: 'root-code',
            worktrees: availability === 'overflow' ? [wtAlphaDetached] : [wtAlphaMain, wtAlphaDetached],
            missingOnDisk: false,
          },
          {
            id: 'repo-beta',
            commonGitDir: '/Users/lim/code/beta/.git',
            name: 'beta',
            rootPath: '/Users/lim/code/beta',
            rootId: 'root-code',
            worktrees: [wtMergeConflict, wtStashConflict],
            missingOnDisk: false,
          },
          {
            id: 'repo-gamma',
            commonGitDir: wtMoved.repoCommonGitDir,
            name: wtMoved.repoName,
            rootPath: wtMoved.path,
            rootId: 'root-code',
            worktrees: [wtMoved],
            missingOnDisk: !missingRelocated,
          },
        ].filter(repo => !removedRoots.has(repo.rootId) && !removedRepos.has(repo.id)),
        defaultEditorId,
        scannedAt: scanTime(),
      };
    };

    // Drive real subscribers through the same event and IPC boundaries as Tauri.
    window.safetyTest = {
      calls: [],
      upstream: 'origin/feat/review-v1',
      forkTip: 'cabed002'.repeat(5),
      editEngineOnDisk() {
        // Only the next IPC read can expose this change to the active Worktree.
        engineChanged = true;
        const key = '/Users/lim/code/alpha::uncommitted::src/engine.ts';
        if (viewedMap[key] === 'viewed') viewedMap[key] = 'stale';
      },
      notify(state) {
        // Both overflow events request a full scan. Only 'overflow' omits the active row.
        availability = state === 'rescan' ? 'present' : state;
        const isOverflowRescan = state === 'overflow' || state === 'rescan';
        const { wtAlphaMain } = makeWorktrees();
        const event = 'worktree-changed';
        const subscribers = listeners.get(event);
        const payload = {
          worktreePath: wtAlphaMain.path,
          isOverflowRescan,
          worktree: isOverflowRescan ? undefined : { ...wtAlphaMain, missingOnDisk: state === 'missing' },
        };
        subscribers?.forEach((cb, id) => cb({ event, id, payload }));
        return subscribers?.size ?? 0;
      },
    };
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { label: 'main' },
      },
      transformCallback: (cb: (payload: unknown) => void) => {
        const id = nextCbId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id);
      },
      convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === 'plugin:event|listen') {
          const eventName = String(args?.event ?? '');
          const cbId = Number(args?.handler ?? 0);
          const cb = callbacks.get(cbId);
          const eventId = nextEventId++;
          if (cb) {
            let map = listeners.get(eventName);
            if (!map) {
              map = new Map();
              listeners.set(eventName, map);
            }
            map.set(eventId, cb as (e: { event: string; id: number; payload: unknown }) => void);
          }
          return eventId;
        }
        if (cmd === 'plugin:event|unlisten') {
          const eventName = String(args?.event ?? '');
          const eventId = Number(args?.eventId ?? 0);
          listeners.get(eventName)?.delete(eventId);
          return null;
        }

        window.safetyTest.calls.push({ cmd, args });
        switch (cmd) {
          case 'remove_repo':
            removedRepos.add(String(args?.repoId));
            return buildWorkspaceSnapshot();
          case 'remove_workspace_root':
            removedRoots.add(String(args?.rootId));
            return buildWorkspaceSnapshot();
          case 'get_workspace_snapshot':
          case 'refresh_workspace': {
            const snap = buildWorkspaceSnapshot();
            if (
              opts.failFirstTreeWithMalformedRender &&
              !window.sessionStorage.getItem(crashStorageKey)
            ) {
              window.sessionStorage.setItem(crashStorageKey, '1');
              // Deliberately malformed `conflictState: null` to trigger a genuine React render crash
              // caught by ErrorBoundary (`AC-019` / `OBS-003`).
              (snap.repos[0].worktrees[0] as unknown as Record<string, unknown>).conflictState =
                null;
            }
            return snap;
          }
          case 'pick_folder_for_relocate':
            if (args?.repoId !== 'repo-gamma' || Object.keys(args).length !== 1) {
              throw new Error('Relocation must use only a registered repo id');
            }
            missingRelocated = true;
            return buildWorkspaceSnapshot();
          case 'detect_external_editors':
            return editors;
          case 'set_default_editor':
            defaultEditorId = String(args?.editorId ?? 'vscode');
            return null;
          case 'open_in_external_tool':
            return null;
          case 'copy_to_clipboard':
            return null;
          case 'get_diff_file_blame': {
            const node = graphNodesPage1[1];
            return {
              kind: 'loaded', isShallow: false, hasShallowBoundary: false,
              lines: Array.from({ length: 10 }, (_, index) => ({
                lineNumber: index + 1, sha: node.sha, shortSha: node.shortSha,
                author: node.authorName, timestamp: node.timestamp,
                summary: node.subject, isUncommitted: false, content: 'line ' + index,
              })),
            };
          }
          case 'get_worktree_diff': {
            const scope = (args?.scope as { kind: string; baseRef?: string; sha?: string; refA?: string; refB?: string }) ?? {
              kind: 'uncommitted',
            };
            const scopeKey =
              scope.kind === 'uncommitted'
                ? 'uncommitted'
                : scope.kind === 'branch_base'
                  ? `branch_base:${scope.baseRef ?? 'main'}`
                  : scope.kind === 'commit'
                    ? `commit:${scope.sha ?? 'a1b2c3d'}`
                    : `refs:${scope.refA ?? 'main'}..${scope.refB ?? 'HEAD'}`;
            const wtPath = String(args?.worktreePath ?? '');
            const files = wtPath.endsWith('/alpha-detached')
              ? [makeDetachedWorkerFile()]
              : wtPath.includes('beta') ? [makeBetaRouterFile()] : makeAlphaFiles(scopeKey);
            const inspected = scope.kind === 'commit'
              ? [...graphNodesPage1, ...graphNodesPage2].find(node => node.sha === scope.sha) : undefined;
            return {
              scopeKey,
              oldRef: inspected ? inspected.parents[0] : graphNodesPage1[1].sha,
              newRef: inspected?.sha,
              commitMeta: inspected && { ...inspected, body: '详细说明' },
              files,
              totalInsertions: files.reduce((acc, f) => acc + f.insertions, 0),
              totalDeletions: files.reduce((acc, f) => acc + f.deletions, 0),
              viewedCount: files.filter((f) => f.viewedStatus === 'viewed').length,
              totalFiles: files.length,
            };
          }
          case 'load_oversized_file_diff': {
            const filePath = String(args?.filePath ?? 'assets/huge-dump.log');
            return {
              ...makeAlphaFiles('uncommitted')[2],
              path: filePath,
              patchText: [
                `diff --git a/${filePath} b/${filePath}`,
                `--- a/${filePath}`,
                `+++ b/${filePath}`,
                '@@ -1,1 +1,2 @@',
                ' [INFO] boot ok',
                '+[INFO] loaded on demand via Load Anyway',
                '',
              ].join('\n'),
              hunks: [
                {
                  index: 0,
                  header: '@@ -1,1 +1,2 @@',
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 2,
                  staged: false,
                  lines: [
                    { kind: 'context', oldLine: 1, newLine: 1, content: '[INFO] boot ok' },
                    {
                      kind: 'add',
                      newLine: 2,
                      content: '[INFO] loaded on demand via Load Anyway',
                    },
                  ],
                },
              ],
            };
          }
          case 'set_file_viewed': {
            const wtPath = String(args?.worktreePath ?? '');
            const scopeKey = String(args?.scopeKey ?? 'uncommitted');
            const filePath = String(args?.filePath ?? '');
            const viewed = Boolean(args?.viewed);
            const key = `${wtPath}::${scopeKey}::${filePath}`;
            viewedMap[key] = viewed ? 'viewed' : 'unviewed';
            if (!viewed) return null;
            return {
              repoCommonGitDir: String(args?.repoCommonGitDir ?? ''),
              worktreePath: wtPath,
              scopeKey,
              filePath,
              diffSha256: String(args?.diffSha256 ?? 'sha'),
              status: 'viewed',
              updatedAt: '2026-12-26T09:42:00Z',
            };
          }
          case 'list_annotations': {
            const wtFilter = args?.worktreePath as string | null | undefined;
            if (!wtFilter) return [...annotations];
            return annotations.filter((a) => a.worktreePath === wtFilter);
          }
          case 'create_annotation': {
            const input = args?.input as Record<string, unknown>;
            const created = {
              id: `ann-new-${annotations.length + 1}`,
              repoCommonGitDir: String(input.repoCommonGitDir ?? ''),
              repoName: String(input.repoName ?? 'alpha'),
              worktreePath: String(input.worktreePath ?? '/Users/lim/code/alpha'),
              worktreeName: String(input.worktreeName ?? 'alpha'),
              branchOrSha: String(input.branchOrSha ?? 'feat/review-v1'),
              scopeKey: String(input.scopeKey ?? 'uncommitted'),
              filePath: String(input.filePath ?? 'src/engine.ts'),
              side: String(input.side ?? 'new'),
              startLine: Number(input.startLine ?? 2),
              endLine: Number(input.endLine ?? 3),
              snippetText: String(input.snippetText ?? 'const factor = 2;'),
              snippetHash: 'hash-new',
              bodyMarkdown: String(input.bodyMarkdown ?? ''),
              status: 'open',
              createdAt: '2026-12-26T09:43:00Z',
              updatedAt: '2026-12-26T09:43:00Z',
            };
            annotations.push(created);
            return created;
          }
          case 'update_annotation': {
            const id = String(args?.id ?? '');
            const target = annotations.find((a) => a.id === id);
            if (!target) throw { code: 'STORE_ERROR', message: 'Annotation not found' };
            if (args?.bodyMarkdown) target.bodyMarkdown = String(args.bodyMarkdown);
            if (args?.status) target.status = String(args.status);
            return { ...target };
          }
          case 'delete_annotation': {
            const id = String(args?.id ?? '');
            const idx = annotations.findIndex((a) => a.id === id);
            if (idx >= 0) annotations.splice(idx, 1);
            return null;
          }
          case 'export_annotations_markdown': {
            const active = annotations.filter((a) => a.status !== 'resolved');
            const md = [
              '## alpha (feat/review-v1 @ alpha)',
              '### src/utils.ts (L2-L3, new) [OUTDATED]',
              '```ts',
              'export const timeoutMs = 2000;',
              '```',
              'Previous snippet changed externally; verify timeout.',
              '',
              '## alpha (9f8e7d6 @ alpha-detached)',
              '### src/worker.ts (L1-L2, new)',
              '```ts',
              'export function poll() { return true; }',
              '```',
              'Check detached HEAD retry jitter.',
            ].join('\n');
            return {
              markdown: md,
              repoCount: 1,
              fileCount: active.length,
              noteCount: active.length,
              copiedToClipboard: true,
            };
          }
          case 'run_review_housekeeping':
            return 0;
          case 'stage_files':
            engineStaged = true;
            return null;
          case 'unstage_files':
            engineStaged = false;
            return null;
          case 'check_head_pushed':
            return true;
          case 'commit_changes': {
            commitAttempts += 1;
            if (opts.failCommitWithHook && commitAttempts === 1) {
              throw {
                code: 'HOOK_REJECTED',
                message: 'Git hook rejected commit',
                stderr: 'pre-commit: eslint found 1 unused variable in src/engine.ts:4',
              };
            }
            return 'deadbeef1234567890';
          }
          case 'list_branches':
            return [
              {
                name: 'feat/review-v1',
                isCurrent: true,
                isRemote: false,
                upstream: window.safetyTest.upstream,
                ahead: 2,
                behind: 1,
                headSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
                merged: false,
              },
              {
                name: 'fork/release/next', isRemote: true, isCurrent: false,
                ahead: 0, behind: 0, headSha: window.safetyTest.forkTip, merged: false,
              },
              {
                name: 'origin/feat/review-v1', isRemote: true, isCurrent: false,
                ahead: 0, behind: 0, headSha: 'cabed002'.repeat(5), merged: false,
              },
              {
                name: 'main',
                isCurrent: false,
                isRemote: false,
                upstream: 'origin/main',
                ahead: 0,
                behind: 0,
                headSha: 'b2c3d4e',
                merged: true,
              },
            ];
          case 'list_stashes':
            return [
              {
                index: 0,
                refName: 'stash@{0}',
                message: 'WIP cache refactor',
                branch: 'feat/stash-apply',
                createdAt: '2026-12-26T08:00:00Z',
              },
            ];
          case 'git_push':
            return null;
          case 'get_diagnostics_snapshot':
            return {
              recentCommands: [
                {
                  id: 'cmd-1',
                  timestamp: '2026-12-26T09:41:00Z',
                  repoPath: '/Users/lim/code/alpha',
                  args: ['status', '--porcelain=v2', '-z'],
                  durationMs: 11,
                  exitCode: 0,
                },
                {
                  id: 'cmd-2',
                  timestamp: '2026-12-26T09:41:12Z',
                  repoPath: '/Users/lim/code/alpha',
                  args: ['add', '--', 'src/engine.ts'],
                  durationMs: 1008,
                  exitCode: 128,
                  errorCode: 'INDEX_LOCKED',
                  stderrPreview:
                    "fatal: Unable to create '/Users/lim/code/alpha/.git/index.lock': File exists.",
                },
              ],
              watchedRepoCount: 3,
              memory: {
                totalPhysFootprintBytes: 152 * 1024 * 1024,
                totalMb: 152.0,
                attributionMethod: 'responsible_pid',
                processes: [
                  {
                    pid: 41001,
                    name: 'wa-diff',
                    role: 'main',
                    physFootprintBytes: 32 * 1024 * 1024,
                  },
                  {
                    pid: 41002,
                    name: 'com.apple.WebKit.WebContent',
                    role: 'webkit_webcontent',
                    physFootprintBytes: 86 * 1024 * 1024,
                  },
                  {
                    pid: 41003,
                    name: 'com.apple.WebKit.GPU',
                    role: 'webkit_gpu',
                    physFootprintBytes: 24 * 1024 * 1024,
                  },
                  {
                    pid: 41004,
                    name: 'com.apple.WebKit.Networking',
                    role: 'webkit_networking',
                    physFootprintBytes: 10 * 1024 * 1024,
                  },
                ],
                capturedAt: '2026-12-26T09:41:15Z',
              },
              envHints: {
                shell: '/bin/zsh',
                pathPresent: true,
                sshAuthSockPresent: true,
                gnupgHomePresent: false,
                probeDurationMs: 42,
                probeTimedOut: false,
              },
              logDir: '/Users/lim/Library/Logs/wa-diff',
              dbPath: '/Users/lim/Library/Application Support/wa-diff/wa-diff.db',
            };
          case 'get_commit_graph': {
            const filter = (args?.filter as { skip?: number; author?: string }) ?? {};
            const skip = Number(filter.skip ?? 0);
            const author = (filter.author ?? '').toLowerCase();
            if (author) {
              const all = [...graphNodesPage1, ...graphNodesPage2].filter((n) =>
                n.authorName.toLowerCase().includes(author)
              );
              return { nodes: all, hasMore: false, nextSkip: all.length };
            }
            if (skip > 0) {
              return { nodes: graphNodesPage2, hasMore: false, nextSkip: 4 };
            }
            return { nodes: graphNodesPage1, hasMore: true, nextSkip: 3 };
          }
          case 'list_repo_files':
            return ['README.md', 'src/engine.ts', 'src/unchanged.ts', 'src/utils.ts'];
          case 'read_repo_file': {
            const fp = String(args?.filePath ?? '');
            if (fp === 'src/unchanged.ts') {
              return [
                'export const VERSION = "1.0.0";',
                'export function stableHelper(x: number): number {',
                '  return x * 2;',
                '}',
              ].join('\n');
            }
            return 'export const readme = true;\n';
          }
          case 'get_file_blame':
            return [
              {
                lineNumber: 1,
                sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
                shortSha: 'a1b2c3d',
                author: 'Alice Reviewer',
                timestamp: 1798275000,
                summary: 'feat(engine): double engine factor',
                isUncommitted: false,
                content: 'export const VERSION = "1.0.0";',
              },
              {
                lineNumber: 2,
                sha: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
                shortSha: 'b2c3d4e',
                author: 'Bob Maintainer',
                timestamp: 1798270000,
                summary: 'fix(utils): raise timeout to 2000ms',
                isUncommitted: false,
                content: 'export function stableHelper(x: number): number {',
              },
              {
                lineNumber: 3,
                sha: '0000000000000000000000000000000000000000',
                shortSha: '0000000',
                author: 'Not Committed Yet',
                timestamp: 1798278000,
                summary: 'Uncommitted change',
                isUncommitted: true,
                content: '  return x * 2;',
              },
              {
                lineNumber: 4,
                sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
                shortSha: 'a1b2c3d',
                author: 'Alice Reviewer',
                timestamp: 1798275000,
                summary: 'feat(engine): double engine factor',
                isUncommitted: false,
                content: '}',
              },
            ];
          case 'get_file_history':
          case 'get_line_history':
            return [
              {
                sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
                shortSha: 'a1b2c3d',
                author: 'Alice Reviewer',
                timestamp: 1798275000,
                subject: 'feat(engine): double engine factor',
                oldPath: 'src/legacy_unchanged.ts',
              },
              {
                sha: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
                shortSha: 'b2c3d4e',
                author: 'Bob Maintainer',
                timestamp: 1798270000,
                subject: 'chore: seed helper module',
              },
            ];
          case 'open_inline_edit':
            if (args?.filePath === 'src/worker.ts') {
              return {
                worktreePath: '/Users/lim/worktrees/alpha-detached', filePath: 'src/worker.ts',
                content: 'export function poll() {\n  // detached worktree edit\n  return true;\n}\n',
                lineEnding: 'lf', dev: 16777234, ino: 551123, mtimeNs: 1798276000000000,
                baseContent: 'export function poll() {\n  return true;\n}\n',
                byteSize: 70, contentSha256: 'sha-worker', hasStagedHunks: false,
              };
            }
            return {
              worktreePath: '/Users/lim/code/alpha',
              filePath: 'src/engine.ts',
              content: engineContent(),
              lineEnding: 'crlf',
              dev: 16777234,
              ino: 551122,
              mtimeNs: engineChanged ? 1798276060000000 : 1798276000000000,
              byteSize: 98,
              contentSha256: engineChanged ? 'sha-external-agent-edit' : 'sha-baseline-1',
              hasStagedHunks: true,
              baseContent:
                'export function runEngine(input: number): number {\n  return input + 1;\n}\n',
            };
          case 'save_inline_edit': {
            inlineSaveAttempts += 1;
            const req = args?.request as { content?: string; forceOverwrite?: boolean };
            if (opts.failInlineSaveWithConflict && !req?.forceOverwrite && inlineSaveAttempts === 1) {
              throw {
                code: 'EXTERNAL_EDIT_CONFLICT',
                message: 'File was modified externally on disk since edit session opened.',
                details: 'Expected sha-baseline-1, disk now has sha-external-agent-edit',
              };
            }
            return {
              worktreePath: '/Users/lim/code/alpha',
              filePath: 'src/engine.ts',
              content: req?.content ?? '',
              lineEnding: 'crlf',
              dev: 16777234,
              ino: 551122,
              mtimeNs: 1798279000000000,
              byteSize: (req?.content ?? '').length,
              contentSha256: 'sha-saved-2',
              hasStagedHunks: true,
              baseContent:
                'export function runEngine(input: number): number {\n  return input + 1;\n}\n',
            };
          }
          default:
            return null;
        }
      },
    };

    winRecord.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (eventName: string, eventId: number) => {
        listeners.get(eventName)?.delete(eventId);
      },
    };
  }, options);
}

function attachErrorCollectors(page: Page): {
  consoleErrors: string[];
  pageErrors: string[];
} {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

function safetyCalls(page: Page, command: string) {
  return page.evaluate(cmd => window.safetyTest.calls.filter(call => call.cmd === cmd)
    .map(call => call.args ?? {}), command);
}

async function enterDraft(page: Page, file: string) {
  await page.getByTestId('file-edit-btn-' + file).click();
  const editor = page.getByTestId('inline-codemirror-host').locator('.cm-content');
  await editor.click();
  await page.keyboard.insertText('/* 未保存的修改 7351 */');
  await expect(page.getByTestId('inline-edit-dirty-badge')).toBeVisible();
  await expect(editor).toContainText('未保存的修改 7351');
  // The small fixture fits fully in CodeMirror. Include line breaks and the final blank line.
  const text = (await editor.locator('.cm-line').allTextContents()).join('\n');
  expect(text).toContain('未保存的修改 7351');
  return { editor, text };
}

test.describe('UX v2 safety regressions', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const failures = new WeakMap<Page, ReturnType<typeof attachErrorCollectors>>();
  test.beforeEach(async ({ page }) => {
    const errors = attachErrorCollectors(page);
    failures.set(page, errors);
    page.on('response', response => {
      if (response.status() >= 400) errors.consoleErrors.push(response.status() + ' ' + response.url());
    });
    await installStatefulTauriBridge(page);
    await page.goto('/');
    await expect(page.getByTestId('diff-workbench')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('all-dirty-aggregator')).toHaveCount(0);
  });

  test.afterEach(async ({ page }) => {
    expect(failures.get(page)).toEqual({ consoleErrors: [], pageErrors: [] });
  });

  for (const linked of [false, true]) {
    test('AC-009 protects the active repository and root during ' + (linked ? 'linked' : 'main') + ' edits', async ({ page }) => {
      const id = (key: string) => page.getByTestId(key);
      const repo = page.getByRole('button', { name: '移除仓库 alpha', exact: true });
      const root = page.getByRole('button', { name: '移除监控目录 Code', exact: true });
      const unrelated = page.getByRole('button', { name: '移除仓库 beta', exact: true });
      const linkedRemove = id('worktree-remove-wt-alpha-detached');
      const openWorktrees = async () => {
        await id('git-op-branches-btn').click();
        await id('bw-tab-worktrees').click();
        await expect(linkedRemove).toBeVisible();
      };
      await id(linked ? 'radar-worktree-wt-alpha-detached' : 'radar-worktree-wt-alpha-main').click();
      if (linked) {
        await openWorktrees();
        await expect(linkedRemove).toBeEnabled();
        await page.keyboard.press('Escape');
      }
      const { editor, text } = await enterDraft(page, linked ? 'src/worker.ts' : 'src/engine.ts');
      if (linked) {
        await openWorktrees();
        await expect(linkedRemove).toBeDisabled();
        await expect(linkedRemove).toHaveAttribute('title', /草稿/);
        await page.keyboard.press('Escape');
      }
      await id('radar-settings-btn').click();
      await expect(repo).toBeDisabled();
      await expect(root).toBeDisabled();
      await expect(page.getByText(/alpha 有未保存的编辑/)).toBeVisible();
      await expect(unrelated).toBeEnabled();
      if (linked) {
        await expect(page.getByRole('dialog')).toHaveCSS('opacity', '1');
        await page.screenshot({ path: screenshotPath('linked-removal-1280x800') });
      }
      await unrelated.click();
      await expect(unrelated).toHaveCount(0);
      expect(await safetyCalls(page, 'remove_repo')).toEqual([{ repoId: 'repo-beta' }]);
      expect(await safetyCalls(page, 'remove_workspace_root')).toHaveLength(0);
      await expect(repo).toBeDisabled();
      await expect(root).toBeDisabled();
      await id('settings-close').click();
      await id(linked ? 'radar-worktree-wt-alpha-main' : 'radar-worktree-wt-alpha-detached').click();
      await expect(id('unsaved-draft-guard')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(id('unsaved-draft-guard')).toHaveCount(0);
      await expect(id('inline-edit-dirty-badge')).toBeVisible();
      expect((await editor.locator('.cm-line').allTextContents()).join('\n')).toBe(text);
      await id('inline-edit-cancel-btn').click();
      await id('unsaved-guard-discard').click();
      await expect(editor).toHaveCount(0);
      await id('radar-settings-btn').click();
      await expect(repo).toBeEnabled();
      await expect(root).toBeEnabled();
      expect(await safetyCalls(page, 'save_inline_edit')).toHaveLength(0);
    });
  }

  for (const reason of ['missing', 'overflow'] as const) {
    test('AC-009 keeps a copyable draft after watcher event (' + reason + ')', async ({ page }) => {
      const id = (key: string) => page.getByTestId(key);
      await id('radar-worktree-wt-alpha-main').click();
      const { editor, text } = await enterDraft(page, 'src/engine.ts');
      expect(await page.evaluate(state => window.safetyTest.notify(state), reason)).toBe(1);
      const warning = id('draft-worktree-missing');
      await expect(warning).toBeVisible();
      expect(await safetyCalls(page, 'refresh_workspace')).toHaveLength(reason === 'overflow' ? 1 : 0);
      await expect(id('inline-edit-save-btn')).toBeDisabled();
      await expect(id('inline-edit-dirty-badge')).toBeVisible();
      await expect(editor).toContainText('未保存的修改 7351');
      await id('copy-unavailable-draft').click();
      await expect(id('copy-unavailable-draft')).toHaveText('已复制草稿');
      expect(await safetyCalls(page, 'copy_to_clipboard')).toEqual([{ text }]);
      await page.screenshot({ path: screenshotPath('draft-' + reason + '-1280x800') });
      const leave = warning.getByRole('button', { name: '切换到其他 Worktree' });
      await leave.click();
      await id('unsaved-draft-keep').click();
      await expect(warning).toBeVisible();
      expect((await editor.locator('.cm-line').allTextContents()).join('\n')).toBe(text);
      if (reason === 'missing') {
        expect(await page.evaluate(() => window.safetyTest.notify('present'))).toBe(1);
        await expect(warning).toHaveCount(0);
        await expect(id('inline-edit-save-btn')).toBeEnabled();
        await expect(id('inline-edit-dirty-badge')).toBeVisible();
        expect((await editor.locator('.cm-line').allTextContents()).join('\n')).toBe(text);
      } else {
        await leave.click();
        await id('unsaved-draft-discard').click();
        await expect(id('diff-workbench')).toBeVisible();
        await expect(id('radar-worktree-wt-alpha-detached')).toHaveAttribute('aria-current', 'true');
        await expect(id('draft-worktree-missing')).toHaveCount(0);
        await expect(editor).toHaveCount(0);
      }
      expect(await safetyCalls(page, 'save_inline_edit')).toHaveLength(0);
    });
  }

  async function requestLease(page: Page) {
    await page.getByTestId('sync-dropdown').click();
    await page.getByTestId('git-op-force-push-lease').click();
  }

  for (const change of ['upstream', 'tip'] as const) {
    test('BR-003 refuses a changed ' + change + ' until fresh strong consent', async ({ page }) => {
      const id = (key: string) => page.getByTestId(key);
      const impact = id('strong-confirm-impact');
      await id('radar-worktree-wt-alpha-main').click();
      await page.evaluate(() => { window.safetyTest.upstream = 'fork/release/next'; });
      await requestLease(page);
      await expect(impact).toContainText('feat/review-v1');
      await expect(impact).toContainText('fork/release/next');
      await expect(impact).not.toContainText('origin/');
      await expect(impact).toContainText('本地领先 2 个提交，远端可能被覆盖 1 个提交');
      await expect(impact).toContainText('--force-with-lease');
      await expect(impact).not.toContainText(/--force(?!-with-lease)/);
      await expect(id('confirm-modal-submit')).toBeDisabled();
      if (change === 'upstream') await page.screenshot({ path: screenshotPath('lease-fork-1280x800') });
      await id('strong-confirm-checkbox').check();
      // Change only one value. Both destinations initially point at the same commit.
      await page.evaluate(field => {
        if (field === 'upstream') window.safetyTest.upstream = 'origin/feat/review-v1';
        else window.safetyTest.forkTip = 'aacceeff'.repeat(5);
      }, change);
      await id('confirm-modal-submit').click();
      await expect(id('git-ops-notice')).toContainText('重新确认');
      await expect(id('confirm-modal')).toHaveCount(0);
      expect(await safetyCalls(page, 'git_push')).toHaveLength(0);

      await requestLease(page);
      const destination = change === 'upstream' ? 'origin/feat/review-v1' : 'fork/release/next';
      await expect(impact).toContainText(destination);
      await expect(id('strong-confirm-checkbox')).not.toBeChecked();
      await expect(id('confirm-modal-submit')).toBeDisabled();
      await id('strong-confirm-checkbox').check();
      await id('confirm-modal-submit').click();
      await expect(id('git-ops-notice')).toContainText(destination);
      expect(await safetyCalls(page, 'git_push')).toEqual([
        { worktreePath: '/Users/lim/code/alpha', forceWithLease: true },
      ]);
    });
  }

  for (const upstream of [undefined, 'fork/unknown']) {
    test('BR-003 fails closed with ' + (upstream ? 'no tracking ref' : 'no upstream'), async ({ page }) => {
      await page.getByTestId('radar-worktree-wt-alpha-main').click();
      await page.evaluate(value => { window.safetyTest.upstream = value; }, upstream);
      await requestLease(page);
      await expect(page.getByTestId('git-ops-notice')).toContainText('无法确认远端分支');
      await expect(page.getByTestId('confirm-modal')).toHaveCount(0);
      expect(await safetyCalls(page, 'git_push')).toHaveLength(0);
    });
  }
});

test.describe('AC-009 same-count external edits', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const trigger of ['manual', 'overflow', 'incremental'] as const) {
    for (const editing of [false, true]) {
      test(trigger + ' refresh updates a viewed Diff' + (editing ? ' with a dirty editor' : ''), async ({ page }) => {
        const errors = attachErrorCollectors(page);
        page.on('response', response => {
          if (response.status() >= 400) errors.consoleErrors.push(response.status() + ' ' + response.url());
        });
        await installStatefulTauriBridge(page, {
          viewedEngineVolume: trigger === 'manual' ? 'nonlocal' : 'local',
          failInlineSaveWithConflict: editing,
        });
        await page.goto('/');
        const id = (key: string) => page.getByTestId(key);
        const row = id('radar-worktree-wt-alpha-main');
        const refresh = id('radar-manual-refresh-wt-alpha-main');
        const badge = id('viewed-badge-src/engine.ts');
        const diff = id('diff-file-card-src/engine.ts').getByTestId('diff-renderer-pierre');
        const factor = (n: number) => diff.getByText('const factor = ' + n + ';', { exact: true });
        await row.click();
        await expect(refresh).toHaveCount(trigger === 'manual' ? 1 : 0);
        await expect(badge).toHaveText('已审阅 ✓');
        await expect(factor(2)).toBeVisible();
        const summary = await row.innerText();
        const draft = editing ? await enterDraft(page, 'src/engine.ts') : null;
        const before = (await safetyCalls(page, 'get_worktree_diff')).length;
        await page.evaluate(() => window.safetyTest.editEngineOnDisk());
        await expect(badge).toHaveText('已审阅 ✓');
        if (trigger === 'manual') {
          await refresh.click();
        } else {
          expect(await page.evaluate(overflow => window.safetyTest.notify(
            overflow ? 'rescan' : 'present'
          ), trigger === 'overflow')).toBe(1);
        }

        await expect(badge).toHaveText('需重审');
        await expect(badge).toHaveAttribute('aria-pressed', 'false');
        expect(await row.innerText()).toBe(summary);
        expect(await safetyCalls(page, 'refresh_workspace')).toHaveLength(trigger === 'incremental' ? 0 : 1);
        expect((await safetyCalls(page, 'get_worktree_diff')).slice(before)).toEqual([
          { worktreePath: '/Users/lim/code/alpha', scope: { kind: 'uncommitted' } },
        ]);
        expect(await safetyCalls(page, 'set_file_viewed')).toHaveLength(0);
        expect(await safetyCalls(page, 'save_inline_edit')).toHaveLength(0);
        const shot = 'same-count-' + trigger + (draft ? '-draft' : '') + '-1280x800';
        if (draft) {
          await expect(id('inline-edit-dirty-badge')).toBeVisible();
          expect(await safetyCalls(page, 'open_inline_edit')).toHaveLength(1);
          expect((await draft.editor.locator('.cm-line').allTextContents()).join('\n')).toBe(draft.text);
          await page.screenshot({ path: screenshotPath(shot) });
          await id('inline-edit-save-btn').click();
          await expect(id('edit-conflict-modal')).toBeVisible();
          await expect(id('conflict-overwrite-submit')).toBeDisabled();
          expect(await safetyCalls(page, 'save_inline_edit')).toEqual([{ request: {
            worktreePath: '/Users/lim/code/alpha', filePath: 'src/engine.ts',
            content: draft.text, lineEnding: 'crlf', forceOverwrite: false,
            expectedDev: 16777234, expectedIno: 551122, expectedMtimeNs: 1798276000000000,
            expectedByteSize: 98, expectedContentSha256: 'sha-baseline-1',
          } }]);
        } else {
          await expect(factor(9)).toBeVisible();
          await expect(factor(2)).toHaveCount(0);
          await page.screenshot({ path: screenshotPath(shot) });
          await badge.click();
          await expect(badge).toHaveText('已审阅 ✓');
          expect(await safetyCalls(page, 'set_file_viewed')).toMatchObject([{
            filePath: 'src/engine.ts', scopeKey: 'uncommitted', viewed: true, diffSha256: 'sha-engine-v2',
          }]);
        }
        expect(errors).toEqual({ consoleErrors: [], pageErrors: [] });
      });
    }
  }
});

test.describe('wa-diff Outer-Loop WebKit E2E & Visual Verification', () => {
  test('AC-001, AC-002, AC-017, AC-018: RadarSidebar filters/Relocate/Non-local, Editor Settings & Project Tree (1440x900 dark)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark' });
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await installStatefulTauriBridge(page);

    await page.goto('/');
    await expect(page.getByTestId('wa-diff-shell')).toBeVisible();
    await expect(page.getByTestId('radar-sidebar')).toBeVisible();
    await expect(page.getByTestId('diff-workbench')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('all-dirty-aggregator')).toHaveCount(0);

    // Verify two projects, three active worktrees and the direct uncommitted landing.
    await expect(page.getByTestId('diff-workbench')).toHaveAttribute('data-scope-key', 'uncommitted');
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-alpha-detached')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-merge-conflict')).toBeVisible();

    // Verify Non-local manual-refresh badge (AC-017) & Missing on Disk badge (AC-018)
    await expect(page.getByTestId('radar-manual-refresh-wt-stash-conflict')).toHaveAttribute('title', /非本地卷.*手动刷新/);
    await expect(page.getByTestId('radar-repo-missing-repo-gamma')).toBeVisible();

    // Exercise sidebar filters + incremental search (FR-003)
    // The new dirty filter retains conflict and note indicators.
    const dirty = page.getByTestId('radar-dirty-only-btn');
    await expect(dirty).toHaveAttribute('aria-pressed', 'false');
    await dirty.click();
    await expect(dirty).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('radar-conflict-badge-wt-merge-conflict')).toBeVisible();
    await expect(page.getByTestId('radar-notes-badge-wt-alpha-main')).toBeVisible();
    await page.getByTestId('radar-search-input').fill('merge-sync');
    await expect(page.getByTestId('radar-worktree-wt-merge-conflict')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toHaveCount(0);

    await page.getByTestId('radar-search-input').fill('feat/review-v1');
    await expect(page.getByTestId('radar-worktree-wt-merge-conflict')).toHaveCount(0);
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toBeVisible();

    await dirty.click();
    await expect(dirty).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('radar-search-input').fill('detached');
    await expect(page.getByTestId('radar-worktree-wt-alpha-detached')).toBeVisible();
    await page.getByTestId('radar-search-clear').click();

    // Relocate Missing on Disk repository inline (AC-018)
    await page.getByTestId('radar-relocate-open-repo-gamma').click();
    await expect(page.getByTestId('radar-relocate-input-repo-gamma')).toHaveCount(0);
    await expect(page.getByTestId('radar-remove-missing-repo-gamma')).toHaveText('移除');
    await page.getByTestId('radar-relocate-submit-repo-gamma').click();
    await expect(page.getByTestId('radar-repo-missing-repo-gamma')).toHaveCount(0);

    // Visual regression guard: relocated repo row must not overlap tall non-local+conflicted card above it
    const stashBox = await page.getByTestId('radar-worktree-wt-stash-conflict').boundingBox();
    await expect(page.getByTestId('radar-project-repo-gamma')).toContainText('gamma-relocated');
    await expect(page.getByTestId('radar-worktree-wt-gamma-moved')).not.toContainText('gamma-relocated');
    const gammaRepoBox = await page.getByTestId('radar-worktree-wt-gamma-moved').boundingBox();
    expect(stashBox).not.toBeNull();
    expect(gammaRepoBox).not.toBeNull();
    expect(gammaRepoBox!.y).toBeGreaterThanOrEqual(stashBox!.y + stashBox!.height - 1);

    // Verify WorkspaceSettingsModal Default External Editor persistence (FR-021)
    await page.getByTestId('radar-settings-btn').click();
    await expect(page.getByTestId('preferences-modal')).toBeVisible();
    await page.getByTestId('preferences-tab-editor').click();
    await page.getByTestId('default-editor-select').selectOption('intellij-idea');
    await expect(page.getByTestId('default-editor-saved')).toBeVisible();
    await expect(page.getByTestId('default-editor-saved')).toHaveText('IntelliJ IDEA');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('preferences-modal')).toHaveCount(0);

    // Toggle Split/Unified & verify live @pierre/diffs WebKit worker mount
    await page.getByTestId('view-options-btn').click();
    await page.getByTestId('layout-btn-unified').click();
    await expect(page.getByTestId('layout-btn-unified')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('layout-btn-split').click();
    await expect(page.getByTestId('layout-btn-split')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('diff-renderer-pierre').first()).toBeVisible();

    await page.screenshot({ path: screenshotPath('project-tree-dark-1440x900') });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('AC-002, AC-003, AC-004, AC-005: 4-Scope DiffWorkbench, F7/j/k nav, Fallbacks + Load Anyway, Viewed/Stale, XSS-Safe Notes & Export (1440x900 light)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await installStatefulTauriBridge(page);

    await page.goto('/');
    await page.getByTestId('radar-worktree-wt-alpha-main').click();
    await expect(page.getByTestId('diff-workbench')).toBeVisible();

    // Switch across all 4 diff scopes (FR-005)
    await page.getByTestId('scope-dropdown').click();
    await page.getByTestId('scope-btn-branch-base').click();
    await expect(page.getByTestId('scope-branch-base-form')).toBeVisible();
    await page.getByTestId('scope-btn-commits').click();
    await expect(page.getByTestId('scope-commits-form')).toBeVisible();
    await page.getByTestId('scope-btn-refs').click();
    await expect(page.getByTestId('scope-refs-form')).toBeVisible();
    await page.getByTestId('scope-btn-uncommitted').click();

    // Toggles + keyboard navigation (F7 / j / k)
    await page.getByTestId('view-options-btn').click();
    await page.getByTestId('layout-btn-unified').click();
    await page.getByTestId('layout-btn-split').click();
    await page.getByTestId('toggle-whitespace').click();
    await expect(page.getByTestId('toggle-whitespace')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('F7');
    await page.keyboard.press('j');
    await page.keyboard.press('k');

    // Verify safe FallbackCards (FR-007, BR-006) & explicit Load Anyway
    await expect(page.getByTestId('fallback-card-large')).toBeVisible();
    await expect(page.getByTestId('fallback-card-binary')).toBeVisible();
    await expect(page.getByTestId('fallback-card-symlink')).toBeVisible();
    await expect(page.getByTestId('fallback-card-submodule')).toBeVisible();
    await expect(page.getByTestId('file-edit-btn-links/config-link.json')).toHaveCount(0);
    await expect(page.getByTestId('file-edit-btn-deps/core-sub')).toHaveCount(0);

    await page.getByTestId('fallback-card-large').getByTestId('fallback-load-anyway').click();
    await expect(page.getByTestId('fallback-card-large')).toHaveCount(0);

    // Viewed toggle + Stale badge (FR-010, FR-011)
    await expect(page.getByTestId('viewed-badge-src/utils.ts')).toContainText('需重审');
    await page.getByTestId('viewed-badge-src/engine.ts').click();
    await expect(page.getByTestId('viewed-badge-src/engine.ts')).toContainText('已审阅 ✓');

    // Inline Annotation with XSS payload -> DOMPurify neutralizes script/onerror (SEC-004, FR-012)
    await page.getByTestId('review-add-note-btn-src/engine.ts').click();
    await expect(page.getByTestId('annotation-composer')).toBeVisible();
    await page
      .getByTestId('composer-body-textarea')
      .fill('<script>window.__waDiffXss = true;</script><img src=x onerror="window.__waDiffXss=true" />**Verify** `factor` bounds.');
    await page.getByTestId('composer-submit-btn').click();
    await expect(page.getByTestId('annotation-thread-src/engine.ts')).toContainText('Verify');

    const xssCheck = await page.evaluate(() => {
      const win = window as unknown as Record<string, unknown>;
      const scripts = document.querySelectorAll('[data-testid^="annotation-card-"] script').length;
      const onerrorEls = document.querySelectorAll('[data-testid^="annotation-card-"] [onerror]').length;
      return { xssFlag: Boolean(win.__waDiffXss), scripts, onerrorEls };
    });
    expect(xssCheck).toEqual({ xssFlag: false, scripts: 0, onerrorEls: 0 });

    // Open NotesDrawer & export Markdown (FR-014, AC-005)
    await page.getByTestId('toggle-notes').click();
    await expect(page.getByTestId('notes-drawer')).toBeVisible();
    await expect(page.getByTestId('notes-tab-outdated')).toBeVisible();
    await page.getByTestId('export-notes-btn').click();
    await expect(page.getByTestId('export-markdown-preview')).toContainText(
      '## alpha (9f8e7d6 @ alpha-detached)'
    );
    await expect(page.getByTestId('export-markdown-preview')).toContainText('[OUTDATED]');

    await page.screenshot({ path: screenshotPath('diff-notes-light-1440x900') });

    // An inline thread must not cover the newly opened Notes drawer. A visible
    // tab can still be blocked, so check the live hit target as well.
    await expect.poll(() => page.getByTestId('notes-tab-outdated').evaluate(tab => {
      const { x, y, width, height } = tab.getBoundingClientRect();
      const front = document.elementFromPoint(x + width / 2, y + height / 2);
      return tab.contains(front) ? 'reachable' :
        front?.closest('[data-testid^="annotation-thread-"], [role="dialog"]')?.getAttribute('data-testid')
        ?? front?.outerHTML.slice(0, 120);
    })).toBe('reachable');
    await page.getByTestId('notes-tab-outdated').click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('AC-006, AC-007, AC-009, AC-015, AC-019: CommitDrawer, HOOK_REJECTED, DiagnosticsDrawer OBS-002/OBS-003, & GitOpsOverlays Conflicts (1280x800 dark)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'dark' });
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await installStatefulTauriBridge(page, { failCommitWithHook: true });

    await page.goto('/');
    await page.getByTestId('radar-worktree-wt-alpha-main').click();

    // Embedded Commit -> stage file -> Amend pushed-HEAD warning -> HOOK_REJECTED draft preservation
    await expect(page.getByTestId('diff-file-tree').getByTestId('embedded-commit-box')).toBeVisible();
    await expect(page.getByTestId('staged-file-count')).toHaveText('已暂存 1 个文件');
    await page.getByTestId('stage-file-src/engine.ts').click();
    await page.getByTestId('commit-summary-input').fill('feat: preserve draft on hook fail');
    await page.getByTestId('commit-amend-checkbox').check();
    await expect(page.getByTestId('amend-pushed-warning')).toBeVisible();
    await expect(page.getByTestId('commit-submit-btn')).toBeDisabled();
    await page.getByTestId('amend-confirm-checkbox').check();
    await expect(page.getByTestId('commit-submit-btn')).toBeEnabled();
    await page.getByTestId('commit-submit-btn').click();

    await expect(page.getByTestId('hook-rejected-panel')).toBeVisible();
    await expect(page.getByTestId('staged-file-count')).toHaveText('已暂存 2 个文件');
    await page.getByTestId('show-hook-output').click();
    await expect(page.getByTestId('hook-rejected-output')).toContainText(
      'pre-commit: eslint found 1 unused variable'
    );
    await expect(page.getByTestId('commit-summary-input')).toHaveValue(
      'feat: preserve draft on hook fail'
    );

    await page.getByTestId('copy-hook-output').click();
    await expect(page.getByTestId('copy-hook-output')).toHaveText('已复制');
    await page.keyboard.press('Escape');
    await page.getByTestId('radar-settings-btn').click();
    await page.getByTestId('preferences-tab-diagnostics').click();
    await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
    await expect(page.getByTestId('diagnostics-memory-pill')).toHaveText('152.0 MB');
    await page.getByTestId('diagnostics-memory-pill').click();
    await expect(page.getByTestId('diagnostics-attribution-method')).toContainText(/responsible/i);
    await expect(page.getByTestId('diagnostics-memory-card')).toContainText('预算 300 MB');
    await expect(page.getByTestId('diagnostics-lock-path')).toContainText('.git/index.lock');
    await expect(page.getByTestId('env-hint-path')).toBeVisible();
    await expect(page.getByTestId('env-hint-ssh')).toBeVisible();

    // The former bottom clearance guard now protects the last log row inside a scrollable sheet.
    await expect(page.locator('.app-bottom-dock, [data-testid="git-ops-toolbar"]')).toHaveCount(0);
    const logTable = page.getByTestId('diagnostics-command-table');
    await logTable.scrollIntoViewIfNeeded();
    const bottomVisible = await logTable.evaluate(el => {
      const { left, right, bottom } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint((left + right) / 2, bottom - 3));
    });
    expect(bottomVisible).toBe(true);
    await page.screenshot({ path: screenshotPath('commit-diagnostics-dark-1280x800') });
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('commit-summary-input')).toHaveValue('feat: preserve draft on hook fail');
    await page.getByTestId('sync-dropdown').click();

    // Strong confirmation modal for `--force-with-lease` (BR-002)
    await page.getByTestId('git-op-force-push-lease').click();
    await expect(page.getByTestId('confirm-modal')).toBeVisible();
    await expect(page.getByTestId('strong-confirm-impact')).toContainText('origin/feat/review-v1');
    await expect(page.getByTestId('strong-confirm-impact')).toContainText('--force-with-lease');
    await expect(page.getByTestId('confirm-modal-submit')).toBeDisabled();
    await page.getByTestId('strong-confirm-checkbox').check();
    await expect(page.getByTestId('confirm-modal-submit')).toBeEnabled();
    await page.getByTestId('confirm-modal-cancel').click();

    // Merge conflict banner -> Abort enabled
    await page.getByTestId('radar-worktree-wt-merge-conflict').click();
    await expect(page.getByTestId('conflict-banner')).toBeVisible();
    await expect(page.getByTestId('conflict-abort-btn')).toBeEnabled();
    await expect(page.getByTestId('conflict-abort-btn')).toContainText('中止 Merge');
    await expect(page.getByTestId('conflict-file-chip-src/router.ts')).toBeVisible();

    // Stash conflict banner -> destructive Abort DISABLED (spec.md approval condition #3)
    await page.getByTestId('radar-worktree-wt-stash-conflict').click();
    await expect(page.getByTestId('conflict-banner')).toBeVisible();
    await expect(page.getByTestId('stash-abort-disabled-badge')).toBeVisible();
    await expect(page.getByTestId('stash-conflict-guidance')).toBeVisible();
    await expect(page.getByTestId('conflict-abort-btn')).toBeDisabled();
    await expect(page.getByTestId('conflict-abort-btn')).toContainText('无法中止');

    await page.screenshot({ path: screenshotPath('gitops-conflicts-dark-1280x800') });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('AC-010, AC-011, AC-012: CommitGraphView, FilesBlameSlot, & Live CodeMirror 6 InlineEditSlot + Conflict Modal + Unsaved Guard (1280x800 light)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'light' });
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await installStatefulTauriBridge(page, { failInlineSaveWithConflict: true });

    await page.goto('/');
    await page.getByTestId('radar-worktree-wt-alpha-main').click();

    // AC-010: Commit Graph view, pagination, WIP/worktree pills, and filter
    await page.getByTestId('mode-tab-graph').click();
    await expect(page.getByTestId('commit-graph-view')).toBeVisible();
    await expect(page.getByTestId('graph-ref-wip')).toBeVisible();
    await expect(page.getByTestId('graph-ref-head')).toBeVisible();
    // This short page fits in the viewport. It should fill automatically.
    await expect(page.getByTestId('graph-load-more')).toHaveCount(0);
    await expect(page.getByTestId('graph-end-of-history')).toBeVisible();
    await expect(page.getByTestId('graph-row-c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4')).toBeVisible();

    // Visual regression guard: graph lane header stays between references and commit message
    const graphHeaderGap = await page.getByTestId('commit-graph-view').evaluate((root) => {
      const divs = Array.from(root.querySelectorAll('div'));
      const graphCol = divs.find((d) => d.textContent?.trim() === '图');
      const commitCol = divs.find((d) => d.textContent?.trim() === '提交信息');
      const refs = root.querySelector('.graph-columns [data-column=refs]');
      if (!refs || !graphCol || refs.getBoundingClientRect().right > graphCol.getBoundingClientRect().left + 0.5) return null;
      if (!graphCol || !commitCol) return null;
      const gStyle = getComputedStyle(graphCol);
      const gRect = graphCol.getBoundingClientRect();
      const cRect = commitCol.getBoundingClientRect();
      return {
        graphWidth: gRect.width,
        paddingRight: Number.parseFloat(gStyle.paddingRight),
        commitLeftMinusGraphLeft: cRect.left - gRect.left,
      };
    });
    expect(graphHeaderGap).not.toBeNull();
    expect(graphHeaderGap!.graphWidth).toBeGreaterThanOrEqual(68);
    expect(graphHeaderGap!.paddingRight).toBeGreaterThanOrEqual(8);
    expect(graphHeaderGap!.commitLeftMinusGraphLeft).toBeGreaterThanOrEqual(68);

    await page.screenshot({ path: screenshotPath('graph-light-1280x800') });

    await page.getByTestId('graph-advanced-search').click();
    await page.getByTestId('graph-filter-author').fill('Bob');
    await page.getByTestId('graph-filter-apply').click();
    await expect(page.getByTestId('graph-row-b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3')).toBeVisible();
    await page.getByTestId('graph-clear-filters').click();

    // Inspect commit jumps cleanly back to DiffWorkbench
    const selectedSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
    await page.getByTestId('graph-row-' + selectedSha).click();
    await expect(page.getByTestId('commit-detail-pane')).toContainText('double engine factor');
    await page.getByTestId('commit-detail-expand').click();
    await expect(page.getByTestId('scope-dropdown')).toContainText('Commit ' + selectedSha.slice(0, 8));
    await expect(page.getByTestId('diff-workbench')).toBeVisible();

    // AC-011: Files tab with unchanged file, Blame toggle, & Line History
    await page.getByTestId('scope-dropdown').click();
    await page.getByTestId('mode-tab-files').click();
    await expect(page.getByTestId('files-blame-slot-files_tab')).toBeVisible();
    await page.getByTestId('repo-file-src/unchanged.ts').click();
    await expect(page.getByTestId('file-viewer-path')).toContainText('src/unchanged.ts');
    await page.getByTestId('toggle-blame-btn').click();
    await expect(page.getByTestId('blame-gutter-1')).toContainText('Alice Reviewer');
    await expect(page.getByTestId('blame-uncommitted-label-3')).toBeVisible();
    await page.getByTestId('open-file-history-btn').click();
    await expect(page.getByTestId('history-panel')).toBeVisible();
    await expect(page.getByTestId('history-rename-badge-a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2')).toBeVisible();

    await page.screenshot({ path: screenshotPath('files-blame-light-1280x800') });

    // AC-012: Live CodeMirror 6 InlineEditSlot in Split mode + UnsavedDraftGuard + EditConflictModal
    await page.getByTestId('radar-worktree-wt-alpha-main').click();
    // Switch projects from the Files tab before returning to the original edit target.
    await page.getByTestId('radar-worktree-wt-alpha-detached').click();
    await expect(page.getByTestId('radar-worktree-wt-alpha-detached')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('diff-file-card-src/worker.ts')).toBeVisible();
    await page.getByTestId('radar-worktree-wt-alpha-main').click();
    await page.getByTestId('scope-dropdown').click();
    await page.getByTestId('scope-btn-uncommitted').click();
    await page.getByTestId('file-edit-btn-src/engine.ts').click();

    await expect(page.getByTestId('inline-edit-split-grid')).toBeVisible();
    await expect(page.getByTestId('inline-edit-reference-pane')).toContainText('return input + 1;');
    await expect(page.getByTestId('inline-edit-line-ending')).toHaveText('CRLF');
    await expect(page.getByTestId('inline-edit-staged-banner')).toBeVisible();
    await expect(page.getByTestId('inline-codemirror-host')).toHaveAttribute(
      'data-editor-engine',
      'codemirror6'
    );

    // Wait for real CodeMirror 6 `.cm-content` editor to mount and type an edit
    const cmContent = page.locator('[data-testid="inline-codemirror-host"] .cm-content');
    await expect(cmContent).toBeVisible();
    await cmContent.click();
    await page.keyboard.type('// live webkit edit\n');
    await expect(page.getByTestId('inline-edit-dirty-badge')).toBeVisible();

    // UnsavedDraftGuard intercepts Cancel when dirty
    await page.getByTestId('inline-edit-cancel-btn').click();
    await expect(page.getByTestId('inline-unsaved-draft-modal')).toBeVisible();
    await page.getByTestId('unsaved-guard-cancel').click();
    await expect(page.getByTestId('inline-unsaved-draft-modal')).toHaveCount(0);

    // Save triggers simulated EXTERNAL_EDIT_CONFLICT -> EditConflictModal with strong overwrite confirmation
    await page.getByTestId('inline-edit-save-btn').click();
    await expect(page.getByTestId('edit-conflict-modal')).toBeVisible();
    await expect(page.getByTestId('conflict-overwrite-submit')).toBeDisabled();

    await page.screenshot({ path: screenshotPath('inline-edit-conflict-light-1280x800') });

    await page.getByTestId('conflict-overwrite-checkbox').check();
    await expect(page.getByTestId('conflict-overwrite-submit')).toBeEnabled();
    await page.getByTestId('conflict-overwrite-submit').click();
    await expect(page.getByTestId('edit-conflict-modal')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('AC-019 (OBS-003): ErrorBoundary catches synthetic render crash and recovers cleanly on Reload Workbench', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installStatefulTauriBridge(page, { failFirstTreeWithMalformedRender: true });

    await page.goto('/');
    await expect(page.getByTestId('error-boundary-fallback')).toBeVisible();
    await expect(page.getByTestId('error-boundary-fallback')).toContainText(
      '已保存的批注、审阅进度和磁盘上的 Git 仓库不受影响。'
    );

    // Reload Workbench recovers into healthy app with 0 errors post-reload
    const postReloadErrors: string[] = [];
    page.on('pageerror', (err) => postReloadErrors.push(err.message));
    await page.getByRole('button', { name: '重新载入工作台' }).click();
    await expect(page.getByTestId('wa-diff-shell')).toBeVisible();
    await expect(page.getByTestId('diff-workbench')).toBeVisible();
    await expect(page.getByTestId('radar-worktree-wt-alpha-main')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('all-dirty-aggregator')).toHaveCount(0);
    expect(postReloadErrors).toEqual([]);
  });
});
