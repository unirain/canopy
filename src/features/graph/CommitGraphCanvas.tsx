import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { GitBranch, GitFork, GitMerge, Globe, RotateCcw, Tag } from 'lucide-react';
import { useGraphColumns } from './GraphColumns';
import { Popover } from '../diff/Popover';
import type { CommitGraphNode } from '../../types/ipc';
import {
  getLaneColor,
  WIP_LANE_COLOR,
} from './laneLayout';
import type { ComputedGraphLayout, GraphEdge, GraphRowLayout } from './laneLayout';

export const GRAPH_ROW_HEIGHT = 28;
export const GRAPH_LANE_SPACING = 16;
export const GRAPH_LANE_PADDING_X = 14;

export interface CommitGraphCanvasProps {
  layout: ComputedGraphLayout;
  paneWidth: number;
  compact: boolean;
  selectedSha: string | null;
  remoteBranchNames?: ReadonlySet<string>;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  onSelectRow: (node: CommitGraphNode, preview?: 'click' | 'space') => void;
  onRevert: (node: CommitGraphNode) => void;
  onActivateNode: (node: CommitGraphNode) => void;
  onLoadMore?: () => void;
}

function laneCenterX(column: number): number {
  return GRAPH_LANE_PADDING_X + column * GRAPH_LANE_SPACING;
}

function buildEdgePath(edge: GraphEdge): string {
  const x1 = laneCenterX(edge.fromColumn);
  const x2 = laneCenterX(edge.toColumn);
  const cy = GRAPH_ROW_HEIGHT / 2;

  if (edge.direction === 'in') {
    if (edge.fromColumn === edge.toColumn) {
      return `M ${x1} 0 L ${x2} ${cy}`;
    }
    return `M ${x1} 0 C ${x1} ${cy * 0.65}, ${x2} ${cy * 0.35}, ${x2} ${cy}`;
  }

  if (edge.fromColumn === edge.toColumn) {
    return `M ${x1} ${cy} L ${x2} ${GRAPH_ROW_HEIGHT}`;
  }
  const bottom = GRAPH_ROW_HEIGHT;
  return `M ${x1} ${cy} C ${x1} ${cy + (bottom - cy) * 0.65}, ${x2} ${cy + (bottom - cy) * 0.35}, ${x2} ${bottom}`;
}

function classifyRefKind(
  refName: string,
  remoteBranchNames?: ReadonlySet<string>
): 'wip' | 'head' | 'tag' | 'remote' | 'local' {
  if (refName === 'WIP') return 'wip';
  if (refName === 'HEAD') return 'head';
  if (refName.startsWith('tag: ')) return 'tag';
  if (
    remoteBranchNames?.has(refName) ||
    refName.startsWith('origin/') ||
    refName.startsWith('upstream/')
  ) {
    return 'remote';
  }
  return 'local';
}

function RefLabels({ node, remote }: { node: CommitGraphNode; remote?: ReadonlySet<string> }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const labels = node.refs.filter(name => name !== 'HEAD');
  const head = node.refs.includes('HEAD');
  const detail = [...node.refs, ...node.worktreeNames.map(name => 'Worktree · ' + name)].join('\n');
  // Reserve space for the current branch and show additional refs on hover.
  const primary = labels.find(name => classifyRefKind(name, remote) === 'local') ?? labels[0];
  const count = labels.length + node.worktreeNames.length - 1;
  const refs = primary ? [primary, ...labels.filter(name => name !== primary)] : [];
  return (
    <div className="graph-refs" role="cell" data-column="refs" title={detail || undefined}>
      {head && <span data-testid="graph-ref-head" className="graph-head" title={detail}>HEAD</span>}
      {refs.map((name, i) => {
        const kind = classifyRefKind(name, remote);
        const label = kind === 'tag' ? name.slice(5) : kind === 'wip' ? '待提交' : name;
        const Icon = kind === 'tag' ? Tag : kind === 'remote' ? Globe : GitBranch;
        return <span key={name} className="graph-ref" data-ref={kind} hidden={i > 0}
          data-testid={kind === 'wip' ? 'graph-ref-wip' : kind === 'tag' ? 'graph-ref-tag-' + label : undefined}>
          <Icon size={11} /><span className="wb-truncate">{label}</span>
        </span>;
      })}
      {node.worktreeNames.map((name, index) => (
        <span className="graph-ref" data-ref="worktree" key={'wt:' + name} hidden={!!primary || index > 0}
          data-testid={'graph-wt-pill-' + name}>
          <GitFork size={11} /><span className="wb-truncate">{name}</span>
        </span>
      ))}
      {count > 0 && (
        <button type="button" className="graph-more-refs" aria-label="查看所有引用" aria-expanded={!!anchor}
          onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation();
            setAnchor(anchor ? null : event.currentTarget);
          }}>+{count}</button>
      )}
      {anchor && <Popover anchor={anchor} panel label="提交引用" onClose={() => setAnchor(null)}>
        <div className="graph-ref-list" onDoubleClick={event => event.stopPropagation()}>
          {node.refs.map(name => <span key={name}>
            {name.startsWith('tag: ') ? <Tag size={13} /> : <GitBranch size={13} />}
            <bdi>{name}</bdi>
          </span>)}
          {node.worktreeNames.map(wt => <span key={'wt:' + wt}>
            <GitFork size={13} /><bdi>Worktree · {wt}</bdi>
          </span>)}
        </div>
      </Popover>}
    </div>
  );
}

const commitTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 });

function Changes({ changes }: { changes: CommitGraphNode['changes'] }) {
  if (!changes) return <div className="graph-changes" role="cell" data-column="changes">—</div>;
  const { insertions, deletions, files } = changes;
  return (
    <div className="graph-changes" role="cell" data-column="changes" title={files + ' 个文件 · +' + insertions + ' −' + deletions}>
      {insertions || deletions ? <>
        <span className="graph-ins">+{compact.format(insertions)}</span>
        <span className="graph-del">−{compact.format(deletions)}</span>
      </> : files ? files + ' 文件' : '—'}
    </div>
  );
}

interface GraphRowItemProps {
  row: GraphRowLayout;
  graphWidth: number;
  shaWidth: number;
  selected: boolean;
  remoteBranchNames?: ReadonlySet<string>;
  onSelect: CommitGraphCanvasProps['onSelectRow'];
  onRevert: (node: CommitGraphNode) => void;
  onActivate: (node: CommitGraphNode) => void;
}

const GraphRowItem = memo(function GraphRowItem({
  row,
  graphWidth,
  shaWidth,
  selected,
  remoteBranchNames,
  onSelect,
  onActivate,
  onRevert,
}: GraphRowItemProps) {
  const { node, column, colorIndex, passingLanes, edges } = row;
  // Edges stretch with the column. Draw nodes in the outer viewport so their
  // radii stay in pixels, sharing the same horizontal position as each edge.
  const inset = 8;
  const innerWidth = graphWidth - 2 * inset;
  const cx = ((laneCenterX(column) - inset) / innerWidth) * 100 + '%';
  const cy = GRAPH_ROW_HEIGHT / 2;
  const nodeColor = getLaneColor(colorIndex, node.isWip);
  const isMerge = !node.isWip && node.parents.length >= 2;
  const date = new Date((node.committedAt ?? node.timestamp) * 1000);
  const validDate = !node.isWip && Number.isFinite(date.getTime());
  const subject = node.isWip ? '未提交改动' : node.subject;
  const shaLength = Math.max(node.shortSha.length, Math.floor((shaWidth - 10) / 7));
  const shaLabel = shaWidth > 72 ? node.sha.slice(0, shaLength) : node.shortSha;

  return (
    <div
      role="row"
      tabIndex={selected ? 0 : -1}
      className={selected ? 'wa-graph-row wa-graph-row-selected' : 'wa-graph-row'}
      data-testid={`graph-row-${node.sha}`}
      data-commit-sha={node.sha}
      data-lane-column={column}
      data-selected={selected ? 'true' : 'false'}
      data-is-wip={node.isWip ? 'true' : 'false'}
      onClick={() => onSelect(node, 'click')}
      onDoubleClick={() => onActivate(node)}
      onFocus={event => { if (!selected && event.target === event.currentTarget) onSelect(node); }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (event.key === 'Enter') onActivate(node);
          else onSelect(node, 'space');
        }
      }}
      style={{ height: GRAPH_ROW_HEIGHT }}
    >
      <RefLabels node={node} remote={remoteBranchNames} />
      <div className="graph-lanes" role="cell" data-column="lanes" style={{ paddingInline: inset }}>
        <svg width="100%" height={GRAPH_ROW_HEIGHT} aria-hidden="true"
          preserveAspectRatio="none" viewBox={`${inset} 0 ${innerWidth} ${GRAPH_ROW_HEIGHT}`}>
          {/* Straight passing lanes */}
          {passingLanes.map((lane) => {
            const lx = laneCenterX(lane.column);
            const stroke = getLaneColor(lane.colorIndex, lane.isWip);
            return (
              <line
                key={`pass-${lane.column}`}
                x1={lx}
                y1={0}
                x2={lx}
                y2={GRAPH_ROW_HEIGHT}
                stroke={stroke}
                strokeWidth={2}
                strokeDasharray={lane.isWip ? '3 3' : undefined}
              />
            );
          })}

          {/* Incoming and outgoing curves / vertical segments */}
          {edges.map((edge, idx) => {
            const stroke = getLaneColor(edge.colorIndex, edge.isDashed);
            return (
              <path
                key={`edge-${edge.direction}-${edge.fromColumn}-${edge.toColumn}-${idx}`}
                d={buildEdgePath(edge)}
                fill="none"
                stroke={stroke}
                strokeWidth={2}
                strokeLinecap="round"
                strokeDasharray={edge.isDashed ? '3 3' : undefined}
              />
            );
          })}
        </svg>
        <svg width="100%" height={GRAPH_ROW_HEIGHT} aria-hidden="true" style={{ overflow: 'visible' }}>
          {/* Commit node glyph */}
          {node.isWip ? (
            <g>
              <circle
                cx={cx}
                cy={cy}
                r={6.5}
                fill="var(--bg-surface)"
                stroke={WIP_LANE_COLOR}
                strokeWidth={1.8}
                strokeDasharray="2.5 2"
              />
              <circle cx={cx} cy={cy} r={2.5} fill={WIP_LANE_COLOR} />
            </g>
          ) : node.isHead ? (
            <g>
              <circle
                cx={cx}
                cy={cy}
                r={7.5}
                fill="none"
                stroke={nodeColor}
                strokeOpacity={0.35}
                strokeWidth={2}
              />
              <circle
                cx={cx}
                cy={cy}
                r={4.5}
                fill={nodeColor}
                stroke="var(--bg-surface)"
                strokeWidth={1.5}
              />
            </g>
          ) : isMerge ? (
            <circle
              cx={cx}
              cy={cy}
              r={4.6}
              fill="var(--bg-surface)"
              stroke={nodeColor}
              strokeWidth={2.2}
            />
          ) : (
            <circle
              cx={cx}
              cy={cy}
              r={4}
              fill={nodeColor}
              stroke="var(--bg-surface)"
              strokeWidth={1.5}
            />
          )}
        </svg>
      </div>

      <div className="graph-message" role="cell" data-column="message">
        <span className="wb-truncate" title={subject}>{subject}</span>
        {isMerge && <small title={node.parents.length + ' 个父提交'}><GitMerge size={11} />{node.parents.length}</small>}
        {!node.isWip && (
          <button type="button" className="wb-button graph-row-revert"
            title="回滚此提交 (Revert)…" aria-label={`回滚提交 ${node.shortSha} (Revert)…`}
            data-testid={`graph-row-revert-${node.sha}`}
            onKeyDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(node);
              onRevert(node);
            }}>
            <RotateCcw size={13} />
          </button>
        )}
      </div>
      <div className="graph-author wb-truncate" role="cell" data-column="author" title={node.isWip ? '工作区'
        : node.authorEmail ? node.authorName + ' <' + node.authorEmail + '>' : node.authorName}>
        {node.isWip ? '工作区' : node.authorName}
      </div>
      <Changes changes={node.changes} />
      <time className="graph-date" role="cell" data-column="date" dateTime={validDate ? date.toISOString() : undefined}
        title={validDate ? date.toLocaleString() : undefined}>
        {node.isWip ? '现在' : validDate ? commitTime.format(date) : '—'}
      </time>
      <div className="graph-sha mono" role="cell" data-column="sha" title={node.isWip ? undefined : node.sha}>
        {node.isWip ? '—' : shaLabel}
      </div>
    </div>
  );
});

export function CommitGraphCanvas({
  layout,
  paneWidth,
  compact,
  selectedSha,
  remoteBranchNames,
  hasMore,
  isLoading,
  isLoadingMore,
  onSelectRow,
  onActivateNode,
  onRevert,
  onLoadMore,
}: CommitGraphCanvasProps) {
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  const graphWidth = useMemo(() => {
    const raw =
      GRAPH_LANE_PADDING_X * 2 +
      Math.max(layout.maxColumns, 1) * GRAPH_LANE_SPACING;
    return Math.max(raw, 68);
  }, [layout.maxColumns]);

  const columns = useGraphColumns(paneWidth, graphWidth);
  const virtualizer = useVirtualizer({
    count: layout.rows.length,
    getScrollElement: () => scrollParentRef.current,
    getItemKey: (index) => layout.rows[index]?.node.sha ?? index,
    estimateSize: () => GRAPH_ROW_HEIGHT,
    overscan: Math.ceil(400 / GRAPH_ROW_HEIGHT),
    initialRect: { width: 1000, height: 640 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const report = () => {
        const rect = el.getBoundingClientRect();
        if (rect.height > 0) {
          cb({ width: rect.width, height: rect.height });
        } else {
          cb({ width: 1000, height: 640 });
        }
      };
      report();
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => report());
      ro.observe(el);
      return () => ro.disconnect();
    },
  });

  const virtualItems = virtualizer.getVirtualItems();
  const loadNext = hasMore && !isLoading && !isLoadingMore ? onLoadMore : undefined;

  useLayoutEffect(() => {
    if (isLoading && scrollParentRef.current) scrollParentRef.current.scrollTop = 0;
  }, [isLoading]);

  // A short page may not produce a scrollbar. Fill the viewport in that case.
  useEffect(() => {
    const viewport = scrollParentRef.current;
    if (viewport && viewport.clientHeight > 0 && viewport.scrollHeight <= viewport.clientHeight) {
      loadNext?.();
    }
  }, [loadNext, layout.rows.length, virtualizer.scrollRect?.height]);

  // Follow keyboard focus just far enough to keep the active row visible.
  // Parent/Blame inspection from the right pane leaves the DAG scroll unchanged.
  useLayoutEffect(() => {
    const viewport = scrollParentRef.current;
    if (!viewport || (!viewport.closest('.graph-split:focus') &&
        !(viewport.contains(document.activeElement) && document.activeElement?.matches('[data-commit-sha]')))) return;
    const row = viewport.querySelector<HTMLElement>('[data-selected="true"]');
    if (!row || row === document.activeElement) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'nearest' });
  }, [selectedSha]);

  return (
    <div data-testid="commit-graph-canvas" className="graph-canvas" role="table" aria-label="提交历史"
      data-compact={compact} data-columns={columns.count} style={compact ? {
        '--graph-lane-size': Math.min(graphWidth, Math.max(36, paneWidth * 0.08)) + 'px',
      } as React.CSSProperties : columns.style}>
      {!compact && columns.header}

      {/* Virtualized scroll area */}
      <div
        ref={scrollParentRef}
        role="rowgroup"
        data-testid="graph-scroll-viewport"
        onScroll={loadNext && (event => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (scrollHeight - scrollTop - clientHeight <= GRAPH_ROW_HEIGHT * 2) loadNext();
        })}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          position: 'relative',
        }}
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualItems.map((vItem) => {
            const row = layout.rows[vItem.index];
            if (!row) return null;
            return (
              <div
                key={row.node.sha}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${vItem.size}px`,
                  transform: `translateY(${vItem.start}px)`,
                }}
              >
                <GraphRowItem
                  row={row}
                  graphWidth={graphWidth}
                  shaWidth={columns.shaWidth}
                  selected={selectedSha === row.node.sha}
                  remoteBranchNames={remoteBranchNames}
                  onSelect={onSelectRow}
                  onActivate={onActivateNode}
                  onRevert={onRevert}
                />
              </div>
            );
          })}
        </div>

        {(!hasMore || isLoadingMore) && (
          <div className="graph-history-status" role="status"
            data-testid={hasMore ? 'graph-loading-more' : 'graph-end-of-history'}>
            {hasMore ? '正在载入…' : '已到最早的提交'}
          </div>
        )}
      </div>
    </div>
  );
}
