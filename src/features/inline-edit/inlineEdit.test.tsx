import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import type {
  AppError,
  DiffFileEntry,
  InlineEditSaveRequest,
  InlineEditSession,
} from '../../types/ipc';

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

type InvokeHandler = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let mockInvokeImpl: InvokeHandler = async () => {
  throw new Error('Unhandled invoke');
};

const invokeSpy = mock((cmd: string, args?: Record<string, unknown>) =>
  mockInvokeImpl(cmd, args)
);

let prevTauriInternals: unknown;

const { InlineEditSlot } = await import('./InlineEditSlot');

function makeFile(overrides: Partial<DiffFileEntry> = {}): DiffFileEntry {
  return {
    repoId: 'repo-01',
    repoCommonGitDir: '/tmp/repo-01/.git',
    repoName: 'wa-diff',
    worktreeId: 'wt-main',
    worktreePath: '/tmp/repo-01',
    worktreeName: 'main',
    branchOrSha: 'feat/task-012',
    path: 'src/engine.ts',
    status: 'modified',
    kind: 'text',
    staged: false,
    unstaged: true,
    insertions: 2,
    deletions: 1,
    byteSize: 128,
    lineCount: 6,
    diffSha256: 'diff-sha-1',
    oldContent: 'export const version = 1;\nexport function run() {\n  return version;\n}\n',
    newContent: 'export const version = 2;\nexport function run() {\n  return version;\n}\n',
    hunks: [],
    viewedStatus: 'unviewed',
    editable: true,
    ...overrides,
  };
}

function makeSession(overrides: Partial<InlineEditSession> = {}): InlineEditSession {
  return {
    worktreePath: '/tmp/repo-01',
    filePath: 'src/engine.ts',
    content: 'export const version = 2;\nexport function run() {\n  return version;\n}\n',
    lineEnding: 'lf',
    dev: 16777234,
    ino: 998877,
    mtimeNs: 1798276000000000,
    byteSize: 72,
    contentSha256: 'sha256-baseline-1',
    hasStagedHunks: false,
    baseContent: 'export const version = 1;\nexport function run() {\n  return version;\n}\n',
    ...overrides,
  };
}

function editTextarea(element: HTMLElement, nextValue: string): void {
  fireEvent.focus(element);
  fireEvent.change(element, { target: { value: nextValue } });
  fireEvent.input(element, { target: { value: nextValue } });
  fireEvent.keyUp(element, { key: nextValue.slice(-1) || 'Backspace' });
}

beforeEach(() => {
  invokeSpy.mockClear();
  const winRecord = window as unknown as Record<string, unknown>;
  prevTauriInternals = winRecord.__TAURI_INTERNALS__;
  winRecord.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => invokeSpy(cmd, args),
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  };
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

describe('InlineEditSlot Split & Unified layouts (FR-026, DEC-005)', () => {
  it('renders Split mode with left read-only HEAD reference, CRLF badge, partially-staged banner, and saves via Cmd+S', async () => {
    const initialSession = makeSession({
      lineEnding: 'crlf',
      hasStagedHunks: true,
    });
    const savedRequests: InlineEditSaveRequest[] = [];

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'open_inline_edit') return initialSession;
      if (cmd === 'save_inline_edit') {
        const req = args?.request as InlineEditSaveRequest;
        savedRequests.push(req);
        return {
          ...initialSession,
          content: req.content,
          contentSha256: 'sha256-saved-2',
          mtimeNs: initialSession.mtimeNs + 5000,
        } satisfies InlineEditSession;
      }
      return null;
    };

    const onSaved = mock(() => {});
    const onCancel = mock(() => {});
    const dirtyEvents: boolean[] = [];

    const view = render(
      <InlineEditSlot
        file={makeFile()}
        layout="split"
        onSaved={onSaved}
        onCancel={onCancel}
        onDirtyChange={(dirty) => dirtyEvents.push(dirty)}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-edit-split-grid')).toBeTruthy();
    });

    // Left read-only HEAD reference pane + right live editor pane
    expect(view.getByTestId('inline-edit-reference-pane')).toBeTruthy();
    expect(view.getByTestId('inline-edit-reference-pane').textContent).toContain('export const version = 1;');
    expect(view.getByTestId('inline-edit-editor-pane')).toBeTruthy();

    // CRLF badge + partially-staged working-tree notice banner
    expect(view.getByTestId('inline-edit-line-ending').textContent).toBe('CRLF');
    expect(view.getByTestId('inline-edit-staged-banner')).toBeTruthy();
    expect(view.getByTestId('inline-edit-staged-banner').textContent).toContain('working tree only');

    // Edit text and confirm dirty state + unsaved badge
    const textarea = view.getByTestId('inline-editor-textarea');
    const updatedText = 'export const version = 3;\nexport function run() {\n  return version;\n}\n';
    editTextarea(textarea, updatedText);

    await waitFor(() => {
      expect(view.getByTestId('inline-edit-dirty-badge')).toBeTruthy();
    });
    expect(dirtyEvents).toContain(true);

    // Save via Cmd+S
    fireEvent.keyDown(textarea, { key: 's', metaKey: true });

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(savedRequests).toHaveLength(1);
    expect(savedRequests[0].content).toBe(updatedText);
    expect(savedRequests[0].lineEnding).toBe('crlf');
    expect(savedRequests[0].expectedDev).toBe(initialSession.dev);
    expect(savedRequests[0].expectedIno).toBe(initialSession.ino);
    expect(savedRequests[0].expectedContentSha256).toBe(initialSession.contentSha256);
    expect(savedRequests[0].forceOverwrite).toBe(false);
  });

  it('renders Unified single-pane mode with Preview Diff toggle comparing base vs draft', async () => {
    const initialSession = makeSession({
      lineEnding: 'lf',
      hasStagedHunks: false,
    });
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'open_inline_edit') return initialSession;
      return null;
    };

    const view = render(
      <InlineEditSlot
        file={makeFile()}
        layout="unified"
        onSaved={() => {}}
        onCancel={() => {}}
        onDirtyChange={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-editor-textarea')).toBeTruthy();
    });

    // No split reference pane in unified mode; LF badge visible; no staged banner
    expect(view.queryByTestId('inline-edit-reference-pane')).toBeNull();
    expect(view.queryByTestId('inline-edit-staged-banner')).toBeNull();
    expect(view.getByTestId('inline-edit-line-ending').textContent).toBe('LF');

    // Modify draft then toggle Preview Diff
    editTextarea(
      view.getByTestId('inline-editor-textarea'),
      'export const version = 42;\nexport function run() {\n  return version;\n}\n'
    );

    fireEvent.click(view.getByTestId('inline-edit-preview-diff-btn'));
    expect(view.getByTestId('inline-edit-preview-diff')).toBeTruthy();
    expect(view.getByTestId('inline-edit-preview-diff').textContent).toContain('export const version = 1;');
    expect(view.getByTestId('inline-edit-preview-diff').textContent).toContain('export const version = 42;');

    // Toggle back to editor
    fireEvent.click(view.getByTestId('inline-edit-preview-diff-btn'));
    expect(view.queryByTestId('inline-edit-preview-diff')).toBeNull();
    expect(view.getByTestId('inline-editor-textarea')).toBeTruthy();
  });
});

describe('UnsavedDraftGuard prompt & beforeunload protection (FR-026, BR-001)', () => {
  it('prompts Save / Discard Draft / Cancel on Cancel or Esc when dirty and registers beforeunload', async () => {
    const initialSession = makeSession();
    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'open_inline_edit') return initialSession;
      if (cmd === 'save_inline_edit') {
        const req = args?.request as InlineEditSaveRequest;
        return { ...initialSession, content: req.content, contentSha256: 'sha-after-save' };
      }
      return null;
    };

    const onSaved = mock(() => {});
    const onCancel = mock(() => {});
    const dirtyChanges: boolean[] = [];

    const view = render(
      <InlineEditSlot
        file={makeFile()}
        layout="unified"
        onSaved={onSaved}
        onCancel={onCancel}
        onDirtyChange={(dirty) => dirtyChanges.push(dirty)}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-editor-textarea')).toBeTruthy();
    });

    editTextarea(view.getByTestId('inline-editor-textarea'), 'modified draft content\n');

    // Verify beforeunload guard prevents silent window close when dirty
    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnloadEvent);
    expect(beforeUnloadEvent.defaultPrevented).toBe(true);

    // Pressing Cancel opens UnsavedDraftGuard (does NOT silently cancel)
    fireEvent.click(view.getByTestId('inline-edit-cancel-btn'));
    expect(view.getByTestId('inline-unsaved-draft-modal')).toBeTruthy();
    expect(onCancel).toHaveBeenCalledTimes(0);

    // Clicking Cancel inside modal keeps user in editor with draft intact
    fireEvent.click(view.getByTestId('unsaved-guard-cancel'));
    expect(view.queryByTestId('inline-unsaved-draft-modal')).toBeNull();
    expect((view.getByTestId('inline-editor-textarea') as HTMLTextAreaElement).value).toBe(
      'modified draft content\n'
    );

    // Pressing Esc triggers UnsavedDraftGuard again -> test Discard Draft
    fireEvent.keyDown(view.getByTestId('inline-editor-textarea'), { key: 'Escape' });
    expect(view.getByTestId('inline-unsaved-draft-modal')).toBeTruthy();
    fireEvent.click(view.getByTestId('unsaved-guard-discard'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(dirtyChanges.at(-1)).toBe(false);

    // Test Save path from UnsavedDraftGuard in a fresh mount
    cleanup();
    const view2 = render(
      <InlineEditSlot
        file={makeFile()}
        layout="unified"
        onSaved={onSaved}
        onCancel={onCancel}
        onDirtyChange={() => {}}
      />
    );
    await waitFor(() => {
      expect(view2.getByTestId('inline-editor-textarea')).toBeTruthy();
    });
    editTextarea(view2.getByTestId('inline-editor-textarea'), 'save via guard\n');
    fireEvent.click(view2.getByTestId('inline-edit-cancel-btn'));
    fireEvent.click(view2.getByTestId('unsaved-guard-save'));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });
});

describe('EditConflictModal & read-only security states (FR-027, BR-005)', () => {
  it('handles EXTERNAL_EDIT_CONFLICT with Copy Draft, Reload Disk, and Strong-Confirmed Overwrite', async () => {
    let openCount = 0;
    let clipboardText = '';
    const savedRequests: InlineEditSaveRequest[] = [];

    const v1Session = makeSession({ content: 'line 1\n', contentSha256: 'sha-v1' });
    const v2ExternalSession = makeSession({
      content: 'line 1 from external AI agent\n',
      contentSha256: 'sha-v2-external',
      mtimeNs: v1Session.mtimeNs + 10_000,
    });

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'open_inline_edit') {
        openCount += 1;
        return openCount === 1 ? v1Session : v2ExternalSession;
      }
      if (cmd === 'copy_to_clipboard') {
        clipboardText = String(args?.text ?? '');
        return null;
      }
      if (cmd === 'save_inline_edit') {
        const req = args?.request as InlineEditSaveRequest;
        savedRequests.push(req);
        if (!req.forceOverwrite) {
          const err: AppError = {
            code: 'EXTERNAL_EDIT_CONFLICT',
            message: 'External modification detected on src/engine.ts',
            details: 'Detected changes: inode replaced, content SHA-256 changed.',
          };
          throw err;
        }
        return {
          ...v2ExternalSession,
          content: req.content,
          contentSha256: 'sha-v3-forced',
        };
      }
      return null;
    };

    const onSaved = mock(() => {});
    const view = render(
      <InlineEditSlot
        file={makeFile()}
        layout="split"
        onSaved={onSaved}
        onCancel={() => {}}
        onDirtyChange={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-editor-textarea')).toBeTruthy();
    });

    const userDraft = 'line 1 user local draft\n';
    editTextarea(view.getByTestId('inline-editor-textarea'), userDraft);
    fireEvent.click(view.getByTestId('inline-edit-save-btn'));

    // Conflict modal opens and Overwrite button is disabled until strong confirmation checkbox is checked
    await waitFor(() => {
      expect(view.getByTestId('edit-conflict-modal')).toBeTruthy();
    });
    expect(view.getByTestId('conflict-diagnostic-summary').textContent).toContain(
      'inode replaced'
    );
    const overwriteBtn = view.getByTestId('conflict-overwrite-submit') as HTMLButtonElement;
    expect(overwriteBtn.disabled).toBe(true);

    // 1. Copy My Draft to Clipboard
    fireEvent.click(view.getByTestId('conflict-copy-draft'));
    await waitFor(() => {
      expect(view.getByTestId('conflict-copied-toast')).toBeTruthy();
    });
    expect(clipboardText).toBe(userDraft);

    // 2. Keep External / Reload Disk reloads latest disk content and clears modal
    fireEvent.click(view.getByTestId('conflict-reload-disk'));
    await waitFor(() => {
      expect(view.queryByTestId('edit-conflict-modal')).toBeNull();
      expect((view.getByTestId('inline-editor-textarea') as HTMLTextAreaElement).value).toBe(
        v2ExternalSession.content
      );
    });
    expect(openCount).toBe(2);

    // 3. Trigger conflict again and complete Strong-Confirmed Overwrite
    editTextarea(view.getByTestId('inline-editor-textarea'), 'strong confirmed overwrite\n');
    fireEvent.click(view.getByTestId('inline-edit-save-btn'));
    await waitFor(() => {
      expect(view.getByTestId('edit-conflict-modal')).toBeTruthy();
    });

    const overwriteBtn2 = view.getByTestId('conflict-overwrite-submit') as HTMLButtonElement;
    expect(overwriteBtn2.disabled).toBe(true);
    fireEvent.click(view.getByTestId('conflict-overwrite-checkbox'));
    expect(overwriteBtn2.disabled).toBe(false);
    fireEvent.click(overwriteBtn2);

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(savedRequests.at(-1)?.forceOverwrite).toBe(true);
    expect(savedRequests.at(-1)?.content).toBe('strong confirmed overwrite\n');
  });

  it('renders clean read-only error card when backend rejects symlink with SYMLINK_READ_ONLY', async () => {
    mockInvokeImpl = async (cmd) => {
      if (cmd === 'open_inline_edit') {
        const err: AppError = {
          code: 'SYMLINK_READ_ONLY',
          message: "Symlink 'bin/current' is read-only and cannot be edited inline",
        };
        throw err;
      }
      return null;
    };

    const onCancel = mock(() => {});
    const view = render(
      <InlineEditSlot
        file={makeFile({ path: 'bin/current' })}
        layout="split"
        onSaved={() => {}}
        onCancel={onCancel}
        onDirtyChange={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-edit-readonly-error')).toBeTruthy();
    });

    const errorCard = view.getByTestId('inline-edit-readonly-error');
    expect(errorCard.getAttribute('data-error-code')).toBe('SYMLINK_READ_ONLY');
    expect(errorCard.textContent).toContain('Symlink File Is Read-Only');
    expect((view.getByTestId('inline-edit-save-btn') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(view.getByTestId('inline-edit-error-close'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('preserves user draft and shows symlink swap alert if path becomes symlink before save', async () => {
    const initialSession = makeSession();
    let copied = '';

    mockInvokeImpl = async (cmd, args) => {
      if (cmd === 'open_inline_edit') return initialSession;
      if (cmd === 'copy_to_clipboard') {
        copied = String(args?.text ?? '');
        return null;
      }
      if (cmd === 'save_inline_edit') {
        const err: AppError = {
          code: 'SYMLINK_READ_ONLY',
          message: "Symlink 'src/engine.ts' blocked by O_NOFOLLOW — symlinks are strictly read-only",
        };
        throw err;
      }
      return null;
    };

    const view = render(
      <InlineEditSlot
        file={makeFile()}
        layout="unified"
        onSaved={() => {}}
        onCancel={() => {}}
        onDirtyChange={() => {}}
      />
    );

    await waitFor(() => {
      expect(view.getByTestId('inline-editor-textarea')).toBeTruthy();
    });

    editTextarea(view.getByTestId('inline-editor-textarea'), 'precious unsaved draft\n');
    fireEvent.click(view.getByTestId('inline-edit-save-btn'));

    await waitFor(() => {
      expect(view.getByTestId('inline-edit-symlink-alert')).toBeTruthy();
    });
    expect(view.getByTestId('inline-edit-symlink-alert').textContent).toContain('O_NOFOLLOW');

    fireEvent.click(view.getByTestId('symlink-alert-copy-draft'));
    await waitFor(() => {
      expect(copied).toBe('precious unsaved draft\n');
    });
  });
});
