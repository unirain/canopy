import { create } from 'zustand';
import { useBlameStore } from '../../components/diff/blameStore';
import { patchUiPrefs, readUiPrefs } from '../../utils/uiPrefs';
import type { DiffBundle, DiffFileEntry, WorktreeSummary } from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';

/**
 * Maximum number of distinct repositories retained in client-side DiffBundle LRU cache
 * to keep macOS WKWebView `phys_footprint` comfortably below 300 MB.
 */
export const MAX_CACHED_REPOS = 5;

export type DiffViewMode = 'continuous' | 'single';

export function makeFileKey(file: Pick<DiffFileEntry, 'worktreePath' | 'path'>): string {
  return `${file.worktreePath}::${file.path}`;
}

export interface DiffStoreState {
  // Session only. The editor retains the text and the original on-disk identity.
  draftOwner: WorktreeSummary | null;
  refreshVersion: number;
  layout: DiffViewLayout;
  viewMode: DiffViewMode;
  collapseUnchanged: boolean;
  showWhitespace: boolean;
  wordWrap: boolean;
  diffBlameEnabled: boolean;
  fileTreeCollapsed: boolean;
  fileSearchQuery: string;
  activeFileKey: string | null;
  activeHunkIndex: number;
  collapsedDirs: Record<string, boolean>;

  /** LRU order of cached repo keys: index 0 is least-recently-used, last element is most-recently-used. */
  repoCacheOrder: string[];
  cachedBundlesByRepo: Record<string, Record<string, DiffBundle>>;
  oversizedOverridesByRepo: Record<string, Record<string, DiffFileEntry>>;

  setLayout: (layout: DiffViewLayout) => void;
  toggleLayout: () => void;
  setViewMode: (viewMode: DiffViewMode) => void;
  toggleViewMode: () => void;
  setCollapseUnchanged: (value: boolean) => void;
  toggleCollapseUnchanged: () => void;
  setShowWhitespace: (value: boolean) => void;
  toggleShowWhitespace: () => void;
  setWordWrap: (value: boolean) => void;
  toggleWordWrap: () => void;
  setDiffBlameEnabled: (value: boolean) => void;
  toggleDiffBlame: () => void;
  setFileTreeCollapsed: (value: boolean) => void;
  toggleFileTreeCollapsed: () => void;
  setFileSearchQuery: (query: string) => void;
  setActiveFileKey: (fileKey: string | null) => void;
  setActiveHunkIndex: (index: number) => void;
  toggleDirCollapsed: (dirKey: string) => void;

  putCachedBundle: (repoKey: string, bundleKey: string, bundle: DiffBundle) => void;
  touchRepoCache: (repoKey: string) => void;
  getCachedBundle: (repoKey: string, bundleKey: string) => DiffBundle | undefined;
  setOversizedOverride: (repoKey: string, fileKey: string, entry: DiffFileEntry) => void;
  clearOversizedOverride: (repoKey: string, fileKey: string) => void;
  invalidateRepoCache: (repoKey?: string) => void;
  reset: () => void;
}

const INITIAL_DATA = {
  draftOwner: null,
  refreshVersion: 0,
  layout: 'split' as DiffViewLayout,
  viewMode: 'continuous' as DiffViewMode,
  collapseUnchanged: true,
  showWhitespace: false,
  wordWrap: true,
  diffBlameEnabled: false,
  fileTreeCollapsed: false,
  fileSearchQuery: '',
  activeFileKey: null as string | null,
  activeHunkIndex: 0,
  collapsedDirs: {} as Record<string, boolean>,
  repoCacheOrder: [] as string[],
  cachedBundlesByRepo: {} as Record<string, Record<string, DiffBundle>>,
  oversizedOverridesByRepo: {} as Record<string, Record<string, DiffFileEntry>>,
};

function readViewPrefs() {
  const { layout, viewMode, collapseUnchanged, showWhitespace, wordWrap, diffBlameEnabled } = readUiPrefs();
  return { layout, viewMode, collapseUnchanged, showWhitespace, wordWrap, diffBlameEnabled };
}

export const useDiffStore = create<DiffStoreState>((set, get) => ({
  ...INITIAL_DATA,
  ...readViewPrefs(),

  setLayout: (layout) => set({ layout }),
  toggleLayout: () =>
    set((state) => ({ layout: state.layout === 'split' ? 'unified' : 'split' })),

  setViewMode: (viewMode) => set({ viewMode }),
  toggleViewMode: () =>
    set((state) => ({
      viewMode: state.viewMode === 'continuous' ? 'single' : 'continuous',
    })),

  setCollapseUnchanged: (collapseUnchanged) => set({ collapseUnchanged }),
  toggleCollapseUnchanged: () =>
    set((state) => ({ collapseUnchanged: !state.collapseUnchanged })),

  setShowWhitespace: (showWhitespace) => set({ showWhitespace }),
  toggleShowWhitespace: () =>
    set((state) => ({ showWhitespace: !state.showWhitespace })),

  setWordWrap: (wordWrap) => set({ wordWrap }),
  toggleWordWrap: () => set((state) => ({ wordWrap: !state.wordWrap })),

  setDiffBlameEnabled: (diffBlameEnabled) => set({ diffBlameEnabled }),
  toggleDiffBlame: () => set((state) => ({ diffBlameEnabled: !state.diffBlameEnabled })),

  setFileTreeCollapsed: (fileTreeCollapsed) => set({ fileTreeCollapsed }),
  toggleFileTreeCollapsed: () =>
    set((state) => ({ fileTreeCollapsed: !state.fileTreeCollapsed })),

  setFileSearchQuery: (fileSearchQuery) => set({ fileSearchQuery }),

  setActiveFileKey: (activeFileKey) => set({ activeFileKey, activeHunkIndex: 0 }),

  setActiveHunkIndex: (activeHunkIndex) =>
    set({ activeHunkIndex: Math.max(0, activeHunkIndex) }),

  toggleDirCollapsed: (dirKey) =>
    set((state) => ({
      collapsedDirs: {
        ...state.collapsedDirs,
        [dirKey]: !state.collapsedDirs[dirKey],
      },
    })),

  putCachedBundle: (repoKey, bundleKey, bundle) =>
    set((state) => {
      const nextOrder = state.repoCacheOrder.filter((key) => key !== repoKey);
      nextOrder.push(repoKey);

      const nextBundles: Record<string, Record<string, DiffBundle>> = {
        ...state.cachedBundlesByRepo,
        [repoKey]: {
          ...(state.cachedBundlesByRepo[repoKey] ?? {}),
          [bundleKey]: bundle,
        },
      };

      const nextOverrides: Record<string, Record<string, DiffFileEntry>> = {
        ...state.oversizedOverridesByRepo,
      };

      while (nextOrder.length > MAX_CACHED_REPOS) {
        const evicted = nextOrder.shift();
        if (evicted !== undefined) {
          delete nextBundles[evicted];
          delete nextOverrides[evicted];
        }
      }

      return {
        repoCacheOrder: nextOrder,
        cachedBundlesByRepo: nextBundles,
        oversizedOverridesByRepo: nextOverrides,
      };
    }),

  touchRepoCache: (repoKey) =>
    set((state) => {
      if (!state.cachedBundlesByRepo[repoKey]) {
        return state;
      }
      const nextOrder = state.repoCacheOrder.filter((key) => key !== repoKey);
      nextOrder.push(repoKey);
      return { repoCacheOrder: nextOrder };
    }),

  getCachedBundle: (repoKey, bundleKey) => {
    return get().cachedBundlesByRepo[repoKey]?.[bundleKey];
  },

  setOversizedOverride: (repoKey, fileKey, entry) =>
    set((state) => {
      const nextOrder = state.repoCacheOrder.filter((key) => key !== repoKey);
      nextOrder.push(repoKey);

      const nextBundles: Record<string, Record<string, DiffBundle>> = {
        ...state.cachedBundlesByRepo,
      };
      const nextOverrides: Record<string, Record<string, DiffFileEntry>> = {
        ...state.oversizedOverridesByRepo,
        [repoKey]: {
          ...(state.oversizedOverridesByRepo[repoKey] ?? {}),
          [fileKey]: entry,
        },
      };

      while (nextOrder.length > MAX_CACHED_REPOS) {
        const evicted = nextOrder.shift();
        if (evicted !== undefined) {
          delete nextBundles[evicted];
          delete nextOverrides[evicted];
        }
      }

      return {
        repoCacheOrder: nextOrder,
        cachedBundlesByRepo: nextBundles,
        oversizedOverridesByRepo: nextOverrides,
      };
    }),

  clearOversizedOverride: (repoKey, fileKey) =>
    set((state) => {
      const repoOverrides = state.oversizedOverridesByRepo[repoKey];
      if (!repoOverrides || !(fileKey in repoOverrides)) {
        return state;
      }
      const updated = { ...repoOverrides };
      delete updated[fileKey];
      return {
        oversizedOverridesByRepo: {
          ...state.oversizedOverridesByRepo,
          [repoKey]: updated,
        },
      };
    }),

  invalidateRepoCache: (repoKey) => {
    useBlameStore.getState().evictAll();
    set((state) => {
      if (!repoKey) {
        return {
          refreshVersion: state.refreshVersion + 1,
          repoCacheOrder: [],
          cachedBundlesByRepo: {},
          oversizedOverridesByRepo: {},
        };
      }
      const nextBundles = { ...state.cachedBundlesByRepo };
      const nextOverrides = { ...state.oversizedOverridesByRepo };
      delete nextBundles[repoKey];
      delete nextOverrides[repoKey];
      return {
        refreshVersion: state.refreshVersion + 1,
        repoCacheOrder: state.repoCacheOrder.filter((key) => key !== repoKey),
        cachedBundlesByRepo: nextBundles,
        oversizedOverridesByRepo: nextOverrides,
      };
    });
  },

  reset: () => set({ ...INITIAL_DATA }),
}));

useDiffStore.subscribe((state, previous) => {
  const { layout, viewMode, collapseUnchanged, showWhitespace, wordWrap, diffBlameEnabled } = state;
  if (
    layout !== previous.layout || viewMode !== previous.viewMode ||
    collapseUnchanged !== previous.collapseUnchanged ||
    showWhitespace !== previous.showWhitespace || wordWrap !== previous.wordWrap ||
    diffBlameEnabled !== previous.diffBlameEnabled
  ) {
    patchUiPrefs({ layout, viewMode, collapseUnchanged, showWhitespace, wordWrap, diffBlameEnabled });
  }
});
