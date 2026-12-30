import { useBlameStore } from '../../components/diff/blameStore';
import { create } from 'zustand';
import { useDiffStore } from '../diff/diffStore';
import { invoke } from '@tauri-apps/api/core';
import type {
  AppError,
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
import { readUiPrefs, patchUiPrefs } from '../../utils/uiPrefs';
import { formatAppErrorSummary } from '../../i18n/zhCN';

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

type RadarWorkspace = Pick<RadarState, 'repoIds' | 'reposById' | 'byWorktreeId'>;
type IntakeNavigation = Pick<IntakeCommitResult, 'addedRepoIds' | 'focusWorktreeId'>;
type ProjectRow =
  | { kind: 'missing'; repo: NormalizedRepo; tier: number }
  | {
      kind: 'project';
      repo: NormalizedRepo;
      tier: number;
      collapsed: boolean;
      conflicts: number;
      notes: number;
      dirtyFiles: number;
    };
type WorktreeRow = { kind: 'worktree'; repo: NormalizedRepo; wt: WorktreeSummary; tier: number };
export type RadarTreeRow = ProjectRow | WorktreeRow;

const alphabetical = new Intl.Collator('zh-CN', { sensitivity: 'base' });

export function buildRadarTreeRows({
  repoIds, reposById, byWorktreeId, dirtyOnly, query, collapsedRepoIds,
}: RadarWorkspace & Pick<RadarState, 'dirtyOnly' | 'query' | 'collapsedRepoIds'>): RadarTreeRow[] {
  const needle = query.trim().toLowerCase();
  const matches = (value?: string) => value?.toLowerCase().includes(needle);
  const collapsed = new Set(needle ? [] : collapsedRepoIds);
  const groups: { parent: ProjectRow; children: WorktreeRow[] }[] = [];
  for (const id of repoIds) {
    const repo = reposById[id];
    const matchRepo = !needle || matches(repo.name) || matches(repo.rootPath);
    if (repo.missingOnDisk) {
      if (matchRepo) groups.push({ parent: { kind: 'missing', repo, tier: 1 }, children: [] });
      continue;
    }
    const parent: ProjectRow = {
      kind: 'project', repo, tier: 4, collapsed: collapsed.has(id), conflicts: 0, notes: 0, dirtyFiles: 0,
    };
    const children: WorktreeRow[] = [];
    for (const wtId of repo.worktreeIds) {
      const wt = byWorktreeId[wtId];
      const tier = attentionTier(wt);
      if (dirtyOnly && tier === 4) continue;
      if (!matchRepo && ![wt.name, wt.branch, wt.headShortSha, wt.path].some(matches)) continue;
      parent.tier = Math.min(parent.tier, tier);
      parent.conflicts += Number(tier === 0);
      parent.notes += wt.openNoteCount + wt.outdatedNoteCount;
      parent.dirtyFiles += wt.dirtyFileCount;
      children.push({ kind: 'worktree', wt, repo, tier });
    }
    if (!children.length && (dirtyOnly || !matchRepo)) continue;
    children.sort((a, b) =>
      (dirtyOnly ? a.tier - b.tier : Number(b.wt.isMain) - Number(a.wt.isMain)) ||
      alphabetical.compare(a.wt.name, b.wt.name) || a.wt.id.localeCompare(b.wt.id)
    );
    groups.push({ parent, children });
  }

  groups.sort(({ parent: a }, { parent: b }) =>
    (dirtyOnly ? a.tier - b.tier : 0) ||
    alphabetical.compare(a.repo.name, b.repo.name) || a.repo.id.localeCompare(b.repo.id)
  );
  return groups.flatMap<RadarTreeRow>(({ parent, children }) =>
    parent.kind === 'project' && !parent.collapsed ? [parent, ...children] : [parent]
  );
}

// Navigation always uses the full tree, independent of visible search results or collapsed projects.
export function resolveTargetWorktree(
  state: RadarWorkspace & Pick<RadarState, 'lastSelectedWorktreeId'>,
  intake?: IntakeNavigation & { selectedWorktreeId?: string | null },
): WorktreeSummary | null {
  const last = state.lastSelectedWorktreeId && state.byWorktreeId[state.lastSelectedWorktreeId];
  if (!intake && last && !last.missingOnDisk && state.reposById[last.repoId]?.missingOnDisk === false) {
    return last;
  }
  const rows = buildRadarTreeRows({ ...state, dirtyOnly: false, collapsedRepoIds: [], query: '' });
  const available = rows.flatMap(row => row.kind === 'worktree' && !row.wt.missingOnDisk ? [row.wt] : []);
  if (intake) {
    const ids = new Set(intake.addedRepoIds);
    const added = available.filter(wt => ids.has(wt.repoId));
    const preferred = ids.size === 1
      ? added.find(wt => wt.id === intake.focusWorktreeId)
      : added.find(wt => wt.dirtyFileCount > 0);
    const target = preferred ?? added[0] ?? available.find(wt => wt.id === intake.selectedWorktreeId);
    if (target) return target;
  }
  return available.find(wt => wt.id === state.lastSelectedWorktreeId) ?? available[0] ?? null;
}

function normalizeSnapshot(snapshot: WorkspaceSnapshot): {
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
      // Summary counts do not identify the patch. Publish a fresh Worktree
      // for each accepted rescan so the active Diff reloads its content and
      // Viewed fingerprint. Incremental events still update only their own row.
      byWorktreeId[wt.id] = { ...wt };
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
  branchSwitches: Record<string, { name: string; busy: boolean }>;
  worktreeIdByPath: Record<string, string>;
  defaultEditorId?: string;
  editors: ExternalEditor[];
  editorsLoading: boolean;
  scannedAt: string | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  dirtyOnly: boolean;
  collapsedRepoIds: string[];
  lastSelectedWorktreeId: string | null;
  query: string;
  intakePreview: IntakePreview | null;
  intakeBusy: boolean;
  intakeNavigation: IntakeNavigation | null;
  skippedItems: SkippedItem[];

  applySnapshot: (snapshot: WorkspaceSnapshot) => void;
  applyWorktreeUpdate: (worktree: WorktreeSummary) => void;
  toggleDirtyOnly: () => void;
  toggleRepoCollapsed: (repoId: string) => void;
  setLastSelectedWorktreeId: (id: string | null) => void;
  setQuery: (query: string) => void;
  setEditors: (editors: ExternalEditor[]) => void;
  setDefaultEditorId: (editorId: string | undefined) => void;
  clearError: () => void;
  reportError: (err: unknown) => void;

  loadWorkspace: (options?: { cachedFirst?: boolean }) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  switchBranch: (tree: WorktreeSummary, name: string) => Promise<boolean>;
  retryBranchRefresh: (tree: WorktreeSummary) => Promise<void>;
  pickFoldersForIntake: () => Promise<void>;
  handleDropIntake: (outcome: IntakeOutcome) => void;
  confirmWorkspaceIntake: (choices: IntakeParentChoice[]) => Promise<void>;
  cancelWorkspaceIntake: () => Promise<void>;
  pickFolderForRelocate: (repoId: string) => Promise<void>;
  removeWorkspaceRoot: (rootId: string) => Promise<void>;
  removeRepo: (repoId: string) => Promise<void>;
  loadEditors: () => Promise<ExternalEditor[]>;
  saveDefaultEditor: (editorId: string) => Promise<void>;
  reset: () => void;
}

function radarPreferences() {
  const { dirtyOnly, collapsedRepoIds, lastSelectedWorktreeId } = readUiPrefs();
  return { dirtyOnly, collapsedRepoIds, lastSelectedWorktreeId };
}

const initialState = {
  roots: [] as WorkspaceRoot[],
  repoIds: [] as string[],
  reposById: {} as Record<string, NormalizedRepo>,
  byWorktreeId: {} as Record<string, WorktreeSummary>,
  branchSwitches: {},
  worktreeIdByPath: {} as Record<string, string>,
  defaultEditorId: undefined as string | undefined,
  editors: [] as ExternalEditor[],
  editorsLoading: false,
  scannedAt: null as string | null,
  loading: false,
  refreshing: false,
  error: null as string | null,
  ...radarPreferences(),
  query: '',
  intakePreview: null as IntakePreview | null,
  intakeBusy: false,
  intakeNavigation: null as RadarState['intakeNavigation'],
  skippedItems: [] as SkippedItem[],
};

// A later snapshot (especially a completed intake) supersedes an in-flight scan.
let workspaceRequest = 0;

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

// Keep checkout state separate from snapshots. Both a watcher event and a view
// change can arrive while Git is still running a post-checkout hook.
async function updateBranch({ id, path }: WorktreeSummary, checkout?: string): Promise<boolean> {
  const pending = useRadarStore.getState().branchSwitches[path];
  if (pending?.busy || (checkout && pending)) return false;
  const name = checkout ?? pending?.name;
  if (!name) return false;

  const update = (status: 'busy' | 'retry' | 'done') => {
    useRadarStore.setState(state => {
      const branchSwitches = { ...state.branchSwitches };
      if (status === 'done') delete branchSwitches[path];
      else branchSwitches[path] = { name, busy: status === 'busy' };
      return { branchSwitches };
    });
  };
  update('busy');
  try {
    if (checkout) await invoke('switch_branch', { worktreePath: path, name });
  } catch (err) {
    // A failing post-checkout hook can report an error after HEAD has moved.
    const previous = useRadarStore.getState().byWorktreeId[id];
    await useRadarStore.getState().refreshWorkspace();
    update(previous && previous === useRadarStore.getState().byWorktreeId[id] ? 'retry' : 'done');
    throw err;
  }

  // A failed rescan reports an error without rejecting. Retry only the scan,
  // never the switch, and keep writes blocked until Git's branch is confirmed.
  const previous = useRadarStore.getState().byWorktreeId[id];
  await useRadarStore.getState().refreshWorkspace();
  const current = useRadarStore.getState().byWorktreeId[id];
  const confirmed = current?.path === path && !current.detached && current.branch === name;
  // On manual retry Git may have been switched externally. Accept a new live
  // summary (normalizeSnapshot replaces the object) in place of the old one.
  const rescanned = !checkout && current !== previous && !current?.missingOnDisk;
  update(confirmed || rescanned || current?.path !== path ? 'done' : 'retry');
  return confirmed;
}

export const useRadarStore = create<RadarState>((set, get) => ({
  ...initialState,
  applySnapshot: (snapshot) => {
    ++workspaceRequest;
    set({
      ...normalizeSnapshot(snapshot),
      loading: false,
      refreshing: false,
    });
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

  toggleDirtyOnly: () => {
    const dirtyOnly = !get().dirtyOnly;
    patchUiPrefs({ dirtyOnly });
    set({ dirtyOnly });
  },
  toggleRepoCollapsed: (repoId) => {
    const ids = get().collapsedRepoIds;
    const { collapsedRepoIds } = patchUiPrefs({
      collapsedRepoIds: ids.includes(repoId) ? ids.filter(id => id !== repoId) : [...ids, repoId],
    });
    set({ collapsedRepoIds });
  },
  setLastSelectedWorktreeId: (lastSelectedWorktreeId) => {
    patchUiPrefs({ lastSelectedWorktreeId });
    set({ lastSelectedWorktreeId });
  },
  setQuery: (query) => set({ query }),
  setEditors: (editors) => set({ editors }),
  setDefaultEditorId: (defaultEditorId) => set({ defaultEditorId }),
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
          set(normalizeSnapshot(cached));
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

  refreshWorkspace: () => {
    useBlameStore.getState().evictAll();
    return runWorkspaceCommand('refresh_workspace');
  },
  switchBranch: (tree, name) => updateBranch(tree, name),
  retryBranchRefresh: async tree => { await updateBranch(tree); },
  removeWorkspaceRoot: (rootId) => runWorkspaceCommand('remove_workspace_root', { rootId }),
  removeRepo: async (repoId) => {
    const { reposById, byWorktreeId } = get();
    const paths = reposById[repoId]?.worktreeIds.map(id => byWorktreeId[id].path) ?? [];
    await runWorkspaceCommand('remove_repo', { repoId });
    if (!get().reposById[repoId]) useBlameStore.getState().evictRepo(paths);
  },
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
    const { addedRepoIds, focusWorktreeId } = outcome;
    set({ intakeNavigation: { addedRepoIds, focusWorktreeId }, query: '' });
  },

  confirmWorkspaceIntake: async (choices) => {
    const { intakePreview, intakeBusy } = get();
    if (!intakePreview || intakeBusy) return;
    const { intakeToken } = intakePreview;
    set({ intakeBusy: true, error: null });
    try {
      const result = await invoke<IntakeCommitResult>('confirm_workspace_intake', { intakeToken, choices });
      get().applySnapshot(result.snapshot);
      const addedRepoIds = [...intakePreview.autoCommittedRepoIds, ...result.addedRepoIds];
      set({
        intakeNavigation: { addedRepoIds, focusWorktreeId: result.focusWorktreeId },
        query: '',
      });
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

  reset: () => {
    ++workspaceRequest;
    set({ ...initialState, ...radarPreferences() });
  },
}));
