import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  Eye,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitFork,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rows2,
  WrapText,
} from 'lucide-react';
import {
  canonicalScopeKey,
  type DiffChangeStatus,
  type DiffFileEntry,
  type WorktreeSummary,
} from '../../types/ipc';
import {
  COMPACT_VIRTUALIZER_CONFIG,
  DiffRendererAdapter,
  DiffVirtualizer,
  DiffWorkerPoolProvider,
  supportsPierreWorkerRuntime,
} from '../../components/diff/DiffRendererAdapter';
import { isTauriRuntime, useRadarStore } from './radarStore';

export interface AllDirtyAggregatorProps {
  refreshNonce: number;
  onSelectWorktree: (wt: WorktreeSummary) => void;
}

export interface GroupedWorktreeFiles {
  worktreeId: string;
  worktreePath: string;
  worktreeName: string;
  repoId: string;
  repoCommonGitDir: string;
  repoName: string;
  branchOrSha: string;
  files: DiffFileEntry[];
  insertions: number;
  deletions: number;
  viewedCount: number;
}

const UNCOMMITTED_SCOPE_KEY = canonicalScopeKey({ kind: 'uncommitted' });

function fileKeyOf(file: DiffFileEntry): string {
  return `${file.worktreeId}:${file.path}`;
}

function statusBadgeProps(status: DiffChangeStatus): {
  label: string;
  color: string;
} {
  switch (status) {
    case 'added':
      return { label: 'A', color: 'var(--add-fg)' };
    case 'deleted':
      return { label: 'D', color: 'var(--del-fg)' };
    case 'renamed':
      return { label: 'R', color: 'var(--accent)' };
    case 'untracked':
      return { label: '?', color: 'var(--add-fg)' };
    case 'conflicted':
      return { label: '!', color: 'var(--danger-fg)' };
    case 'submodule':
      return { label: 'S', color: 'var(--warn-fg)' };
    default:
      return { label: 'M', color: 'var(--warn-fg)' };
  }
}

function formatRepoWorktreeLabel(repoName: string, worktreeName: string): string {
  if (!worktreeName || worktreeName === repoName || worktreeName === 'main') {
    return `${repoName} (main)`;
  }
  return `${repoName} / ${worktreeName}`;
}

function splitFilePath(path: string): { dir: string; base: string } {
  const idx = path.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: path };
  return { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) };
}

function synthesizeWorktreeFromGroup(
  group: GroupedWorktreeFiles,
  existing?: WorktreeSummary
): WorktreeSummary {
  if (existing) return existing;
  return {
    id: group.worktreeId,
    repoId: group.repoId,
    repoCommonGitDir: group.repoCommonGitDir,
    repoName: group.repoName,
    name: group.worktreeName,
    path: group.worktreePath,
    isMain: group.worktreeName === group.repoName || group.worktreeName === 'main',
    branch: group.branchOrSha,
    headShortSha: undefined,
    detached: false,
    unborn: false,
    dirtyFileCount: group.files.length,
    stagedCount: group.files.filter((f) => f.staged).length,
    unstagedCount: group.files.filter((f) => f.unstaged).length,
    untrackedCount: group.files.filter((f) => f.status === 'untracked').length,
    insertions: group.insertions,
    deletions: group.deletions,
    ahead: 0,
    behind: 0,
    openNoteCount: 0,
    outdatedNoteCount: 0,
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
    lastRefreshedAt: new Date().toISOString(),
  };
}

function DiffScrollSurface({ children }: { children: ReactNode }) {
  if (supportsPierreWorkerRuntime()) {
    return (
      <DiffVirtualizer
        config={COMPACT_VIRTUALIZER_CONFIG}
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: 'auto',
          padding: 12,
        }}
      >
        {children}
      </DiffVirtualizer>
    );
  }
  return (
    <div
      data-testid="all-dirty-diff-scroll"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        padding: 12,
      }}
    >
      {children}
    </div>
  );
}

function NonTextSummaryCard({
  file,
  onOpenWorktree,
}: {
  file: DiffFileEntry;
  onOpenWorktree: () => void;
}) {
  return (
    <div
      data-testid={`all-dirty-summary-card-${file.kind}`}
      style={{
        padding: '14px 16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        background: 'var(--bg-surface)',
        fontSize: 12,
        color: 'var(--text-secondary)',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="badge badge-warn">{file.kind.toUpperCase()}</span>
          <strong style={{ color: 'var(--text-primary)' }}>{file.path}</strong>
        </div>
        <span>
          {file.symlinkTarget
            ? `Symlink target: ${file.symlinkTarget} (read-only)`
            : file.submoduleStatus
              ? `Submodule: ${file.submoduleStatus}`
              : `${(file.byteSize / 1024).toFixed(1)} KB · ${file.lineCount} lines — degraded to safe summary card`}
        </span>
      </div>
      <button type="button" className="btn" onClick={onOpenWorktree}>
        Open Worktree
        <ArrowUpRight size={12} />
      </button>
    </div>
  );
}

export function AllDirtyAggregator({
  refreshNonce,
  onSelectWorktree,
}: AllDirtyAggregatorProps) {
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);
  const worktreeIdByPath = useRadarStore((s) => s.worktreeIdByPath);
  const repoIds = useRadarStore((s) => s.repoIds);
  const allDirtyBundle = useRadarStore((s) => s.allDirtyBundle);
  const allDirtyLoading = useRadarStore((s) => s.allDirtyLoading);
  const allDirtyError = useRadarStore((s) => s.allDirtyError);
  const allDirtyNotImplemented = useRadarStore((s) => s.allDirtyNotImplemented);
  const repoFilter = useRadarStore((s) => s.allDirtyRepoFilter);
  const layout = useRadarStore((s) => s.allDirtyLayout);
  const viewMode = useRadarStore((s) => s.allDirtyViewMode);
  const wordWrap = useRadarStore((s) => s.allDirtyWordWrap);
  const showWhitespace = useRadarStore((s) => s.allDirtyShowWhitespace);
  const collapseUnchanged = useRadarStore((s) => s.allDirtyCollapseUnchanged);
  const selectedFileKey = useRadarStore((s) => s.selectedAllDirtyFileKey);

  const loadAllDirtyDiff = useRadarStore((s) => s.loadAllDirtyDiff);
  const setRepoFilter = useRadarStore((s) => s.setAllDirtyRepoFilter);
  const setLayout = useRadarStore((s) => s.setAllDirtyLayout);
  const setViewMode = useRadarStore((s) => s.setAllDirtyViewMode);
  const setWordWrap = useRadarStore((s) => s.setAllDirtyWordWrap);
  const setShowWhitespace = useRadarStore((s) => s.setAllDirtyShowWhitespace);
  const setCollapseUnchanged = useRadarStore(
    (s) => s.setAllDirtyCollapseUnchanged
  );
  const setSelectedFileKey = useRadarStore((s) => s.setSelectedAllDirtyFileKey);

  const [treeOpen, setTreeOpen] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    {}
  );
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const dirtyWorktreesFromRadar = useMemo(
    () =>
      Object.values(byWorktreeId)
        .filter((wt) => !wt.missingOnDisk && wt.dirtyFileCount > 0)
        .sort((a, b) =>
          a.repoName
            .localeCompare(b.repoName)
            .valueOf() ||
          Number(b.isMain) - Number(a.isMain) ||
          a.name.localeCompare(b.name)
        ),
    [byWorktreeId]
  );

  const dirtyWorktreeIdSignature = useMemo(
    () => dirtyWorktreesFromRadar.map((w) => `${w.id}:${w.dirtyFileCount}`).join('|'),
    [dirtyWorktreesFromRadar]
  );

  const fetchAllDirty = useCallback(() => {
    if (!isTauriRuntime()) return;
    const targetIds = dirtyWorktreesFromRadar
      .filter((w) => !repoFilter || w.repoId === repoFilter)
      .map((w) => w.id);
    void loadAllDirtyDiff(targetIds.length > 0 ? targetIds : undefined);
  }, [dirtyWorktreesFromRadar, loadAllDirtyDiff, repoFilter]);

  useEffect(() => {
    fetchAllDirty();
  }, [fetchAllDirty, refreshNonce, dirtyWorktreeIdSignature]);

  const effectiveScopeKey = allDirtyBundle?.scopeKey || UNCOMMITTED_SCOPE_KEY;

  // Compute repo filter pill list from either the loaded DiffBundle or live Radar dirty worktrees.
  const repoPillItems = useMemo(() => {
    const map = new Map<string, { repoId: string; repoName: string; fileCount: number }>();
    if (allDirtyBundle && allDirtyBundle.files.length > 0) {
      for (const file of allDirtyBundle.files) {
        const entry = map.get(file.repoId) ?? {
          repoId: file.repoId,
          repoName: file.repoName,
          fileCount: 0,
        };
        entry.fileCount += 1;
        map.set(file.repoId, entry);
      }
    } else {
      for (const wt of dirtyWorktreesFromRadar) {
        const entry = map.get(wt.repoId) ?? {
          repoId: wt.repoId,
          repoName: wt.repoName,
          fileCount: 0,
        };
        entry.fileCount += wt.dirtyFileCount;
        map.set(wt.repoId, entry);
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.repoName.localeCompare(b.repoName)
    );
  }, [allDirtyBundle, dirtyWorktreesFromRadar]);

  // Clear stale repo filter if that repo is no longer dirty.
  useEffect(() => {
    if (
      repoFilter &&
      repoPillItems.length > 0 &&
      !repoPillItems.some((item) => item.repoId === repoFilter)
    ) {
      setRepoFilter(null);
    }
  }, [repoFilter, repoPillItems, setRepoFilter]);

  const visibleFiles = useMemo(() => {
    const files = allDirtyBundle?.files ?? [];
    if (!repoFilter) return files;
    return files.filter((f) => f.repoId === repoFilter);
  }, [allDirtyBundle, repoFilter]);

  const groupedWorktrees = useMemo<GroupedWorktreeFiles[]>(() => {
    const map = new Map<string, GroupedWorktreeFiles>();
    for (const file of visibleFiles) {
      let group = map.get(file.worktreeId);
      if (!group) {
        group = {
          worktreeId: file.worktreeId,
          worktreePath: file.worktreePath,
          worktreeName: file.worktreeName,
          repoId: file.repoId,
          repoCommonGitDir: file.repoCommonGitDir,
          repoName: file.repoName,
          branchOrSha: file.branchOrSha,
          files: [],
          insertions: 0,
          deletions: 0,
          viewedCount: 0,
        };
        map.set(file.worktreeId, group);
      }
      group.files.push(file);
      group.insertions += file.insertions;
      group.deletions += file.deletions;
      if (file.viewedStatus === 'viewed') {
        group.viewedCount += 1;
      }
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        a.repoName.localeCompare(b.repoName) ||
        a.worktreeName.localeCompare(b.worktreeName)
    );
  }, [visibleFiles]);

  const totals = useMemo(() => {
    if (visibleFiles.length > 0) {
      let insertions = 0;
      let deletions = 0;
      let viewed = 0;
      for (const f of visibleFiles) {
        insertions += f.insertions;
        deletions += f.deletions;
        if (f.viewedStatus === 'viewed') viewed += 1;
      }
      return {
        totalFiles: visibleFiles.length,
        viewedCount: viewed,
        insertions,
        deletions,
      };
    }
    return {
      totalFiles: allDirtyBundle?.totalFiles ?? 0,
      viewedCount: allDirtyBundle?.viewedCount ?? 0,
      insertions: allDirtyBundle?.totalInsertions ?? 0,
      deletions: allDirtyBundle?.totalDeletions ?? 0,
    };
  }, [allDirtyBundle, visibleFiles]);

  const viewedPct =
    totals.totalFiles > 0
      ? Math.round((totals.viewedCount / totals.totalFiles) * 100)
      : 0;

  const activeFile = useMemo(() => {
    if (visibleFiles.length === 0) return null;
    if (selectedFileKey) {
      const hit = visibleFiles.find((f) => fileKeyOf(f) === selectedFileKey);
      if (hit) return hit;
    }
    return visibleFiles[0];
  }, [selectedFileKey, visibleFiles]);

  const displayedDiffFiles = useMemo(() => {
    if (viewMode === 'single') {
      return activeFile ? [activeFile] : [];
    }
    return visibleFiles;
  }, [activeFile, viewMode, visibleFiles]);

  const resolveWorktreeSummary = useCallback(
    (group: GroupedWorktreeFiles): WorktreeSummary => {
      const existing =
        byWorktreeId[group.worktreeId] ??
        byWorktreeId[worktreeIdByPath[group.worktreePath] ?? ''];
      return synthesizeWorktreeFromGroup(group, existing);
    },
    [byWorktreeId, worktreeIdByPath]
  );

  const handleSelectFileInTree = useCallback(
    (file: DiffFileEntry) => {
      const key = fileKeyOf(file);
      setSelectedFileKey(key);
      if (viewMode === 'continuous') {
        const el = cardRefs.current.get(key);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [setSelectedFileKey, viewMode]
  );

  const filteredRadarDirtyWorktrees = useMemo(() => {
    if (!repoFilter) return dirtyWorktreesFromRadar;
    return dirtyWorktreesFromRadar.filter((wt) => wt.repoId === repoFilter);
  }, [dirtyWorktreesFromRadar, repoFilter]);

  const hasDiffFiles = visibleFiles.length > 0;
  const hasDirtySummaryFallback =
    !hasDiffFiles && filteredRadarDirtyWorktrees.length > 0;

  return (
    <div
      data-testid="all-dirty-aggregator"
      data-scope-key={effectiveScopeKey}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        minHeight: 0,
        minWidth: 0,
        background: 'var(--bg-app)',
      }}
    >
      {/* Top Toolbar */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '10px 14px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {/* Row 1: Title, Scope badge, Viewed Progress, Layout controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              aria-label={treeOpen ? 'Collapse file tree' : 'Expand file tree'}
              onClick={() => setTreeOpen((v) => !v)}
              style={{ padding: '4px 6px' }}
            >
              {treeOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
            </button>
            <strong style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Layers size={14} style={{ color: 'var(--accent)' }} />
              All Dirty Overview
            </strong>
            <span
              className="badge mono"
              data-testid="all-dirty-scope-badge"
              title="Shared canonical scope_key with single-worktree Uncommitted view (DR-002)"
            >
              scope: {effectiveScopeKey}
            </span>

            {totals.totalFiles > 0 && (
              <div
                data-testid="all-dirty-viewed-progress"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'var(--bg-surface-elevated)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 11.5,
                }}
              >
                <Eye size={12} style={{ color: 'var(--accent)' }} />
                <span className="mono">
                  {totals.viewedCount}/{totals.totalFiles} viewed
                </span>
                <div
                  style={{
                    width: 48,
                    height: 5,
                    borderRadius: 999,
                    background: 'var(--border-subtle)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${viewedPct}%`,
                      height: '100%',
                      background: 'var(--add-fg)',
                      transition: 'width 160ms ease',
                    }}
                  />
                </div>
                <span className="mono" style={{ color: 'var(--add-fg)', fontWeight: 600 }}>
                  +{totals.insertions}
                </span>
                <span className="mono" style={{ color: 'var(--del-fg)', fontWeight: 600 }}>
                  -{totals.deletions}
                </span>
              </div>
            )}
          </div>

          {/* Diff display toggles */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <div
              role="group"
              aria-label="Diff layout"
              style={{ display: 'inline-flex', gap: 2 }}
            >
              <button
                type="button"
                data-testid="all-dirty-layout-split"
                className={`btn ${layout === 'split' ? 'btn-primary' : ''}`}
                onClick={() => setLayout('split')}
                style={{ padding: '4px 8px' }}
              >
                <Columns2 size={12} />
                Split
              </button>
              <button
                type="button"
                data-testid="all-dirty-layout-unified"
                className={`btn ${layout === 'unified' ? 'btn-primary' : ''}`}
                onClick={() => setLayout('unified')}
                style={{ padding: '4px 8px' }}
              >
                <Rows2 size={12} />
                Unified
              </button>
            </div>

            <button
              type="button"
              data-testid="all-dirty-mode-toggle"
              className="btn"
              onClick={() =>
                setViewMode(viewMode === 'continuous' ? 'single' : 'continuous')
              }
              style={{ padding: '4px 8px' }}
              title="Toggle continuous stream vs single-file focus"
            >
              {viewMode === 'continuous' ? 'Continuous' : 'Single File'}
            </button>

            <button
              type="button"
              data-testid="all-dirty-wrap-toggle"
              aria-pressed={wordWrap}
              className={`btn ${wordWrap ? 'btn-primary' : ''}`}
              onClick={() => setWordWrap(!wordWrap)}
              style={{ padding: '4px 8px' }}
              title="Toggle word wrap"
            >
              <WrapText size={12} />
              Wrap
            </button>

            <button
              type="button"
              aria-pressed={showWhitespace}
              className={`btn ${showWhitespace ? 'btn-primary' : ''}`}
              onClick={() => setShowWhitespace(!showWhitespace)}
              style={{ padding: '4px 8px' }}
            >
              Whitespace
            </button>

            <button
              type="button"
              aria-pressed={collapseUnchanged}
              className={`btn ${collapseUnchanged ? 'btn-primary' : ''}`}
              onClick={() => setCollapseUnchanged(!collapseUnchanged)}
              style={{ padding: '4px 8px' }}
            >
              Collapse
            </button>

            <button
              type="button"
              className="btn"
              disabled={allDirtyLoading}
              onClick={fetchAllDirty}
              style={{ padding: '4px 8px' }}
              aria-label="Refresh all dirty diffs"
            >
              <RefreshCw size={12} />
              Refresh
            </button>
          </div>
        </div>

        {/* Row 2: Repo Filter Pills */}
        {repoPillItems.length > 0 && (
          <div
            role="group"
            aria-label="Filter All Dirty by repository"
            style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}
          >
            <button
              type="button"
              data-testid="all-dirty-repo-pill-all"
              onClick={() => setRepoFilter(null)}
              style={{
                padding: '2px 9px',
                borderRadius: 999,
                fontSize: 11.5,
                fontWeight: 500,
                cursor: 'pointer',
                border:
                  repoFilter === null
                    ? '1px solid var(--accent)'
                    : '1px solid var(--border-subtle)',
                background:
                  repoFilter === null
                    ? 'var(--accent)'
                    : 'var(--bg-surface-elevated)',
                color: repoFilter === null ? '#ffffff' : 'var(--text-secondary)',
              }}
            >
              All Repos ({repoPillItems.reduce((a, r) => a + r.fileCount, 0)})
            </button>
            {repoPillItems.map((item) => {
              const active = repoFilter === item.repoId;
              return (
                <button
                  key={item.repoId}
                  type="button"
                  data-testid={`all-dirty-repo-pill-${item.repoId}`}
                  onClick={() => setRepoFilter(active ? null : item.repoId)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 9px',
                    borderRadius: 999,
                    fontSize: 11.5,
                    fontWeight: 500,
                    cursor: 'pointer',
                    border: active
                      ? '1px solid var(--accent)'
                      : '1px solid var(--border-subtle)',
                    background: active
                      ? 'var(--accent)'
                      : 'var(--bg-surface-elevated)',
                    color: active ? '#ffffff' : 'var(--text-secondary)',
                  }}
                >
                  <FolderGit2 size={11} />
                  <span>{item.repoName}</span>
                  <span className="mono" style={{ fontSize: 10.5, opacity: 0.85 }}>
                    {item.fileCount}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {allDirtyError && (
        <div
          role="alert"
          data-testid="all-dirty-error"
          style={{
            margin: 14,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            {allDirtyError}
          </span>
          <button type="button" className="btn" onClick={fetchAllDirty}>
            Retry
          </button>
        </div>
      )}

      {allDirtyLoading && !hasDiffFiles && !hasDirtySummaryFallback ? (
        <div
          data-testid="all-dirty-loading"
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            gap: 8,
          }}
        >
          <RefreshCw size={15} />
          <span>Aggregating uncommitted diffs across worktrees...</span>
        </div>
      ) : hasDiffFiles ? (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: 'flex',
            overflow: 'hidden',
          }}
        >
          {/* Left Grouped File Tree */}
          {treeOpen && (
            <aside
              data-testid="all-dirty-file-tree"
              aria-label="Dirty files grouped by repository and worktree"
              style={{
                width: 276,
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                borderRight: '1px solid var(--border-subtle)',
                background: 'var(--bg-sidebar)',
                overflowY: 'auto',
                padding: '8px 6px',
                gap: 8,
              }}
            >
              {groupedWorktrees.map((group) => {
                const isCollapsed = Boolean(collapsedGroups[group.worktreeId]);
                const summary = resolveWorktreeSummary(group);
                return (
                  <div
                    key={group.worktreeId}
                    data-testid={`all-dirty-group-${group.worktreeId}`}
                    style={{ display: 'flex', flexDirection: 'column', gap: 3 }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 4,
                        padding: '4px 6px',
                        borderRadius: 6,
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedGroups((prev) => ({
                            ...prev,
                            [group.worktreeId]: !prev[group.worktreeId],
                          }))
                        }
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          padding: 0,
                          textAlign: 'left',
                        }}
                      >
                        {isCollapsed ? (
                          <ChevronRight size={12} style={{ flexShrink: 0 }} />
                        ) : (
                          <ChevronDown size={12} style={{ flexShrink: 0 }} />
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={formatRepoWorktreeLabel(group.repoName, group.worktreeName)}
                          >
                            {formatRepoWorktreeLabel(group.repoName, group.worktreeName)}
                          </div>
                          <div
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              color: 'var(--text-muted)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              minWidth: 0,
                            }}
                          >
                            <GitBranch size={9} style={{ flexShrink: 0 }} />
                            <span
                              style={{
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={group.branchOrSha}
                            >
                              {group.branchOrSha}
                            </span>
                            <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                              · {group.files.length}f
                            </span>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        className="btn"
                        data-testid={`all-dirty-open-wt-${group.worktreeId}`}
                        aria-label={`Open ${group.repoName} ${group.worktreeName} in single-worktree diff`}
                        onClick={() => onSelectWorktree(summary)}
                        style={{ padding: '2px 5px', fontSize: 10.5, flexShrink: 0 }}
                        title="Open single-worktree diff view"
                      >
                        <ArrowUpRight size={11} />
                      </button>
                    </div>

                    {!isCollapsed && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                          paddingLeft: 8,
                        }}
                      >
                        {group.files.map((file) => {
                          const key = fileKeyOf(file);
                          const isSelected = activeFile
                            ? fileKeyOf(activeFile) === key
                            : false;
                          const badge = statusBadgeProps(file.status);
                          const { dir, base } = splitFilePath(file.path);
                          return (
                            <button
                              key={key}
                              type="button"
                              data-testid={`all-dirty-tree-file-${file.worktreeId}-${file.path}`}
                              onClick={() => handleSelectFileInTree(file)}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 6,
                                padding: '5px 7px',
                                borderRadius: 6,
                                border: isSelected
                                  ? '1px solid var(--accent)'
                                  : '1px solid transparent',
                                background: isSelected
                                  ? 'var(--bg-selected)'
                                  : 'transparent',
                                cursor: 'pointer',
                                textAlign: 'left',
                                minWidth: 0,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  minWidth: 0,
                                  flex: 1,
                                }}
                              >
                                <span
                                  className="mono"
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    color: badge.color,
                                    width: 12,
                                    textAlign: 'center',
                                    flexShrink: 0,
                                  }}
                                >
                                  {badge.label}
                                </span>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div
                                    className="mono"
                                    style={{
                                      fontSize: 11.5,
                                      fontWeight: 500,
                                      color: 'var(--text-primary)',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                    title={file.path}
                                  >
                                    {base}
                                  </div>
                                  {dir && (
                                    <div
                                      className="mono"
                                      style={{
                                        fontSize: 10,
                                        color: 'var(--text-muted)',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {dir}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  flexShrink: 0,
                                }}
                              >
                                {file.viewedStatus === 'viewed' && (
                                  <CheckCircle2
                                    size={11}
                                    style={{ color: 'var(--add-fg)' }}
                                    aria-label="Viewed"
                                  />
                                )}
                                {file.viewedStatus === 'stale' && (
                                  <Clock
                                    size={11}
                                    style={{ color: 'var(--warn-fg)' }}
                                    aria-label="Needs re-review"
                                  />
                                )}
                                <span
                                  className="mono"
                                  style={{ fontSize: 10, color: 'var(--add-fg)' }}
                                >
                                  +{file.insertions}
                                </span>
                                <span
                                  className="mono"
                                  style={{ fontSize: 10, color: 'var(--del-fg)' }}
                                >
                                  -{file.deletions}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </aside>
          )}

          {/* Right Continuous / Single Diff Stream */}
          <DiffWorkerPoolProvider>
            <DiffScrollSurface>
              <div
                data-testid="all-dirty-diff-stream"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                {displayedDiffFiles.map((file) => {
                  const key = fileKeyOf(file);
                  const group = groupedWorktrees.find(
                    (g) => g.worktreeId === file.worktreeId
                  );
                  const wtSummary = group
                    ? resolveWorktreeSummary(group)
                    : synthesizeWorktreeFromGroup({
                        worktreeId: file.worktreeId,
                        worktreePath: file.worktreePath,
                        worktreeName: file.worktreeName,
                        repoId: file.repoId,
                        repoCommonGitDir: file.repoCommonGitDir,
                        repoName: file.repoName,
                        branchOrSha: file.branchOrSha,
                        files: [file],
                        insertions: file.insertions,
                        deletions: file.deletions,
                        viewedCount: file.viewedStatus === 'viewed' ? 1 : 0,
                      });

                  return (
                    <article
                      key={key}
                      data-testid={`all-dirty-file-card-${file.worktreeId}-${file.path}`}
                      ref={(node) => {
                        if (node) {
                          cardRefs.current.set(key, node);
                        } else {
                          cardRefs.current.delete(key);
                        }
                      }}
                      style={{
                        borderRadius: 8,
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-surface)',
                        overflow: 'hidden',
                      }}
                    >
                      {/* File Card Header */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 12px',
                          background: 'var(--bg-surface-elevated)',
                          borderBottom: '1px solid var(--border-subtle)',
                          minWidth: 0,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minWidth: 0,
                            flex: 1,
                            overflow: 'hidden',
                          }}
                        >
                          <FileCode2
                            size={13}
                            style={{ color: 'var(--accent)', flexShrink: 0 }}
                          />
                          <span
                            className="mono"
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              minWidth: 80,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={file.path}
                          >
                            {file.path}
                          </span>
                          <span
                            className="badge"
                            style={{
                              fontWeight: 600,
                              flexShrink: 0,
                              maxWidth: 168,
                              display: 'inline-block',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={formatRepoWorktreeLabel(file.repoName, file.worktreeName)}
                          >
                            {formatRepoWorktreeLabel(file.repoName, file.worktreeName)}
                          </span>
                          <span
                            className="badge mono"
                            style={{
                              flexShrink: 1,
                              minWidth: 0,
                              maxWidth: 140,
                              display: 'inline-block',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={file.branchOrSha}
                          >
                            {file.branchOrSha}
                          </span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexShrink: 0,
                          }}
                        >
                          {file.staged && (
                            <span className="badge badge-add">Staged</span>
                          )}
                          {file.unstaged && (
                            <span className="badge badge-warn">Unstaged</span>
                          )}
                          {file.viewedStatus === 'viewed' && (
                            <span className="badge badge-add">Viewed</span>
                          )}
                          {file.viewedStatus === 'stale' && (
                            <span className="badge badge-warn">Needs Re-review</span>
                          )}
                          <span className="mono" style={{ fontSize: 11.5 }}>
                            <span style={{ color: 'var(--add-fg)', fontWeight: 600 }}>
                              +{file.insertions}
                            </span>{' '}
                            <span style={{ color: 'var(--del-fg)', fontWeight: 600 }}>
                              -{file.deletions}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="btn"
                            data-testid={`all-dirty-card-jump-${file.worktreeId}-${file.path}`}
                            onClick={() => onSelectWorktree(wtSummary)}
                            style={{ padding: '2px 7px', fontSize: 11 }}
                          >
                            Open Worktree
                            <ArrowUpRight size={11} />
                          </button>
                        </div>
                      </div>

                      {/* Diff Body */}
                      {file.kind === 'text' ? (
                        <DiffRendererAdapter
                          file={file}
                          layout={layout}
                          wordWrap={wordWrap}
                          showWhitespace={showWhitespace}
                          collapseUnchanged={collapseUnchanged}
                          hideFileHeader={true}
                        />
                      ) : (
                        <NonTextSummaryCard
                          file={file}
                          onOpenWorktree={() => onSelectWorktree(wtSummary)}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
            </DiffScrollSurface>
          </DiffWorkerPoolProvider>
        </div>
      ) : hasDirtySummaryFallback ? (
        /* Graceful fallback when peer TASK-006 `get_all_dirty_diff` returns NOT_IMPLEMENTED or no patches loaded yet */
        <div
          data-testid="all-dirty-fallback-summary"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {allDirtyNotImplemented && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-secondary)',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span>
                Cross-repo diff patch streaming (<code className="mono">get_all_dirty_diff</code>)
                is awaiting Diff Engine integration. Showing live dirty worktrees across{' '}
                <strong>{filteredRadarDirtyWorktrees.length}</strong> active worktrees under{' '}
                <code className="mono">scope: uncommitted</code>.
              </span>
              <button type="button" className="btn" onClick={fetchAllDirty}>
                Retry Diff Stream
              </button>
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
              gap: 10,
            }}
          >
            {filteredRadarDirtyWorktrees.map((wt) => (
              <div
                key={wt.id}
                data-testid={`all-dirty-fallback-wt-${wt.id}`}
                style={{
                  padding: '12px 14px',
                  borderRadius: 8,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 13,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {wt.isMain ? (
                        <FolderGit2 size={14} style={{ color: 'var(--accent)' }} />
                      ) : (
                        <GitFork size={14} style={{ color: 'var(--accent)' }} />
                      )}
                      <span>
                        {wt.repoName}
                        {!wt.isMain ? ` / ${wt.name}` : ''}
                      </span>
                    </div>
                    <div
                      className="mono"
                      style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                    >
                      {wt.detached
                        ? `detached@${wt.headShortSha ?? 'HEAD'}`
                        : wt.branch ?? wt.headShortSha ?? 'HEAD'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onSelectWorktree(wt)}
                    style={{ padding: '4px 9px', fontSize: 11.5 }}
                  >
                    Open Diff
                    <ArrowUpRight size={12} />
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="badge badge-warn mono">
                    {wt.dirtyFileCount} dirty files
                  </span>
                  {wt.stagedCount > 0 && (
                    <span className="badge badge-add mono">
                      {wt.stagedCount} staged
                    </span>
                  )}
                  {wt.unstagedCount > 0 && (
                    <span className="badge mono">{wt.unstagedCount} unstaged</span>
                  )}
                  {wt.untrackedCount > 0 && (
                    <span className="badge mono">{wt.untrackedCount} untracked</span>
                  )}
                  {(wt.insertions > 0 || wt.deletions > 0) && (
                    <span className="mono" style={{ fontSize: 11.5 }}>
                      <span style={{ color: 'var(--add-fg)', fontWeight: 600 }}>
                        +{wt.insertions}
                      </span>{' '}
                      <span style={{ color: 'var(--del-fg)', fontWeight: 600 }}>
                        -{wt.deletions}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Clean Empty State */
        <div
          data-testid="all-dirty-clean-empty"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 32,
            textAlign: 'center',
            color: 'var(--text-secondary)',
          }}
        >
          <CheckCircle2 size={32} style={{ color: 'var(--add-fg)' }} />
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
            All working trees are clean
          </div>
          <div style={{ maxWidth: 420, fontSize: 12.5, color: 'var(--text-muted)' }}>
            {repoIds.length === 0
              ? 'Add a workspace folder or Git repository from Settings in the Radar Sidebar to aggregate dirty diffs across projects and linked worktrees.'
              : `No uncommitted edits detected across ${repoIds.length} tracked repositories. External edits by AI agents or IDEs appear here automatically via FSEvents.`}
          </div>
          <button type="button" className="btn" onClick={fetchAllDirty}>
            <RefreshCw size={12} />
            Check Again
          </button>
        </div>
      )}
    </div>
  );
}
