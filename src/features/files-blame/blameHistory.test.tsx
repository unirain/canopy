import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type { BlameLine, FileHistoryEntry, WorktreeSummary } from '../../types/ipc';

// Register happy-dom globals BEFORE importing React / @testing-library/react, and backfill
// any DOM constructors omitted by earlier test files when running the full `bun test src/` suite.
const activeWin =
  typeof window !== 'undefined' && 'document' in window
    ? (window as unknown as Window)
    : new Window();
Object.assign(globalThis, {
  window: activeWin,
  document: activeWin.document,
  navigator: activeWin.navigator,
  HTMLElement: activeWin.HTMLElement,
  HTMLInputElement: activeWin.HTMLInputElement,
  HTMLTextAreaElement: activeWin.HTMLTextAreaElement,
  HTMLSelectElement: activeWin.HTMLSelectElement,
  HTMLButtonElement: activeWin.HTMLButtonElement,
  Element: activeWin.Element,
  Node: activeWin.Node,
  Event: activeWin.Event,
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  customElements: activeWin.customElements,
});

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');

function typeIntoInput(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.keyUp(element, { key: value.slice(-1) || 'Backspace' });
}

type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled invoke');
};

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { FilesBlameSlot } = await import('./FilesBlameSlot');

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-main',
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/wa-diff/.git',
    repoName: 'wa-diff',
    name: 'main',
    path: '/tmp/wa-diff',
    isMain: true,
    branch: 'feat/task-011',
    headShortSha: 'c0ffee1',
    detached: false,
    unborn: false,
    dirtyFileCount: 1,
    stagedCount: 0,
    unstagedCount: 1,
    untrackedCount: 0,
    insertions: 4,
    deletions: 1,
    ahead: 1,
    behind: 0,
    openNoteCount: 0,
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
    lastRefreshedAt: '2026-12-26T00:00:00Z',
    ...overrides,
  };
}

const SAMPLE_TS_CONTENT = [
  'export function computeDelta(a: number, b: number): number {',
  '  // Guard against NaN',
  '  if (Number.isNaN(a)) return 0;',
  '  return a - b;',
  '}',
  '',
].join('\n');

const SAMPLE_BLAME: BlameLine[] = [
  {
    lineNumber: 1,
    sha: '1111111111111111111111111111111111111111',
    shortSha: '1111111',
    author: 'Alice Origin',
    timestamp: Math.floor(Date.now() / 1000) - 86400 * 3,
    summary: 'Add computeDelta helper',
    isUncommitted: false,
    content: 'export function computeDelta(a: number, b: number): number {',
  },
  {
    lineNumber: 2,
    sha: '1111111111111111111111111111111111111111',
    shortSha: '1111111',
    author: 'Alice Origin',
    timestamp: Math.floor(Date.now() / 1000) - 86400 * 3,
    summary: 'Add computeDelta helper',
    isUncommitted: false,
    content: '  // Guard against NaN',
  },
  {
    lineNumber: 3,
    sha: '2222222222222222222222222222222222222222',
    shortSha: '2222222',
    author: 'Bob Reviewer',
    timestamp: Math.floor(Date.now() / 1000) - 3600 * 2,
    summary: 'Fix NaN guard',
    isUncommitted: false,
    content: '  if (Number.isNaN(a)) return 0;',
  },
  {
    lineNumber: 4,
    sha: '0000000000000000000000000000000000000000',
    shortSha: '0000000',
    author: 'Not Committed Yet',
    timestamp: Math.floor(Date.now() / 1000),
    summary: 'Not Committed Yet',
    isUncommitted: true,
    content: '  return a - b;',
  },
  {
    lineNumber: 5,
    sha: '1111111111111111111111111111111111111111',
    shortSha: '1111111',
    author: 'Alice Origin',
    timestamp: Math.floor(Date.now() / 1000) - 86400 * 3,
    summary: 'Add computeDelta helper',
    isUncommitted: false,
    content: '}',
  },
];

beforeEach(() => {
  invokeSpy.mockClear();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args),
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  };
  mockInvokeImpl = async () => [];
});

afterEach(() => {
  cleanup();
  const winRecord = window as unknown as Record<string, unknown>;
  if (prevTauriInternals === undefined) {
    delete winRecord.__TAURI_INTERNALS__;
  } else {
    winRecord.__TAURI_INTERNALS__ = prevTauriInternals;
  }
});

describe('FilesBlameSlot in files_tab mode', () => {
  it('lists tracked files including unchanged ones, filters via search, toggles Blame, selects line range for -L history, and opens commits', async () => {
    const inspectedShas: string[] = [];
    const lineHistoryEntries: FileHistoryEntry[] = [
      {
        sha: '2222222222222222222222222222222222222222',
        shortSha: '2222222',
        author: 'Bob Reviewer',
        timestamp: Math.floor(Date.now() / 1000) - 3600,
        subject: 'Fix NaN guard',
      },
      {
        sha: '1111111111111111111111111111111111111111',
        shortSha: '1111111',
        author: 'Alice Origin',
        timestamp: Math.floor(Date.now() / 1000) - 86400 * 3,
        subject: 'Add computeDelta helper',
      },
    ];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'list_repo_files') {
        return ['README.md', 'src/core/delta.ts', 'src/core/unchanged.ts'];
      }
      if (cmd === 'read_repo_file') {
        if (args?.filePath === 'src/core/delta.ts') return SAMPLE_TS_CONTENT;
        return '# wa-diff\n';
      }
      if (cmd === 'get_file_blame') {
        return SAMPLE_BLAME;
      }
      if (cmd === 'get_line_history') {
        return lineHistoryEntries;
      }
      if (cmd === 'get_file_history') {
        return lineHistoryEntries;
      }
      return [];
    };

    const view = render(
      <FilesBlameSlot
        worktree={makeWorktree()}
        mode="files_tab"
        onInspectCommit={(sha) => inspectedShas.push(sha)}
      />
    );

    // Wait for tree to load all tracked files (including unchanged).
    await waitFor(() => {
      expect(view.getByTestId('repo-file-src/core/unchanged.ts')).toBeTruthy();
      expect(view.getByTestId('repo-file-src/core/delta.ts')).toBeTruthy();
    });

    // Incremental search filters tracked files cleanly.
    const searchInput = view.getByTestId('repo-files-search');
    typeIntoInput(searchInput, 'delta');
    await waitFor(() => {
      expect(view.queryByTestId('repo-file-README.md')).toBeNull();
      expect(view.getByTestId('repo-file-src/core/delta.ts')).toBeTruthy();
    });

    // Select `src/core/delta.ts` and verify content renders.
    fireEvent.click(view.getByTestId('repo-file-src/core/delta.ts'));
    await waitFor(() => {
      expect(view.getByTestId('file-viewer-path').textContent).toBe('src/core/delta.ts');
      expect(view.getByTestId('file-line-3').textContent).toContain('Number.isNaN');
    });

    expect(view.getByText('export').style.color).toBe('var(--accent)');
    expect(view.getByText('// Guard against NaN').style.color).toBe('var(--text-muted)');
    expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'get_file_blame')).toBe(false);

    // Toggle on-demand Git Blame and verify gutter attribution + uncommitted badge + clickable SHA.
    fireEvent.click(view.getByTestId('toggle-blame-btn'));
    await waitFor(() => {
      expect(view.getByTestId('blame-commit-btn-1').textContent).toBe('1111111');
      expect(view.getByTestId('blame-commit-btn-3').textContent).toBe('2222222');
      expect(view.getByTestId('blame-uncommitted-label-4').textContent).toBe('未提交');
    });

    expect(invokeSpy.mock.calls.find(([cmd]) => cmd === 'get_file_blame')?.[1]).toEqual({
      worktreePath: '/tmp/wa-diff', filePath: 'src/core/delta.ts', rev: null,
    });
    expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'get_diff_file_blame')).toBe(false);

    // Clicking blame commit SHA invokes `onInspectCommit(fullSha)`.
    fireEvent.click(view.getByTestId('blame-commit-btn-3'));
    expect(inspectedShas).toEqual(['2222222222222222222222222222222222222222']);

    // Click line 2, Shift-click line 4 -> trigger Line History (`git log -L 2,4`).
    fireEvent.click(view.getByTestId('line-num-2'));
    fireEvent.click(view.getByTestId('line-num-4'), { shiftKey: true });
    await waitFor(() => {
      expect(view.getByTestId('trigger-line-history-btn').textContent).toContain('L2-4');
    });
    fireEvent.click(view.getByTestId('trigger-line-history-btn'));

    await waitFor(() => {
      expect(view.getByTestId('history-panel')).toBeTruthy();
      expect(view.getByTestId('history-entry-2222222222222222222222222222222222222222')).toBeTruthy();
    });

    const lineHistCall = invokeSpy.mock.calls.find(([cmd]) => cmd === 'get_line_history');
    expect(lineHistCall?.[1]).toMatchObject({
      worktreePath: '/tmp/wa-diff',
      filePath: 'src/core/delta.ts',
      startLine: 2,
      endLine: 4,
      limit: 50,
    });

    // Clicking a line-history commit also calls `onInspectCommit`.
    fireEvent.click(view.getByTestId('history-entry-1111111111111111111111111111111111111111'));
    expect(inspectedShas).toEqual([
      '2222222222222222222222222222222222222222',
      '1111111111111111111111111111111111111111',
    ]);
  });

  it('shows clear untracked notice when blame returns empty and handles read errors gracefully', async () => {
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'list_repo_files') {
        return ['src/new.ts', 'assets/binary.dat'];
      }
      if (cmd === 'read_repo_file') {
        if (args?.filePath === 'assets/binary.dat') {
          throw { code: 'IO_ERROR', message: 'File appears to be a binary file' };
        }
        return 'export const fresh = true;\n';
      }
      if (cmd === 'get_file_blame') {
        return [];
      }
      return [];
    };

    const view = render(
      <FilesBlameSlot
        worktree={makeWorktree()}
        initialFilePath="src/new.ts"
        mode="files_tab"
        onInspectCommit={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('file-line-1').textContent).toContain('fresh');
    });

    fireEvent.click(view.getByTestId('toggle-blame-btn'));
    await waitFor(() => {
      expect(view.getByTestId('blame-untracked-notice').textContent).toContain('未跟踪文件');
    });

    // Selecting a binary/unreadable file displays a clean viewer error card.
    fireEvent.click(view.getByTestId('repo-file-assets/binary.dat'));
    await waitFor(() => {
      expect(view.getByTestId('file-viewer-error').textContent).toContain('二进制文件');
    });
  });
});

describe('FilesBlameSlot in blame_drawer and history_drawer modes', () => {
  it('mounts blame_drawer with Blame enabled on initialFilePath, detects shallow boundary, and switches to History', async () => {
    const inspectedShas: string[] = [];
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'read_repo_file') return 'const shallow = 1;\n';
      if (cmd === 'get_file_blame') {
        return [
          {
            lineNumber: 1,
            sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            shortSha: '^aaaaaaa',
            author: 'Shallow Author',
            timestamp: Math.floor(Date.now() / 1000) - 600,
            summary: 'Shallow tip commit',
            isUncommitted: false,
            content: 'const shallow = 1;',
          },
        ] satisfies BlameLine[];
      }
      if (cmd === 'get_file_history') {
        return [
          {
            sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            shortSha: '^aaaaaaa',
            author: 'Shallow Author',
            timestamp: Math.floor(Date.now() / 1000) - 600,
            subject: 'Shallow tip commit',
          },
        ] satisfies FileHistoryEntry[];
      }
      return [];
    };

    const view = render(
      <FilesBlameSlot
        worktree={makeWorktree()}
        initialFilePath="src/shallow.ts"
        mode="blame_drawer"
        onInspectCommit={(sha) => inspectedShas.push(sha)}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('files-blame-slot-blame_drawer')).toBeTruthy();
      expect(view.getByTestId('blame-shallow-notice')).toBeTruthy();
      expect(view.getByTestId('blame-commit-btn-1').textContent).toBe('^aaaaaaa');
    });

    // Clicking shallow boundary blame button still passes clean full SHA.
    fireEvent.click(view.getByTestId('blame-commit-btn-1'));
    expect(inspectedShas).toEqual(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);

    // Quick switch to History inside the drawer.
    fireEvent.click(view.getByTestId('drawer-switch-history'));
    await waitFor(() => {
      expect(view.getByTestId('history-panel')).toBeTruthy();
      expect(view.getByTestId('history-shallow-notice')).toBeTruthy();
    });
  });

  it('mounts history_drawer displaying rename badge, Load More pagination, and optional lineRange prop', async () => {
    const inspectedShas: string[] = [];
    const fiftyEntries: FileHistoryEntry[] = Array.from({ length: 50 }, (_, idx) => ({
      sha: `${String(idx + 1).padStart(40, '0')}`,
      shortSha: `${String(idx + 1).padStart(7, '0')}`,
      author: 'Carol Maintainer',
      timestamp: Math.floor(Date.now() / 1000) - idx * 3600,
      subject: idx === 1 ? 'Rename legacy path to modern path' : `Commit #${idx + 1}`,
      oldPath: idx === 1 ? 'src/legacy/old.ts' : undefined,
    }));

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'get_file_history') {
        const lim = Number(args?.limit ?? 50);
        return fiftyEntries.slice(0, Math.min(lim, fiftyEntries.length));
      }
      if (cmd === 'get_line_history') {
        return [fiftyEntries[0]];
      }
      return [];
    };

    const view = render(
      <FilesBlameSlot
        worktree={makeWorktree()}
        initialFilePath="src/modern/new.ts"
        mode="history_drawer"
        onInspectCommit={(sha) => inspectedShas.push(sha)}
      />
    );

    const renameSha = `${'2'.padStart(40, '0')}`;
    await waitFor(() => {
      expect(view.getByTestId('files-blame-slot-history_drawer')).toBeTruthy();
      const badge = view.getByTestId(`history-rename-badge-${renameSha}`);
      expect(badge.textContent).toContain('src/legacy/old.ts');
      expect(badge.textContent).toContain('src/modern/new.ts');
      expect(view.getByTestId('history-load-more-btn')).toBeTruthy();
    });

    expect(view.queryByTestId('drawer-switch-blame')).toBeNull();
    expect(view.queryByTestId('toggle-blame-btn')).toBeNull();
    expect(view.queryByTestId('file-viewer-with-blame')).toBeNull();
    expect(invokeSpy.mock.calls.some(([cmd]) => cmd === 'get_file_blame' || cmd === 'read_repo_file')).toBe(false);

    // Trigger bounded Load More -> requests limit 100.
    fireEvent.click(view.getByTestId('history-load-more-btn'));
    await waitFor(() => {
      const calls = invokeSpy.mock.calls.filter(([cmd]) => cmd === 'get_file_history');
      expect(calls.some(([, arg]) => arg?.limit === 100)).toBe(true);
    });

    // Click rename commit -> calls `onInspectCommit`.
    fireEvent.click(view.getByTestId(`history-entry-${renameSha}`));
    expect(inspectedShas).toEqual([renameSha]);

    // Rerender with explicit `lineRange` prop -> triggers `get_line_history`.
    view.rerender(
      <FilesBlameSlot
        worktree={makeWorktree()}
        initialFilePath="src/modern/new.ts"
        mode="history_drawer"
        lineRange={{ start: 10, end: 15 }}
        onInspectCommit={(sha) => inspectedShas.push(sha)}
      />
    );

    await waitFor(() => {
      const lineCall = invokeSpy.mock.calls.find(([cmd]) => cmd === 'get_line_history');
      expect(lineCall?.[1]).toMatchObject({
        filePath: 'src/modern/new.ts',
        startLine: 10,
        endLine: 15,
      });
    });
  });
});
