import { useBlameStore } from '../../components/diff/blameStore';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle, ChevronDown, ChevronRight, FolderSearch, Funnel, GitBranch, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw,
  Search, Settings, Trash2, X,
} from 'lucide-react';
import { RepoGlyph } from '../../components/RepoGlyph';
import { patchUiPrefs, readUiPrefs } from '../../utils/uiPrefs';
import { Popover } from '../diff/Popover';
import { zhCN } from '../../i18n/zhCN';
import type { WorktreeSummary } from '../../types/ipc';
import {
  buildRadarTreeRows, hasActiveConflict, isTauriRuntime, useRadarStore,
  type NormalizedRepo, type RadarTreeRow, type WorktreeChangedPayload,
} from './radarStore';
import { PreferencesModal } from './PreferencesModal';
import { RadarOverlays } from './IntakeConfirmSheet';
import './radar.css';

export interface RadarSidebarProps {
  selectedWorktreeId: string | null;
  onSelectWorktree: (wt: WorktreeSummary) => void;
  refreshNonce: number;
  managed?: boolean;
  branchPanelRef?: (element: HTMLDivElement | null) => void;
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
        useBlameStore.getState().evictWorkingTree(payload.worktree.path);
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

const compactCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 });

function ProjectRow({ row, searching, selected }: {
  row: Extract<RadarTreeRow, { kind: 'project' }>;
  searching: boolean;
  selected: boolean;
}) {
  const { repo, collapsed, dirtyFiles, conflicts, notes } = row;
  const toggle = useRadarStore(s => s.toggleRepoCollapsed);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <button className="radar-project" data-testid={`radar-project-${repo.id}`} aria-expanded={!collapsed}
      data-active={collapsed && selected} disabled={searching || !repo.worktreeIds.length}
      title={searching ? `${repo.rootPath}\n搜索时自动展开` : repo.rootPath} onClick={() => toggle(repo.id)}>
      <Chevron size={14} />
      <RepoGlyph name={repo.name} />
      <span className="radar-ellipsis">{repo.name}</span>
      {collapsed && <>
        {conflicts > 0 && <span className="radar-dot conflict" role="img" title={`${conflicts} 个 Worktree 存在冲突`}
          aria-label={`${conflicts} 个 Worktree 存在冲突`} />}
        {notes > 0 && <span className="radar-dot" role="img" title={`${notes} 条批注`} aria-label={`${notes} 条批注`} />}
        {dirtyFiles > 0 && <span className="radar-count" title={`${dirtyFiles} 个改动文件`}>
          {compactCount.format(dirtyFiles)}
        </span>}
      </>}
    </button>
  );
}

function rowLayout(wt: WorktreeSummary) {
  // Allow a sign and a gap per counter. Reserve a separate line for a linked
  // folder if the counters would squeeze it out at the minimum sidebar width.
  const units = [wt.insertions, wt.deletions, wt.ahead, wt.behind]
    .reduce((sum, n) => n > 0 ? sum + compactCount.format(n).length + 2 : sum, 0);
  if (units > 15) return 'dense';
  return !wt.isMain || units ? 'detail' : 'compact';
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
  const layout = rowLayout(wt);
  const refresh = useRadarStore((s) => s.refreshWorkspace);
  const refreshing = useRadarStore((s) => s.refreshing);
  const conflicts = wt.conflictState.readyToComplete
    ? '冲突已解决，等待完成' : `存在冲突（${wt.conflictState.conflictedFiles.length}）`;
  return (
    <div className="radar-tree-row" data-active={selected} data-layout={layout}>
      <button className="radar-tree-main" data-testid={`radar-worktree-${wt.id}`} aria-current={selected}
        title={`${wt.path}\n${refLabel}`} disabled={wt.missingOnDisk} onClick={() => onSelect(wt)}>
        <span className="radar-tree-id">
          <GitBranch size={12} />
          <span className="radar-ellipsis mono"><bdi>{refLabel}</bdi></span>
          {wt.missingOnDisk && <AlertTriangle size={13} className="radar-warning" aria-label="找不到 Worktree" />}
          {conflict && <span className="radar-dot conflict" role="img" title={conflicts} aria-label={conflicts}
            data-testid={`radar-conflict-badge-${wt.id}`} />}
          {notes > 0 && <span className="radar-dot" role="img" aria-label={`${notes} 条批注`}
            title={`${wt.openNoteCount} 条待处理批注，${wt.outdatedNoteCount} 条已过期`}
            data-testid={`radar-notes-badge-${wt.id}`} />}
          {wt.dirtyFileCount > 0 && <span className="radar-count" data-testid={`radar-dirty-badge-${wt.id}`}
            title={`${wt.dirtyFileCount} 个改动文件`}>{compactCount.format(wt.dirtyFileCount)}</span>}
        </span>
        {layout !== 'compact' && <span className="radar-tree-info">
          {!wt.isMain && <span className="radar-ellipsis" title={wt.path}>{wt.name}</span>}
          {wt.insertions > 0 && <span className="radar-plus" title={`+${wt.insertions}`}>+{compactCount.format(wt.insertions)}</span>}
          {wt.deletions > 0 && <span className="radar-minus" title={`−${wt.deletions}`}>−{compactCount.format(wt.deletions)}</span>}
          {wt.ahead > 0 && <span title={`↑${wt.ahead}`}>↑{compactCount.format(wt.ahead)}</span>}
          {wt.behind > 0 && <span title={`↓${wt.behind}`}>↓{compactCount.format(wt.behind)}</span>}
        </span>}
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
    <div ref={host} className="radar-missing-host" data-testid={`radar-repo-missing-${repo.id}`}>
      <button className="radar-missing" data-testid={`radar-relocate-open-${repo.id}`} title={repo.rootPath}
        aria-expanded={top !== null} onClick={({ currentTarget }) => {
          const box = currentTarget.getBoundingClientRect();
          setTop(top === null ? (box.bottom + 90 > window.innerHeight ? box.top - 80 : box.bottom) : null);
        }}>
        <RepoGlyph name={repo.name} /><AlertTriangle size={13} /><span className="radar-ellipsis">{repo.name}</span>找不到仓库<ChevronDown size={12} />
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

function CompactRepository({ row, worktrees, selectedWorktreeId, onSelectWorktree, expand }: {
  row: Exclude<RadarTreeRow, { kind: 'worktree' }>;
  worktrees: WorktreeSummary[];
  expand: () => void;
} & Pick<RadarSidebarProps, 'selectedWorktreeId' | 'onSelectWorktree'>) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { repo } = row;
  const selected = !!selectedWorktreeId && repo.worktreeIds.includes(selectedWorktreeId);
  const warning = row.kind === 'missing' || row.conflicts > 0 || !worktrees.length;
  const hint = [repo.name, repo.rootPath, ...worktrees.map(wt => wt.branch || wt.headShortSha || 'HEAD')].join('\n');
  return <>
    <button className="radar-shortcut" data-testid={'radar-repo-' + repo.id} aria-label={repo.name}
      aria-current={selected} title={hint} aria-expanded={worktrees.length > 1 ? !!anchor : undefined}
      onClick={e => {
        if (!worktrees.length || row.kind === 'missing') expand();
        else if (worktrees.length === 1) {
          if (selected) expand();
          else onSelectWorktree(worktrees[0]);
        } else setAnchor(anchor ? null : e.currentTarget);
      }}>
      <RepoGlyph name={repo.name} />
      {warning ? <span className="radar-dot conflict" /> : (row.dirtyFiles > 0 || row.notes > 0) && <span className="radar-dot" />}
    </button>
    {anchor && <Popover anchor={anchor} label={repo.name} onClose={() => setAnchor(null)}>
      {worktrees.map(wt => <button key={wt.id} aria-pressed={selectedWorktreeId === wt.id}
        title={wt.path} onClick={() => { setAnchor(null); onSelectWorktree(wt); }}>
        <GitBranch size={13} /><span className="wb-truncate">{wt.branch || wt.headShortSha || 'HEAD'} · {wt.name}</span>
      </button>)}
    </Popover>}
  </>;
}

function rowHeight(row: RadarTreeRow) {
  if (row.kind === 'missing') return 34;
  if (row.kind === 'project') return 30;
  const layout = rowLayout(row.wt);
  if (layout === 'dense' && !row.wt.isMain) return 60;
  return layout === 'compact' ? 30 : 44;
}

function rowKey(row: RadarTreeRow) {
  return row.kind === 'worktree' ? `worktree:${row.wt.id}` : `${row.kind}:${row.repo.id}`;
}

export function RadarSidebar({
  selectedWorktreeId, onSelectWorktree, refreshNonce, onOpenPreferences, branchPanelRef, managed = false,
}: RadarSidebarProps) {
  useRadarWorkspace(refreshNonce, !managed);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [compact, setCompact] = useState(() => readUiPrefs().sidebarCollapsed);
  const toggleCompact = () => {
    patchUiPrefs({ sidebarCollapsed: !compact });
    setCompact(!compact);
  };
  const repoIds = useRadarStore((s) => s.repoIds);
  const reposById = useRadarStore((s) => s.reposById);
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);
  const dirtyOnly = useRadarStore((s) => s.dirtyOnly);
  const collapsedRepoIds = useRadarStore((s) => s.collapsedRepoIds);
  const query = useRadarStore((s) => s.query);
  const busy = useRadarStore((s) => s.intakeBusy);
  const { toggleDirtyOnly, setQuery, pickFoldersForIntake } = useRadarStore.getState();
  const searching = !!query.trim();
  const { rows, choices } = useMemo(() => {
    const all = buildRadarTreeRows({ repoIds, reposById, byWorktreeId, dirtyOnly,
      collapsedRepoIds: compact ? [] : collapsedRepoIds, query });
    const choices = new Map<string, WorktreeSummary[]>();
    if (!compact) return { rows: all, choices };
    const rows = all.filter(row => {
      if (row.kind !== 'worktree') {
        choices.set(row.repo.id, []);
        return true;
      }
      if (!row.wt.missingOnDisk) choices.get(row.repo.id)?.push(row.wt);
      return false;
    });
    return { rows, choices };
  }, [repoIds, reposById, byWorktreeId, dirtyOnly, collapsedRepoIds, query, compact]);
  const list = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: (i) => compact ? 38 : rowHeight(rows[i]),
    getItemKey: (i) => compact ? 'icon:' + rows[i].repo.id : rowKey(rows[i]),
    overscan: 5,
    enabled: rows.length > 60,
  });
  const items = virtual.getVirtualItems();
  const renderRow = (row: RadarTreeRow) => {
    if (compact && row.kind !== 'worktree') return <CompactRepository row={row} expand={toggleCompact}
      worktrees={choices.get(row.repo.id) ?? []} selectedWorktreeId={selectedWorktreeId} onSelectWorktree={onSelectWorktree} />;
    if (row.kind === 'missing') return <MissingRow repo={row.repo} />;
    if (row.kind === 'project') return <ProjectRow row={row} searching={searching}
      selected={!!selectedWorktreeId && row.repo.worktreeIds.includes(selectedWorktreeId)} />;
    return <WorktreeRow wt={row.wt} onSelect={onSelectWorktree} selected={row.wt.id === selectedWorktreeId} />;
  };

  return (
    <>
    <nav className={compact ? 'radar radar-compact' : 'radar'} data-testid="radar-sidebar" aria-label="仓库与 Worktree">
      <div className="radar-search-row">
        <button className="radar-icon" data-testid={compact ? 'radar-expand' : 'radar-collapse'}
          title={compact ? zhCN.expandRepos : zhCN.collapseRepos} aria-label={compact ? zhCN.expandRepos : zhCN.collapseRepos}
          aria-expanded={!compact} onClick={toggleCompact}>
          {compact ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
        {!compact && <div className="radar-search">
          <Search size={13} />
          <input data-testid="radar-search-input" placeholder="仓库或分支" aria-label="搜索仓库或分支"
            value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
          {query && <button className="radar-icon" data-testid="radar-search-clear" aria-label="清除搜索"
            onClick={() => setQuery('')}><X size={12} /></button>}
        </div>}
        <button className="radar-icon" data-testid="radar-dirty-only-btn" aria-label={zhCN.dirtyOnly}
          title={`${zhCN.dirtyOnly} (⌘1)\n显示有未提交改动、冲突、待处理或已过期批注、未推送提交或磁盘上找不到的仓库和 Worktree`}
          aria-pressed={dirtyOnly} onClick={toggleDirtyOnly}><Funnel size={15} /></button>
        <button className="radar-icon" data-testid="radar-add-btn" title={`${zhCN.intake} (⌘O)`}
          aria-label={zhCN.intake} onClick={pickFoldersForIntake} disabled={busy}><Plus size={17} /></button>
      </div>
      <div key={String(compact)} ref={list} className="radar-rows" data-testid="radar-virtual-list">
        {items.length ? (
          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {items.map(({ index, start, size, key }) => (
              <div key={String(key)} style={{ position: 'absolute', top: start, height: size, width: '100%' }}>
                {renderRow(rows[index])}
              </div>
            ))}
          </div>
        ) : rows.map(row => <div key={rowKey(row)} style={{ height: compact ? 38 : rowHeight(row) }}>{renderRow(row)}</div>)}
        {!rows.length && <p data-testid="radar-empty-filter">
          {compact ? '—' : searching ? '没有匹配的仓库' : dirtyOnly ? '暂无有改动的仓库' : '暂无仓库'}
        </p>}
      </div>
      {branchPanelRef && !compact && <div className="radar-refs" ref={branchPanelRef} />}
      <footer><button data-testid="radar-settings-btn" aria-label="设置" onClick={onOpenPreferences ?? (() => setSettingsOpen(true))}
        title="偏好设置 (⌘,)"><Settings size={15} />{!compact && '设置'}</button></footer>
    </nav>
    {settingsOpen && <PreferencesModal initialTab="repos" onClose={() => setSettingsOpen(false)} />}
    {!managed && <RadarOverlays onSelectWorktree={onSelectWorktree} selectedWorktreeId={selectedWorktreeId} />}
    </>
  );
}
