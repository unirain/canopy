import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  Annotation,
  DiffFileEntry,
  ExportAnnotationsResult,
  ViewedRecord,
  WorktreeSummary,
} from '../../types/ipc';

// Register happy-dom globals BEFORE importing React / @testing-library/react / dompurify,
// and backfill any constructors omitted by earlier test files during `bun test src/`.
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
  CustomEvent: activeWin.CustomEvent,
  InputEvent: activeWin.InputEvent,
  MouseEvent: activeWin.MouseEvent,
  KeyboardEvent: activeWin.KeyboardEvent,
  customElements: activeWin.customElements,
});

const { act, cleanup, fireEvent, render, waitFor } = await import(
  '@testing-library/react'
);

/**
 * Simulates typing into a controlled React input/textarea reliably whether `react-dom`
 * initialized before or after `happy-dom` in a multi-file `bun test src/` run.
 */
function typeIntoField(element: HTMLElement, value: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value } });
  fireEvent.input(element, { target: { value } });
  fireEvent.keyUp(element, { key: value.slice(-1) || 'Backspace' });
}

type InvokeHandler = (
  cmd: string,
  args?: Record<string, unknown>
) => unknown | Promise<unknown>;

let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled Tauri invoke in review.test.tsx');
};

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { ViewedBadge } = await import('./ViewedBadge');
const {
  renderSafeMarkdown,
  SafeMarkdownBody,
  sanitizeHtmlWithDomPurify,
} = await import('./AnnotationThread');
const { ReviewOverlaySlot } = await import('./ReviewOverlaySlot');
const { NotesDrawer } = await import('./NotesDrawer');
const { SELECT_LINE_RANGE_EVENT, useReviewStore } = await import('./reviewStore');

function makeFile(overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-alpha',
    repoCommonGitDir: '/tmp/alpha/.git',
    repoName: 'alpha',
    worktreeId: 'wt-alpha-main',
    worktreePath: '/tmp/alpha',
    worktreeName: 'main',
    branchOrSha: 'feat/review',
    path: 'src/auth.ts',
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 3,
    deletions: 1,
    byteSize: 380,
    lineCount: 6,
    diffSha256: 'sha-file-v1',
    patchText: [
      'diff --git a/src/auth.ts b/src/auth.ts',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -10,3 +10,5 @@',
      ' export function verifyToken(raw: string) {',
      '-  return raw.length > 0;',
      '+  const trimmed = raw.trim();',
      '+  if (!trimmed) return false;',
      '+  return trimmed.startsWith("tok_");',
      ' }',
      '',
    ].join('\n'),
    hunks: [
      {
        index: 0,
        header: '@@ -10,3 +10,5 @@',
        oldStart: 10,
        oldLines: 3,
        newStart: 10,
        newLines: 5,
        staged: false,
        lines: [
          {
            kind: 'context',
            oldLine: 10,
            newLine: 10,
            content: 'export function verifyToken(raw: string) {',
          },
          { kind: 'del', oldLine: 11, content: '  return raw.length > 0;' },
          { kind: 'add', newLine: 11, content: '  const trimmed = raw.trim();' },
          { kind: 'add', newLine: 12, content: '  if (!trimmed) return false;' },
          {
            kind: 'add',
            newLine: 13,
            content: '  return trimmed.startsWith("tok_");',
          },
          { kind: 'context', oldLine: 12, newLine: 14, content: '}' },
        ],
      },
    ],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

function makeWorktree(overrides: Partial<WorktreeSummary> = {}): WorktreeSummary {
  return {
    id: 'wt-alpha-main',
    repoId: 'repo-alpha',
    repoCommonGitDir: '/tmp/alpha/.git',
    repoName: 'alpha',
    name: 'main',
    path: '/tmp/alpha',
    isMain: true,
    branch: 'feat/review',
    headShortSha: 'a1b2c3d',
    detached: false,
    unborn: false,
    dirtyFileCount: 2,
    stagedCount: 0,
    unstagedCount: 2,
    untrackedCount: 0,
    insertions: 12,
    deletions: 4,
    ahead: 1,
    behind: 0,
    openNoteCount: 2,
    outdatedNoteCount: 1,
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

function makeAnnotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: 'ann-1',
    repoCommonGitDir: '/tmp/alpha/.git',
    repoName: 'alpha',
    worktreePath: '/tmp/alpha',
    worktreeName: 'main',
    branchOrSha: 'feat/review',
    scopeKey: 'uncommitted',
    filePath: 'src/auth.ts',
    side: 'new',
    startLine: 11,
    endLine: 13,
    snippetText:
      '  const trimmed = raw.trim();\n  if (!trimmed) return false;\n  return trimmed.startsWith("tok_");',
    snippetHash: 'hash-1',
    bodyMarkdown: 'Validate token prefix **case-sensitively**.',
    status: 'open',
    createdAt: '2026-12-26T01:00:00Z',
    updatedAt: '2026-12-26T01:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  useReviewStore.getState().reset();
  invokeSpy.mockClear();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) =>
      invokeSpy(cmd, args),
  };
  mockInvokeImpl = async () => null;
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

describe('ViewedBadge (FR-010, FR-011)', () => {
  it('toggles Unviewed -> Viewed -> Unviewed via set_file_viewed IPC and renders Stale badge', async () => {
    const file = makeFile({ viewedStatus: 'unviewed' });
    const onRefreshRequested = mock(() => {});

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'set_file_viewed') {
        const viewed = Boolean(args?.viewed);
        if (!viewed) return null;
        const rec: ViewedRecord = {
          repoCommonGitDir: String(args?.repoCommonGitDir),
          worktreePath: String(args?.worktreePath),
          scopeKey: String(args?.scopeKey),
          filePath: String(args?.filePath),
          diffSha256: String(args?.diffSha256),
          status: 'viewed',
          updatedAt: '2026-12-26T02:00:00Z',
        };
        return rec;
      }
      return null;
    };

    const view = render(
      <ViewedBadge
        file={file}
        scopeKey="uncommitted"
        onRefreshRequested={onRefreshRequested}
      />
    );

    const badge = view.getByTestId('viewed-badge-src/auth.ts');
    expect(badge.getAttribute('data-viewed-status')).toBe('unviewed');
    expect(badge.getAttribute('aria-pressed')).toBe('false');

    // Click -> mark Viewed
    fireEvent.click(badge);
    await waitFor(() => {
      expect(badge.getAttribute('data-viewed-status')).toBe('viewed');
      expect(badge.textContent).toContain('已审阅 ✓');
    });

    expect(invokeSpy).toHaveBeenCalledWith('set_file_viewed', {
      repoCommonGitDir: '/tmp/alpha/.git',
      worktreePath: '/tmp/alpha',
      scopeKey: 'uncommitted',
      filePath: 'src/auth.ts',
      diffSha256: 'sha-file-v1',
      viewed: true,
    });
    expect(onRefreshRequested).toHaveBeenCalledTimes(1);

    // Click again -> toggle back to Unviewed
    fireEvent.click(badge);
    await waitFor(() => {
      expect(badge.getAttribute('data-viewed-status')).toBe('unviewed');
    });
    expect(invokeSpy).toHaveBeenLastCalledWith('set_file_viewed', {
      repoCommonGitDir: '/tmp/alpha/.git',
      worktreePath: '/tmp/alpha',
      scopeKey: 'uncommitted',
      filePath: 'src/auth.ts',
      diffSha256: 'sha-file-v1',
      viewed: false,
    });

    // External edit flips file to Stale -> badge displays amber Needs Re-review
    const staleFile = makeFile({
      diffSha256: 'sha-file-v2',
      viewedStatus: 'stale',
    });
    view.rerender(
      <ViewedBadge
        file={staleFile}
        scopeKey="uncommitted"
        onRefreshRequested={onRefreshRequested}
      />
    );
    expect(badge.getAttribute('data-viewed-status')).toBe('stale');
    expect(badge.textContent).toContain('需重审');
    expect(badge.getAttribute('aria-label')).toContain('需重审');

    // Clicking Needs Re-review re-marks Viewed with the fresh diffSha256
    fireEvent.click(badge);
    await waitFor(() => {
      expect(badge.getAttribute('data-viewed-status')).toBe('viewed');
    });
    expect(invokeSpy).toHaveBeenLastCalledWith('set_file_viewed', {
      repoCommonGitDir: '/tmp/alpha/.git',
      worktreePath: '/tmp/alpha',
      scopeKey: 'uncommitted',
      filePath: 'src/auth.ts',
      diffSha256: 'sha-file-v2',
      viewed: true,
    });
  });
});

describe('DOMPurify Markdown XSS sanitization (SEC-004)', () => {
  it('neutralizes script tags, img onerror handlers, and javascript: links while preserving safe Markdown', () => {
    const malicious = [
      'Safe **bold** and `const x = 1` review note.',
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[click](javascript:alert(1))',
      '<a href="javascript:alert(1)">raw-js-link</a>',
      '[docs](https://example.com/guide)',
    ].join('\n\n');

    const html = renderSafeMarkdown(malicious);
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html.toLowerCase()).not.toContain('<img');
    expect(html.toLowerCase()).not.toContain('<a href="javascript:');
    expect(html).not.toContain('click)');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<code>const x = 1</code>');
    expect(html).toContain('https://example.com/guide');

    const view = render(
      <SafeMarkdownBody markdown={malicious} testId="xss-check-body" />
    );
    const bodyEl = view.getByTestId('xss-check-body');
    expect(bodyEl.querySelector('script')).toBeNull();
    expect(bodyEl.querySelector('img')).toBeNull();
    expect(bodyEl.querySelector('[onerror]')).toBeNull();
    expect(bodyEl.querySelector('a[href^="javascript:"]')).toBeNull();
    const safeLink = bodyEl.querySelector('a[href="https://example.com/guide"]');
    expect(safeLink).toBeTruthy();
    expect(safeLink?.getAttribute('rel')).toContain('noopener');

    // Also verify DOMPurify layer directly strips raw dangerous elements/schemes.
    const purifiedScript = sanitizeHtmlWithDomPurify('<p>ok</p><script>alert(1)</script>');
    expect(purifiedScript.toLowerCase()).not.toContain('<script');
    expect(purifiedScript).toContain('<p>ok</p>');

    const purifiedJsHref = sanitizeHtmlWithDomPurify(
      '<p><a href="javascript:alert(1)">bad</a></p>'
    );
    expect(purifiedJsHref.toLowerCase()).not.toContain('javascript:');
  });
});

describe('ReviewOverlaySlot & AnnotationThread CRUD + Cmd+Shift+A (FR-012, FR-013)', () => {
  it('opens composer via Cmd+Shift+A and custom range event, creates, edits, resolves, and deletes notes', async () => {
    const file = makeFile();
    const existingOutdated = makeAnnotation({
      id: 'ann-outdated',
      status: 'outdated',
      bodyMarkdown: 'Old note <img src=x onerror=alert(1)> preserved.',
    });

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'create_annotation') {
        const input = args?.input as Record<string, unknown>;
        return makeAnnotation({
          id: 'ann-created',
          side: input.side as 'old' | 'new',
          startLine: Number(input.startLine),
          endLine: Number(input.endLine),
          snippetText: String(input.snippetText),
          bodyMarkdown: String(input.bodyMarkdown),
          status: 'open',
        });
      }
      if (cmd === 'update_annotation') {
        return makeAnnotation({
          id: String(args?.id),
          bodyMarkdown:
            (args?.bodyMarkdown as string | null) ?? 'Updated note body',
          status:
            (args?.status as Annotation['status'] | null) ?? 'open',
        });
      }
      if (cmd === 'delete_annotation') {
        return null;
      }
      return null;
    };

    const onRefreshRequested = mock(() => {});
    const view = render(
      <div data-active-card="true">
        <ReviewOverlaySlot
          file={file}
          scopeKey="uncommitted"
          annotations={[existingOutdated]}
          onRefreshRequested={onRefreshRequested}
        />
      </div>
    );

    // Note count pill shows 1 note
    expect(
      view.getByTestId('review-notes-count-btn-src/auth.ts').textContent
    ).toContain('1');

    // Native runtime ignores the WebView keydown. Only the guarded menu event opens a draft.
    fireEvent.keyDown(window, { key: 'A', metaKey: true, shiftKey: true });
    expect(useReviewStore.getState().composerDraft).toBeNull();
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    fireEvent(window, new window.CustomEvent('wa-diff:create-annotation'));
    expect(useReviewStore.getState().composerDraft).toBeNull();
    input.remove();
    fireEvent(window, new window.CustomEvent('wa-diff:create-annotation'));
    expect(useReviewStore.getState().composerDraft).not.toBeNull();
    act(() => useReviewStore.getState().closeOverlay());

    // Browser runtime keeps keyboard handling.
    const win = window as unknown as Record<string, unknown>;
    const bridge = win.__TAURI_INTERNALS__;
    delete win.__TAURI_INTERNALS__;
    fireEvent.keyDown(window, { key: 'A', metaKey: true, shiftKey: true });
    win.__TAURI_INTERNALS__ = bridge;

    await waitFor(() => {
      expect(view.getByTestId('annotation-composer')).toBeTruthy();
    });

    // Outdated note renders safely sanitized without onerror/img
    const outdatedBody = view.getByTestId('annotation-body-ann-outdated');
    expect(outdatedBody.querySelector('img')).toBeNull();
    expect(outdatedBody.querySelector('[onerror]')).toBeNull();
    expect(view.getByTestId('annotation-status-ann-outdated').textContent).toContain(
      '已过期'
    );

    // Custom multi-line range event updates start/end lines & snippet preview
    act(() => {
      window.dispatchEvent(
        new CustomEvent(SELECT_LINE_RANGE_EVENT, {
          detail: {
            worktreePath: '/tmp/alpha',
            filePath: 'src/auth.ts',
            side: 'new',
            startLine: 11,
            endLine: 13,
          },
        })
      );
    });

    await waitFor(() => {
      expect(
        (view.getByTestId('composer-start-line') as HTMLInputElement).value
      ).toBe('11');
      expect(
        (view.getByTestId('composer-end-line') as HTMLInputElement).value
      ).toBe('13');
    });
    expect(
      view.getByTestId('composer-snippet-preview').textContent
    ).toContain('startsWith("tok_")');

    // Type note body and submit
    typeIntoField(
      view.getByTestId('composer-body-textarea'),
      'Check empty whitespace handling.'
    );
    await act(async () => { fireEvent.submit(view.getByTestId('annotation-composer')); });

    await waitFor(() => {
      expect(view.getByTestId('annotation-card-ann-created')).toBeTruthy();
    });
    expect(
      view.getByTestId('annotation-body-ann-created').textContent
    ).toContain('Check empty whitespace handling.');

    // Edit newly created note
    fireEvent.click(view.getByTestId('annotation-edit-btn-ann-created'));
    typeIntoField(
      view.getByTestId('annotation-edit-textarea-ann-created'),
      'Updated **whitespace** feedback.'
    );
    await act(async () => { fireEvent.click(view.getByTestId('annotation-edit-save-ann-created')); });

    await waitFor(() => {
      expect(
        view.getByTestId('annotation-body-ann-created').innerHTML
      ).toContain('<strong>whitespace</strong>');
    });

    // Resolve note
    await act(async () => { fireEvent.click(view.getByTestId('annotation-resolve-btn-ann-created')); });
    await waitFor(() => {
      expect(
        view.getByTestId('annotation-status-ann-created').textContent
      ).toContain('已解决');
    });

    // Delete note
    await act(async () => { fireEvent.click(view.getByTestId('annotation-delete-btn-ann-created')); });
    await waitFor(() => {
      expect(view.queryByTestId('annotation-card-ann-created')).toBeNull();
    });
  });
});

describe('NotesDrawer tabs, housekeeping, and Markdown export (FR-014, DR-005)', () => {
  it('filters across All/Open/Outdated/Resolved tabs, runs housekeeping, and exports Markdown with toast', async () => {
    const notes: Annotation[] = [
      makeAnnotation({
        id: 'n-open',
        repoName: 'alpha',
        branchOrSha: 'feat/review',
        filePath: 'src/auth.ts',
        status: 'open',
        bodyMarkdown: 'Open comment <script>alert(1)</script> safe text.',
      }),
      makeAnnotation({
        id: 'n-outdated',
        repoCommonGitDir: '/tmp/beta/.git',
        repoName: 'beta',
        worktreePath: '/tmp/beta-wt',
        worktreeName: 'beta-wt',
        branchOrSha: 'detached@9f8e7d6',
        filePath: 'src/client.rs',
        startLine: 42,
        endLine: 42,
        status: 'outdated',
        bodyMarkdown: 'Outdated comment preserved.',
      }),
      makeAnnotation({
        id: 'n-resolved',
        repoName: 'alpha',
        filePath: 'src/old.ts',
        status: 'resolved',
        bodyMarkdown: 'Already resolved.',
      }),
    ];

    const exportPayload: ExportAnnotationsResult = {
      markdown:
        '## alpha (feat/review @ main)\n\n### src/auth.ts (L11-L13, new)\n\nOpen comment safe text.\n',
      repoCount: 2,
      fileCount: 2,
      noteCount: 2,
      copiedToClipboard: true,
    };

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'list_annotations') {
        const wt = args?.worktreePath as string | null;
        return wt ? notes.filter((n) => n.worktreePath === wt) : notes;
      }
      if (cmd === 'run_review_housekeeping') {
        return 3;
      }
      if (cmd === 'export_annotations_markdown') {
        return exportPayload;
      }
      return null;
    };

    const onClose = mock(() => {});
    const onChanged = mock(() => {});

    const view = render(
      <NotesDrawer
        worktree={makeWorktree()}
        onClose={onClose}
        onChanged={onChanged}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('drawer-note-n-open')).toBeTruthy();
      expect(view.getByTestId('drawer-note-n-outdated')).toBeTruthy();
      expect(view.getByTestId('drawer-note-n-resolved')).toBeTruthy();
    });

    // XSS payload neutralized in drawer too
    expect(
      view.getByTestId('drawer-note-body-n-open').querySelector('script')
    ).toBeNull();

    // Verify exact tab badge counts
    expect(view.getByTestId('notes-tab-count-all').textContent).toBe('3');
    expect(view.getByTestId('notes-tab-count-open').textContent).toBe('1');
    expect(view.getByTestId('notes-tab-count-outdated').textContent).toBe('1');
    expect(view.getByTestId('notes-tab-count-resolved').textContent).toBe('1');

    // Detached HEAD short SHA cleaned in group header
    expect(
      view.getByTestId('notes-group-beta-beta-wt').textContent
    ).toContain('9f8e7d6 @ beta-wt');

    // Filter tabs
    fireEvent.click(view.getByTestId('notes-tab-outdated'));
    expect(view.queryByTestId('drawer-note-n-open')).toBeNull();
    expect(view.getByTestId('drawer-note-n-outdated')).toBeTruthy();
    expect(view.queryByTestId('drawer-note-n-resolved')).toBeNull();

    fireEvent.click(view.getByTestId('notes-tab-resolved'));
    expect(view.getByTestId('drawer-note-n-resolved')).toBeTruthy();
    expect(view.queryByTestId('drawer-note-n-outdated')).toBeNull();

    fireEvent.click(view.getByTestId('notes-tab-all'));

    // Housekeeping action
    fireEvent.click(view.getByTestId('notes-housekeeping-btn'));
    await waitFor(() => {
      expect(view.getByTestId('notes-drawer-toast').textContent).toContain(
        '已清理 3 条旧记录'
      );
    });
    expect(
      invokeSpy.mock.calls.some((call) => call[0] === 'run_review_housekeeping')
    ).toBe(true);

    // Toggle "Mark exported notes as resolved" and export Markdown
    fireEvent.click(view.getByTestId('export-mark-resolved-checkbox'));
    fireEvent.click(view.getByTestId('export-notes-btn'));

    await waitFor(() => {
      expect(view.getByTestId('export-markdown-preview').textContent).toContain(
        '## alpha (feat/review @ main)'
      );
      expect(view.getByTestId('notes-drawer-toast').textContent).toContain(
        '已复制 2 个仓库、2 个文件的 2 条批注'
      );
    });

    expect(invokeSpy).toHaveBeenCalledWith('export_annotations_markdown', {
      annotationIds: null,
      worktreePath: null,
      markResolved: true,
    });
  });
});
