import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle, ChevronDown, FolderSearch, GitBranch, Inbox, Plus, RefreshCw,
  Search, Settings, Trash2, X,
} from 'lucide-react';
import { zhCN } from '../../i18n/zhCN';
import type { WorktreeSummary } from '../../types/ipc';
import {
  buildRadarRows, hasActiveConflict, isTauriRuntime, useRadarStore,
  type NormalizedRepo, type WorktreeChangedPayload,
} from './radarStore';
import { PreferencesModal } from './PreferencesModal';
import { RadarOverlays } from './IntakeConfirmSheet';
import './radar.css';

export interface RadarSidebarProps {
  selectedWorktreeId: string | null;
  onSelectWorktree: (wt: WorktreeSummary) => void;
  onSelectAllDirty: () => void;
  refreshNonce: number;
  managed?: boolean;
  onOpenPreferences?: () => void;
}

export function useRadarWorkspace(refreshNonce: number, enabled = true) {
  const lastRefresh = useRef(refreshNonce);
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;
    const { loadWorkspace, refreshWorkspace, applyWorktreeUpdate, reportError } = useRadarStore.getState();
    void loadWorkspace();
    let active = true;
    let overflowTimer: ReturnType<typeof setTimeout>;
    const subscription = listen<WorktreeChangedPayload>('worktree-changed', ({ payload }) => {
      if (!active) return;
      if (!payload.isOverflowRescan && payload.worktree &&
          useRadarStore.getState().byWorktreeId[payload.worktree.id]?.path === payload.worktree.path) {
        applyWorktreeUpdate(payload.worktree);
      } else {
        clearTimeout(overflowTimer);
        overflowTimer = setTimeout(() => void refreshWorkspace(), 120);
      }
    }).catch(reportError);
    return () => {
      active = false;
      clearTimeout(overflowTimer);
      void subscription.then((stop) => stop?.());
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled && refreshNonce !== lastRefresh.current) void useRadarStore.getState().refreshWorkspace();
    lastRefresh.current = refreshNonce;
  }, [enabled, refreshNonce]);
}

const WorktreeRow = memo(function WorktreeRow({ wt, selected, onSelect }: {
  wt: WorktreeSummary;
  selected: boolean;
  onSelect: (tree: WorktreeSummary) => void;
}) {
  const notes = wt.openNoteCount + wt.outdatedNoteCount;
  const conflict = hasActiveConflict(wt);
  const refLabel = wt.branch || wt.headShortSha || 'HEAD';
  const manual = !wt.isLocalVolume || wt.manualRefreshOnly;
  const refresh = useRadarStore((s) => s.refreshWorkspace);
  const refreshing = useRadarStore((s) => s.refreshing);
  const conflicts = wt.conflictState.readyToComplete
    ? '冲突已解决，等待完成' : `存在冲突（${wt.conflictState.conflictedFiles.length}）`;
  return (
    <div className="radar-tree-row" data-active={selected}>
      <button className="radar-tree-main" data-testid={`radar-worktree-${wt.id}`} aria-current={selected}
        title={`${wt.path}\n${refLabel}`} onClick={() => onSelect(wt)}>
        <span className="radar-tree-id">
          <span className="radar-ellipsis">{wt.repoName}</span>
          {conflict && <span className="radar-dot conflict" role="img" title={conflicts} aria-label={conflicts}
            data-testid={`radar-conflict-badge-${wt.id}`} />}
          {notes > 0 && <span className="radar-dot" role="img" aria-label={`${notes} 条批注`}
            title={`${wt.openNoteCount} 条待处理批注，${wt.outdatedNoteCount} 条已过期`}
            data-testid={`radar-notes-badge-${wt.id}`} />}
        </span>
        <span className="radar-tree-info mono">
          <GitBranch size={11} />
          <span className="radar-ellipsis"><bdi>{refLabel}</bdi></span>
          {wt.insertions > 0 && <span className="radar-plus">+{wt.insertions}</span>}
          {wt.deletions > 0 && <span className="radar-minus">−{wt.deletions}</span>}
          {wt.ahead > 0 && <span>↑{wt.ahead}</span>}
          {wt.behind > 0 && <span>↓{wt.behind}</span>}
        </span>
        {wt.dirtyFileCount > 0 && <span className="radar-count" data-testid={`radar-dirty-badge-${wt.id}`}
          title={`${wt.dirtyFileCount} 个改动文件`}>{wt.dirtyFileCount}</span>}
      </button>
      {manual && <button className="radar-icon" data-testid={`radar-manual-refresh-${wt.id}`}
        title="非本地卷不支持自动监控，点按手动刷新" aria-label={`手动刷新 ${wt.name}`}
        disabled={refreshing} onClick={refresh}><RefreshCw size={13} /></button>}
    </div>
  );
});

function MissingRow({ repo }: { repo: NormalizedRepo }) {
  const [top, setTop] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const { pickFolderForRelocate, removeRepo } = useRadarStore.getState();
  useEffect(() => {
    if (top === null) return;
    const close = () => setTop(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const outside = (e: Event) => { if (!host.current?.contains(e.target as Node)) close(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('scroll', close, true);
    };
  }, [top]);
  return (
    <div ref={host} data-testid={`radar-repo-missing-${repo.id}`}>
      <button className="radar-missing" data-testid={`radar-relocate-open-${repo.id}`} title={repo.rootPath}
        aria-expanded={top !== null} onClick={({ currentTarget }) => {
          const box = currentTarget.getBoundingClientRect();
          setTop(top === null ? (box.bottom + 90 > window.innerHeight ? box.top - 80 : box.bottom) : null);
        }}>
        <AlertTriangle size={13} /><span className="radar-ellipsis">{repo.name}</span>找不到仓库<ChevronDown size={12} />
      </button>
      {top !== null && <div className="radar-popover radar-missing-menu" style={{ top }}>
        <button data-testid={`radar-relocate-submit-${repo.id}`} onClick={() => {
          setTop(null);
          void pickFolderForRelocate(repo.id);
        }}><FolderSearch size={14} />重新定位…</button>
        <button data-testid={`radar-remove-missing-${repo.id}`} onClick={() => {
          setTop(null);
          void removeRepo(repo.id);
        }}><Trash2 size={14} />移除</button>
      </div>}
    </div>
  );
}

export function RadarSidebar({
  selectedWorktreeId, onSelectWorktree, onSelectAllDirty, refreshNonce, onOpenPreferences, managed = false,
}: RadarSidebarProps) {
  useRadarWorkspace(refreshNonce, !managed);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const repoIds = useRadarStore((s) => s.repoIds);
  const reposById = useRadarStore((s) => s.reposById);
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);
  const filter = useRadarStore((s) => s.filter);
  const query = useRadarStore((s) => s.query);
  const busy = useRadarStore((s) => s.intakeBusy);
  const { setFilter, setQuery, pickFoldersForIntake } = useRadarStore.getState();
  const rows = useMemo(() => buildRadarRows({ repoIds, reposById, byWorktreeId }, filter, query),
    [repoIds, reposById, byWorktreeId, filter, query]);
  const count = Object.values(byWorktreeId).reduce((sum, wt) => sum + (wt.missingOnDisk ? 0 : wt.dirtyFileCount), 0);
  const list = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: (i) => rows[i].kind === 'missing' ? 36 : 52,
    getItemKey: (i) => {
      const row = rows[i];
      return row.kind === 'missing' ? row.repo.id : row.wt.id;
    },
    overscan: 5,
    enabled: rows.length > 60,
  });
  const items = virtual.getVirtualItems();
  const renderRow = (row: typeof rows[number]) => row.kind === 'missing'
    ? <MissingRow key={row.repo.id} repo={row.repo} />
    : <WorktreeRow key={row.wt.id} wt={row.wt} onSelect={onSelectWorktree} selected={row.wt.id === selectedWorktreeId} />;

  return (
    <>
    <nav className="radar" data-testid="radar-sidebar" aria-label="仓库与 Worktree">
      <button className="radar-inbox" aria-current={selectedWorktreeId === null}
        data-testid="radar-all-dirty-btn" onClick={onSelectAllDirty} title="待审改动 (⌘1)">
        <Inbox size={16} />{zhCN.inbox}<span className="radar-count" data-testid="radar-all-dirty-count">{count}</span>
      </button>
      <div className="radar-search-row">
        <label className="radar-search">
          <Search size={13} />
          <input data-testid="radar-search-input" placeholder="搜索仓库或分支" aria-label="搜索仓库或分支"
            value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
          {query && <button className="radar-icon" data-testid="radar-search-clear" aria-label="清除搜索"
            onClick={() => setQuery('')}><X size={12} /></button>}
        </label>
        <button className="radar-icon" data-testid="radar-add-btn" title={`${zhCN.intake} (⌘O)`}
          aria-label={zhCN.intake} onClick={pickFoldersForIntake} disabled={busy}><Plus size={17} /></button>
      </div>
      <div className="radar-segment">
        {(['pending', 'all'] as const).map((key) => (
          <button key={key} data-testid={`radar-filter-${key}`} aria-pressed={filter === key}
            onClick={() => setFilter(key)}>{zhCN[key]}</button>
        ))}
      </div>
      <div ref={list} className="radar-rows" data-testid="radar-virtual-list">
        {items.length ? (
          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {items.map(({ index, start, size, key }) => (
              <div key={String(key)} style={{ position: 'absolute', top: start, height: size, width: '100%' }}>
                {renderRow(rows[index])}
              </div>
            ))}
          </div>
        ) : rows.map(renderRow)}
        {!rows.length && <p data-testid="radar-empty-filter">{query ? '没有匹配的仓库' : '暂无待处理事项'}</p>}
      </div>
      <footer><button data-testid="radar-settings-btn" onClick={onOpenPreferences ?? (() => setSettingsOpen(true))}
        title="偏好设置 (⌘,)"><Settings size={15} />设置</button></footer>
    </nav>
    {settingsOpen && <PreferencesModal initialTab="repos" onClose={() => setSettingsOpen(false)} />}
    {!managed && <RadarOverlays onSelectWorktree={onSelectWorktree} onSelectAllDirty={onSelectAllDirty} />}
    </>
  );
}
