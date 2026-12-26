import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import type {
  AppError,
  DiffBundle,
  ExternalEditor,
  WorkspaceRoot,
  WorkspaceSnapshot,
  WorktreeSummary,
} from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';

export type RadarFilter =
  | 'all'
  | 'dirty'
  | 'ahead_behind'
  | 'has_notes'
  | 'conflicts';

export type AllDirtyViewMode = 'continuous' | 'single';

export interface NormalizedRepo {
  id: string;
  commonGitDir: string;
  name: string;
  rootPath: string;
  rootId?: string;
  worktreeIds: string[];
  missingOnDisk: boolean;
}

export interface WorktreeChangedPayload {
  worktreePath: string;
  isOverflowRescan: boolean;
  worktree?: WorktreeSummary;
}

export interface RadarFilterCounts {
  all: number;
  dirty: number;
  ahead_behind: number;
  has_notes: number;
  conflicts: number;
}

export type VirtualRadarRow =
  | {
      kind: 'root';
      key: string;
      rootKey: string;
      label: string;
      path?: string;
      repoCount: number;
      dirtyWorktreeCount: number;
      collapsed: boolean;
    }
  | {
      kind: 'repo';
      key: string;
      repoId: string;
      name: string;
      rootPath: string;
      missingOnDisk: boolean;
      worktreeCount: number;
      dirtyWorktreeCount: number;
      collapsed: boolean;
    }
  | {
      kind: 'worktree';
      key: string;
      worktreeId: string;
      repoId: string;
      isMain: boolean;
    };

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ ===
      'object' &&
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ !== null
  );
}

export function extractAppError(err: unknown): {
  code?: string;
  message: string;
} {
  if (typeof err === 'object' && err !== null) {
    const rec = err as Partial<AppError> & { message?: unknown; code?: unknown };
    if (typeof rec.message === 'string') {
      return {
        code: typeof rec.code === 'string' ? rec.code : undefined,
        message: rec.message,
      };
    }
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  if (typeof err === 'string') {
    try {
      const parsed = JSON.parse(err) as Partial<AppError>;
      if (parsed && typeof parsed.message === 'string') {
        return { code: parsed.code, message: parsed.message };
      }
    } catch {
      // Plain string error
    }
    return { message: err };
  }
  return { message: String(err) };
}

export function hasActiveConflict(wt: WorktreeSummary): boolean {
  return (
    wt.conflictState.kind !== 'none' ||
    wt.conflictState.conflictedFiles.length > 0 ||
    wt.conflictState.readyToComplete
  );
}

export function matchesRadarFilter(
  wt: WorktreeSummary,
  filter: RadarFilter
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'dirty':
      return wt.dirtyFileCount > 0;
    case 'ahead_behind':
      return wt.ahead > 0 || wt.behind > 0;
    case 'has_notes':
      return wt.openNoteCount > 0 || wt.outdatedNoteCount > 0;
    case 'conflicts':
      return hasActiveConflict(wt);
  }
}

export function matchesRadarQuery(
  wt: WorktreeSummary,
  repoName: string,
  query: string
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystacks = [
    repoName,
    wt.repoName,
    wt.name,
    wt.branch ?? '',
    wt.headShortSha ?? '',
    wt.path,
  ];
  return haystacks.some((h) => h.toLowerCase().includes(needle));
}

export function computeFilterCounts(
  byWorktreeId: Record<string, WorktreeSummary>
): RadarFilterCounts {
  const counts: RadarFilterCounts = {
    all: 0,
    dirty: 0,
    ahead_behind: 0,
    has_notes: 0,
    conflicts: 0,
  };
  for (const wt of Object.values(byWorktreeId)) {
    counts.all += 1;
    if (wt.dirtyFileCount > 0) counts.dirty += 1;
    if (wt.ahead > 0 || wt.behind > 0) counts.ahead_behind += 1;
    if (wt.openNoteCount > 0 || wt.outdatedNoteCount > 0) counts.has_notes += 1;
    if (hasActiveConflict(wt)) counts.conflicts += 1;
  }
  return counts;
}

export function buildVirtualRadarRows(params: {
  roots: WorkspaceRoot[];
  repoIds: string[];
  reposById: Record<string, NormalizedRepo>;
  byWorktreeId: Record<string, WorktreeSummary>;
  filter: RadarFilter;
  query: string;
  collapsedRoots: Record<string, boolean>;
  collapsedRepos: Record<string, boolean>;
}): VirtualRadarRow[] {
  const {
    roots,
    repoIds,
    reposById,
    byWorktreeId,
    filter,
    query,
    collapsedRoots,
    collapsedRepos,
  } = params;

  const trimmedQuery = query.trim().toLowerCase();
  const rootIdsSet = new Set(roots.map((r) => r.id));

  // Partition repos into root buckets and standalone bucket.
  const reposByRootKey = new Map<string, NormalizedRepo[]>();
  for (const root of roots) {
    reposByRootKey.set(root.id, []);
  }
  const standaloneRepos: NormalizedRepo[] = [];

  for (const repoId of repoIds) {
    const repo = reposById[repoId];
    if (!repo) continue;
    if (repo.rootId && rootIdsSet.has(repo.rootId)) {
      reposByRootKey.get(repo.rootId)!.push(repo);
    } else {
      standaloneRepos.push(repo);
    }
  }

  const sections: Array<{
    rootKey: string;
    label: string;
    path?: string;
    repos: NormalizedRepo[];
  }> = [];

  for (const root of roots) {
    sections.push({
      rootKey: root.id,
      label: root.label || root.path,
      path: root.path,
      repos: reposByRootKey.get(root.id) ?? [],
    });
  }

  if (standaloneRepos.length > 0) {
    sections.push({
      rootKey: '__standalone__',
      label: roots.length > 0 ? 'Standalone Repositories' : 'Repositories',
      repos: standaloneRepos,
    });
  }

  const rows: VirtualRadarRow[] = [];

  for (const section of sections) {
    const matchedRepoEntries: Array<{
      repo: NormalizedRepo;
      matchedWtIds: string[];
      dirtyCount: number;
    }> = [];

    for (const repo of section.repos) {
      const matchedWtIds: string[] = [];
      let dirtyCount = 0;

      for (const wtId of repo.worktreeIds) {
        const wt = byWorktreeId[wtId];
        if (!wt) continue;
        if (wt.dirtyFileCount > 0) dirtyCount += 1;
        if (
          matchesRadarFilter(wt, filter) &&
          matchesRadarQuery(wt, repo.name, query)
        ) {
          matchedWtIds.push(wtId);
        }
      }

      // Keep Missing on Disk repos visible under `all` when repo name/path matches query
      // even if their worktree list happens to be empty.
      const repoMatchesMissing =
        repo.missingOnDisk &&
        filter === 'all' &&
        (trimmedQuery.length === 0 ||
          repo.name.toLowerCase().includes(trimmedQuery) ||
          repo.rootPath.toLowerCase().includes(trimmedQuery));

      if (matchedWtIds.length > 0 || repoMatchesMissing) {
        matchedRepoEntries.push({ repo, matchedWtIds, dirtyCount });
      }
    }

    if (matchedRepoEntries.length === 0) {
      continue;
    }

    const rootCollapsed = Boolean(collapsedRoots[section.rootKey]);
    const sectionDirtyWtCount = matchedRepoEntries.reduce(
      (acc, entry) => acc + entry.dirtyCount,
      0
    );

    // Show root header whenever there are registered workspace roots or standalone + root sections.
    const showRootHeader = roots.length > 0;
    if (showRootHeader) {
      rows.push({
        kind: 'root',
        key: `root:${section.rootKey}`,
        rootKey: section.rootKey,
        label: section.label,
        path: section.path,
        repoCount: matchedRepoEntries.length,
        dirtyWorktreeCount: sectionDirtyWtCount,
        collapsed: rootCollapsed,
      });
    }

    if (showRootHeader && rootCollapsed) {
      continue;
    }

    for (const { repo, matchedWtIds, dirtyCount } of matchedRepoEntries) {
      const repoCollapsed = Boolean(collapsedRepos[repo.id]);
      rows.push({
        kind: 'repo',
        key: `repo:${repo.id}`,
        repoId: repo.id,
        name: repo.name,
        rootPath: repo.rootPath,
        missingOnDisk: repo.missingOnDisk,
        worktreeCount: repo.worktreeIds.length,
        dirtyWorktreeCount: dirtyCount,
        collapsed: repoCollapsed,
      });

      if (repoCollapsed) continue;

      for (const wtId of matchedWtIds) {
        const wt = byWorktreeId[wtId];
        if (!wt) continue;
        rows.push({
          kind: 'worktree',
          key: `wt:${wtId}`,
          worktreeId: wtId,
          repoId: repo.id,
          isMain: wt.isMain,
        });
      }
    }
  }

  return rows;
}

function worktreesShallowEqual(
  prev: WorktreeSummary | undefined,
  next: WorktreeSummary
): boolean {
  if (!prev) return false;
  return (
    prev.id === next.id &&
    prev.repoId === next.repoId &&
    prev.path === next.path &&
    prev.name === next.name &&
    prev.branch === next.branch &&
    prev.headShortSha === next.headShortSha &&
    prev.detached === next.detached &&
    prev.unborn === next.unborn &&
    prev.dirtyFileCount === next.dirtyFileCount &&
    prev.stagedCount === next.stagedCount &&
    prev.unstagedCount === next.unstagedCount &&
    prev.untrackedCount === next.untrackedCount &&
    prev.insertions === next.insertions &&
    prev.deletions === next.deletions &&
    prev.ahead === next.ahead &&
    prev.behind === next.behind &&
    prev.openNoteCount === next.openNoteCount &&
    prev.outdatedNoteCount === next.outdatedNoteCount &&
    prev.missingOnDisk === next.missingOnDisk &&
    prev.isLocalVolume === next.isLocalVolume &&
    prev.manualRefreshOnly === next.manualRefreshOnly &&
    prev.hasSubmodules === next.hasSubmodules &&
    prev.conflictState.kind === next.conflictState.kind &&
    prev.conflictState.readyToComplete === next.conflictState.readyToComplete &&
    prev.conflictState.conflictedFiles.length ===
      next.conflictState.conflictedFiles.length &&
    prev.conflictState.conflictedFiles.every(
      (f, idx) => f === next.conflictState.conflictedFiles[idx]
    )
  );
}

function normalizeSnapshot(
  snapshot: WorkspaceSnapshot,
  prevByWorktreeId: Record<string, WorktreeSummary>
): {
  roots: WorkspaceRoot[];
  repoIds: string[];
  reposById: Record<string, NormalizedRepo>;
  byWorktreeId: Record<string, WorktreeSummary>;
  worktreeIdByPath: Record<string, string>;
  defaultEditorId: string | undefined;
  scannedAt: string;
} {
  const repoIds: string[] = [];
  const reposById: Record<string, NormalizedRepo> = {};
  const byWorktreeId: Record<string, WorktreeSummary> = {};
  const worktreeIdByPath: Record<string, string> = {};

  for (const repo of snapshot.repos) {
    const wtIds: string[] = [];
    for (const wt of repo.worktrees) {
      const existing = prevByWorktreeId[wt.id];
      byWorktreeId[wt.id] = worktreesShallowEqual(existing, wt) ? existing : wt;
      worktreeIdByPath[wt.path] = wt.id;
      wtIds.push(wt.id);
    }
    repoIds.push(repo.id);
    reposById[repo.id] = {
      id: repo.id,
      commonGitDir: repo.commonGitDir,
      name: repo.name,
      rootPath: repo.rootPath,
      rootId: repo.rootId,
      worktreeIds: wtIds,
      missingOnDisk: repo.missingOnDisk,
    };
  }

  return {
    roots: snapshot.roots,
    repoIds,
    reposById,
    byWorktreeId,
    worktreeIdByPath,
    defaultEditorId: snapshot.defaultEditorId,
    scannedAt: snapshot.scannedAt,
  };
}

export interface RadarState {
  roots: WorkspaceRoot[];
  repoIds: string[];
  reposById: Record<string, NormalizedRepo>;
  byWorktreeId: Record<string, WorktreeSummary>;
  worktreeIdByPath: Record<string, string>;
  defaultEditorId?: string;
  editors: ExternalEditor[];
  editorsLoading: boolean;
  scannedAt: string | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  filter: RadarFilter;
  query: string;
  collapsedRoots: Record<string, boolean>;
  collapsedRepos: Record<string, boolean>;

  allDirtyBundle: DiffBundle | null;
  allDirtyLoading: boolean;
  allDirtyError: string | null;
  allDirtyNotImplemented: boolean;
  allDirtyRepoFilter: string | null;
  allDirtyLayout: DiffViewLayout;
  allDirtyViewMode: AllDirtyViewMode;
  allDirtyWordWrap: boolean;
  allDirtyShowWhitespace: boolean;
  allDirtyCollapseUnchanged: boolean;
  selectedAllDirtyFileKey: string | null;

  applySnapshot: (snapshot: WorkspaceSnapshot) => void;
  applyWorktreeUpdate: (worktree: WorktreeSummary) => void;
  setFilter: (filter: RadarFilter) => void;
  setQuery: (query: string) => void;
  toggleRootCollapsed: (rootKey: string) => void;
  toggleRepoCollapsed: (repoId: string) => void;
  setEditors: (editors: ExternalEditor[]) => void;
  setDefaultEditorId: (editorId: string | undefined) => void;
  setAllDirtyRepoFilter: (repoId: string | null) => void;
  setAllDirtyLayout: (layout: DiffViewLayout) => void;
  setAllDirtyViewMode: (viewMode: AllDirtyViewMode) => void;
  setAllDirtyWordWrap: (wrap: boolean) => void;
  setAllDirtyShowWhitespace: (show: boolean) => void;
  setAllDirtyCollapseUnchanged: (collapse: boolean) => void;
  setSelectedAllDirtyFileKey: (key: string | null) => void;
  clearError: () => void;

  loadWorkspace: (options?: { cachedFirst?: boolean }) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  addWorkspaceRoot: (path: string, label?: string) => Promise<void>;
  removeWorkspaceRoot: (rootId: string) => Promise<void>;
  addRepoPath: (path: string) => Promise<void>;
  removeRepo: (repoId: string) => Promise<void>;
  relocateRepo: (repoId: string, newPath: string) => Promise<void>;
  loadEditors: () => Promise<ExternalEditor[]>;
  saveDefaultEditor: (editorId: string) => Promise<void>;
  loadAllDirtyDiff: (worktreeIds?: string[]) => Promise<void>;
  reset: () => void;
}

const initialState = {
  roots: [] as WorkspaceRoot[],
  repoIds: [] as string[],
  reposById: {} as Record<string, NormalizedRepo>,
  byWorktreeId: {} as Record<string, WorktreeSummary>,
  worktreeIdByPath: {} as Record<string, string>,
  defaultEditorId: undefined as string | undefined,
  editors: [] as ExternalEditor[],
  editorsLoading: false,
  scannedAt: null as string | null,
  loading: false,
  refreshing: false,
  error: null as string | null,
  filter: 'all' as RadarFilter,
  query: '',
  collapsedRoots: {} as Record<string, boolean>,
  collapsedRepos: {} as Record<string, boolean>,

  allDirtyBundle: null as DiffBundle | null,
  allDirtyLoading: false,
  allDirtyError: null as string | null,
  allDirtyNotImplemented: false,
  allDirtyRepoFilter: null as string | null,
  allDirtyLayout: 'split' as DiffViewLayout,
  allDirtyViewMode: 'continuous' as AllDirtyViewMode,
  allDirtyWordWrap: true,
  allDirtyShowWhitespace: false,
  allDirtyCollapseUnchanged: true,
  selectedAllDirtyFileKey: null as string | null,
};

export const useRadarStore = create<RadarState>((set, get) => ({
  ...initialState,

  applySnapshot: (snapshot) =>
    set((state) => {
      const normalized = normalizeSnapshot(snapshot, state.byWorktreeId);
      return {
        ...normalized,
        error: null,
      };
    }),

  applyWorktreeUpdate: (worktree) =>
    set((state) => {
      const existing = state.byWorktreeId[worktree.id];
      if (worktreesShallowEqual(existing, worktree)) {
        return state;
      }
      return {
        byWorktreeId: {
          ...state.byWorktreeId,
          [worktree.id]: worktree,
        },
        worktreeIdByPath: {
          ...state.worktreeIdByPath,
          [worktree.path]: worktree.id,
        },
      };
    }),

  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),

  toggleRootCollapsed: (rootKey) =>
    set((state) => ({
      collapsedRoots: {
        ...state.collapsedRoots,
        [rootKey]: !state.collapsedRoots[rootKey],
      },
    })),

  toggleRepoCollapsed: (repoId) =>
    set((state) => ({
      collapsedRepos: {
        ...state.collapsedRepos,
        [repoId]: !state.collapsedRepos[repoId],
      },
    })),

  setEditors: (editors) => set({ editors }),
  setDefaultEditorId: (defaultEditorId) => set({ defaultEditorId }),
  setAllDirtyRepoFilter: (allDirtyRepoFilter) => set({ allDirtyRepoFilter }),
  setAllDirtyLayout: (allDirtyLayout) => set({ allDirtyLayout }),
  setAllDirtyViewMode: (allDirtyViewMode) => set({ allDirtyViewMode }),
  setAllDirtyWordWrap: (allDirtyWordWrap) => set({ allDirtyWordWrap }),
  setAllDirtyShowWhitespace: (allDirtyShowWhitespace) =>
    set({ allDirtyShowWhitespace }),
  setAllDirtyCollapseUnchanged: (allDirtyCollapseUnchanged) =>
    set({ allDirtyCollapseUnchanged }),
  setSelectedAllDirtyFileKey: (selectedAllDirtyFileKey) =>
    set({ selectedAllDirtyFileKey }),
  clearError: () => set({ error: null }),

  loadWorkspace: async (options = {}) => {
    if (!isTauriRuntime()) return;
    const { cachedFirst = true } = options;
    set({ loading: true, error: null });

    if (cachedFirst) {
      try {
        const cached = await invoke<WorkspaceSnapshot>(
          'get_workspace_snapshot',
          { cachedOnly: true }
        );
        if (cached && (cached.repos.length > 0 || cached.roots.length > 0)) {
          get().applySnapshot(cached);
        }
      } catch {
        // Cached pre-hydration is best-effort; live scan below is authoritative.
      }
    }

    try {
      const live = await invoke<WorkspaceSnapshot>('get_workspace_snapshot');
      get().applySnapshot(live);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
    } finally {
      set({ loading: false });
    }
  },

  refreshWorkspace: async () => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const live = await invoke<WorkspaceSnapshot>('refresh_workspace');
      get().applySnapshot(live);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
    } finally {
      set({ refreshing: false });
    }
  },

  addWorkspaceRoot: async (path, label) => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const snapshot = await invoke<WorkspaceSnapshot>('add_workspace_root', {
        path,
        label: label?.trim() ? label.trim() : null,
      });
      get().applySnapshot(snapshot);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    } finally {
      set({ refreshing: false });
    }
  },

  removeWorkspaceRoot: async (rootId) => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const snapshot = await invoke<WorkspaceSnapshot>(
        'remove_workspace_root',
        { rootId }
      );
      get().applySnapshot(snapshot);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    } finally {
      set({ refreshing: false });
    }
  },

  addRepoPath: async (path) => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const snapshot = await invoke<WorkspaceSnapshot>('add_repo_path', {
        path,
      });
      get().applySnapshot(snapshot);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    } finally {
      set({ refreshing: false });
    }
  },

  removeRepo: async (repoId) => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const snapshot = await invoke<WorkspaceSnapshot>('remove_repo', {
        repoId,
      });
      get().applySnapshot(snapshot);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    } finally {
      set({ refreshing: false });
    }
  },

  relocateRepo: async (repoId, newPath) => {
    if (!isTauriRuntime()) return;
    set({ refreshing: true, error: null });
    try {
      const snapshot = await invoke<WorkspaceSnapshot>('relocate_repo', {
        repoId,
        newPath,
      });
      get().applySnapshot(snapshot);
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    } finally {
      set({ refreshing: false });
    }
  },

  loadEditors: async () => {
    if (!isTauriRuntime()) return get().editors;
    set({ editorsLoading: true });
    try {
      const detected = await invoke<ExternalEditor[]>(
        'detect_external_editors'
      );
      set({ editors: detected });
      return detected;
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      return get().editors;
    } finally {
      set({ editorsLoading: false });
    }
  },

  saveDefaultEditor: async (editorId) => {
    if (!isTauriRuntime()) {
      set({ defaultEditorId: editorId || undefined });
      return;
    }
    try {
      await invoke<void>('set_default_editor', { editorId });
      set({ defaultEditorId: editorId || undefined, error: null });
    } catch (err) {
      const parsed = extractAppError(err);
      set({ error: parsed.message });
      throw err;
    }
  },

  loadAllDirtyDiff: async (worktreeIds) => {
    if (!isTauriRuntime()) return;
    set({
      allDirtyLoading: true,
      allDirtyError: null,
      allDirtyNotImplemented: false,
    });
    try {
      const payload =
        worktreeIds && worktreeIds.length > 0 ? { worktreeIds } : { worktreeIds: null };
      const bundle = await invoke<DiffBundle>('get_all_dirty_diff', payload);
      set((state) => {
        const keys = new Set(
          bundle.files.map((f) => `${f.worktreeId}:${f.path}`)
        );
        const selectedKey =
          state.selectedAllDirtyFileKey && keys.has(state.selectedAllDirtyFileKey)
            ? state.selectedAllDirtyFileKey
            : bundle.files[0]
              ? `${bundle.files[0].worktreeId}:${bundle.files[0].path}`
              : null;
        return {
          allDirtyBundle: bundle,
          allDirtyLoading: false,
          allDirtyError: null,
          allDirtyNotImplemented: false,
          selectedAllDirtyFileKey: selectedKey,
        };
      });
    } catch (err) {
      const parsed = extractAppError(err);
      const isNotImpl =
        parsed.code === 'NOT_IMPLEMENTED' ||
        parsed.message.toLowerCase().includes('not yet implemented');
      set({
        allDirtyLoading: false,
        allDirtyNotImplemented: isNotImpl,
        allDirtyError: isNotImpl ? null : parsed.message,
      });
    }
  },

  reset: () => set({ ...initialState }),
}));
