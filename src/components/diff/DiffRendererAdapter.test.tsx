import { afterEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { DiffFileEntry } from '../../types/ipc';

if (typeof document === 'undefined' || typeof customElements === 'undefined') {
  const win =
    typeof window !== 'undefined' && 'customElements' in window
      ? (window as unknown as Window)
      : new Window();
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    customElements: win.customElements,
  });
}

const {
  DiffRendererAdapter,
  extractLineSnippet,
  supportsPierreWorkerRuntime,
  synthesizeUnifiedPatch,
} = await import('./DiffRendererAdapter');

afterEach(() => {
  cleanup();
});

function makeSampleFile(overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'repo-01',
    worktreeId: 'wt-01',
    worktreePath: '/tmp/repo-01',
    worktreeName: 'main',
    branchOrSha: 'main',
    path: 'src/review.ts',
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 2,
    deletions: 1,
    byteSize: 256,
    lineCount: 6,
    diffSha256: 'abc123def456',
    patchText: [
      'diff --git a/src/review.ts b/src/review.ts',
      '--- a/src/review.ts',
      '+++ b/src/review.ts',
      '@@ -1,3 +1,4 @@',
      ' export function score(x: number): number {',
      '-  return x + 1;',
      '+  const bonus = 2;',
      '+  return x + bonus;',
      ' }',
      '',
    ].join('\n'),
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
          { kind: 'context', oldLine: 1, newLine: 1, content: 'export function score(x: number): number {' },
          { kind: 'del', oldLine: 2, content: '  return x + 1;' },
          { kind: 'add', newLine: 2, content: '  const bonus = 2;' },
          { kind: 'add', newLine: 3, content: '  return x + bonus;' },
          { kind: 'context', oldLine: 3, newLine: 4, content: '}' },
        ],
      },
    ],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

describe('DiffRendererAdapter (A-SPEC-01 / DEC-005)', () => {
  it('detects happy-dom absence of real Web Worker and renders graceful fallback', () => {
    expect(supportsPierreWorkerRuntime()).toBe(false);

    const onRenderReady = mock(() => {});
    const file = makeSampleFile();
    const view = render(
      <DiffRendererAdapter
        file={file}
        layout="split"
        showWhitespace={true}
        wordWrap={true}
        collapseUnchanged={false}
        onRenderReady={onRenderReady}
      />
    );

    const root = view.getByTestId('diff-renderer-fallback');
    expect(root.getAttribute('data-layout')).toBe('split');
    expect(root.getAttribute('data-show-whitespace')).toBe('true');
    expect(root.getAttribute('data-word-wrap')).toBe('true');
    expect(root.getAttribute('data-collapse-unchanged')).toBe('false');
    expect(view.getByText('src/review.ts')).toBeTruthy();
    expect(view.getByText('+2 / -1')).toBeTruthy();
    // Whitespace visualization converts leading spaces into middle dots
    expect(view.getByText(/··const·bonus·=·2;/)).toBeTruthy();
    expect(onRenderReady).toHaveBeenCalledTimes(1);
  });

  it('switches between split and unified layout and emits onSelectLineRange with snippet', () => {
    const onSelectLineRange = mock(
      (_side: 'old' | 'new', _start: number, _end: number, _snippet: string) => {}
    );
    const file = makeSampleFile();
    const view = render(
      <DiffRendererAdapter
        file={file}
        layout="unified"
        showWhitespace={false}
        onSelectLineRange={onSelectLineRange}
      />
    );

    const root = view.getByTestId('diff-renderer-fallback');
    expect(root.getAttribute('data-layout')).toBe('unified');

    const addedLine = view.getByText('const bonus = 2;');
    fireEvent.click(addedLine);

    expect(onSelectLineRange).toHaveBeenCalledTimes(1);
    expect(onSelectLineRange).toHaveBeenCalledWith('new', 2, 2, '  const bonus = 2;');

    const deletedLine = view.getByText('return x + 1;');
    fireEvent.click(deletedLine);
    expect(onSelectLineRange).toHaveBeenCalledWith('old', 2, 2, '  return x + 1;');
  });

  it('synthesizes unified patches from hunks and extracts line snippets from patchText/full content', () => {
    const hunkOnly = makeSampleFile({ patchText: undefined });
    const synthesized = synthesizeUnifiedPatch(hunkOnly);
    expect(synthesized).toContain('diff --git a/src/review.ts b/src/review.ts');
    expect(synthesized).toContain('+  const bonus = 2;');
    expect(synthesized).toContain('-  return x + 1;');

    const patchOnly = makeSampleFile({ hunks: [] });
    expect(extractLineSnippet(patchOnly, 'new', 2, 3)).toBe(
      '  const bonus = 2;\n  return x + bonus;'
    );
    expect(extractLineSnippet(patchOnly, 'old', 2, 2)).toBe('  return x + 1;');

    const fullContent = makeSampleFile({
      hunks: [],
      patchText: undefined,
      newContent: 'line1\nline2\nline3\nline4\n',
    });
    expect(extractLineSnippet(fullContent, 'new', 2, 3)).toBe('line2\nline3');
  });
});

it('labels empty text diffs in Chinese and preserves the file path', () => {
  const file = makeSampleFile({ patchText: '', hunks: [] });
  const view = render(<DiffRendererAdapter file={file} layout="unified" />);
  expect(view.getByText('暂无文本差异。')).toBeTruthy();
  expect(view.getByRole('list').getAttribute('aria-label')).toContain(file.path);
});
