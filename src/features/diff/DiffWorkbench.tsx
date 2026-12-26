import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitBranch,
  History,
  Lock,
  Pencil,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  Annotation,
  AppError,
  BranchInfo,
  DiffBundle,
  DiffFileEntry,
  DiffScope,
  ExternalEditor,
} from '../../types/ipc';
import { canonicalScopeKey } from '../../types/ipc';
import type { DiffWorkbenchProps } from '../../types/slots';
import {
  COMPACT_VIRTUALIZER_CONFIG,
  DiffRendererAdapter,
  DiffVirtualizer,
  DiffWorkerPoolProvider,
  supportsPierreWorkerRuntime,
} from '../../components/diff/DiffRendererAdapter';
import { ReviewOverlaySlot } from '../review/ReviewOverlaySlot';
import { HunkStageControls } from '../commit-drawer/HunkStageControls';
import { FilesBlameSlot } from '../files-blame/FilesBlameSlot';
import { InlineEditSlot } from '../inline-edit/InlineEditSlot';
import { ScopeBar } from './ScopeBar';
import { DiffFileTree } from './DiffFileTree';
import { FallbackCards } from './FallbackCards';
import type { ExternalToolKind } from './FallbackCards';
import { makeFileKey, useDiffStore } from './diffStore';

interface BlameDrawerState {
  filePath: string;
  mode: 'blame_drawer' | 'history_drawer';
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target.closest('.cm-editor') !== null) {
    return true;
  }
  return false;
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const maybeAppErr = err as Partial<AppError>;
    if (maybeAppErr.message) {
      return maybeAppErr.code
        ? `[${maybeAppErr.code}] ${maybeAppErr.message}`
        : maybeAppErr.message;
    }
    if (err instanceof Error) {
      return err.message;
    }
  }
  return 'Unexpected error loading diff';
}

function buildBundleFromFiles(scopeKey: string, files: DiffFileEntry[]): DiffBundle {
  let totalInsertions = 0;
  let totalDeletions = 0;
  let viewedCount = 0;
  for (const f of files) {
    totalInsertions += f.insertions;
    totalDeletions += f.deletions;
    if (f.viewedStatus === 'viewed') {
      viewedCount += 1;
    }
  }
  return {
    scopeKey,
    files,
    totalInsertions,
    totalDeletions,
    viewedCount,
    totalFiles: files.length,
  };
}

function shouldRenderFallbackCard(file: DiffFileEntry): boolean {
  if (file.kind === 'text') {
    return false;
  }
  if (
    (file.kind === 'large' || file.kind === 'minified') &&
    (Boolean(file.patchText) || file.hunks.length > 0)
  ) {
    return false;
  }
  return true;
}

function DiffScrollSurface({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  if (!supportsPierreWorkerRuntime()) {
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  }
  return (
    <DiffVirtualizer
      config={COMPACT_VIRTUALIZER_CONFIG}
      className={className}
      style={style}
    >
      {children}
    </DiffVirtualizer>
  );
}

function DiffWorkbenchInner({
  mode,
  worktree,
  allDirtyFiles,
  scope,
  onScopeChange,
  onModeChange,
  onRequestRefresh,
}: DiffWorkbenchProps) {
  const layout = useDiffStore((s) => s.layout);
  const viewMode = useDiffStore((s) => s.viewMode);
  const collapseUnchanged = useDiffStore((s) => s.collapseUnchanged);
  const showWhitespace = useDiffStore((s) => s.showWhitespace);
  const wordWrap = useDiffStore((s) => s.wordWrap);
  const fileTreeCollapsed = useDiffStore((s) => s.fileTreeCollapsed);
  const fileSearchQuery = useDiffStore((s) => s.fileSearchQuery);
  const activeFileKey = useDiffStore((s) => s.activeFileKey);
  const activeHunkIndex = useDiffStore((s) => s.activeHunkIndex);
  const collapsedDirs = useDiffStore((s) => s.collapsedDirs);
  const cachedBundlesByRepo = useDiffStore((s) => s.cachedBundlesByRepo);
  const oversizedOverridesByRepo = useDiffStore((s) => s.oversizedOverridesByRepo);

  const setLayout = useDiffStore((s) => s.setLayout);
  const setViewMode = useDiffStore((s) => s.setViewMode);
  const toggleCollapseUnchanged = useDiffStore((s) => s.toggleCollapseUnchanged);
  const toggleShowWhitespace = useDiffStore((s) => s.toggleShowWhitespace);
  const toggleWordWrap = useDiffStore((s) => s.toggleWordWrap);
  const toggleFileTreeCollapsed = useDiffStore((s) => s.toggleFileTreeCollapsed);
  const setFileSearchQuery = useDiffStore((s) => s.setFileSearchQuery);
  const setActiveFileKey = useDiffStore((s) => s.setActiveFileKey);
  const setActiveHunkIndex = useDiffStore((s) => s.setActiveHunkIndex);
  const toggleDirCollapsed = useDiffStore((s) => s.toggleDirCollapsed);
  const putCachedBundle = useDiffStore((s) => s.putCachedBundle);
  const touchRepoCache = useDiffStore((s) => s.touchRepoCache);
  const setOversizedOverride = useDiffStore((s) => s.setOversizedOverride);
  const invalidateRepoCache = useDiffStore((s) => s.invalidateRepoCache);

  const effectiveScope: DiffScope = useMemo(
    () => (mode === 'all_dirty' ? { kind: 'uncommitted' } : scope),
    [mode, scope]
  );
  const scopeKey = useMemo(() => canonicalScopeKey(effectiveScope), [effectiveScope]);
  const repoKey = useMemo(() => {
    if (mode === 'all_dirty') return '__all_dirty__';
    return worktree?.repoCommonGitDir || worktree?.repoId || '__none__';
  }, [mode, worktree?.repoCommonGitDir, worktree?.repoId]);
  const bundleKey = useMemo(() => {
    if (mode === 'all_dirty') return `all_dirty::${scopeKey}`;
    return `${worktree?.path ?? ''}::${scopeKey}`;
  }, [mode, scopeKey, worktree?.path]);

  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [availableBranches, setAvailableBranches] = useState<string[]>([]);
  const [loadingOversizedKeys, setLoadingOversizedKeys] = useState<Record<string, boolean>>({});
  const [oversizedErrors, setOversizedErrors] = useState<Record<string, string>>({});
  const [editingFileKey, setEditingFileKey] = useState<string | null>(null);
  const [inlineEditDirty, setInlineEditDirty] = useState(false);
  const [pendingNavAction, setPendingNavAction] = useState<(() => void) | null>(null);
  const [blameDrawer, setBlameDrawer] = useState<BlameDrawerState | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const cachedEditorsRef = useRef<ExternalEditor[] | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  const guardedAction = useCallback(
    (action: () => void) => {
      if (editingFileKey !== null && inlineEditDirty) {
        setPendingNavAction(() => action);
        return;
      }
      action();
    },
    [editingFileKey, inlineEditDirty]
  );

  const handleConfirmDiscardDraft = useCallback(() => {
    const next = pendingNavAction;
    setPendingNavAction(null);
    setInlineEditDirty(false);
    setEditingFileKey(null);
    next?.();
  }, [pendingNavAction]);

  const handleCancelDiscardDraft = useCallback(() => {
    setPendingNavAction(null);
  }, []);

  // Load diff bundle from IPC (or use `allDirtyFiles` prop when provided).
  useEffect(() => {
    if (mode === 'all_dirty' && allDirtyFiles !== undefined) {
      setLoadError(null);
      setIsLoading(false);
      return;
    }
    if (mode !== 'all_dirty' && !worktree) {
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    const fetchDiff = async () => {
      try {
        const bundle =
          mode === 'all_dirty'
            ? await invoke<DiffBundle>('get_all_dirty_diff', { worktreeIds: null })
            : await invoke<DiffBundle>('get_worktree_diff', {
                worktreePath: worktree!.path,
                scope: effectiveScope,
              });
        if (cancelled) return;
        putCachedBundle(repoKey, bundleKey, bundle);
        setIsLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoadError(formatErrorMessage(err));
        setIsLoading(false);
      }
    };

    void fetchDiff();

    return () => {
      cancelled = true;
    };
  }, [
    allDirtyFiles,
    bundleKey,
    effectiveScope,
    localRefreshTick,
    mode,
    putCachedBundle,
    repoKey,
    worktree,
  ]);

  // Promote cached repo to MRU on focus switches.
  useEffect(() => {
    if (repoKey !== '__none__') {
      touchRepoCache(repoKey);
    }
  }, [repoKey, touchRepoCache]);

  // Fetch annotations for current scope (non-blocking; gracefully ignores NOT_IMPLEMENTED before TASK-007).
  useEffect(() => {
    if (mode !== 'all_dirty' && !worktree) {
      setAnnotations([]);
      return;
    }
    let cancelled = false;
    void invoke<Annotation[]>('list_annotations', {
      worktreePath: mode === 'all_dirty' ? null : worktree?.path ?? null,
      scopeKey,
    })
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setAnnotations(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnnotations([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [localRefreshTick, mode, scopeKey, worktree]);

  // Optionally populate branch suggestions for Branch vs Base (gracefully ignores NOT_IMPLEMENTED before TASK-009).
  useEffect(() => {
    if (!worktree) {
      setAvailableBranches([]);
      return;
    }
    let cancelled = false;
    void invoke<BranchInfo[]>('list_branches', { worktreePath: worktree.path })
      .then((branches) => {
        if (!cancelled && Array.isArray(branches)) {
          setAvailableBranches(branches.map((b) => b.name));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableBranches([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [worktree]);

  const rawBundle: DiffBundle = useMemo(() => {
    if (mode === 'all_dirty' && allDirtyFiles !== undefined) {
      return buildBundleFromFiles('uncommitted', allDirtyFiles);
    }
    const cached = cachedBundlesByRepo[repoKey]?.[bundleKey];
    if (cached) {
      return cached;
    }
    return buildBundleFromFiles(scopeKey, []);
  }, [allDirtyFiles, bundleKey, cachedBundlesByRepo, mode, repoKey, scopeKey]);

  // Overlay any `Load Anyway` oversized file entries onto the active bundle.
  const effectiveFiles: DiffFileEntry[] = useMemo(() => {
    const repoOverrides = oversizedOverridesByRepo[repoKey];
    if (!repoOverrides) {
      return rawBundle.files;
    }
    return rawBundle.files.map((f) => {
      const key = makeFileKey(f);
      return repoOverrides[key] ?? f;
    });
  }, [oversizedOverridesByRepo, rawBundle.files, repoKey]);

  const filteredFiles: DiffFileEntry[] = useMemo(() => {
    const q = fileSearchQuery.trim().toLowerCase();
    if (!q) return effectiveFiles;
    return effectiveFiles.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        f.repoName.toLowerCase().includes(q) ||
        f.worktreeName.toLowerCase().includes(q)
    );
  }, [effectiveFiles, fileSearchQuery]);

  // Keep `activeFileKey` pointing to a valid file in `filteredFiles`.
  const resolvedActiveFileIndex = useMemo(() => {
    if (filteredFiles.length === 0) return -1;
    if (activeFileKey) {
      const idx = filteredFiles.findIndex((f) => makeFileKey(f) === activeFileKey);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [activeFileKey, filteredFiles]);

  const activeFile: DiffFileEntry | null =
    resolvedActiveFileIndex >= 0 ? filteredFiles[resolvedActiveFileIndex] : null;
  const resolvedActiveFileKey = activeFile ? makeFileKey(activeFile) : null;

  useEffect(() => {
    if (resolvedActiveFileKey !== activeFileKey) {
      setActiveFileKey(resolvedActiveFileKey);
    }
  }, [activeFileKey, resolvedActiveFileKey, setActiveFileKey]);

  const annotationsByFileKey = useMemo(() => {
    const map: Record<string, Annotation[]> = {};
    for (const ann of annotations) {
      const key = `${ann.worktreePath}::${ann.filePath}`;
      if (!map[key]) map[key] = [];
      map[key].push(ann);
    }
    return map;
  }, [annotations]);

  const scrollToFileKey = useCallback((fileKey: string) => {
    const container = scrollAreaRef.current;
    if (!container) return;
    const escaped = fileKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const card = container.querySelector(`[data-file-card-key="${escaped}"]`);
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, []);

  const scrollToHunk = useCallback((fileKey: string, hunkIndex: number) => {
    const container = scrollAreaRef.current;
    if (!container) return;
    const escaped = fileKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const card = container.querySelector(`[data-file-card-key="${escaped}"]`);
    if (!card) return;
    const hunkEl =
      card.querySelector(`[data-hunk-index="${hunkIndex}"]`) ??
      card.querySelectorAll('[data-line-kind="hunk"]')[hunkIndex] ??
      card;
    if (hunkEl && typeof hunkEl.scrollIntoView === 'function') {
      hunkEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, []);

  const handleSelectFile = useCallback(
    (nextFileKey: string) => {
      if (nextFileKey === resolvedActiveFileKey) {
        scrollToFileKey(nextFileKey);
        return;
      }
      guardedAction(() => {
        setEditingFileKey(null);
        setInlineEditDirty(false);
        setActiveFileKey(nextFileKey);
        scrollToFileKey(nextFileKey);
      });
    },
    [guardedAction, resolvedActiveFileKey, scrollToFileKey, setActiveFileKey]
  );

  const handleNextFile = useCallback(() => {
    if (filteredFiles.length === 0) return;
    const nextIdx = Math.min(filteredFiles.length - 1, Math.max(0, resolvedActiveFileIndex) + 1);
    const nextKey = makeFileKey(filteredFiles[nextIdx]);
    handleSelectFile(nextKey);
  }, [filteredFiles, handleSelectFile, resolvedActiveFileIndex]);

  const handlePrevFile = useCallback(() => {
    if (filteredFiles.length === 0) return;
    const prevIdx = Math.max(0, resolvedActiveFileIndex - 1);
    const prevKey = makeFileKey(filteredFiles[prevIdx]);
    handleSelectFile(prevKey);
  }, [filteredFiles, handleSelectFile, resolvedActiveFileIndex]);

  const handleNextHunk = useCallback(() => {
    if (filteredFiles.length === 0 || resolvedActiveFileIndex < 0) return;
    const curFile = filteredFiles[resolvedActiveFileIndex];
    const curKey = makeFileKey(curFile);
    if (activeHunkIndex + 1 < curFile.hunks.length) {
      const nextHunk = activeHunkIndex + 1;
      setActiveHunkIndex(nextHunk);
      scrollToHunk(curKey, nextHunk);
      return;
    }
    if (resolvedActiveFileIndex + 1 < filteredFiles.length) {
      const nextFile = filteredFiles[resolvedActiveFileIndex + 1];
      const nextKey = makeFileKey(nextFile);
      guardedAction(() => {
        setEditingFileKey(null);
        setInlineEditDirty(false);
        setActiveFileKey(nextKey);
        setActiveHunkIndex(0);
        scrollToFileKey(nextKey);
      });
    }
  }, [
    activeHunkIndex,
    filteredFiles,
    guardedAction,
    resolvedActiveFileIndex,
    scrollToFileKey,
    scrollToHunk,
    setActiveFileKey,
    setActiveHunkIndex,
  ]);

  const handlePrevHunk = useCallback(() => {
    if (filteredFiles.length === 0 || resolvedActiveFileIndex < 0) return;
    const curFile = filteredFiles[resolvedActiveFileIndex];
    const curKey = makeFileKey(curFile);
    if (activeHunkIndex > 0) {
      const prevHunk = activeHunkIndex - 1;
      setActiveHunkIndex(prevHunk);
      scrollToHunk(curKey, prevHunk);
      return;
    }
    if (resolvedActiveFileIndex > 0) {
      const prevFile = filteredFiles[resolvedActiveFileIndex - 1];
      const prevKey = makeFileKey(prevFile);
      const lastHunk = Math.max(0, prevFile.hunks.length - 1);
      guardedAction(() => {
        setEditingFileKey(null);
        setInlineEditDirty(false);
        setActiveFileKey(prevKey);
        setActiveHunkIndex(lastHunk);
        scrollToFileKey(prevKey);
      });
    }
  }, [
    activeHunkIndex,
    filteredFiles,
    guardedAction,
    resolvedActiveFileIndex,
    scrollToFileKey,
    scrollToHunk,
    setActiveFileKey,
    setActiveHunkIndex,
  ]);

  // Global keyboard navigation (`F7` / `Shift+F7` / `j` / `k` per `FR-006`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === 'F7') {
        event.preventDefault();
        if (event.shiftKey) {
          handlePrevHunk();
        } else {
          handleNextHunk();
        }
      } else if (event.key === 'j' && !event.shiftKey) {
        event.preventDefault();
        handleNextFile();
      } else if (event.key === 'k' && !event.shiftKey) {
        event.preventDefault();
        handlePrevFile();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNextFile, handleNextHunk, handlePrevFile, handlePrevHunk]);

  const handleLoadOversized = useCallback(
    async (file: DiffFileEntry) => {
      const key = makeFileKey(file);
      setLoadingOversizedKeys((prev) => ({ ...prev, [key]: true }));
      setOversizedErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });

      try {
        const loaded = await invoke<DiffFileEntry>('load_oversized_file_diff', {
          worktreePath: file.worktreePath,
          scope: effectiveScope,
          filePath: file.path,
        });
        setOversizedOverride(repoKey, key, loaded);
      } catch (err) {
        setOversizedErrors((prev) => ({
          ...prev,
          [key]: formatErrorMessage(err),
        }));
      } finally {
        setLoadingOversizedKeys((prev) => ({ ...prev, [key]: false }));
      }
    },
    [effectiveScope, repoKey, setOversizedOverride]
  );

  const handleOpenExternal = useCallback(
    async (file: DiffFileEntry, kind: ExternalToolKind) => {
      try {
        if (!cachedEditorsRef.current) {
          cachedEditorsRef.current = await invoke<ExternalEditor[]>('detect_external_editors');
        }
        const editors = cachedEditorsRef.current ?? [];
        const preferred =
          editors.find((e) => e.available && e.kind === kind) ??
          editors.find((e) => e.available);

        if (!preferred) {
          setActionToast(`No available external ${kind} detected on this Mac.`);
          return;
        }

        const normalizedRoot = file.worktreePath.replace(/\/+$/, '');
        const targetPath =
          kind === 'terminal'
            ? file.kind === 'submodule'
              ? `${normalizedRoot}/${file.path}`
              : normalizedRoot
            : `${normalizedRoot}/${file.path}`;

        await invoke('open_in_external_tool', {
          editorId: preferred.id,
          targetPath,
          line: null,
        });
        setActionToast(`Opened in ${preferred.name}`);
      } catch (err) {
        setActionToast(formatErrorMessage(err));
      }
    },
    []
  );

  const handleRequestRefresh = useCallback(() => {
    invalidateRepoCache(repoKey);
    setLocalRefreshTick((n) => n + 1);
    onRequestRefresh();
  }, [invalidateRepoCache, onRequestRefresh, repoKey]);

  const handleScopeChangeGuarded = useCallback(
    (nextScope: DiffScope) => {
      guardedAction(() => {
        setBlameDrawer(null);
        setEditingFileKey(null);
        setInlineEditDirty(false);
        onScopeChange(nextScope);
      });
    },
    [guardedAction, onScopeChange]
  );

  const handleModeChangeGuarded = useCallback(
    (nextMode: DiffWorkbenchProps['mode']) => {
      guardedAction(() => {
        setBlameDrawer(null);
        setEditingFileKey(null);
        setInlineEditDirty(false);
        onModeChange(nextMode);
      });
    },
    [guardedAction, onModeChange]
  );

  const handleToggleEditForFile = useCallback(
    (file: DiffFileEntry) => {
      const key = makeFileKey(file);
      if (editingFileKey === key) {
        guardedAction(() => {
          setEditingFileKey(null);
          setInlineEditDirty(false);
        });
        return;
      }
      if (!file.editable) return;
      guardedAction(() => {
        setActiveFileKey(key);
        setEditingFileKey(key);
        setInlineEditDirty(false);
      });
    },
    [editingFileKey, guardedAction, setActiveFileKey]
  );

  const renderedFiles = useMemo(() => {
    if (viewMode === 'single') {
      return activeFile ? [activeFile] : [];
    }
    return filteredFiles;
  }, [activeFile, filteredFiles, viewMode]);

  const groupByWorktree = useMemo(() => {
    if (mode === 'all_dirty') return true;
    const distinctWorktrees = new Set(effectiveFiles.map((f) => f.worktreePath));
    return distinctWorktrees.size > 1;
  }, [effectiveFiles, mode]);

  const isUncommittedContext = mode === 'all_dirty' || scope.kind === 'uncommitted';

  return (
    <div
      data-testid="diff-workbench"
      data-scope-key={rawBundle.scopeKey}
      data-layout={layout}
      data-view-mode={viewMode}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        background: 'var(--bg-app)',
      }}
    >
      <ScopeBar
        mode={mode}
        worktree={worktree}
        scope={effectiveScope}
        layout={layout}
        viewMode={viewMode}
        collapseUnchanged={collapseUnchanged}
        showWhitespace={showWhitespace}
        wordWrap={wordWrap}
        fileTreeCollapsed={fileTreeCollapsed}
        activeFile={activeFile}
        activeFileIndex={resolvedActiveFileIndex}
        totalFiles={filteredFiles.length}
        viewedCount={rawBundle.viewedCount}
        totalInsertions={rawBundle.totalInsertions}
        totalDeletions={rawBundle.totalDeletions}
        activeHunkIndex={activeHunkIndex}
        totalHunks={activeFile?.hunks.length ?? 0}
        isEditing={editingFileKey !== null && editingFileKey === resolvedActiveFileKey}
        isLoading={isLoading}
        availableBranches={availableBranches}
        onModeChange={handleModeChangeGuarded}
        onScopeChange={handleScopeChangeGuarded}
        onLayoutChange={setLayout}
        onViewModeChange={setViewMode}
        onToggleCollapseUnchanged={toggleCollapseUnchanged}
        onToggleShowWhitespace={toggleShowWhitespace}
        onToggleWordWrap={toggleWordWrap}
        onToggleFileTree={toggleFileTreeCollapsed}
        onPrevHunk={handlePrevHunk}
        onNextHunk={handleNextHunk}
        onPrevFile={handlePrevFile}
        onNextFile={handleNextFile}
        onToggleEdit={() => {
          if (activeFile) {
            handleToggleEditForFile(activeFile);
          }
        }}
        onRequestRefresh={handleRequestRefresh}
      />

      {/* Unsaved Inline-Edit Draft Guard Banner (`FR-026`, `BR-001`) */}
      {pendingNavAction && (
        <div
          role="alertdialog"
          aria-label="Unsaved inline edits confirmation"
          data-testid="unsaved-draft-guard"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '8px 14px',
            background: 'var(--warn-bg)',
            borderBottom: '1px solid var(--border-strong)',
            color: 'var(--text-primary)',
            fontSize: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            <span>
              You have unsaved inline edits. Discard your draft and continue navigating?
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn"
              data-testid="unsaved-draft-keep"
              onClick={handleCancelDiscardDraft}
            >
              Keep Editing
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-testid="unsaved-draft-discard"
              onClick={handleConfirmDiscardDraft}
            >
              Discard Draft
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Error / Toast Strip */}
      {(loadError || actionToast) && (
        <div
          data-testid={loadError ? 'diff-load-error' : 'diff-action-toast'}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '6px 14px',
            background: loadError ? 'var(--danger-bg)' : 'var(--bg-surface-elevated)',
            color: loadError ? 'var(--danger-fg)' : 'var(--text-secondary)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 12,
            flexShrink: 0,
          }}
        >
          <span>{loadError ?? actionToast}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {loadError && (
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 8px' }}
                onClick={handleRequestRefresh}
              >
                <RefreshCw size={12} /> Retry
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => {
                setLoadError(null);
                setActionToast(null);
              }}
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: 'inherit',
                display: 'inline-flex',
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Empty No-Worktree Selection Guard */}
      {mode !== 'all_dirty' && !worktree ? (
        <div
          data-testid="diff-no-worktree"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 32,
            color: 'var(--text-secondary)',
            textAlign: 'center',
          }}
        >
          <FileDiff size={32} style={{ color: 'var(--text-muted)' }} />
          <strong style={{ fontSize: 14, color: 'var(--text-primary)' }}>
            No repository or worktree selected
          </strong>
          <p style={{ margin: 0, maxWidth: 400, fontSize: 12.5, color: 'var(--text-muted)' }}>
            Select a repository or linked worktree from the Radar sidebar to review changes, or
            open All Dirty Overview to inspect every dirty worktree at once.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onModeChange('all_dirty')}
          >
            Open All Dirty Overview
          </button>
        </div>
      ) : (
        /* Main Workbench Split: Collapsible File Tree + Diff Stream + Optional Blame/History Drawer */
        <div
          style={{
            display: 'flex',
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {!fileTreeCollapsed && (
            <DiffFileTree
              files={filteredFiles}
              activeFileKey={resolvedActiveFileKey}
              searchQuery={fileSearchQuery}
              collapsedDirs={collapsedDirs}
              groupByWorktree={groupByWorktree}
              viewedCount={rawBundle.viewedCount}
              totalFiles={rawBundle.totalFiles}
              onSearchChange={setFileSearchQuery}
              onSelectFile={handleSelectFile}
              onToggleDir={toggleDirCollapsed}
            />
          )}

          {/* Center Virtualized Diff Stream */}
          <section
            ref={scrollAreaRef}
            aria-label="Diff viewer content"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              minHeight: 0,
              overflow: 'hidden',
              background: 'var(--bg-app)',
            }}
          >
            {isLoading && renderedFiles.length === 0 ? (
              <div
                data-testid="diff-loading"
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  color: 'var(--text-muted)',
                  fontSize: 13,
                }}
              >
                <Clock size={15} />
                <span>Computing diff for {rawBundle.scopeKey}…</span>
              </div>
            ) : renderedFiles.length === 0 ? (
              <div
                data-testid="diff-empty-state"
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  padding: 32,
                  color: 'var(--text-muted)',
                  textAlign: 'center',
                }}
              >
                <FileCode2 size={28} />
                <strong style={{ color: 'var(--text-primary)', fontSize: 13.5 }}>
                  {fileSearchQuery
                    ? 'No files match your filter'
                    : effectiveScope.kind === 'uncommitted'
                      ? 'Working tree is clean'
                      : 'No differences in selected scope'}
                </strong>
                <span className="mono" style={{ fontSize: 11.5 }}>
                  scope: {rawBundle.scopeKey}
                </span>
              </div>
            ) : (
              <DiffScrollSurface
                className="diff-workbench-scroll"
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  overflowX: 'hidden',
                  padding: '10px 12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {renderedFiles.map((file) => {
                    const fileKey = makeFileKey(file);
                    const isActive = fileKey === resolvedActiveFileKey;
                    const isFileEditing = editingFileKey === fileKey;
                    const showFallback = shouldRenderFallbackCard(file);
                    const fileAnnotations = annotationsByFileKey[fileKey] ?? [];
                    const isOversizedLoaded =
                      (file.kind === 'large' || file.kind === 'minified') && !showFallback;

                    return (
                      <article
                        key={fileKey}
                        data-testid={`diff-file-card-${file.path}`}
                        data-file-card-key={fileKey}
                        data-active-card={isActive ? 'true' : 'false'}
                        onClick={() => {
                          if (!isActive) {
                            setActiveFileKey(fileKey);
                          }
                        }}
                        style={{
                          borderRadius: 8,
                          border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-subtle)'}`,
                          background: 'var(--bg-surface)',
                          overflow: 'hidden',
                          boxShadow: isActive ? '0 0 0 1px var(--bg-selected)' : 'none',
                          scrollMarginTop: 10,
                        }}
                      >
                        {/* File Card Header */}
                        <header
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 10px',
                            background: 'var(--bg-surface-elevated)',
                            borderBottom: '1px solid var(--border-subtle)',
                            flexWrap: 'nowrap',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                              minWidth: 0,
                              flex: 1,
                              overflow: 'hidden',
                            }}
                          >
                            {groupByWorktree && (
                              <span className="badge mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                <GitBranch size={10} />
                                {file.repoName}/{file.worktreeName}
                              </span>
                            )}

                            <strong
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                minWidth: 0,
                              }}
                              title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                            >
                              {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                            </strong>

                            {file.insertions > 0 && (
                              <span className="badge badge-add mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                +{file.insertions}
                              </span>
                            )}
                            {file.deletions > 0 && (
                              <span className="badge badge-del mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                -{file.deletions}
                              </span>
                            )}

                            {file.staged && file.unstaged ? (
                              <span className="badge badge-warn mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                Partial
                              </span>
                            ) : file.staged ? (
                              <span className="badge badge-add mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                Staged
                              </span>
                            ) : file.unstaged ? (
                              <span className="badge mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                Unstaged
                              </span>
                            ) : null}

                            {file.viewedStatus === 'viewed' && (
                              <span className="badge badge-add" style={{ fontSize: 10, flexShrink: 0 }}>
                                <CheckCircle2 size={10} /> Viewed
                              </span>
                            )}
                            {file.viewedStatus === 'stale' && (
                              <span className="badge badge-warn" style={{ fontSize: 10, flexShrink: 0 }}>
                                <AlertCircle size={10} /> Stale
                              </span>
                            )}
                            {isOversizedLoaded && (
                              <span className="badge badge-warn mono" style={{ fontSize: 10, flexShrink: 0 }}>
                                Oversized Loaded
                              </span>
                            )}
                            {isActive && file.hunks.length > 0 && (
                              <span
                                className="badge mono"
                                data-testid={`active-hunk-badge-${file.path}`}
                                style={{ fontSize: 10, flexShrink: 0 }}
                              >
                                H{Math.min(activeHunkIndex + 1, file.hunks.length)}/{file.hunks.length}
                              </span>
                            )}
                          </div>

                          {/* Header Actions & Pre-Wired ReviewOverlaySlot */}
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              flexShrink: 0,
                            }}
                          >
                            <div
                              data-testid={`review-overlay-slot-${file.path}`}
                              style={{ display: 'inline-flex', alignItems: 'center' }}
                            >
                              <ReviewOverlaySlot
                                file={file}
                                scopeKey={rawBundle.scopeKey}
                                annotations={fileAnnotations}
                                onRefreshRequested={handleRequestRefresh}
                              />
                            </div>

                            {worktree && file.status !== 'untracked' && file.kind === 'text' && (
                              <>
                                <button
                                  type="button"
                                  className="btn"
                                  data-testid={`file-blame-btn-${file.path}`}
                                  style={{ padding: '2px 7px', fontSize: 11 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setBlameDrawer({ filePath: file.path, mode: 'blame_drawer' });
                                  }}
                                >
                                  Blame
                                </button>
                                <button
                                  type="button"
                                  className="btn"
                                  data-testid={`file-history-btn-${file.path}`}
                                  style={{ padding: '2px 7px', fontSize: 11 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setBlameDrawer({
                                      filePath: file.path,
                                      mode: 'history_drawer',
                                    });
                                  }}
                                >
                                  <History size={11} />
                                  History
                                </button>
                              </>
                            )}

                            {file.editable ? (
                              <button
                                type="button"
                                className={`btn ${isFileEditing ? 'btn-primary' : ''}`}
                                data-testid={`file-edit-btn-${file.path}`}
                                style={{ padding: '2px 7px', fontSize: 11 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleEditForFile(file);
                                }}
                              >
                                <Pencil size={11} />
                                {isFileEditing ? 'Done' : 'Edit'}
                              </button>
                            ) : (
                              file.readOnlyReason && (
                                <span
                                  className="badge"
                                  title={file.readOnlyReason}
                                  style={{
                                    fontSize: 10.5,
                                    color: 'var(--text-muted)',
                                    gap: 3,
                                  }}
                                >
                                  <Lock size={10} />
                                  Read-only
                                </span>
                              )
                            )}

                            <button
                              type="button"
                              className="btn"
                              title="Open in External Editor"
                              style={{ padding: '2px 6px', fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenExternal(file, 'editor');
                              }}
                            >
                              <ExternalLink size={11} />
                            </button>
                          </div>
                        </header>

                        {/* Pre-wired HunkStageControls slot for each hunk in uncommitted scope */}
                        {!isFileEditing &&
                          !showFallback &&
                          isUncommittedContext &&
                          file.hunks.length > 0 && (
                            <div
                              data-testid={`hunk-controls-bar-${file.path}`}
                              style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              {file.hunks.map((hunk) => (
                                <div
                                  key={`${fileKey}:hunk:${hunk.index}`}
                                  data-testid={`hunk-stage-slot-${file.path}-${hunk.index}`}
                                  data-hunk-index={hunk.index}
                                  data-hunk-staged={hunk.staged ? 'true' : 'false'}
                                  style={{ display: 'contents' }}
                                >
                                  <HunkStageControls
                                    file={file}
                                    hunk={hunk}
                                    onMutated={handleRequestRefresh}
                                  />
                                </div>
                              ))}
                            </div>
                          )}

                        {/* Card Body: InlineEditSlot OR FallbackCards OR DiffRendererAdapter */}
                        {isFileEditing ? (
                          <div data-testid={`inline-edit-host-${file.path}`}>
                            <InlineEditSlot
                              file={file}
                              layout={layout}
                              onSaved={() => {
                                setEditingFileKey(null);
                                setInlineEditDirty(false);
                                handleRequestRefresh();
                              }}
                              onCancel={() => {
                                guardedAction(() => {
                                  setEditingFileKey(null);
                                  setInlineEditDirty(false);
                                });
                              }}
                              onDirtyChange={setInlineEditDirty}
                            />
                          </div>
                        ) : showFallback ? (
                          <FallbackCards
                            file={file}
                            loadingOversized={Boolean(loadingOversizedKeys[fileKey])}
                            loadError={oversizedErrors[fileKey] ?? null}
                            onLoadAnyway={
                              file.kind === 'large' || file.kind === 'minified'
                                ? (f) => void handleLoadOversized(f)
                                : undefined
                            }
                            onOpenExternal={(f, toolKind) => void handleOpenExternal(f, toolKind)}
                          />
                        ) : (
                          <DiffRendererAdapter
                            file={file}
                            layout={layout}
                            showWhitespace={showWhitespace}
                            wordWrap={wordWrap}
                            collapseUnchanged={collapseUnchanged}
                            hideFileHeader={true}
                            onSelectLineRange={(side, startLine, endLine, snippet) => {
                              window.dispatchEvent(
                                new CustomEvent('wa-diff:select-line-range', {
                                  detail: {
                                    worktreePath: file.worktreePath,
                                    filePath: file.path,
                                    side,
                                    startLine,
                                    endLine,
                                    snippetText: snippet,
                                  },
                                })
                              );
                            }}
                          />
                        )}
                      </article>
                    );
                  })}
                </div>
              </DiffScrollSurface>
            )}
          </section>

          {/* Optional Pre-Wired Blame / History Drawer (`FilesBlameSlot`) */}
          {blameDrawer && worktree && (
            <aside
              aria-label="Blame and file history drawer"
              data-testid="diff-blame-drawer"
              style={{
                width: 360,
                minWidth: 300,
                maxWidth: 440,
                height: '100%',
                minHeight: 0,
                borderLeft: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 12px',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-elevated)',
                  fontSize: 12,
                }}
              >
                <strong className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {blameDrawer.mode === 'blame_drawer' ? 'Git Blame' : 'File History'} ·{' '}
                  {blameDrawer.filePath}
                </strong>
                <button
                  type="button"
                  aria-label="Close blame drawer"
                  data-testid="close-blame-drawer"
                  className="btn"
                  style={{ padding: '2px 6px' }}
                  onClick={() => setBlameDrawer(null)}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <FilesBlameSlot
                  worktree={worktree}
                  initialFilePath={blameDrawer.filePath}
                  mode={blameDrawer.mode}
                  onInspectCommit={(sha) => {
                    handleScopeChangeGuarded({ kind: 'commit', sha });
                    handleModeChangeGuarded('diff');
                  }}
                  onClose={() => setBlameDrawer(null)}
                />
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

export function DiffWorkbench(props: DiffWorkbenchProps) {
  const [workerError, setWorkerError] = useState<string | null>(null);

  return (
    <DiffWorkerPoolProvider onWorkerError={setWorkerError}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          height: '100%',
          width: '100%',
        }}
      >
        {workerError && (
          <div
            data-testid="diff-worker-error"
            style={{
              padding: '5px 12px',
              background: 'var(--warn-bg)',
              color: 'var(--warn-fg)',
              fontSize: 11.5,
              borderBottom: '1px solid var(--border-subtle)',
              flexShrink: 0,
            }}
          >
            Syntax worker warning: {workerError}
          </div>
        )}
        <DiffWorkbenchInner {...props} />
      </div>
    </DiffWorkerPoolProvider>
  );
}
