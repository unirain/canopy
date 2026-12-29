import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  Clock,
  ExternalLink,
  FileCode2,
  FileDiff,
  Ellipsis,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  Annotation,
  DiffBundle,
  DiffFileEntry,
  DiffHunk,
  DiffScope,
} from '../../types/ipc';
import { canonicalScopeKey } from '../../types/ipc';
import type { DiffWorkbenchProps } from '../../types/slots';
import {
  COMPACT_VIRTUALIZER_CONFIG,
  DiffRendererAdapter,
  type DiffRendererAdapterProps,
  DiffVirtualizer,
  DiffWorkerPoolProvider,
  supportsPierreWorkerRuntime,
} from '../../components/diff/DiffRendererAdapter';
import { ReviewCardHeader, ReviewOverlaySlot } from '../review/ReviewOverlaySlot';
import { HunkStageControls } from '../commit-drawer/HunkStageControls';
import { FilesBlameSlot } from '../files-blame/FilesBlameSlot';
import { InlineEditSlot } from '../inline-edit/InlineEditSlot';
import { zhCN, formatAppErrorSummary as formatErrorMessage } from '../../i18n/zhCN';
import { EmbeddedCommitBox } from '../commit-drawer/CommitDrawer';
import { openExternal } from '../git-ops/gitActions';
import { FileMenu, type FileActions } from './FileActions';
import { WorkbenchTopbar } from './ScopeBar';
import { DiffFileTree } from './DiffFileTree';
import { FallbackCards } from './FallbackCards';
import type { ExternalToolKind } from './FallbackCards';
import { makeFileKey, useDiffStore } from './diffStore';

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

type Navigation = (action: () => void) => void;
let activeGuard: Navigation | undefined;

// App-level mode, scope and Worktree actions share the editor's discard gate.
export function guardDiffNavigation(action: () => void) {
  if (activeGuard) activeGuard(action);
  else action();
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
  onlyBlame,
  onWorkerError,
  className,
  style,
  children,
}: {
  onlyBlame: boolean;
  onWorkerError: (message: string) => void;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  if (onlyBlame || !supportsPierreWorkerRuntime()) {
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  }
  return (
    <DiffWorkerPoolProvider onWorkerError={onWorkerError}>
      <DiffVirtualizer config={COMPACT_VIRTUALIZER_CONFIG} className={className} style={style}>
        {children}
      </DiffVirtualizer>
    </DiffWorkerPoolProvider>
  );
}

function FilePatch({ controls, blocked, onMutated, file, ...options }: DiffRendererAdapterProps & {
  controls: boolean;
  blocked: boolean;
  onMutated: () => void;
}) {
  // Git delivers staged and unstaged patches separately. Show the exact patch
  // targeted by each button, but retain the original file as the review identity.
  const parts = useMemo(() => {
    if (!controls || options.blameEnabled || file.hunks.length < 2) return [file];
    return file.hunks.map((hunk) => ({
      ...file,
      diffSha256: `${file.diffSha256}:${hunk.index}:${hunk.staged}`,
      patchText: undefined,
      oldContent: undefined,
      newContent: undefined,
      hunks: [hunk],
    }));
  }, [file, controls, options.blameEnabled]);
  if (!controls || !file.hunks.length) return <DiffRendererAdapter file={file} {...options} />;
  const renderHunkControls = (hunk: DiffHunk, children?: ReactNode) => (
    <div key={`${file.diffSha256}:${hunk.index}:${hunk.staged}`}
      data-testid={`hunk-stage-slot-${file.path}-${hunk.index}`}
      data-hunk-index={hunk.index} data-hunk-staged={hunk.staged}>
      <HunkStageControls file={file} hunk={hunk} onMutated={onMutated} blocked={blocked} />
      {children}
    </div>
  );
  // Blame needs the original combined patch, including for partially staged files.
  if (options.blameEnabled) {
    return (
      <div className="wb-blame-patch" data-testid={`hunk-controls-bar-${file.path}`}>
        <DiffRendererAdapter file={file} {...options} renderHunkControls={renderHunkControls} />
      </div>
    );
  }
  // Expanded context is one whole file. Keep the exact staging patches for
  // every Hunk while displaying the complete before and after sides only once.
  const expanded = options.collapseUnchanged === false && file.kind === 'text';
  return (
    <div data-testid={`hunk-controls-bar-${file.path}`}>
      {parts.map((part) => renderHunkControls(part.hunks[0],
        !expanded && <DiffRendererAdapter file={part} {...options} />
      ))}
      {expanded && <DiffRendererAdapter file={file} {...options} />}
    </div>
  );
}

type WorkbenchProps = DiffWorkbenchProps & { unavailable?: boolean };

function DiffWorkbenchInner({
  onWorkerError,
  unavailable = false,
  mode,
  hideInternalTopbar,
  worktree,
  scope,
  onScopeChange,
  onModeChange,
  onRequestRefresh,
}: WorkbenchProps & { onWorkerError: (message: string) => void }) {
  const layout = useDiffStore((s) => s.layout);
  const viewMode = useDiffStore((s) => s.viewMode);
  const collapseUnchanged = useDiffStore((s) => s.collapseUnchanged);
  const showWhitespace = useDiffStore((s) => s.showWhitespace);
  const wordWrap = useDiffStore((s) => s.wordWrap);
  const diffBlameEnabled = useDiffStore((s) => s.diffBlameEnabled);
  const fileTreeCollapsed = useDiffStore((s) => s.fileTreeCollapsed);
  const fileSearchQuery = useDiffStore((s) => s.fileSearchQuery);
  const activeFileKey = useDiffStore((s) => s.activeFileKey);
  const activeHunkIndex = useDiffStore((s) => s.activeHunkIndex);
  const collapsedDirs = useDiffStore((s) => s.collapsedDirs);
  const cachedBundlesByRepo = useDiffStore((s) => s.cachedBundlesByRepo);
  const oversizedOverridesByRepo = useDiffStore((s) => s.oversizedOverridesByRepo);

  const refreshVersion = useDiffStore((s) => s.refreshVersion);
  const toggleFileTreeCollapsed = useDiffStore((s) => s.toggleFileTreeCollapsed);
  const setFileSearchQuery = useDiffStore((s) => s.setFileSearchQuery);
  const setActiveFileKey = useDiffStore((s) => s.setActiveFileKey);
  const setActiveHunkIndex = useDiffStore((s) => s.setActiveHunkIndex);
  const toggleDirCollapsed = useDiffStore((s) => s.toggleDirCollapsed);
  const putCachedBundle = useDiffStore((s) => s.putCachedBundle);
  const touchRepoCache = useDiffStore((s) => s.touchRepoCache);
  const setOversizedOverride = useDiffStore((s) => s.setOversizedOverride);
  const invalidateRepoCache = useDiffStore((s) => s.invalidateRepoCache);

  const scopeKey = canonicalScopeKey(scope);
  const repoKey = worktree?.repoCommonGitDir || worktree?.repoId || '__none__';
  const bundleKey = `${worktree?.path ?? ''}::${scopeKey}`;

  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [annotations, setAnnotations] = useState<Annotation[]>([]);

  const [loadingOversizedKeys, setLoadingOversizedKeys] = useState<Record<string, boolean>>({});
  const [oversizedErrors, setOversizedErrors] = useState<Record<string, string>>({});
  const [editingFileKey, setEditingFileKey] = useState<string | null>(null);
  const [inlineEditDirty, setInlineEditDirty] = useState(false);

  useLayoutEffect(() => {
    const draftOwner = editingFileKey && inlineEditDirty ? worktree : null;
    useDiffStore.setState({ draftOwner });
  }, [editingFileKey, inlineEditDirty, worktree]);
  useLayoutEffect(() => () => useDiffStore.setState({ draftOwner: null }), []);
  const [pendingNavAction, setPendingNavAction] = useState<(() => void) | null>(null);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const [editingSnapshot, setEditingSnapshot] = useState<DiffFileEntry | null>(null);
  useEffect(() => {
    if (!editingFileKey) setEditingSnapshot(null);
  }, [editingFileKey]);
  const [lastBundle, setLastBundle] = useState<{ key: string; value: DiffBundle } | null>(null);
  const ready = worktree?.conflictState.readyToComplete &&
    (worktree.conflictState.kind === 'merge' || worktree.conflictState.kind === 'revert');

  useEffect(() => {
    if (ready) useDiffStore.getState().setFileTreeCollapsed(false);
  }, [ready, worktree?.path]);

  useEffect(() => {
    setMenu(null);
    setHistoryPath(null);
    setEditingFileKey(null);
    setInlineEditDirty(false);
    setFileSearchQuery('');
  }, [bundleKey, setFileSearchQuery]);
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

  useEffect(() => {
    activeGuard = guardedAction;
    return () => { if (activeGuard === guardedAction) activeGuard = undefined; };
  }, [guardedAction]);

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

  useEffect(() => {
    if (!pendingNavAction && !historyPath) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (pendingNavAction) handleCancelDiscardDraft();
      else setHistoryPath(null);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [pendingNavAction, historyPath, handleCancelDiscardDraft]);

  useEffect(() => {
    if (unavailable) return;
    if (!worktree) {
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    const fetchDiff = async () => {
      try {
        const bundle = await invoke<DiffBundle>('get_worktree_diff', {
          worktreePath: worktree.path,
          scope,
        });
        if (cancelled) return;
        putCachedBundle(repoKey, bundleKey, bundle);
        setLastBundle({ key: bundleKey, value: bundle });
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
    unavailable,
    bundleKey,
    scope,
    refreshVersion,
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

  // Fetch annotations independently so review metadata never blocks rendering.
  useEffect(() => {
    if (!worktree) {
      setAnnotations([]);
      return;
    }
    let cancelled = false;
    void invoke<Annotation[]>('list_annotations', {
      worktreePath: worktree.path,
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
  }, [refreshVersion, scopeKey, worktree]);

  const rawBundle: DiffBundle = useMemo(() => {
    const cached = cachedBundlesByRepo[repoKey]?.[bundleKey];
    if (cached) {
      return cached;
    }
    // Keep the editor and scroll surface mounted during cache invalidation.
    if (lastBundle?.key === bundleKey) return lastBundle.value;
    return { scopeKey, files: [], totalInsertions: 0, totalDeletions: 0, viewedCount: 0, totalFiles: 0 };
  }, [bundleKey, cachedBundlesByRepo, repoKey, scopeKey, lastBundle]);

  // Overlay any `Load Anyway` oversized file entries onto the active bundle.
  const effectiveFiles: DiffFileEntry[] = useMemo(() => {
    const repoOverrides = oversizedOverridesByRepo[repoKey];
    const files = repoOverrides ? rawBundle.files.map((file) => {
      const loaded = repoOverrides[makeFileKey(file)];
      return loaded && loaded.diffSha256 === file.diffSha256 ? loaded : file;
    }) : rawBundle.files;
    // Only the editor owns its opening snapshot. The card, Viewed badge and
    // file tree always use the latest Git metadata, even if line counts match.
    if (editingFileKey && editingSnapshot && !files.some(file => makeFileKey(file) === editingFileKey)) {
      const retained: DiffFileEntry = {
        ...editingSnapshot,
        viewedStatus: editingSnapshot.viewedStatus === 'viewed' ? 'stale' : editingSnapshot.viewedStatus,
      };
      return [retained, ...files];
    }
    return files;
  }, [oversizedOverridesByRepo, rawBundle.files, repoKey, editingFileKey, editingSnapshot]);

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
    const slot = card.querySelector(`[data-hunk-index="${hunkIndex}"]`);
    const viewport = card.querySelector('.blame-viewport');
    // A virtualized DOM contains only a window of the file's hunk headers.
    if (!slot && viewport && viewport.getAttribute('data-scroll') !== 'flow') {
      viewport.dispatchEvent(new CustomEvent('wa-diff:scroll-hunk', { detail: hunkIndex }));
      return;
    }
    const target = slot ?? card.querySelectorAll('[data-line-kind="hunk"]')[hunkIndex] ?? card;
    target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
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

  // Global keyboard navigation (F7 / Shift+F7 / j / k).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableKeyboardTarget(event.target) ||
        historyPath || document.querySelector('[aria-modal="true"], .wb-popover, .blame-popover')) {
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
  }, [historyPath, handleNextFile, handleNextHunk, handlePrevFile, handlePrevHunk]);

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
          scope,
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
    [scope, repoKey, setOversizedOverride]
  );

  const handleOpenExternal = (file: DiffFileEntry, kind: ExternalToolKind) => {
    const target = kind === 'terminal' && file.kind !== 'submodule'
      ? file.worktreePath : `${file.worktreePath}/${file.path}`;
    return openExternal(target, kind);
  };

  const handleRequestRefresh = useCallback(() => {
    invalidateRepoCache(repoKey);
    onRequestRefresh();
  }, [invalidateRepoCache, onRequestRefresh, repoKey]);

  const handleScopeChangeGuarded = useCallback(
    (nextScope: DiffScope) => {
      guardDiffNavigation(() => {
        setHistoryPath(null);
        setEditingFileKey(null);
        setInlineEditDirty(false);
        onScopeChange(nextScope);
      });
    },
    [onScopeChange]
  );

  const handleInspectCommit = useCallback(
    (sha: string) => handleScopeChangeGuarded({ kind: 'commit', sha }),
    [handleScopeChangeGuarded]
  );

  const handleModeChangeGuarded = useCallback(
    (nextMode: DiffWorkbenchProps['mode']) => {
      guardedAction(() => {
        setHistoryPath(null);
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
        setEditingSnapshot(file);
        setEditingFileKey(key);
        setInlineEditDirty(false);
      });
    },
    [editingFileKey, guardedAction, setActiveFileKey]
  );

  const renderedFiles = useMemo(() => {
    if (unavailable && editingSnapshot) return [editingSnapshot];
    if (viewMode === 'single') {
      return activeFile ? [activeFile] : [];
    }
    return filteredFiles;
  }, [activeFile, filteredFiles, viewMode, unavailable, editingSnapshot]);

  const showBlame = diffBlameEnabled && !unavailable && !historyPath;
  const singleBlame = showBlame && viewMode === 'single' && !!activeFile &&
    !editingFileKey && !shouldRenderFallbackCard(activeFile);

  const isUncommittedContext = !unavailable && mode === 'diff' && scope.kind === 'uncommitted' && !!worktree;
  const currentFiles = isUncommittedContext && (cachedBundlesByRepo[repoKey]?.[bundleKey] || lastBundle?.key === bundleKey)
    ? rawBundle.files : null;
  const stagedCount = currentFiles ? currentFiles.filter((file) => file.staged).length : worktree?.stagedCount ?? 0;
  const fileActions: FileActions = {
    scopeKey: rawBundle.scopeKey,
    canDiscard: isUncommittedContext && !worktree.conflictState.conflictedFiles.length,
    onRefresh: handleRequestRefresh,
    onEdit: (file) => {
      setHistoryPath(null);
      handleToggleEditForFile(file);
      scrollToFileKey(makeFileKey(file));
    },
    onHistory: setHistoryPath,
  };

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
      {!hideInternalTopbar && <WorkbenchTopbar
        mode={mode} worktree={worktree} scope={scope}
        onModeChange={handleModeChangeGuarded} onScopeChange={handleScopeChangeGuarded}
        onRequestRefresh={handleRequestRefresh} openNoteCount={worktree?.openNoteCount ?? 0}
        onToggleNotes={() => window.dispatchEvent(new window.Event('wa-diff:toggle-notes'))}
        onSelectWorktree={(id) => window.dispatchEvent(new window.CustomEvent('wa-diff:select-worktree', {detail: id}))}
      />}
      {pendingNavAction && (
        <div
          role="alertdialog"
          aria-label="确认放弃编辑草稿"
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
              有尚未保存的改动，放弃草稿并继续？
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn"
              data-testid="unsaved-draft-keep"
              onClick={handleCancelDiscardDraft}
            >
              继续编辑
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-testid="unsaved-draft-discard"
              onClick={handleConfirmDiscardDraft}
            >
              放弃草稿
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Error / Toast Strip */}
      {loadError && (
        <div
          data-testid="diff-load-error"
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
          <span>{loadError}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {loadError && (
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 8px' }}
                onClick={handleRequestRefresh}
              >
                <RefreshCw size={12} /> 重试
              </button>
            )}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => {
                setLoadError(null);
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
      {!worktree ? (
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
            请选择仓库或 Worktree
          </strong>
          <p style={{ margin: 0, maxWidth: 400, fontSize: 12.5, color: 'var(--text-muted)' }}>
            从侧栏的项目树中选择一个可用的 Worktree 查看改动。
          </p>
        </div>
      ) : (
        /* Main Workbench Split: Collapsible File Tree + Diff Stream + Optional History Drawer */
        <div
          style={{
            display: 'flex',
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {!unavailable && !fileTreeCollapsed && (
            <DiffFileTree
              files={filteredFiles}
              activeFileKey={resolvedActiveFileKey}
              searchQuery={fileSearchQuery}
              collapsedDirs={collapsedDirs}
              groupByWorktree={false}
              viewedCount={rawBundle.viewedCount}
              totalFiles={rawBundle.totalFiles}
              onSearchChange={(text) => guardedAction(() => {
                setEditingFileKey(null);
                setFileSearchQuery(text);
              })}
              actions={fileActions}
              stage={isUncommittedContext && !worktree.conflictState.conflictedFiles.length}
              untrackedDirs={rawBundle.untrackedDirs}
              onSelectFile={(key) => { setHistoryPath(null); handleSelectFile(key); }}
              onToggleDir={toggleDirCollapsed}
            >
              {(isUncommittedContext || ready) && <EmbeddedCommitBox
                worktree={{ ...worktree, stagedCount, dirtyFileCount: currentFiles?.length ?? worktree.dirtyFileCount }}
                onMutated={handleRequestRefresh} />}
            </DiffFileTree>
          )}

          {/* Center Virtualized Diff Stream */}
          <section
            ref={scrollAreaRef}
            className="wb-canvas" aria-label="Diff 正文" hidden={!!historyPath}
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
            {!unavailable && fileTreeCollapsed && <div className="wb-expand">
              <button className="wb-button" data-testid="expand-file-tree" onClick={toggleFileTreeCollapsed}>
                <PanelLeftOpen size={14} />展开文件与 Commit{stagedCount > 0 && ` · 已暂存 ${stagedCount}`}
              </button>
            </div>}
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
                <span>正在加载 Diff…</span>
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
                    ? '没有匹配的文件'
                    : scope.kind === 'uncommitted'
                      ? '工作区干净'
                      : '当前范围内没有差异'}
                </strong>

              </div>
            ) : (
              <DiffScrollSurface
                onlyBlame={showBlame && renderedFiles.length === 1 && !editingFileKey}
                onWorkerError={onWorkerError}
                className="diff-workbench-scroll"
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: singleBlame ? 'hidden' : 'auto',
                  overflowX: 'hidden',
                  padding: '10px',
                }}
              >
                <div className={singleBlame ? 'wb-single-blame' : undefined}
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                          if (!isActive) guardedAction(() => setActiveFileKey(fileKey));
                        }}
                        style={{
                          // Avoid a large rounded clipping layer around long virtualized files.
                          borderRadius: file.lineCount > 300 ? 0 : 8,
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-surface)',
                          overflow: 'clip',
                          boxShadow: '0 1px 2px rgba(0,0,0,.025)',
                          scrollMarginTop: 10,
                        }}
                      >
                        <ReviewCardHeader className="wb-file-header">
                          <div className="wb-filename">
                            <strong className="mono wb-truncate" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
                              {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                            </strong>
                            <span className="mono" style={{color: 'var(--add-fg)'}}>+{file.insertions}</span>
                            <span className="mono" style={{color: 'var(--del-fg)'}}>−{file.deletions}</span>
                            {isOversizedLoaded && <span className="badge">已加载大文件</span>}
                            {isActive && <span className="wb-position mono">
                              <span title="文件 (j / k)" data-testid="nav-file-position">{resolvedActiveFileIndex + 1}/{filteredFiles.length}</span>
                              {file.hunks.length > 0 && <span title="Hunk (F7 / ⇧F7)" data-testid="nav-hunk-position">
                                H{Math.min(activeHunkIndex + 1, file.hunks.length)}/{file.hunks.length}
                              </span>}
                            </span>}
                          </div>
                          <div className="wb-file-actions" inert={unavailable}>
                            <div data-testid={`review-overlay-slot-${file.path}`}>
                              <ReviewOverlaySlot file={file} scopeKey={rawBundle.scopeKey} annotations={fileAnnotations}
                                onRefreshRequested={handleRequestRefresh} />
                            </div>
                            {file.editable && <button className="wb-button" data-testid={`file-edit-btn-${file.path}`}
                              aria-pressed={isFileEditing} onClick={() => handleToggleEditForFile(file)}>
                              <Pencil size={12} />{isFileEditing ? '完成' : '编辑'}
                            </button>}
                            {showBlame && !isActive && !showFallback && !isFileEditing &&
                              <button type="button" className="wb-button wb-focus-blame"
                                data-testid={`focus-blame-${file.path}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectFile(fileKey);
                                }}>聚焦并加载 Blame</button>}
                            <button className="wb-button" title={zhCN.externalEditor} aria-label={zhCN.externalEditor}
                              data-testid={`file-external-btn-${file.path}`} onClick={() => void handleOpenExternal(file, 'editor')}>
                              <ExternalLink size={13} />
                            </button>
                            <button className="wb-button" title="文件操作" aria-label="文件操作"
                              data-testid={`file-menu-${file.path}`} aria-expanded={menu?.key === fileKey}
                              onClick={(e) => setMenu(menu?.key === fileKey ? null : { key: fileKey, anchor: e.currentTarget })}>
                              <Ellipsis size={16} />
                            </button>
                            {menu?.key === fileKey && <FileMenu file={file} actions={fileActions}
                              anchor={menu.anchor} onClose={() => setMenu(null)} />}
                          </div>
                        </ReviewCardHeader>
                        {isFileEditing ? (
                          <div data-testid={`inline-edit-host-${file.path}`}>
                            {editingSnapshot && editingSnapshot.diffSha256 !== file.diffSha256 && (
                              <div role="status" className="wb-warning" data-testid="editing-diff-changed">
                                磁盘内容已变化。已保留当前草稿，保存前会再次检查冲突。
                              </div>
                            )}
                            <InlineEditSlot
                              unavailable={unavailable}
                              file={editingSnapshot ?? file}
                              layout={layout}
                              onSaved={() => {
                                setEditingFileKey(null);
                                setInlineEditDirty(false);
                                handleRequestRefresh();
                              }}
                              onCancel={() => {
                                // InlineEditSlot has already confirmed any discard.
                                setEditingFileKey(null);
                                setInlineEditDirty(false);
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
                          <FilePatch
                            file={file}
                            scope={scope}
                            blameEnabled={showBlame && isActive}
                            oldRef={rawBundle.oldRef}
                            newRef={rawBundle.newRef}
                            onInspectCommit={handleInspectCommit}
                            continuous={viewMode === 'continuous'}
                            controls={isUncommittedContext}
                            blocked={!!worktree?.conflictState.conflictedFiles.length}
                            onMutated={handleRequestRefresh}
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

          {/* File history temporarily occupies the canvas column. */}
          {historyPath && (
            <aside
              aria-label="文件历史"
              data-testid="diff-blame-drawer"
              style={{
                flex: 1,
                minWidth: 0,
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
                  文件历史 · {historyPath}
                </strong>
                <button
                  type="button"
                  aria-label="关闭文件历史"
                  data-testid="close-blame-drawer"
                  className="btn"
                  style={{ padding: '2px 6px' }}
                  onClick={() => setHistoryPath(null)}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <FilesBlameSlot
                  worktree={worktree}
                  initialFilePath={historyPath}
                  mode="history_drawer"
                  onInspectCommit={handleInspectCommit}
                  onClose={() => setHistoryPath(null)}
                />
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

export function DiffWorkbench(props: WorkbenchProps) {
  const [workerError, setWorkerError] = useState<string | null>(null);

  return (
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
          语法高亮暂不可用
        </div>
      )}
      <DiffWorkbenchInner {...props} onWorkerError={setWorkerError} />
    </div>
  );
}
