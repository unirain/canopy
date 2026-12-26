import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudOff,
  Folder,
  FolderGit2,
  FolderSearch,
  GitBranch,
  GitFork,
  Layers,
  MessageSquare,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { WorktreeSummary } from '../../types/ipc';
import {
  buildVirtualRadarRows,
  computeFilterCounts,
  extractAppError,
  isTauriRuntime,
  useRadarStore,
} from './radarStore';
import type {
  RadarFilter,
  VirtualRadarRow,
  WorktreeChangedPayload,
} from './radarStore';
import { WorkspaceSettingsModal } from './WorkspaceSettingsModal';

export interface RadarSidebarProps {
  selectedWorktreeId: string | null;
  onSelectWorktree: (wt: WorktreeSummary) => void;
  onSelectAllDirty: () => void;
  refreshNonce: number;
}

const FILTER_CHIPS: Array<{ id: RadarFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'dirty', label: 'Dirty Only' },
  { id: 'ahead_behind', label: 'Ahead/Behind' },
  { id: 'has_notes', label: 'Has Notes' },
  { id: 'conflicts', label: 'Conflicts' },
];

interface WorktreeRowProps {
  worktreeId: string;
  selected: boolean;
  onSelect: (wt: WorktreeSummary) => void;
  onManualRefresh: () => void;
}

/**
 * Normalized per-worktree row subscribing ONLY to `byWorktreeId[worktreeId]` so
 * incremental `worktree-changed` updates never re-render sibling rows.
 */
const WorktreeRow = memo(function WorktreeRow({
  worktreeId,
  selected,
  onSelect,
  onManualRefresh,
}: WorktreeRowProps) {
  const wt = useRadarStore((s) => s.byWorktreeId[worktreeId]);
  if (!wt) return null;

  const branchLabel = wt.detached
    ? `detached@${wt.headShortSha ?? 'HEAD'}`
    : wt.unborn
      ? `${wt.branch ?? 'main'} (unborn)`
      : wt.branch ?? wt.headShortSha ?? 'HEAD';

  const hasConflictFiles = wt.conflictState.conflictedFiles.length > 0;
  const readyToComplete = wt.conflictState.readyToComplete;
  const totalNotes = wt.openNoteCount + wt.outdatedNoteCount;
  const isNonLocal = !wt.isLocalVolume || wt.manualRefreshOnly;

  return (
    <div
      data-testid={`radar-worktree-${wt.id}`}
      data-worktree-path={wt.path}
      data-selected={selected ? 'true' : 'false'}
      style={{
        padding: '3px 8px 3px 16px',
      }}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(wt)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(wt);
          }
        }}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          padding: '6px 8px',
          borderRadius: 7,
          cursor: 'pointer',
          background: selected ? 'var(--bg-selected)' : 'var(--bg-surface)',
          border: selected
            ? '1px solid var(--accent)'
            : wt.missingOnDisk || hasConflictFiles
              ? '1px solid var(--danger-bg)'
              : '1px solid var(--border-subtle)',
          transition: 'background 120ms ease, border-color 120ms ease',
        }}
      >
        {/* Row 1: Worktree identity + branch/detached SHA */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            minWidth: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              minWidth: 0,
              flex: 1,
            }}
          >
            {wt.isMain ? (
              <GitBranch
                size={12}
                style={{
                  flexShrink: 0,
                  color: selected ? 'var(--accent)' : 'var(--text-muted)',
                }}
              />
            ) : (
              <GitFork
                size={12}
                style={{
                  flexShrink: 0,
                  color: 'var(--accent)',
                }}
              />
            )}
            <span
              className="mono"
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`${wt.repoName} — ${wt.name} (${wt.path})`}
            >
              {branchLabel}
            </span>
          </div>

          {!wt.isMain && (
            <span
              className="badge mono"
              style={{
                fontSize: 10,
                padding: '0px 6px',
                flexShrink: 0,
                maxWidth: 112,
                display: 'inline-block',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                verticalAlign: 'middle',
              }}
              title={`Linked worktree: ${wt.name}`}
            >
              wt:{wt.name}
            </span>
          )}
        </div>

        {/* Row 2: Compact metric & status badges */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              flexWrap: 'wrap',
              minWidth: 0,
            }}
          >
            {wt.missingOnDisk ? (
              <span
                className="badge badge-danger"
                data-testid={`radar-missing-badge-${wt.id}`}
                style={{ fontSize: 10.5 }}
              >
                <AlertTriangle size={10} />
                Missing on Disk
              </span>
            ) : wt.dirtyFileCount > 0 ? (
              <span
                className="badge badge-warn mono"
                data-testid={`radar-dirty-badge-${wt.id}`}
                style={{ fontSize: 10.5 }}
              >
                {wt.dirtyFileCount} dirty
              </span>
            ) : (
              <span
                style={{
                  fontSize: 10.5,
                  color: 'var(--text-muted)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <CheckCircle2 size={10} style={{ color: 'var(--add-fg)' }} />
                Clean
              </span>
            )}

            {(wt.insertions > 0 || wt.deletions > 0) && (
              <span
                className="mono"
                style={{
                  fontSize: 10.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <span style={{ color: 'var(--add-fg)', fontWeight: 600 }}>
                  +{wt.insertions}
                </span>
                <span style={{ color: 'var(--del-fg)', fontWeight: 600 }}>
                  -{wt.deletions}
                </span>
              </span>
            )}

            {(wt.ahead > 0 || wt.behind > 0) && (
              <span
                className="badge mono"
                data-testid={`radar-ab-badge-${wt.id}`}
                style={{ fontSize: 10, padding: '0px 5px', gap: 3 }}
                title={`${wt.ahead} ahead, ${wt.behind} behind upstream`}
              >
                {wt.ahead > 0 && (
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <ArrowUp size={9} />
                    {wt.ahead}
                  </span>
                )}
                {wt.behind > 0 && (
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <ArrowDown size={9} />
                    {wt.behind}
                  </span>
                )}
              </span>
            )}

            {totalNotes > 0 && (
              <span
                className={`badge mono ${wt.outdatedNoteCount > 0 ? 'badge-warn' : ''}`}
                data-testid={`radar-notes-badge-${wt.id}`}
                style={{ fontSize: 10, padding: '0px 5px' }}
                title={`${wt.openNoteCount} open, ${wt.outdatedNoteCount} outdated notes`}
              >
                <MessageSquare size={9} />
                {totalNotes}
                {wt.outdatedNoteCount > 0 ? '!' : ''}
              </span>
            )}

            {hasConflictFiles && (
              <span
                className="badge badge-danger mono"
                data-testid={`radar-conflict-badge-${wt.id}`}
                style={{ fontSize: 10, padding: '0px 5px' }}
              >
                <AlertTriangle size={9} />
                Conflict ({wt.conflictState.conflictedFiles.length})
              </span>
            )}

            {!hasConflictFiles && readyToComplete && (
              <span
                className="badge badge-warn"
                data-testid={`radar-ready-merge-badge-${wt.id}`}
                style={{ fontSize: 10, padding: '0px 5px' }}
              >
                Ready to complete
              </span>
            )}

            {isNonLocal && (
              <span
                className="badge"
                data-testid={`radar-nonlocal-badge-${wt.id}`}
                style={{ fontSize: 10, padding: '0px 5px', color: 'var(--text-secondary)' }}
                title="Non-local or cloud-synced volume: FSEvents auto-watch disabled"
              >
                <CloudOff size={9} />
                Manual refresh
              </span>
            )}
          </div>

          {isNonLocal && !wt.missingOnDisk && (
            <button
              type="button"
              className="btn"
              aria-label={`Manual refresh ${wt.repoName}`}
              data-testid={`radar-manual-refresh-${wt.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onManualRefresh();
              }}
              style={{ padding: '1px 5px', fontSize: 10.5 }}
              title="Refresh non-local repository now"
            >
              <RefreshCw size={10} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export function RadarSidebar({
  selectedWorktreeId,
  onSelectWorktree,
  onSelectAllDirty,
  refreshNonce,
}: RadarSidebarProps) {
  const roots = useRadarStore((s) => s.roots);
  const repoIds = useRadarStore((s) => s.repoIds);
  const reposById = useRadarStore((s) => s.reposById);
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);
  const filter = useRadarStore((s) => s.filter);
  const query = useRadarStore((s) => s.query);
  const loading = useRadarStore((s) => s.loading);
  const refreshing = useRadarStore((s) => s.refreshing);
  const error = useRadarStore((s) => s.error);
  const collapsedRoots = useRadarStore((s) => s.collapsedRoots);
  const collapsedRepos = useRadarStore((s) => s.collapsedRepos);

  const setFilter = useRadarStore((s) => s.setFilter);
  const setQuery = useRadarStore((s) => s.setQuery);
  const toggleRootCollapsed = useRadarStore((s) => s.toggleRootCollapsed);
  const toggleRepoCollapsed = useRadarStore((s) => s.toggleRepoCollapsed);
  const loadWorkspace = useRadarStore((s) => s.loadWorkspace);
  const refreshWorkspace = useRadarStore((s) => s.refreshWorkspace);
  const applyWorktreeUpdate = useRadarStore((s) => s.applyWorktreeUpdate);
  const relocateRepo = useRadarStore((s) => s.relocateRepo);
  const removeRepo = useRadarStore((s) => s.removeRepo);
  const clearError = useRadarStore((s) => s.clearError);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [relocatingRepoId, setRelocatingRepoId] = useState<string | null>(null);
  const [relocateInputPath, setRelocateInputPath] = useState('');
  const [relocateError, setRelocateError] = useState<string | null>(null);

  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const initialRefreshNonceRef = useRef(refreshNonce);

  // Cold-start hydration from SQLite cache followed by live scan.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void loadWorkspace({ cachedFirst: true });
  }, [loadWorkspace]);

  // Trigger live refresh whenever parent increments refreshNonce.
  useEffect(() => {
    if (refreshNonce === initialRefreshNonceRef.current) return;
    initialRefreshNonceRef.current = refreshNonce;
    if (!isTauriRuntime()) return;
    void refreshWorkspace();
  }, [refreshNonce, refreshWorkspace]);

  // Subscribe to live backend `worktree-changed` events (`FR-009`, `NFR-002`).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlistenFn: (() => void) | null = null;
    let overflowTimer: ReturnType<typeof setTimeout> | null = null;

    void listen<WorktreeChangedPayload>('worktree-changed', (event) => {
      if (!active) return;
      const payload = event.payload;
      if (!payload.isOverflowRescan && payload.worktree) {
        applyWorktreeUpdate(payload.worktree);
        return;
      }
      if (overflowTimer) clearTimeout(overflowTimer);
      overflowTimer = setTimeout(() => {
        if (active) {
          void refreshWorkspace();
        }
      }, 120);
    }).then((unlisten) => {
      if (!active) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    });

    return () => {
      active = false;
      if (overflowTimer) clearTimeout(overflowTimer);
      unlistenFn?.();
    };
  }, [applyWorktreeUpdate, refreshWorkspace]);

  const filterCounts = useMemo(
    () => computeFilterCounts(byWorktreeId),
    [byWorktreeId]
  );

  const totalDirtyFiles = useMemo(
    () =>
      Object.values(byWorktreeId).reduce(
        (acc, wt) => acc + wt.dirtyFileCount,
        0
      ),
    [byWorktreeId]
  );

  const virtualRows = useMemo<VirtualRadarRow[]>(
    () =>
      buildVirtualRadarRows({
        roots,
        repoIds,
        reposById,
        byWorktreeId,
        filter,
        query,
        collapsedRoots,
        collapsedRepos,
      }),
    [
      roots,
      repoIds,
      reposById,
      byWorktreeId,
      filter,
      query,
      collapsedRoots,
      collapsedRepos,
    ]
  );

  const estimateRowSize = useCallback(
    (index: number) => {
      const row = virtualRows[index];
      if (!row) return 44;
      if (row.kind === 'root') return 28;
      if (row.kind === 'repo') {
        if (relocatingRepoId === row.repoId) return 118;
        return row.missingOnDisk ? 56 : 30;
      }
      return 58;
    },
    [virtualRows, relocatingRepoId]
  );

  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollParentRef.current,
    getItemKey: (index) => virtualRows[index]?.key ?? index,
    estimateSize: estimateRowSize,
    overscan: 8,
    initialRect: { width: 300, height: 640 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const report = () => {
        const rect = el.getBoundingClientRect();
        if (rect.height > 0) {
          cb({ width: rect.width, height: rect.height });
        } else {
          cb({ width: 300, height: 640 });
        }
      };
      report();
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => report());
      ro.observe(el);
      return () => ro.disconnect();
    },
    measureElement: (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        return rect.height;
      }
      const idx = Number(el.getAttribute('data-index') ?? 0);
      return estimateRowSize(idx);
    },
  });

  useEffect(() => {
    const container = scrollParentRef.current;
    if (!container) return;
    container.querySelectorAll<HTMLElement>('[data-index]').forEach((el) => {
      rowVirtualizer.measureElement(el);
    });
  }, [relocatingRepoId, virtualRows, rowVirtualizer]);

  const handleOpenRelocate = useCallback(
    (repoId: string, currentRootPath: string) => {
      setRelocatingRepoId(repoId);
      setRelocateInputPath(currentRootPath);
      setRelocateError(null);
    },
    []
  );

  const handleSubmitRelocate = useCallback(
    async (e: FormEvent, repoId: string) => {
      e.preventDefault();
      const trimmed = relocateInputPath.trim();
      if (!trimmed) {
        setRelocateError('Enter the relocated directory path.');
        return;
      }
      setRelocateError(null);
      try {
        await relocateRepo(repoId, trimmed);
        setRelocatingRepoId(null);
        setRelocateInputPath('');
      } catch (err) {
        setRelocateError(extractAppError(err).message);
      }
    },
    [relocateInputPath, relocateRepo]
  );

  const handleManualRefresh = useCallback(() => {
    void refreshWorkspace();
  }, [refreshWorkspace]);

  const isEmptyWorkspace = roots.length === 0 && repoIds.length === 0;
  const virtualItems = rowVirtualizer.getVirtualItems();

  return (
    <div
      data-testid="radar-sidebar"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        width: '100%',
        background: 'var(--bg-sidebar)',
      }}
    >
      {/* Top Action Bar: All Dirty Entry + Refresh + Settings */}
      <div
        style={{
          padding: '10px 10px 8px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-testid="radar-all-dirty-btn"
            onClick={onSelectAllDirty}
            className={`btn ${selectedWorktreeId === null ? 'btn-primary' : ''}`}
            style={{
              flex: 1,
              justifyContent: 'space-between',
              padding: '6px 10px',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Layers size={13} />
              <span>All Dirty Overview</span>
            </span>
            <span
              className="mono"
              data-testid="radar-all-dirty-count"
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '0 6px',
                borderRadius: 999,
                background:
                  selectedWorktreeId === null
                    ? 'rgba(255, 255, 255, 0.22)'
                    : totalDirtyFiles > 0
                      ? 'var(--warn-bg)'
                      : 'var(--bg-surface-elevated)',
                color:
                  selectedWorktreeId === null
                    ? '#ffffff'
                    : totalDirtyFiles > 0
                      ? 'var(--warn-fg)'
                      : 'var(--text-muted)',
              }}
            >
              {totalDirtyFiles}
            </span>
          </button>

          <button
            type="button"
            className="btn"
            aria-label="Refresh workspace"
            data-testid="radar-refresh-btn"
            disabled={refreshing}
            onClick={handleManualRefresh}
            style={{ padding: '6px 7px' }}
            title="Refresh all repositories"
          >
            <RefreshCw size={13} />
          </button>

          <button
            type="button"
            className="btn"
            aria-label="Workspace settings"
            data-testid="radar-settings-btn"
            onClick={() => setSettingsOpen(true)}
            style={{ padding: '6px 7px' }}
            title="Workspace roots & Default External Editor"
          >
            <Settings size={13} />
          </button>
        </div>

        {/* Incremental Search */}
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search
            size={13}
            style={{
              position: 'absolute',
              left: 9,
              color: 'var(--text-muted)',
              pointerEvents: 'none',
            }}
          />
          <input
            type="text"
            data-testid="radar-search-input"
            aria-label="Search repositories, worktrees, branches"
            placeholder="Search repos, worktrees, branches..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            style={{
              width: '100%',
              padding: '5px 26px 5px 28px',
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-surface)',
              fontSize: 12,
              outline: 'none',
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              data-testid="radar-search-clear"
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 6,
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: 'var(--text-muted)',
                display: 'inline-flex',
                padding: 2,
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* Filter Chips */}
        <div
          role="group"
          aria-label="Worktree status filters"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 4,
          }}
        >
          {FILTER_CHIPS.map((chip) => {
            const active = filter === chip.id;
            const count = filterCounts[chip.id];
            const highlightDanger =
              chip.id === 'conflicts' && count > 0 && !active;
            return (
              <button
                key={chip.id}
                type="button"
                data-testid={`radar-filter-${chip.id}`}
                aria-pressed={active}
                onClick={() => setFilter(chip.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 500,
                  cursor: 'pointer',
                  border: active
                    ? '1px solid var(--accent)'
                    : highlightDanger
                      ? '1px solid var(--danger-fg)'
                      : '1px solid var(--border-subtle)',
                  background: active
                    ? 'var(--accent)'
                    : highlightDanger
                      ? 'var(--danger-bg)'
                      : 'var(--bg-surface)',
                  color: active
                    ? '#ffffff'
                    : highlightDanger
                      ? 'var(--danger-fg)'
                      : 'var(--text-secondary)',
                }}
              >
                <span>{chip.label}</span>
                <span
                  className="mono"
                  data-testid={`radar-filter-count-${chip.id}`}
                  style={{
                    fontSize: 10,
                    opacity: active ? 0.92 : 0.78,
                  }}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {error && (
          <div
            role="alert"
            data-testid="radar-error-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '5px 8px',
              borderRadius: 6,
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              fontSize: 11.5,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {error}
            </span>
            <button
              type="button"
              onClick={clearError}
              aria-label="Dismiss error"
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: 'inherit',
                padding: 0,
              }}
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {/* Virtualized Repo & Worktree Tree */}
      <div
        ref={scrollParentRef}
        data-testid="radar-virtual-list"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          position: 'relative',
        }}
      >
        {isEmptyWorkspace ? (
          <div
            data-testid="radar-empty-workspace"
            style={{
              padding: '28px 16px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              color: 'var(--text-secondary)',
            }}
          >
            <FolderSearch size={26} style={{ color: 'var(--text-muted)' }} />
            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
              No workspaces tracked yet
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Add a workspace scan folder or individual Git repository to monitor all
              branches and linked worktrees in real time.
            </div>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="radar-empty-add-btn"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={13} />
              Configure Workspaces
            </button>
          </div>
        ) : virtualRows.length === 0 ? (
          <div
            data-testid="radar-empty-filter"
            style={{
              padding: '24px 16px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            <span>No worktrees match the active filter or search.</span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setFilter('all');
                setQuery('');
              }}
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualItems.map((virtualItem) => {
              const row = virtualRows[virtualItem.index];
              if (!row) return null;

              return (
                <div
                  key={row.key}
                  data-index={virtualItem.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {row.kind === 'root' && (
                    <button
                      type="button"
                      data-testid={`radar-root-${row.rootKey}`}
                      onClick={() => toggleRootCollapsed(row.rootKey)}
                      title={row.path ?? row.label}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '6px 10px 4px',
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: 'var(--text-muted)',
                        fontSize: 11,
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          minWidth: 0,
                          overflow: 'hidden',
                        }}
                      >
                        {row.collapsed ? (
                          <ChevronRight size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )}
                        <Folder size={11} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.label}
                        </span>
                      </span>
                      <span className="mono" style={{ fontSize: 10.5 }}>
                        {row.repoCount}
                      </span>
                    </button>
                  )}

                  {row.kind === 'repo' && (
                    <div
                      data-testid={`radar-repo-${row.repoId}`}
                      style={{
                        padding: '4px 10px 2px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleRepoCollapsed(row.repoId)}
                          title={row.rootPath}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            border: 'none',
                            background: 'transparent',
                            cursor: 'pointer',
                            padding: '2px 0',
                            textAlign: 'left',
                            color: 'var(--text-primary)',
                            fontWeight: 600,
                            fontSize: 12.5,
                          }}
                        >
                          {row.collapsed ? (
                            <ChevronRight
                              size={12}
                              style={{ color: 'var(--text-muted)', flexShrink: 0 }}
                            />
                          ) : (
                            <ChevronDown
                              size={12}
                              style={{ color: 'var(--text-muted)', flexShrink: 0 }}
                            />
                          )}
                          <FolderGit2
                            size={13}
                            style={{
                              color: row.missingOnDisk
                                ? 'var(--danger-fg)'
                                : 'var(--text-secondary)',
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {row.name}
                          </span>
                        </button>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          {row.worktreeCount > 1 && (
                            <span
                              className="badge mono"
                              style={{ fontSize: 10, padding: '0 5px' }}
                              title={`${row.worktreeCount} worktrees`}
                            >
                              {row.worktreeCount} wt
                            </span>
                          )}
                          {row.missingOnDisk && (
                            <span
                              className="badge badge-danger"
                              data-testid={`radar-repo-missing-${row.repoId}`}
                              style={{ fontSize: 10 }}
                            >
                              Missing on Disk
                            </span>
                          )}
                        </div>
                      </div>

                      {row.missingOnDisk && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            paddingLeft: 18,
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-testid={`radar-relocate-open-${row.repoId}`}
                            onClick={() =>
                              handleOpenRelocate(row.repoId, row.rootPath)
                            }
                            style={{ padding: '2px 8px', fontSize: 11 }}
                          >
                            Relocate
                          </button>
                          <button
                            type="button"
                            className="btn"
                            data-testid={`radar-remove-missing-${row.repoId}`}
                            onClick={() => void removeRepo(row.repoId)}
                            style={{
                              padding: '2px 7px',
                              fontSize: 11,
                              color: 'var(--danger-fg)',
                            }}
                          >
                            <Trash2 size={11} />
                            Remove
                          </button>
                        </div>
                      )}

                      {relocatingRepoId === row.repoId && (
                        <form
                          data-testid={`radar-relocate-form-${row.repoId}`}
                          onSubmit={(e) => void handleSubmitRelocate(e, row.repoId)}
                          style={{
                            marginLeft: 14,
                            padding: 8,
                            borderRadius: 7,
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--accent)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <input
                            type="text"
                            data-testid={`radar-relocate-input-${row.repoId}`}
                            aria-label={`New path for ${row.name}`}
                            value={relocateInputPath}
                            onChange={(e) => setRelocateInputPath(e.target.value)}
                            onInput={(e) =>
                              setRelocateInputPath(
                                (e.target as HTMLInputElement).value
                              )
                            }
                            className="mono"
                            placeholder="/new/path/to/repo"
                            style={{
                              width: '100%',
                              padding: '4px 7px',
                              borderRadius: 5,
                              border: '1px solid var(--border-strong)',
                              background: 'var(--bg-app)',
                              fontSize: 11.5,
                            }}
                          />
                          {relocateError && (
                            <span
                              style={{
                                fontSize: 11,
                                color: 'var(--danger-fg)',
                              }}
                            >
                              {relocateError}
                            </span>
                          )}
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="submit"
                              className="btn btn-primary"
                              data-testid={`radar-relocate-submit-${row.repoId}`}
                              disabled={refreshing}
                              style={{ padding: '3px 8px', fontSize: 11 }}
                            >
                              Confirm Relocate
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                setRelocatingRepoId(null);
                                setRelocateError(null);
                              }}
                              style={{ padding: '3px 8px', fontSize: 11 }}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {row.kind === 'worktree' && (
                    <WorktreeRow
                      worktreeId={row.worktreeId}
                      selected={selectedWorktreeId === row.worktreeId}
                      onSelect={onSelectWorktree}
                      onManualRefresh={handleManualRefresh}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Footer Status Strip */}
      <div
        style={{
          padding: '6px 10px',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 11,
          color: 'var(--text-muted)',
        }}
      >
        <span className="mono">
          {repoIds.length} repos · {filterCounts.all} wt
        </span>
        <span>{loading || refreshing ? 'Syncing…' : `${filterCounts.dirty} dirty`}</span>
      </div>

      <WorkspaceSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
