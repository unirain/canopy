import { create } from 'zustand';
import { useDiffStore } from '../diff/diffStore';
import { invoke } from '@tauri-apps/api/core';
import type {
  AppError,
  DiffBundle,
  ExternalEditor,
  IntakeCommitResult,
  IntakeOutcome,
  IntakeParentChoice,
  IntakePreview,
  SkippedItem,
  WorkspaceRoot,
  WorkspaceSnapshot,
  WorktreeSummary,
} from '../../types/ipc';
import { readUiPrefs, patchUiPrefs, type UiPrefs } from '../../utils/uiPrefs';
import { formatAppErrorSummary } from '../../i18n/zhCN';

export type RadarFilter = UiPrefs['sidebarFilter'];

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

export function attentionTier(wt: WorktreeSummary): number {
  if (hasActiveConflict(wt)) return 0;
  if (wt.missingOnDisk) return 1;
  if (wt.dirtyFileCount || wt.openNoteCount || wt.outdatedNoteCount) return 2;
  return wt.ahead > 0 ? 3 : 4;
}

export type RadarRow =
  | { kind: 'missing'; repo: NormalizedRepo; tier: number }
  | { kind: 'worktree'; repo: NormalizedRepo; wt: WorktreeSummary; tier: number };

const alphabetical = new Intl.Collator('zh-CN', { sensitivity: 'base' });

export function buildRadarRows(
  { repoIds, reposById, byWorktreeId }: Pick<RadarState, 'repoIds' | 'reposById' | 'byWorktreeId'>,
  filter: RadarFilter,
  query: string,
): RadarRow[] {
  const needle = query.trim().toLowerCase();
  const matches = (value?: string) => value?.toLowerCase().includes(needle);
  const rows: RadarRow[] = [];
  for (const id of repoIds) {
    const repo = reposById[id];
    const trees = repo.worktreeIds.map((wtId) => byWorktreeId[wtId]);
    const matchRepo = !needle || matches(repo.name) || matches(repo.rootPath);
    if (repo.missingOnDisk) {
      if (matchRepo) rows.push({ kind: 'missing', repo, tier: 1 });
      continue;
    }
    for (const wt of trees) {
      const tier = attentionTier(wt);
      if (filter === 'pending' && tier === 4) continue;
      if (matchRepo || [wt.name, wt.branch, wt.headShortSha, wt.path].some(matches)) {
        rows.push({ kind: 'worktree', wt, repo, tier });
      }
    }
  }

  return rows.sort((a, b) =>
    (filter === 'pending' ? a.tier - b.tier : 0) ||
    alphabetical.compare(a.repo.name, b.repo.name) ||
    a.repo.id.localeCompare(b.repo.id) ||
    (a.kind === 'worktree' && b.kind === 'worktree'
      ? Number(b.wt.isMain) - Number(a.wt.isMain) ||
        alphabetical.compare(a.wt.name, b.wt.name) || a.wt.id.localeCompare(b.wt.id)
      : 0)
  );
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
    prev.repoName === next.repoName &&
    prev.repoCommonGitDir === next.repoCommonGitDir &&
    prev.isMain === next.isMain &&
    prev.conflictState.preparedMessage === next.conflictState.preparedMessage &&
    prev.conflictState.canAbort === next.conflictState.canAbort &&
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
  intakePreview: IntakePreview | null;
  intakeBusy: boolean;
  intakeNavigation: { worktreeId?: string } | null;
  skippedItems: SkippedItem[];
  allDirtyBundle: DiffBundle | null;
  allDirtyLoading: boolean;
  allDirtyError: string | null;
  allDirtyRepoFilter: string | null;
  selectedAllDirtyFileKey: string | null;

  applySnapshot: (snapshot: WorkspaceSnapshot) => void;
  applyWorktreeUpdate: (worktree: WorktreeSummary) => void;
  setFilter: (filter: RadarFilter) => void;
  setQuery: (query: string) => void;
  setEditors: (editors: ExternalEditor[]) => void;
  setDefaultEditorId: (editorId: string | undefined) => void;
  setAllDirtyRepoFilter: (repoId: string | null) => void;
  setSelectedAllDirtyFileKey: (key: string | null) => void;
  clearError: () => void;
  reportError: (err: unknown) => void;

  loadWorkspace: (options?: { cachedFirst?: boolean }) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  pickFoldersForIntake: () => Promise<void>;
  handleDropIntake: (outcome: IntakeOutcome) => void;
  confirmWorkspaceIntake: (choices: IntakeParentChoice[]) => Promise<void>;
  cancelWorkspaceIntake: () => Promise<void>;
  pickFolderForRelocate: (repoId: string) => Promise<void>;
  removeWorkspaceRoot: (rootId: string) => Promise<void>;
  removeRepo: (repoId: string) => Promise<void>;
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
  filter: readUiPrefs().sidebarFilter,
  query: '',
  intakePreview: null as IntakePreview | null,
  intakeBusy: false,
  intakeNavigation: null as RadarState['intakeNavigation'],
  skippedItems: [] as SkippedItem[],
  allDirtyBundle: null as DiffBundle | null,
  allDirtyLoading: false,
  allDirtyError: null as string | null,
  allDirtyRepoFilter: null as string | null,
  selectedAllDirtyFileKey: null as string | null,
};

// A later snapshot (especially a completed intake) supersedes an in-flight scan.
let workspaceRequest = 0;
let diffRequest = 0;

async function runWorkspaceCommand(command: string, args?: Record<string, string>) {
  if (!isTauriRuntime()) return;
  const owner = useDiffStore.getState().draftOwner;
  if (owner && (args?.repoId === owner.repoId ||
      (args?.rootId && useRadarStore.getState().reposById[owner.repoId]?.rootId === args.rootId))) {
    useRadarStore.getState().reportError('请先保存或放弃该仓库中的编辑草稿');
    return;
  }
  const request = ++workspaceRequest;
  useRadarStore.setState({ refreshing: true, loading: false, error: null });
  try {
    const snapshot = await invoke<WorkspaceSnapshot | null>(command, args);
    if (snapshot && request === workspaceRequest) useRadarStore.getState().applySnapshot(snapshot);
  } catch (err) {
    if (request === workspaceRequest) useRadarStore.getState().reportError(err);
  } finally {
    if (request === workspaceRequest) useRadarStore.setState({ refreshing: false });
  }
}

export const useRadarStore = create<RadarState>((set, get) => ({
  ...initialState,
  applySnapshot: (snapshot) => {
    ++workspaceRequest;
    ++diffRequest;
    set((state) => ({
      ...normalizeSnapshot(snapshot, state.byWorktreeId),
      loading: false,
      refreshing: false,
      allDirtyLoading: false,
      ...(snapshot.repos.length ? {} : { allDirtyBundle: null, allDirtyRepoFilter: null }),
    }));
  },

  applyWorktreeUpdate: (worktree) =>
    set((state) => {
      const existing = state.byWorktreeId[worktree.id];
      if (!existing || existing.path !== worktree.path) {
        return state;
      }
      return {
        byWorktreeId: {
          ...state.byWorktreeId,
          [worktree.id]: worktree,
        },
      };
    }),

  setFilter: (filter) => {
    patchUiPrefs({ sidebarFilter: filter });
    set({ filter });
  },
  setQuery: (query) => set({ query }),
  setEditors: (editors) => set({ editors }),
  setDefaultEditorId: (defaultEditorId) => set({ defaultEditorId }),
  setAllDirtyRepoFilter: (allDirtyRepoFilter) => set({ allDirtyRepoFilter }),
  setSelectedAllDirtyFileKey: (selectedAllDirtyFileKey) => set({ selectedAllDirtyFileKey }),
  clearError: () => set({ error: null, skippedItems: [] }),
  reportError: (err) => set({ error: formatAppErrorSummary(extractAppError(err)) }),

  loadWorkspace: async ({ cachedFirst = true } = {}) => {
    if (!isTauriRuntime() || get().loading) return;
    const request = ++workspaceRequest;
    set({ loading: true, error: null });
    if (cachedFirst) {
      try {
        const cached = await invoke<WorkspaceSnapshot>('get_workspace_snapshot', { cachedOnly: true });
        if (request !== workspaceRequest) return;
        if (cached?.repos.length || cached?.roots.length) {
          set((state) => normalizeSnapshot(cached, state.byWorktreeId));
        }
      } catch {
        // The live scan is authoritative if the optional cache is unavailable.
      }
    }
    if (request !== workspaceRequest) return;
    try {
      const live = await invoke<WorkspaceSnapshot>('get_workspace_snapshot');
      if (request === workspaceRequest) get().applySnapshot(live);
    } catch (err) {
      if (request === workspaceRequest) {
        set({ loading: false });
        get().reportError(err);
      }
    }
  },

  refreshWorkspace: () => runWorkspaceCommand('refresh_workspace'),
  removeWorkspaceRoot: (rootId) => runWorkspaceCommand('remove_workspace_root', { rootId }),
  removeRepo: (repoId) => runWorkspaceCommand('remove_repo', { repoId }),
  pickFolderForRelocate: (repoId) => runWorkspaceCommand('pick_folder_for_relocate', { repoId }),

  pickFoldersForIntake: async () => {
    if (get().intakeBusy || get().intakePreview) return;
    if (!isTauriRuntime()) return set({ error: '请在 macOS 应用中选择文件夹' });
    set({ intakeBusy: true, error: null, skippedItems: [] });
    try {
      const outcome = await invoke<IntakeOutcome | null>('pick_folders_for_intake');
      if (outcome) get().handleDropIntake(outcome);
    } catch (err) {
      get().reportError(err);
    } finally {
      set({ intakeBusy: false });
    }
  },

  handleDropIntake: (outcome) => {
    set({ error: null, skippedItems: outcome.skippedItems });
    if (outcome.kind === 'empty') {
      if (!outcome.skippedItems.length) set({ error: '未发现 Git 仓库' });
      return;
    }
    if (outcome.kind === 'needs_confirmation') {
      if (outcome.autoCommittedSnapshot) get().applySnapshot(outcome.autoCommittedSnapshot);
      const previous = get().intakePreview;
      if (previous && previous.intakeToken !== outcome.intakeToken) {
        void invoke('cancel_workspace_intake', { intakeToken: previous.intakeToken })
          .catch(get().reportError);
      }
      set({ intakePreview: outcome, skippedItems: [] });
      return;
    }
    get().applySnapshot(outcome.snapshot);
    const single = outcome.addedRepoIds.length === 1;
    const main = single && outcome.snapshot.repos.find((repo) => repo.id === outcome.addedRepoIds[0]);
    const worktreeId = main ? outcome.focusWorktreeId ?? main.worktrees.find((wt) => wt.isMain)?.id : undefined;
    set({ intakeNavigation: { worktreeId }, query: '', allDirtyRepoFilter: null });
  },

  confirmWorkspaceIntake: async (choices) => {
    const { intakePreview, intakeBusy } = get();
    if (!intakePreview || intakeBusy) return;
    const { intakeToken } = intakePreview;
    set({ intakeBusy: true, error: null });
    try {
      const result = await invoke<IntakeCommitResult>('confirm_workspace_intake', { intakeToken, choices });
      get().applySnapshot(result.snapshot);
      set({ intakeNavigation: {}, query: '', allDirtyRepoFilter: null });
    } catch (err) {
      // Tokens are consumed even on validation failure. A new picker must issue a fresh one.
      get().reportError(err);
    } finally {
      set({ intakeBusy: false });
      if (get().intakePreview === intakePreview) set({ intakePreview: null });
    }
  },

  cancelWorkspaceIntake: async () => {
    const { intakePreview, intakeBusy } = get();
    if (!intakePreview || intakeBusy) return;
    set({ intakePreview: null });
    try {
      await invoke('cancel_workspace_intake', { intakeToken: intakePreview.intakeToken });
    } catch (err) {
      get().reportError(err);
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
      get().reportError(err);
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
      get().reportError(err);
      throw err;
    }
  },

  loadAllDirtyDiff: async (worktreeIds) => {
    if (!isTauriRuntime()) return;
    const request = ++diffRequest;
    set({
      allDirtyLoading: true,
      allDirtyError: null,
    });
    try {
      const payload =
        worktreeIds && worktreeIds.length > 0 ? { worktreeIds } : { worktreeIds: null };
      const bundle = await invoke<DiffBundle>('get_all_dirty_diff', payload);
      if (request !== diffRequest) return;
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
          selectedAllDirtyFileKey: selectedKey,
        };
      });
    } catch (err) {
      const parsed = extractAppError(err);
      if (request !== diffRequest) return;
      set({
        allDirtyBundle: null,
        allDirtyLoading: false,
        allDirtyError: formatAppErrorSummary(parsed),
      });
    }
  },

  reset: () => {
    ++workspaceRequest;
    ++diffRequest;
    set({ ...initialState, filter: readUiPrefs().sidebarFilter });
  },
}));
