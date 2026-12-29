import type { GitOpCustomEventDetail } from '../git-ops/GitOpsOverlays';
import { formatAppErrorSummary } from '../../i18n/zhCN';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  Check,
  Copy,
  FileDiff,
  GitCommitHorizontal,
  GitFork,
  GitGraph,
  GitMerge,
  RefreshCw,
} from 'lucide-react';
import type {
  BranchInfo,
  CommitGraphFilter,
  CommitGraphNode,
  CommitGraphPage,
  WorktreeSummary,
} from '../../types/ipc';
import { CommitGraphCanvas } from './CommitGraphCanvas';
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
  worktree: WorktreeSummary;
  onSelectCommit: (sha: string) => void;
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
  if (values.worktreeScope === 'current') {
    filter.worktreePath = worktreePath;
  }
  return filter;
}

const formatErrorMessage = formatAppErrorSummary;

function isInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON';
}

export function CommitGraphView({
  worktree,
  onSelectCommit,
}: CommitGraphViewProps) {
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
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);
  const prevWorktreePathRef = useRef(worktree.path);

  // Reset filters cleanly if user switches to a different worktree/repository.
  useEffect(() => {
    if (prevWorktreePathRef.current !== worktree.path) {
      prevWorktreePathRef.current = worktree.path;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      setDraftFilters(EMPTY_GRAPH_FILTERS);
      setAppliedFilters(EMPTY_GRAPH_FILTERS);
      setSelectedSha(null);
    }
  }, [worktree.path]);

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
  }, [worktree.path, refreshTick]);

  // Fetch initial page whenever worktree, applied filters, or refreshTick changes.
  useEffect(() => {
    const reqId = ++requestIdRef.current;
    const filter = buildCommitGraphFilter(
      appliedFilters,
      worktree.path,
      0,
      DEFAULT_GRAPH_PAGE_LIMIT
    );

    setIsLoading(true);
    setError(null);

    invoke<CommitGraphPage>('get_commit_graph', {
      worktreePath: worktree.path,
      filter,
    })
      .then((page) => {
        if (requestIdRef.current !== reqId) return;
        const loaded = page?.nodes ?? [];
        setNodes(loaded);
        setHasMore(Boolean(page?.hasMore));
        setNextSkip(page?.nextSkip ?? loaded.filter((n) => !n.isWip).length);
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
        setError(formatErrorMessage(err));
        setNodes([]);
        setHasMore(false);
        setNextSkip(0);
      })
      .finally(() => {
        if (requestIdRef.current === reqId) {
          setIsLoading(false);
        }
      });
  }, [worktree.path, worktree.headShortSha, appliedFilters, refreshTick]);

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
    if (isLoading || isLoadingMore || !hasMore) return;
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
        setHasMore(Boolean(page?.hasMore));
        setNextSkip(page?.nextSkip ?? nextSkip + incoming.filter((n) => !n.isWip).length);
      })
      .catch((err) => {
        if (requestIdRef.current !== reqId) return;
        setError(formatErrorMessage(err));
      })
      .finally(() => {
        if (requestIdRef.current === reqId) {
          setIsLoadingMore(false);
        }
      });
  }, [appliedFilters, hasMore, isLoading, isLoadingMore, nextSkip, worktree.path]);

  const layout = useMemo(() => computeGraphLayout(nodes), [nodes]);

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

  const selectedNode = useMemo(
    () => nodes.find((n) => n.sha === selectedSha) ?? null,
    [nodes, selectedSha]
  );

  const hasWip = useMemo(() => nodes.some((n) => n.isWip), [nodes]);
  const realCommitCount = useMemo(
    () => nodes.filter((n) => !n.isWip).length,
    [nodes]
  );
  const activeFilterCount = countActiveGraphFilters(appliedFilters);

  const handleSelectRow = useCallback((node: CommitGraphNode) => {
    setSelectedSha(node.sha);
  }, []);

  const handleActivateNode = useCallback(
    (node: CommitGraphNode) => {
      setSelectedSha(node.sha);
      if (!node.isWip) {
        onSelectCommit(node.sha);
      }
    },
    [onSelectCommit]
  );

  const handleRevert = useCallback((node: CommitGraphNode) => {
    if (node.isWip) return;
    const detail: GitOpCustomEventDetail = {
      type: 'revert_commit', worktreePath: worktree.path, repoName: worktree.repoName,
      sha: node.sha, subject: node.subject,
    };
    window.dispatchEvent(new window.CustomEvent('wa-diff:git-op', { detail }));
  }, [worktree.path, worktree.repoName]);

  const handleCopySha = useCallback(async (sha: string) => {
    try {
      await invoke('copy_to_clipboard', { text: sha });
    } catch {
      try {
        await navigator.clipboard?.writeText(sha);
      } catch {
        // Clipboard unavailable in headless/test runtime; ignore silently.
      }
    }
    setCopiedSha(sha);
    setTimeout(() => {
      setCopiedSha((prev) => (prev === sha ? null : prev));
    }, 1500);
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (isInputElement(e.target) || nodes.length === 0) {
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        const curIdx = nodes.findIndex((n) => n.sha === selectedSha);
        const nextIdx = curIdx < 0 ? 0 : Math.min(curIdx + 1, nodes.length - 1);
        setSelectedSha(nodes[nextIdx].sha);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        const curIdx = nodes.findIndex((n) => n.sha === selectedSha);
        const prevIdx = curIdx <= 0 ? 0 : curIdx - 1;
        setSelectedSha(nodes[prevIdx].sha);
      } else if (e.key === 'Enter' && selectedNode) {
        e.preventDefault();
        handleActivateNode(selectedNode);
      }
    },
    [handleActivateNode, nodes, selectedNode, selectedSha]
  );

  return (
    <div
      data-testid="commit-graph-view"
      onKeyDown={handleKeyDown}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: 'var(--bg-app)',
      }}
    >
      <GraphFilterBar
        worktree={worktree}
        values={draftFilters}
        availableBranches={availableBranchNames}
        commitCount={realCommitCount}
        hasWip={hasWip}
        hasMore={hasMore}
        isLoading={isLoading}
        isLoadingMore={isLoadingMore}
        onChange={handleFilterChange}
        onClear={handleClearFilters}
        onRefresh={handleRefresh}
        onLoadMore={handleLoadMore}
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
            onClick={handleRefresh}
            style={{ height: 22, padding: '0 8px', fontSize: 11 }}
          >
            <RefreshCw size={11} />
            重试
          </button>
        </div>
      )}

      {/* Compact inline selected-commit inspect header (unobstructed by bottom floating overlays) */}
      {selectedNode && (
        <div
          data-testid="graph-selected-summary"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '7px 14px',
            background: 'var(--bg-surface-elevated)',
            borderBottom: '1px solid var(--border-subtle)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              minWidth: 0,
              overflow: 'hidden',
              flex: '1 1 235px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                minWidth: 0,
              }}
            >
              {selectedNode.isWip ? (
                <span className="badge badge-warn mono" style={{ fontSize: 10.5 }}>
                  待提交
                </span>
              ) : selectedNode.parents.length >= 2 ? (
                <GitMerge
                  size={13}
                  style={{ color: 'var(--accent)', flexShrink: 0 }}
                />
              ) : (
                <GitCommitHorizontal
                  size={13}
                  style={{ color: 'var(--accent)', flexShrink: 0 }}
                />
              )}
              <strong
                style={{
                  fontSize: 12.5,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={selectedNode.isWip ? '未提交改动' : selectedNode.subject}
              >
                {selectedNode.isWip ? '未提交改动' : selectedNode.subject}
              </strong>
              {!selectedNode.isWip && (
                <span
                  className="badge mono"
                  style={{ fontSize: 10.5, flexShrink: 0 }}
                  title={selectedNode.sha}
                >
                  {selectedNode.shortSha}
                </span>
              )}
              {selectedNode.worktreeNames.map((wtName) => (
                <span
                  key={`summary-wt-${wtName}`}
                  className="badge mono"
                  style={{ fontSize: 10.5, flexShrink: 0 }}
                >
                  <GitFork size={10} />
                  {wtName}
                </span>
              ))}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                fontSize: 11,
                color: 'var(--text-muted)',
                flexWrap: 'wrap',
              }}
            >
              {selectedNode.isWip ? (
                <span>
                  待提交改动来自{' '}
                  <strong style={{ color: 'var(--text-secondary)' }}>
                    {worktree.name}
                  </strong>
                  。回到「改动」即可审阅和暂存。
                </span>
              ) : (
                <>
                  <span>
                    {selectedNode.authorName}
                    {selectedNode.authorEmail ? ` <${selectedNode.authorEmail}>` : ''}
                  </span>
                  {selectedNode.timestamp > 0 && (
                    <span>
                      {new Date(selectedNode.timestamp * 1000).toLocaleString()}
                    </span>
                  )}
                  {selectedNode.parents.length > 0 && (
                    <span className="mono">
                      父提交{' '}
                      {selectedNode.parents
                        .map((p) => p.slice(0, 7))
                        .join(', ')}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flexShrink: 0,
            }}
          >
            {!selectedNode.isWip ? (
              <>
                <button type="button" className="btn" data-testid="graph-revert-commit"
                  onClick={() => handleRevert(selectedNode)}>
                  回滚此提交 (Revert)…
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="graph-copy-sha"
                  onClick={() => handleCopySha(selectedNode.sha)}
                  style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                >
                  {copiedSha === selectedNode.sha ? (
                    <>
                      <Check size={12} style={{ color: 'var(--add-fg)' }} />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy size={12} />
                      复制 SHA
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="graph-inspect-commit"
                  onClick={() => onSelectCommit(selectedNode.sha)}
                  style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
                >
                  <FileDiff size={12} />
                  查看此次提交 Diff
                </button>
              </>
            ) : selectedNode.parents[0] ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="graph-inspect-wip-parent"
                onClick={() => onSelectCommit(selectedNode.parents[0])}
                style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
              >
                <FileDiff size={12} />
                查看 HEAD ({selectedNode.parents[0].slice(0, 7)})
              </button>
            ) : null}
          </div>
        </div>
      )}

      {isLoading && nodes.length === 0 ? (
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
      ) : nodes.length === 0 ? (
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
      ) : (
        <CommitGraphCanvas
          layout={layout}
          selectedSha={selectedSha}
          remoteBranchNames={remoteBranchNames}
          hasMore={hasMore}
          isLoadingMore={isLoadingMore}
          onSelectRow={handleSelectRow}
          onActivateNode={handleActivateNode}
          onRevert={handleRevert}
          onLoadMore={handleLoadMore}
        />
      )}
    </div>
  );
}
