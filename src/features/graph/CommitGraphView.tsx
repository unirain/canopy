import type { GitOpCustomEventDetail } from '../git-ops/GitOpsOverlays';
import { formatAppErrorSummary } from '../../i18n/zhCN';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { GraphRefTree } from './GraphRefTree';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, GitGraph, RefreshCw } from 'lucide-react';
import { patchUiPrefs, readUiPrefs } from '../../utils/uiPrefs';
import { CommitDetailPane } from './CommitDetailPane';
import './graph.css';
import type {
  BranchInfo,
  CommitDetailMeta,
  CommitGraphFilter,
  CommitGraphNode,
  CommitGraphPage,
  WorktreeSummary,
} from '../../types/ipc';
import { CommitGraphCanvas, type CommitGraphCanvasProps } from './CommitGraphCanvas';
import {
  countActiveGraphFilters,
  EMPTY_GRAPH_FILTERS,
  GraphFilterBar,
} from './GraphFilterBar';
import type { GraphFilterValues } from './GraphFilterBar';
import { computeGraphLayout } from './laneLayout';

export const DEFAULT_GRAPH_PAGE_LIMIT = 200;
const FILTER_DEBOUNCE_MS = 100;

export interface CommitGraphViewProps {
  branchPanel?: HTMLElement | null;
  worktree: WorktreeSummary;
  onSelectCommit: (sha: string) => void;
  onExpandWip?: () => void;
}

export function buildCommitGraphFilter(
  values: GraphFilterValues,
  worktreePath: string,
  skip: number,
  limit = DEFAULT_GRAPH_PAGE_LIMIT
): CommitGraphFilter {
  const filter: CommitGraphFilter = { skip, limit };
  const branch = values.branch.trim();
  const author = values.author.trim();
  const message = values.message.trim();
  const path = values.path.trim();

  if (branch) filter.branch = branch;
  if (author) filter.author = author;
  if (message) filter.message = message;
  if (path) filter.path = path;
  // Interpret both calendar boundaries in the user's local timezone, including DST days.
  if (values.fromDate) filter.since = new Date(values.fromDate + 'T00:00:00').getTime() / 1000;
  if (values.toDate) filter.until = new Date(values.toDate + 'T23:59:59').getTime() / 1000;
  if (values.worktreeScope === 'current') {
    filter.worktreePath = worktreePath;
  }
  return filter;
}

const SEPARATOR_WIDTH = 7;

function useGraphSplit() {
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; start: number } | null>(null);
  const [ratio, setRatio] = useState(() => readUiPrefs().graphSplitRatio);
  const [{ width, wide }, setSize] = useState(() => ({
    width: window.innerWidth, wide: window.innerWidth >= 1280,
  }));

  useLayoutEffect(() => {
    const element = host.current!;
    // Entering from the workbench tab should immediately enable DAG navigation.
    element.focus({ preventScroll: true });
    const measure = () => setSize({
      width: element.getBoundingClientRect().width || window.innerWidth,
      wide: window.innerWidth >= 1280,
    });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const available = width - SEPARATOR_WIDTH;
  const min = Math.max(wide ? 260 : 240, Math.ceil(available * 0.28));
  const max = Math.max(min, Math.min(available - (wide ? 360 : 320), Math.floor(available * 0.68)));
  const clamp = (x: number) => Math.max(min, Math.min(max, Math.round(x)));
  const left = clamp(available * ratio);
  const resize = (x: number) => {
    const graphSplitRatio = clamp(x) / available;
    setRatio(graphSplitRatio);
    patchUiPrefs({ graphSplitRatio });
  };

  const separator = (
    <div role="separator" tabIndex={0} className="graph-splitter" data-testid="graph-splitter"
      style={{ width: SEPARATOR_WIDTH }}
      aria-label="调整提交图宽度" aria-orientation="vertical"
      aria-valuenow={left} aria-valuemin={min} aria-valuemax={max}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          resize(left + (event.key === 'ArrowLeft' ? -16 : 16));
        }
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        drag.current = { id: event.pointerId, x: event.clientX, start: left };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event: PointerEvent) => {
        const origin = drag.current;
        if (origin && origin.id === event.pointerId) resize(origin.start + event.clientX - origin.x);
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
    />
  );
  return { host, width, left, separator };
}

export function CommitGraphView(props: CommitGraphViewProps) {
  // Switching repositories discards the former DAG, filters and preview together.
  return <WorktreeGraph key={props.worktree.path} {...props} />;
}

function WorktreeGraph({ worktree, onSelectCommit, onExpandWip, branchPanel }: CommitGraphViewProps) {
  const split = useGraphSplit();
  const [draftFilters, setDraftFilters] =
    useState<GraphFilterValues>(EMPTY_GRAPH_FILTERS);
  const [appliedFilters, setAppliedFilters] =
    useState<GraphFilterValues>(EMPTY_GRAPH_FILTERS);
  const [nodes, setNodes] = useState<CommitGraphNode[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextSkip, setNextSkip] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [detachedSha, setDetachedSha] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [compactHistory, setCompactHistory] = useState(() => readUiPrefs().compactHistory);
  const [tags, setTags] = useState<string[]>();
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const openingClick = useRef<CommitGraphNode | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);
  // Scroll events can arrive together before React commits the loading state.
  const loadingPage = useRef(false);

  // Cleanup debounce timer on unmount.
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  // Load branch metadata for datalist autocomplete and local/remote ref pill styling.
  useEffect(() => {
    let cancelled = false;
    invoke<BranchInfo[]>('list_branches', { worktreePath: worktree.path })
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setBranches(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBranches([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [worktree.path, worktree.branch, worktree.headShortSha, refreshTick]);

  // Fetch initial page whenever worktree, applied filters, or refreshTick changes.
  useEffect(() => {
    const reqId = ++requestIdRef.current;
    const filter = buildCommitGraphFilter(
      appliedFilters,
      worktree.path,
      0,
      DEFAULT_GRAPH_PAGE_LIMIT
    );

    loadingPage.current = false;
    setIsLoading(true);
    setIsLoadingMore(false);
    setError(null);

    invoke<CommitGraphPage>('get_commit_graph', {
      worktreePath: worktree.path,
      filter,
    })
      .then((page) => {
        if (requestIdRef.current !== reqId) return;
        const loaded = page?.nodes ?? [];
        setNodes(loaded);
        setTags(page?.tags);
        const skip = page?.nextSkip ?? loaded.filter(n => !n.isWip).length;
        setHasMore(Boolean(page?.hasMore) && skip > 0);
        setNextSkip(skip);
        setSelectedSha((prev) => {
          if (prev && loaded.some((n) => n.sha === prev)) {
            return prev;
          }
          const headNode = loaded.find((n) => n.isHead);
          return headNode?.sha ?? loaded[0]?.sha ?? null;
        });
      })
      .catch((err) => {
        if (requestIdRef.current !== reqId) return;
        setError(formatAppErrorSummary(err));
        setNodes([]);
        setSelectedSha(null);
        setHasMore(false);
        setNextSkip(0);
      })
      .finally(() => {
        if (requestIdRef.current === reqId) {
          setIsLoading(false);
        }
      });
    return () => { requestIdRef.current = reqId + 1; };
  }, [worktree.path, worktree.branch, worktree.headShortSha, appliedFilters, refreshTick]);

  const handleFilterChange = useCallback(
    (next: GraphFilterValues, immediate = false) => {
      setDraftFilters(next);
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (immediate) {
        setAppliedFilters(next);
      } else {
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          setAppliedFilters(next);
        }, FILTER_DEBOUNCE_MS);
      }
    },
    []
  );

  const handleClearFilters = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setDraftFilters(EMPTY_GRAPH_FILTERS);
    setAppliedFilters(EMPTY_GRAPH_FILTERS);
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const handleLoadMore = useCallback(() => {
    if (isLoading || isLoadingMore || loadingPage.current || !hasMore) return;
    loadingPage.current = true;
    const reqId = requestIdRef.current;
    const filter = buildCommitGraphFilter(
      appliedFilters,
      worktree.path,
      nextSkip,
      DEFAULT_GRAPH_PAGE_LIMIT
    );

    setIsLoadingMore(true);
    setError(null);

    invoke<CommitGraphPage>('get_commit_graph', {
      worktreePath: worktree.path,
      filter,
    })
      .then((page) => {
        if (requestIdRef.current !== reqId) return;
        const incoming = page?.nodes ?? [];
        setNodes((prev) => {
          const seen = new Set(prev.map((n) => n.sha));
          const merged = prev.slice();
          for (const node of incoming) {
            if (!seen.has(node.sha)) {
              seen.add(node.sha);
              merged.push(node);
            }
          }
          return merged;
        });
        const skip = page?.nextSkip ?? nextSkip + incoming.filter(n => !n.isWip).length;
        setHasMore(Boolean(page?.hasMore) && skip > nextSkip);
        setNextSkip(skip);
      })
      .catch((err) => {
        if (requestIdRef.current !== reqId) return;
        setError(formatAppErrorSummary(err));
      })
      .finally(() => {
        if (requestIdRef.current === reqId) {
          loadingPage.current = false;
          setIsLoadingMore(false);
        }
      });
  }, [appliedFilters, hasMore, isLoading, isLoadingMore, nextSkip, worktree.path]);

  const { insertions, deletions, dirtyFileCount } = worktree;
  const layout = useMemo(() => computeGraphLayout(nodes.map(node => node.isWip
    ? { ...node, changes: { insertions, deletions, files: dirtyFileCount } }
    : node)), [nodes, insertions, deletions, dirtyFileCount]);

  const remoteBranchNames = useMemo(() => {
    const set = new Set<string>();
    for (const b of branches) {
      if (b.isRemote) {
        set.add(b.name);
      }
    }
    return set;
  }, [branches]);

  const availableBranchNames = useMemo(() => {
    const set = new Set<string>();
    for (const b of branches) {
      set.add(b.name);
    }
    for (const n of nodes) {
      for (const r of n.refs) {
        if (r !== 'HEAD' && r !== 'WIP' && !r.startsWith('tag: ')) {
          set.add(r);
        }
      }
    }
    return Array.from(set);
  }, [branches, nodes]);

  // An inspected parent may enter the loaded page after clearing filters or paginating.
  const inspectedSha = detachedSha ?? selectedSha;
  const inspectedNode = nodes.find(n => n.sha === inspectedSha);
  const selectedNode = inspectedNode ?? nodes.find(n => n.sha === selectedSha);
  const showDetail = detailOpen && !!inspectedSha;
  const masterWidth = showDetail ? split.left : split.width;

  const hasWip = useMemo(() => nodes.some((n) => n.isWip), [nodes]);
  const activeFilterCount = countActiveGraphFilters(appliedFilters);
  // An off-branch parent needs all refs, even when the toolbar is at its HEAD default.
  const canExpandHistory = activeFilterCount > 0 || appliedFilters.worktreeScope === 'current';

  const handleSelectRow = useCallback<CommitGraphCanvasProps['onSelectRow']>((node, preview) => {
    setDetachedSha(null);
    setSelectedSha(node.sha);
    // Initial focus and arrow-key navigation should leave a collapsed graph full width.
    if (preview && !showDetail) {
      if (preview === 'click') openingClick.current = node;
      setDetailOpen(true);
    }
  }, [showDetail]);

  const toggleDetail = () => {
    setDetailOpen(!showDetail);
    // Both the open and close buttons unmount, so return keyboard control to the graph.
    const graph = split.host.current;
    const row = graph?.querySelector<HTMLElement>('[data-commit-sha][data-selected="true"]');
    (row ?? graph)?.focus({ preventScroll: true });
  };

  const inspectCommit = (sha: string) => {
    const node = nodes.find(n => n.sha === sha);
    if (node) handleSelectRow(node);
    else setDetachedSha(sha);
  };

  const handleActivateNode = useCallback((node: CommitGraphNode) => {
    if (node.isWip) onExpandWip?.();
    else onSelectCommit(node.sha);
  }, [onExpandWip, onSelectCommit]);

  function handleClickCapture(event: MouseEvent<HTMLDivElement>) {
    // Opening the pane can put its controls or a different row under the second click.
    const first = openingClick.current;
    openingClick.current = null;
    if (!first || event.detail !== 2 || (event.target as Element).closest('dialog') ||
        !event.currentTarget.contains(event.target as Node)) return;
    const target = (event.target as Element).closest<HTMLElement>('button,[data-commit-sha]');
    if (target?.dataset.commitSha === first.sha) return; // Normal row double-click.
    event.preventDefault();
    event.stopPropagation();
    handleActivateNode(first);
  }

  const handleRevert = useCallback((node: Pick<CommitDetailMeta, 'sha' | 'subject'>) => {
    const detail: GitOpCustomEventDetail = {
      type: 'revert_commit', worktreePath: worktree.path, repoName: worktree.repoName,
      sha: node.sha, subject: node.subject,
    };
    window.dispatchEvent(new window.CustomEvent('wa-diff:git-op', { detail }));
  }, [worktree.path, worktree.repoName]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        (event.target as Element).closest('input,textarea,select,button,summary,[role="separator"]')) return;
    const { key } = event;
    const step = key === 'ArrowDown' || key === 'j' ? 1 : key === 'ArrowUp' || key === 'k' ? -1 : 0;
    if (step && nodes.length) {
      event.preventDefault();
      const index = selectedNode ? nodes.indexOf(selectedNode) : -1;
      handleSelectRow(nodes[Math.max(0, Math.min(index + step, nodes.length - 1))]);
    } else if (key === 'Enter' && selectedNode) {
      event.preventDefault();
      handleActivateNode(selectedNode);
    }
  }

  return (
    <div ref={split.host} tabIndex={-1} className="graph-split" data-testid="commit-graph-view"
      onKeyDown={handleKeyDown} onClickCapture={handleClickCapture}>
      {branchPanel && createPortal(
        <GraphRefTree worktree={worktree} branches={branches} tags={tags} isLoading={isLoading} onRefresh={handleRefresh}
          values={draftFilters} onChange={handleFilterChange} />, branchPanel)}
      <section className="graph-master" data-testid="graph-master-pane" style={{ width: masterWidth }}>
        <GraphFilterBar
          worktree={worktree}
          values={draftFilters}
          availableBranches={availableBranchNames}
          branches={branches}
          hasWip={hasWip}
          isLoading={isLoading}
          onChange={handleFilterChange}
          onClear={handleClearFilters}
          onRefresh={handleRefresh}
          compact={compactHistory}
          onToggleCompact={() => {
            setCompactHistory(!compactHistory);
            patchUiPrefs({ compactHistory: !compactHistory });
          }}
          onOpenDetail={!showDetail && inspectedSha ? toggleDetail : undefined}
        />

        {error && (
          <div
            role="alert"
            data-testid="graph-error-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 14px',
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 12,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={14} />
              {error}
            </span>
            <button
              type="button"
              className="btn"
              onClick={nodes.length ? handleLoadMore : handleRefresh}
              style={{ height: 22, padding: '0 8px', fontSize: 11 }}
            >
              <RefreshCw size={11} />
              重试
            </button>
          </div>
        )}

        {isLoading && nodes.length === 0 && (
          <div
            data-testid="graph-loading-state"
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              color: 'var(--text-muted)',
              fontSize: 12.5,
            }}
          >
            <GitGraph size={16} />
            正在载入提交图…
          </div>
        )}
        {!isLoading && !error && nodes.length === 0 && (
          <div
            data-testid="graph-empty-state"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: 24,
              color: 'var(--text-muted)',
              textAlign: 'center',
            }}
          >
            <GitGraph size={26} style={{ opacity: 0.45 }} />
            <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: 13 }}>
              {activeFilterCount > 0
                ? '没有匹配的提交'
                : '仓库还没有提交'}
            </div>
            <div style={{ fontSize: 12, maxWidth: 380 }}>
              {activeFilterCount > 0
                ? '请放宽或清除筛选条件。'
                : '首次 Commit 后即可查看提交图。'}
            </div>
            {activeFilterCount > 0 && (
              <button
                type="button"
                className="btn"
                onClick={handleClearFilters}
                style={{ marginTop: 4 }}
              >
                清空筛选
              </button>
            )}
          </div>
        )}
        {nodes.length > 0 && (
          <CommitGraphCanvas
            paneWidth={masterWidth}
            compact={compactHistory}
            layout={layout}
            selectedSha={selectedNode?.sha ?? null}
            remoteBranchNames={remoteBranchNames}
            hasMore={hasMore}
            isLoading={isLoading}
            isLoadingMore={isLoadingMore}
            onSelectRow={handleSelectRow}
            onActivateNode={handleActivateNode}
            onRevert={handleRevert}
            onLoadMore={error ? undefined : handleLoadMore}
          />
        )}
      </section>
      {showDetail && (
        <>
          {split.separator}
          <CommitDetailPane
            worktree={worktree}
            sha={inspectedSha}
            node={inspectedNode}
            refreshTick={refreshTick}
            onClose={toggleDetail}
            onInspect={inspectCommit}
            onReturn={selectedNode ? () => handleSelectRow(selectedNode) : undefined}
            onClearFilters={canExpandHistory
              ? () => handleFilterChange({ ...EMPTY_GRAPH_FILTERS, worktreeScope: 'all' }, true)
              : undefined}
            onExpandCommit={onSelectCommit}
            onExpandWip={onExpandWip}
            onRevert={handleRevert}
          />
        </>
      )}
    </div>
  );
}
