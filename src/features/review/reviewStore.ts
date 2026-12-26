import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type {
  Annotation,
  AppError,
  CreateAnnotationInput,
  DiffFileEntry,
  ExportAnnotationsResult,
  ViewedRecord,
} from '../../types/ipc';
import { extractLineSnippet } from '../../components/diff/DiffRendererAdapter';

export type AnnotationFilterTab = 'all' | 'open' | 'outdated' | 'resolved';
export type NotesScopeFilter = 'all' | 'current_worktree';

export interface ComposerDraft {
  fileKey: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  snippetText: string;
  bodyMarkdown: string;
}

export interface LineRangeSelectionDetail {
  worktreePath?: string;
  filePath: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  snippetText?: string;
}

export const SELECT_LINE_RANGE_EVENT = 'wa-diff:select-line-range';

export function makeViewedKey(
  worktreePath: string,
  scopeKey: string,
  filePath: string
): string {
  return `${worktreePath}::${scopeKey}::${filePath}`;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function formatReviewError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const appErr = err as Partial<AppError>;
    if (appErr.message) {
      return appErr.code ? `[${appErr.code}] ${appErr.message}` : appErr.message;
    }
    if (err instanceof Error) return err.message;
  }
  return 'Unexpected review operation error';
}

export function extractDefaultRangeFromFile(file: DiffFileEntry): {
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  snippetText: string;
} {
  for (const hunk of file.hunks) {
    const firstChanged = hunk.lines.find(
      (line) =>
        (line.kind === 'add' && line.newLine !== undefined) ||
        (line.kind === 'del' && line.oldLine !== undefined)
    );
    if (firstChanged) {
      if (firstChanged.kind === 'del' && firstChanged.oldLine !== undefined) {
        return {
          side: 'old',
          startLine: firstChanged.oldLine,
          endLine: firstChanged.oldLine,
          snippetText:
            extractLineSnippet(
              file,
              'old',
              firstChanged.oldLine,
              firstChanged.oldLine
            ) || firstChanged.content,
        };
      }
      if (firstChanged.newLine !== undefined) {
        return {
          side: 'new',
          startLine: firstChanged.newLine,
          endLine: firstChanged.newLine,
          snippetText:
            extractLineSnippet(
              file,
              'new',
              firstChanged.newLine,
              firstChanged.newLine
            ) || firstChanged.content,
        };
      }
    }
  }

  return {
    side: 'new',
    startLine: 1,
    endLine: 1,
    snippetText: extractLineSnippet(file, 'new', 1, 1),
  };
}

interface ReviewStoreState {
  optimisticViewedByKey: Record<string, 'unviewed' | 'viewed' | 'stale'>;
  viewedPendingByKey: Record<string, boolean>;
  viewedErrorByKey: Record<string, string | null>;

  annotations: Annotation[];
  annotationsLoading: boolean;
  annotationsError: string | null;

  activeFilter: AnnotationFilterTab;
  scopeFilter: NotesScopeFilter;

  activeOverlayFileKey: string | null;
  composerDraft: ComposerDraft | null;

  exportResult: ExportAnnotationsResult | null;
  exportPreviewOpen: boolean;
  exportLoading: boolean;
  markExportedResolved: boolean;

  housekeepingLoading: boolean;
  housekeepingStatus: string | null;
  toastMessage: string | null;

  toggleFileViewed: (
    file: DiffFileEntry,
    scopeKey: string,
    nextViewed: boolean,
    onRefreshRequested?: () => void
  ) => Promise<ViewedRecord | null>;
  clearOptimisticViewed: (fileKey: string) => void;

  loadAnnotations: (
    worktreePath?: string | null,
    scopeKey?: string | null
  ) => Promise<Annotation[]>;
  createAnnotation: (
    input: CreateAnnotationInput,
    onMutated?: () => void
  ) => Promise<Annotation>;
  updateAnnotation: (
    id: string,
    bodyMarkdown?: string | null,
    status?: Annotation['status'] | null,
    onMutated?: () => void
  ) => Promise<Annotation>;
  deleteAnnotation: (id: string, onMutated?: () => void) => Promise<void>;

  exportAnnotations: (options: {
    annotationIds?: string[] | null;
    worktreePath?: string | null;
    markResolved: boolean;
    onMutated?: () => void;
  }) => Promise<ExportAnnotationsResult>;
  runHousekeeping: (onMutated?: () => void) => Promise<number>;

  setActiveFilter: (filter: AnnotationFilterTab) => void;
  setScopeFilter: (scope: NotesScopeFilter) => void;
  setMarkExportedResolved: (mark: boolean) => void;
  setExportPreviewOpen: (open: boolean) => void;
  setToastMessage: (msg: string | null) => void;

  openThreadForFile: (fileKey: string) => void;
  openComposerForFile: (
    file: DiffFileEntry,
    scopeKey: string,
    range?: {
      side?: 'old' | 'new';
      startLine?: number;
      endLine?: number;
      snippetText?: string;
    }
  ) => void;
  updateComposerDraft: (patch: Partial<Omit<ComposerDraft, 'fileKey'>>) => void;
  closeComposer: () => void;
  closeOverlay: () => void;
  reset: () => void;
}

const initialDataState = {
  optimisticViewedByKey: {} as Record<string, 'unviewed' | 'viewed' | 'stale'>,
  viewedPendingByKey: {} as Record<string, boolean>,
  viewedErrorByKey: {} as Record<string, string | null>,
  annotations: [] as Annotation[],
  annotationsLoading: false,
  annotationsError: null as string | null,
  activeFilter: 'all' as AnnotationFilterTab,
  scopeFilter: 'all' as NotesScopeFilter,
  activeOverlayFileKey: null as string | null,
  composerDraft: null as ComposerDraft | null,
  exportResult: null as ExportAnnotationsResult | null,
  exportPreviewOpen: false,
  exportLoading: false,
  markExportedResolved: false,
  housekeepingLoading: false,
  housekeepingStatus: null as string | null,
  toastMessage: null as string | null,
};

export const useReviewStore = create<ReviewStoreState>((set, get) => ({
  ...initialDataState,

  toggleFileViewed: async (file, scopeKey, nextViewed, onRefreshRequested) => {
    const key = makeViewedKey(file.worktreePath, scopeKey, file.path);
    const previousOptimistic = get().optimisticViewedByKey[key];
    const nextStatus: 'viewed' | 'unviewed' = nextViewed ? 'viewed' : 'unviewed';

    set((state) => ({
      optimisticViewedByKey: {
        ...state.optimisticViewedByKey,
        [key]: nextStatus,
      },
      viewedPendingByKey: {
        ...state.viewedPendingByKey,
        [key]: true,
      },
      viewedErrorByKey: {
        ...state.viewedErrorByKey,
        [key]: null,
      },
    }));

    try {
      const record = await invoke<ViewedRecord | null>('set_file_viewed', {
        repoCommonGitDir: file.repoCommonGitDir,
        worktreePath: file.worktreePath,
        scopeKey,
        filePath: file.path,
        diffSha256: file.diffSha256,
        viewed: nextViewed,
      });

      set((state) => ({
        viewedPendingByKey: {
          ...state.viewedPendingByKey,
          [key]: false,
        },
        optimisticViewedByKey: {
          ...state.optimisticViewedByKey,
          [key]: record?.status === 'stale' ? 'stale' : nextStatus,
        },
      }));

      onRefreshRequested?.();
      return record;
    } catch (err) {
      set((state) => {
        const nextMap = { ...state.optimisticViewedByKey };
        if (previousOptimistic === undefined) {
          delete nextMap[key];
        } else {
          nextMap[key] = previousOptimistic;
        }
        return {
          optimisticViewedByKey: nextMap,
          viewedPendingByKey: {
            ...state.viewedPendingByKey,
            [key]: false,
          },
          viewedErrorByKey: {
            ...state.viewedErrorByKey,
            [key]: formatReviewError(err),
          },
        };
      });
      throw err;
    }
  },

  clearOptimisticViewed: (fileKey) => {
    set((state) => {
      if (!(fileKey in state.optimisticViewedByKey)) {
        return state;
      }
      const next = { ...state.optimisticViewedByKey };
      delete next[fileKey];
      return { optimisticViewedByKey: next };
    });
  },

  loadAnnotations: async (worktreePath = null, scopeKey = null) => {
    set({ annotationsLoading: true, annotationsError: null });
    try {
      const list = await invoke<Annotation[]>('list_annotations', {
        worktreePath: worktreePath ?? null,
        scopeKey: scopeKey ?? null,
      });
      const safeList = Array.isArray(list) ? list : [];
      set({
        annotations: safeList,
        annotationsLoading: false,
        annotationsError: null,
      });
      return safeList;
    } catch (err) {
      set({
        annotationsLoading: false,
        annotationsError: formatReviewError(err),
      });
      return [];
    }
  },

  createAnnotation: async (input, onMutated) => {
    set({ annotationsError: null });
    try {
      const created = await invoke<Annotation>('create_annotation', { input });
      set((state) => ({
        annotations: [...state.annotations.filter((a) => a.id !== created.id), created],
        composerDraft: null,
        toastMessage: `Added note on ${created.filePath} (L${created.startLine}${
          created.endLine !== created.startLine ? `-L${created.endLine}` : ''
        })`,
      }));
      onMutated?.();
      return created;
    } catch (err) {
      set({ annotationsError: formatReviewError(err) });
      throw err;
    }
  },

  updateAnnotation: async (id, bodyMarkdown = null, status = null, onMutated) => {
    set({ annotationsError: null });
    try {
      const updated = await invoke<Annotation>('update_annotation', {
        id,
        bodyMarkdown: bodyMarkdown ?? null,
        status: status ?? null,
      });
      set((state) => ({
        annotations: state.annotations.map((item) =>
          item.id === updated.id ? updated : item
        ),
      }));
      onMutated?.();
      return updated;
    } catch (err) {
      set({ annotationsError: formatReviewError(err) });
      throw err;
    }
  },

  deleteAnnotation: async (id, onMutated) => {
    set({ annotationsError: null });
    try {
      await invoke<void>('delete_annotation', { id });
      set((state) => ({
        annotations: state.annotations.filter((item) => item.id !== id),
      }));
      onMutated?.();
    } catch (err) {
      set({ annotationsError: formatReviewError(err) });
      throw err;
    }
  },

  exportAnnotations: async ({
    annotationIds = null,
    worktreePath = null,
    markResolved,
    onMutated,
  }) => {
    set({ exportLoading: true, annotationsError: null });
    try {
      const result = await invoke<ExportAnnotationsResult>(
        'export_annotations_markdown',
        {
          annotationIds: annotationIds ?? null,
          worktreePath: worktreePath ?? null,
          markResolved,
        }
      );

      const toast =
        result.noteCount === 0
          ? 'No active review notes to export.'
          : result.copiedToClipboard
            ? `Copied ${result.noteCount} note${result.noteCount === 1 ? '' : 's'} across ${result.repoCount} repo${result.repoCount === 1 ? '' : 's'} / ${result.fileCount} file${result.fileCount === 1 ? '' : 's'} to clipboard.`
            : `Formatted ${result.noteCount} note${result.noteCount === 1 ? '' : 's'}.`;

      set({
        exportResult: result,
        exportPreviewOpen: result.noteCount > 0,
        exportLoading: false,
        toastMessage: toast,
      });

      if (markResolved && result.noteCount > 0) {
        await get().loadAnnotations(
          get().scopeFilter === 'current_worktree' ? worktreePath : null,
          null
        );
        onMutated?.();
      }

      return result;
    } catch (err) {
      const msg = formatReviewError(err);
      set({
        exportLoading: false,
        annotationsError: msg,
        toastMessage: `Export failed: ${msg}`,
      });
      throw err;
    }
  },

  runHousekeeping: async (onMutated) => {
    set({ housekeepingLoading: true, annotationsError: null });
    try {
      const prunedCount = await invoke<number>('run_review_housekeeping');
      const status =
        prunedCount === 0
          ? 'Housekeeping complete: nothing to prune (open & outdated notes preserved).'
          : `Housekeeping pruned ${prunedCount} stale item${prunedCount === 1 ? '' : 's'} (open & outdated notes preserved).`;
      set({
        housekeepingLoading: false,
        housekeepingStatus: status,
        toastMessage: status,
      });
      onMutated?.();
      return prunedCount;
    } catch (err) {
      const msg = formatReviewError(err);
      set({
        housekeepingLoading: false,
        annotationsError: msg,
      });
      throw err;
    }
  },

  setActiveFilter: (activeFilter) => set({ activeFilter }),
  setScopeFilter: (scopeFilter) => set({ scopeFilter }),
  setMarkExportedResolved: (markExportedResolved) => set({ markExportedResolved }),
  setExportPreviewOpen: (exportPreviewOpen) => set({ exportPreviewOpen }),
  setToastMessage: (toastMessage) => set({ toastMessage }),

  openThreadForFile: (fileKey) =>
    set({
      activeOverlayFileKey: fileKey,
      composerDraft: null,
    }),

  openComposerForFile: (file, scopeKey, range) => {
    const fileKey = makeViewedKey(file.worktreePath, scopeKey, file.path);
    const defaults = extractDefaultRangeFromFile(file);
    const side = range?.side ?? defaults.side;
    const rawStart = range?.startLine ?? defaults.startLine;
    const rawEnd = range?.endLine ?? range?.startLine ?? defaults.endLine;
    const startLine = Math.max(1, Math.min(rawStart, rawEnd));
    const endLine = Math.max(startLine, Math.max(rawStart, rawEnd));
    const snippetText =
      range?.snippetText ??
      (extractLineSnippet(file, side, startLine, endLine) || defaults.snippetText);

    set({
      activeOverlayFileKey: fileKey,
      composerDraft: {
        fileKey,
        side,
        startLine,
        endLine,
        snippetText,
        bodyMarkdown: '',
      },
    });
  },

  updateComposerDraft: (patch) =>
    set((state) => {
      if (!state.composerDraft) return state;
      return {
        composerDraft: {
          ...state.composerDraft,
          ...patch,
        },
      };
    }),

  closeComposer: () => set({ composerDraft: null }),

  closeOverlay: () =>
    set({
      activeOverlayFileKey: null,
      composerDraft: null,
    }),

  reset: () => set({ ...initialDataState }),
}));
