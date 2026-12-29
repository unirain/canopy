import { create } from 'zustand';
import type {
  AppError,
  AppErrorCode,
  DiffFileEntry,
  DiffHunk,
} from '../../types/ipc';

export interface CommitDraft {
  summary: string;
  description: string;
  amend: boolean;
}

export interface CommitSuccessRecord {
  sha: string;
  summary: string;
  committedAt: string;
}

export const EMPTY_COMMIT_DRAFT: CommitDraft = {
  summary: '',
  description: '',
  amend: false,
};

const DRAFTS_STORAGE_KEY = 'wa-diff:commit-drafts:v1';

function loadPersistedDrafts(): Record<string, CommitDraft> {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, CommitDraft> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'object' && value !== null) {
        const rec = value as Record<string, unknown>;
        clean[key] = {
          summary: typeof rec.summary === 'string' ? rec.summary : '',
          description: typeof rec.description === 'string' ? rec.description : '',
          amend: Boolean(rec.amend),
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function persistDrafts(drafts: Record<string, CommitDraft>): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function composeCommitMessage(
  draft: Pick<CommitDraft, 'summary' | 'description'>
): string {
  const summary = draft.summary.trim();
  const description = draft.description.trim();
  if (!summary) return '';
  if (!description) return summary;
  return `${summary}\n\n${description}`;
}

export function normalizeAppError(err: unknown): AppError {
  if (typeof err === 'object' && err !== null) {
    const rec = err as Partial<AppError> & Record<string, unknown>;
    const code =
      typeof rec.code === 'string' ? (rec.code as AppErrorCode) : 'GIT_ERROR';
    const message =
      typeof rec.message === 'string' && rec.message.trim().length > 0
        ? rec.message
        : 'Git operation failed';
    return {
      code,
      message,
      details: typeof rec.details === 'string' ? rec.details : undefined,
      lockPath: typeof rec.lockPath === 'string' ? rec.lockPath : undefined,
      envHints:
        typeof rec.envHints === 'object' && rec.envHints !== null
          ? (rec.envHints as AppError['envHints'])
          : undefined,
      stderr: typeof rec.stderr === 'string' ? rec.stderr : undefined,
      stdout: typeof rec.stdout === 'string' ? rec.stdout : undefined,
      conflictedFiles: Array.isArray(rec.conflictedFiles)
        ? (rec.conflictedFiles.filter((x) => typeof x === 'string') as string[])
        : undefined,
      dirtySummary:
        typeof rec.dirtySummary === 'object' && rec.dirtySummary !== null
          ? (rec.dirtySummary as AppError['dirtySummary'])
          : undefined,
    };
  }
  if (err instanceof Error) {
    return {
      code: 'GIT_ERROR',
      message: err.message || 'Unexpected error',
    };
  }
  return {
    code: 'GIT_ERROR',
    message: typeof err === 'string' ? err : 'Unexpected Git error',
  };
}

export function extractLockPathFromText(text?: string | null): string | null {
  if (!text) return null;
  const markers = [
    "Unable to create '",
    "unable to create '",
    "locked at '",
    "lock file exists at '",
    "cannot lock ref '",
  ];
  for (const marker of markers) {
    const idx = text.indexOf(marker);
    if (idx !== -1) {
      const after = text.slice(idx + marker.length);
      const end = after.indexOf("'");
      if (end > 0) {
        const candidate = after.slice(0, end);
        if (candidate.endsWith('.lock')) {
          return candidate;
        }
      }
    }
  }
  const fallbackMatch = text.match(/([^\s'"]+\.lock)/);
  return fallbackMatch ? fallbackMatch[1] : null;
}

interface InternalPatchLine {
  kind: 'context' | 'add' | 'del';
  content: string;
  noNewlineAtEof: boolean;
}

function needsGitQuoting(fullPath: string): boolean {
  if (fullPath.endsWith(' ')) return true;
  for (let i = 0; i < fullPath.length; i += 1) {
    const code = fullPath.charCodeAt(i);
    if (code === 34 || code === 92 || code === 9 || code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function formatDiffPath(prefix: 'a' | 'b', relPath: string): string {
  const full = `${prefix}/${relPath}`;
  if (!needsGitQuoting(full)) {
    return full;
  }
  let quoted = '"';
  for (const ch of full) {
    if (ch === '"') quoted += '\\"';
    else if (ch === '\\') quoted += '\\\\';
    else if (ch === '\t') quoted += '\\t';
    else if (ch === '\n') quoted += '\\n';
    else if (ch === '\r') quoted += '\\r';
    else quoted += ch;
  }
  quoted += '"';
  return quoted;
}

function extractNoNewlineFlagsFromRawPatch(
  rawPatch: string | undefined,
  hunk: DiffHunk
): boolean[] {
  const flags = hunk.lines.map(() => false);
  if (!rawPatch) return flags;

  const rawLines = rawPatch.split(/\r?\n/);
  const headerIdx = rawLines.findIndex((line) => line === hunk.header);
  if (headerIdx === -1) return flags;

  let lineCursor = 0;
  for (let i = headerIdx + 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.startsWith('@@ ') || line.startsWith('diff --git ')) {
      break;
    }
    if (line.startsWith('\\')) {
      if (lineCursor > 0 && lineCursor - 1 < flags.length) {
        flags[lineCursor - 1] = true;
      }
      continue;
    }
    if (lineCursor >= hunk.lines.length) {
      break;
    }
    if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line === '') {
      lineCursor += 1;
    }
  }
  return flags;
}

function repairEofNoNewlineContext(
  lines: InternalPatchLine[],
  reverse: boolean
): InternalPatchLine[] {
  const out: InternalPatchLine[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx];
    if (line.kind === 'context' && line.noNewlineAtEof) {
      if (!reverse) {
        const hasFollowingNew = lines
          .slice(idx + 1)
          .some((next) => next.kind === 'add' || next.kind === 'context');
        if (hasFollowingNew) {
          out.push({ kind: 'del', content: line.content, noNewlineAtEof: true });
          out.push({ kind: 'add', content: line.content, noNewlineAtEof: false });
          idx += 1;
          continue;
        }
      } else {
        const hasFollowingOld = lines
          .slice(idx + 1)
          .some((next) => next.kind === 'del' || next.kind === 'context');
        if (hasFollowingOld) {
          out.push({ kind: 'del', content: line.content, noNewlineAtEof: false });
          let j = idx + 1;
          while (j < lines.length && lines[j].kind === 'del') {
            out.push(lines[j]);
            j += 1;
          }
          out.push({ kind: 'add', content: line.content, noNewlineAtEof: true });
          idx = j;
          continue;
        }
      }
    }
    out.push(line);
    idx += 1;
  }
  return out;
}

function buildPatchInternal(
  file: DiffFileEntry,
  hunk: DiffHunk,
  selectedIndices: Set<number> | null,
  reverse: boolean
): string {
  const noNlFlags = extractNoNewlineFlagsFromRawPatch(file.patchText, hunk);
  const transformed: InternalPatchLine[] = [];

  for (let i = 0; i < hunk.lines.length; i += 1) {
    const line = hunk.lines[i];
    const isSelected = selectedIndices === null || selectedIndices.has(i);
    const noNewlineAtEof = Boolean(noNlFlags[i]);

    if (line.kind === 'context') {
      transformed.push({ kind: 'context', content: line.content, noNewlineAtEof });
    } else if (line.kind === 'del') {
      if (!reverse) {
        if (isSelected) {
          transformed.push({ kind: 'del', content: line.content, noNewlineAtEof });
        } else {
          transformed.push({ kind: 'context', content: line.content, noNewlineAtEof });
        }
      } else if (isSelected) {
        transformed.push({ kind: 'del', content: line.content, noNewlineAtEof });
      }
    } else if (line.kind === 'add') {
      if (!reverse) {
        if (isSelected) {
          transformed.push({ kind: 'add', content: line.content, noNewlineAtEof });
        }
      } else if (isSelected) {
        transformed.push({ kind: 'add', content: line.content, noNewlineAtEof });
      } else {
        transformed.push({ kind: 'context', content: line.content, noNewlineAtEof });
      }
    }
  }

  const emitted = repairEofNoNewlineContext(transformed, reverse);
  const hasChange = emitted.some((l) => l.kind === 'add' || l.kind === 'del');
  if (!hasChange) {
    throw new Error('No changed lines selected to build patch');
  }

  const outOldLines = emitted.filter(
    (l) => l.kind === 'context' || l.kind === 'del'
  ).length;
  const outNewLines = emitted.filter(
    (l) => l.kind === 'context' || l.kind === 'add'
  ).length;

  let outOldStart: number;
  let outNewStart: number;
  if (!reverse) {
    outOldStart = outOldLines === 0 ? hunk.oldStart : Math.max(1, hunk.oldStart);
    if (outNewLines === 0) {
      outNewStart = Math.max(0, outOldStart - 1);
    } else if (outOldLines === 0) {
      outNewStart = outOldStart + 1;
    } else {
      outNewStart = outOldStart;
    }
  } else {
    outNewStart = outNewLines === 0 ? hunk.newStart : Math.max(1, hunk.newStart);
    if (outOldLines === 0) {
      outOldStart = Math.max(0, outNewStart - 1);
    } else if (outNewLines === 0) {
      outOldStart = outNewStart + 1;
    } else {
      outOldStart = outNewStart;
    }
  }

  const isNewFileCandidate =
    file.status === 'untracked' ||
    file.status === 'added' ||
    (hunk.oldStart === 0 && hunk.oldLines === 0);
  const isDeletedFileCandidate =
    file.status === 'deleted' || (hunk.newStart === 0 && hunk.newLines === 0);

  const emitNewFile = isNewFileCandidate && outOldLines === 0;
  const emitDeletedFile = isDeletedFileCandidate && outNewLines === 0;

  const oldPath = file.oldPath || file.path;
  const newPath = file.path;
  const aPath = formatDiffPath('a', oldPath);
  const bPath = formatDiffPath('b', newPath);

  const linesOut: string[] = [`diff --git ${aPath} ${bPath}`];
  if (emitNewFile) {
    linesOut.push('new file mode 100644');
    linesOut.push('--- /dev/null');
    linesOut.push(`+++ ${bPath}`);
  } else if (emitDeletedFile) {
    linesOut.push('deleted file mode 100644');
    linesOut.push(`--- ${aPath}`);
    linesOut.push('+++ /dev/null');
  } else {
    linesOut.push(`--- ${aPath}`);
    linesOut.push(`+++ ${bPath}`);
  }

  linesOut.push(`@@ -${outOldStart},${outOldLines} +${outNewStart},${outNewLines} @@`);
  for (const line of emitted) {
    const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
    linesOut.push(`${prefix}${line.content}`);
    if (line.noNewlineAtEof) {
      linesOut.push('\\ No newline at end of file');
    }
  }

  return `${linesOut.join('\n')}\n`;
}

/**
 * Builds a minimal valid unified diff patch for an entire `DiffHunk` matching `git/patch.rs`.
 */
export function buildHunkPatch(file: DiffFileEntry, hunk: DiffHunk): string {
  return buildPatchInternal(file, hunk, null, hunk.staged);
}

/**
 * Builds a minimal valid unified diff patch for a selected subset of line indices within `hunk`.
 */
export function buildLineSelectionPatch(
  file: DiffFileEntry,
  hunk: DiffHunk,
  selectedLineIndices: number[],
  reverse: boolean = hunk.staged
): string {
  return buildPatchInternal(file, hunk, new Set(selectedLineIndices), reverse);
}

export interface CommitStoreState {
  draftsByWorktree: Record<string, CommitDraft>;
  errorsByWorktree: Record<string, AppError | null>;
  lastError: AppError | null;
  retryByWorktree: Record<string, (() => Promise<void>) | undefined>;
  lastCommitByWorktree: Record<string, CommitSuccessRecord | null>;

  getDraft: (worktreePath: string) => CommitDraft;
  setSummary: (worktreePath: string, summary: string) => void;
  setDescription: (worktreePath: string, description: string) => void;
  setAmend: (worktreePath: string, amend: boolean) => void;
  clearDraft: (worktreePath: string) => void;
  setLastError: (error: AppError | null, worktreePath?: string, retry?: () => Promise<void>) => void;
  clearError: (worktreePath?: string) => void;
  recordCommitSuccess: (worktreePath: string, sha: string, summary: string) => void;
  reset: () => void;
}

export const useCommitStore = create<CommitStoreState>((set, get) => ({
  draftsByWorktree: loadPersistedDrafts(),
  errorsByWorktree: {},
  retryByWorktree: {},
  lastError: null,
  lastCommitByWorktree: {},

  getDraft: (worktreePath) =>
    get().draftsByWorktree[worktreePath] ?? EMPTY_COMMIT_DRAFT,

  setSummary: (worktreePath, summary) =>
    set((state) => {
      const current = state.draftsByWorktree[worktreePath] ?? EMPTY_COMMIT_DRAFT;
      const nextDrafts = {
        ...state.draftsByWorktree,
        [worktreePath]: { ...current, summary },
      };
      persistDrafts(nextDrafts);
      return { draftsByWorktree: nextDrafts };
    }),

  setDescription: (worktreePath, description) =>
    set((state) => {
      const current = state.draftsByWorktree[worktreePath] ?? EMPTY_COMMIT_DRAFT;
      const nextDrafts = {
        ...state.draftsByWorktree,
        [worktreePath]: { ...current, description },
      };
      persistDrafts(nextDrafts);
      return { draftsByWorktree: nextDrafts };
    }),

  setAmend: (worktreePath, amend) =>
    set((state) => {
      const current = state.draftsByWorktree[worktreePath] ?? EMPTY_COMMIT_DRAFT;
      const nextDrafts = {
        ...state.draftsByWorktree,
        [worktreePath]: { ...current, amend },
      };
      persistDrafts(nextDrafts);
      return { draftsByWorktree: nextDrafts };
    }),

  clearDraft: (worktreePath) =>
    set((state) => {
      const nextDrafts = { ...state.draftsByWorktree };
      delete nextDrafts[worktreePath];
      persistDrafts(nextDrafts);
      return { draftsByWorktree: nextDrafts };
    }),

  setLastError: (error, worktreePath, retry) =>
    set((state) => ({
      lastError: error,
      retryByWorktree: worktreePath
        ? { ...state.retryByWorktree, [worktreePath]: error?.code === 'INDEX_LOCKED' ? retry : undefined }
        : state.retryByWorktree,
      errorsByWorktree: worktreePath
        ? { ...state.errorsByWorktree, [worktreePath]: error }
        : state.errorsByWorktree,
    })),

  clearError: (worktreePath) =>
    set((state) => {
      if (!worktreePath) {
        return { lastError: null, errorsByWorktree: {}, retryByWorktree: {} };
      }
      const nextErrors = { ...state.errorsByWorktree };
      delete nextErrors[worktreePath];
      return {
        lastError:
          state.errorsByWorktree[worktreePath] === state.lastError
            ? null
            : state.lastError,
        errorsByWorktree: nextErrors,
        retryByWorktree: { ...state.retryByWorktree, [worktreePath]: undefined },
      };
    }),

  recordCommitSuccess: (worktreePath, sha, summary) =>
    set((state) => {
      const nextDrafts = { ...state.draftsByWorktree };
      delete nextDrafts[worktreePath];
      persistDrafts(nextDrafts);

      const nextErrors = { ...state.errorsByWorktree };
      delete nextErrors[worktreePath];

      return {
        draftsByWorktree: nextDrafts,
        errorsByWorktree: nextErrors,
        retryByWorktree: { ...state.retryByWorktree, [worktreePath]: undefined },
        lastError: null,
        lastCommitByWorktree: {
          ...state.lastCommitByWorktree,
          [worktreePath]: {
            sha,
            summary,
            committedAt: new Date().toISOString(),
          },
        },
      };
    }),

  reset: () => {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try {
        window.localStorage.removeItem(DRAFTS_STORAGE_KEY);
      } catch {
        // Ignore storage cleanup errors in test environments.
      }
    }
    set({
      draftsByWorktree: {},
      errorsByWorktree: {},
      retryByWorktree: {},
      lastError: null,
      lastCommitByWorktree: {},
    });
  },
}));
