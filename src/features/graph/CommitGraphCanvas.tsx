import { memo, useMemo, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, GitBranch, GitFork, Globe, RotateCcw, Tag } from 'lucide-react';
import type { CommitGraphNode } from '../../types/ipc';
import {
  getLaneColor,
  WIP_LANE_COLOR,
} from './laneLayout';
import type { ComputedGraphLayout, GraphEdge, GraphRowLayout } from './laneLayout';

export const GRAPH_ROW_HEIGHT = 48;
export const GRAPH_LANE_SPACING = 16;
export const GRAPH_LANE_PADDING_X = 14;
const GRAPH_MAX_SVG_WIDTH = 260;

export interface CommitGraphCanvasProps {
  layout: ComputedGraphLayout;
  selectedSha: string | null;
  remoteBranchNames?: ReadonlySet<string>;
  hasMore: boolean;
  isLoadingMore: boolean;
  onSelectRow: (node: CommitGraphNode) => void;
  onRevert: (node: CommitGraphNode) => void;
  onActivateNode: (node: CommitGraphNode) => void;
  onLoadMore: () => void;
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

export function formatRelativeTimestamp(unixSeconds: number, nowMs = Date.now()): string {
  if (!unixSeconds || unixSeconds <= 0) {
    return '—';
  }
  const diffSec = Math.floor(nowMs / 1000 - unixSeconds);
  if (diffSec < 60) {
    return '刚刚';
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)} 分钟前`;
  }
  if (diffSec < 86400) {
    return `${Math.floor(diffSec / 3600)} 小时前`;
  }
  if (diffSec < 86400 * 30) {
    return `${Math.floor(diffSec / 86400)} 天前`;
  }
  const date = new Date(unixSeconds * 1000);
  return date.toLocaleDateString('zh-CN', {
    month: 'short',
    day: 'numeric',
    year: diffSec >= 86400 * 300 ? 'numeric' : undefined,
  });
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

const PILL_BASE_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '0 6px',
  height: 18,
  borderRadius: 4,
  fontSize: 10.5,
  fontWeight: 600,
  fontFamily: 'var(--font-mono)',
  whiteSpace: 'nowrap',
  flexShrink: 0,
  lineHeight: 1,
};

function renderRefPill(
  refName: string,
  laneColor: string,
  remoteBranchNames?: ReadonlySet<string>
) {
  const kind = classifyRefKind(refName, remoteBranchNames);
  if (kind === 'wip') {
    return (
      <span
        key={refName}
        data-testid="graph-ref-wip"
        style={{
          ...PILL_BASE_STYLE,
          background: 'var(--warn-bg)',
          color: 'var(--warn-fg)',
          border: '1px solid rgba(217, 119, 6, 0.35)',
        }}
      >
        待提交
      </span>
    );
  }
  if (kind === 'head') {
    return (
      <span
        key={refName}
        data-testid="graph-ref-head"
        style={{
          ...PILL_BASE_STYLE,
          background: 'var(--accent)',
          color: '#ffffff',
          border: '1px solid transparent',
        }}
      >
        HEAD
      </span>
    );
  }
  if (kind === 'tag') {
    const label = refName.slice('tag: '.length);
    return (
      <span
        key={refName}
        data-testid={`graph-ref-tag-${label}`}
        style={{
          ...PILL_BASE_STYLE,
          background: 'var(--warn-bg)',
          color: 'var(--warn-fg)',
          border: '1px solid rgba(217, 119, 6, 0.28)',
        }}
        title={`Tag · ${label}`}
      >
        <Tag size={9.5} />
        {label}
      </span>
    );
  }
  if (kind === 'remote') {
    return (
      <span
        key={refName}
        style={{
          ...PILL_BASE_STYLE,
          background: 'var(--bg-surface-elevated)',
          color: 'var(--text-secondary)',
          border: '1px solid var(--border-strong)',
        }}
        title={`远程 Branch · ${refName}`}
      >
        <Globe size={9.5} />
        {refName}
      </span>
    );
  }
  return (
    <span
      key={refName}
      style={{
        ...PILL_BASE_STYLE,
        background: 'var(--bg-selected)',
        color: 'var(--text-primary)',
        border: `1px solid ${laneColor}`,
      }}
      title={`本地 Branch · ${refName}`}
    >
      <GitBranch size={9.5} style={{ color: laneColor }} />
      {refName}
    </span>
  );
}

interface GraphRowItemProps {
  row: GraphRowLayout;
  graphWidth: number;
  selected: boolean;
  remoteBranchNames?: ReadonlySet<string>;
  onSelect: (node: CommitGraphNode) => void;
  onRevert: (node: CommitGraphNode) => void;
  onActivate: (node: CommitGraphNode) => void;
}

const GraphRowItem = memo(function GraphRowItem({
  row,
  graphWidth,
  selected,
  remoteBranchNames,
  onSelect,
  onActivate,
  onRevert,
}: GraphRowItemProps) {
  const { node, column, colorIndex, passingLanes, edges } = row;
  const cx = laneCenterX(column);
  const cy = GRAPH_ROW_HEIGHT / 2;
  const nodeColor = getLaneColor(colorIndex, node.isWip);
  const isMerge = !node.isWip && node.parents.length >= 2;
  const relativeDate = node.isWip ? '现在' : formatRelativeTimestamp(node.timestamp);
  const exactDateTitle =
    node.timestamp > 0 ? new Date(node.timestamp * 1000).toLocaleString() : '';

  return (
    <div
      role="row"
      tabIndex={0}
      className={selected ? 'wa-graph-row wa-graph-row-selected' : 'wa-graph-row'}
      data-testid={`graph-row-${node.sha}`}
      data-commit-sha={node.sha}
      data-lane-column={column}
      data-selected={selected ? 'true' : 'false'}
      data-is-wip={node.isWip ? 'true' : 'false'}
      onClick={() => {
        onSelect(node);
        onActivate(node);
      }}
      onFocus={() => onSelect(node)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onSelect(node);
          onActivate(node);
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        height: GRAPH_ROW_HEIGHT,
        width: '100%',
        paddingRight: 14,
        cursor: 'pointer',
        background: selected
          ? 'var(--bg-selected)'
          : node.isWip
            ? 'rgba(217, 119, 6, 0.07)'
            : undefined,
        borderBottom: '1px solid var(--border-subtle)',
        userSelect: 'none',
      }}
    >
      {/* Column 1: Virtualized per-row SVG lane slice */}
      <div
        style={{
          width: graphWidth,
          height: GRAPH_ROW_HEIGHT,
          flexShrink: 0,
          overflow: 'hidden',
        }}
      >
        <svg
          width={graphWidth}
          height={GRAPH_ROW_HEIGHT}
          viewBox={`0 0 ${graphWidth} ${GRAPH_ROW_HEIGHT}`}
          aria-hidden="true"
          style={{ display: 'block' }}
        >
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

      {/* Give the subject its own line so long ref names never displace it. */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          flex: 1,
          minWidth: 0,
          paddingRight: 12,
          overflow: 'hidden',
        }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: node.isHead || node.isWip ? 600 : 400,
            color: node.isWip ? 'var(--warn-fg)' : 'var(--text-primary)',
            fontSize: 12.5,
          }}
          title={node.isWip ? '未提交改动' : node.subject}
        >
          {node.isWip ? '未提交改动' : node.subject}
        </span>

        {(node.refs.length > 0 || node.worktreeNames.length > 0 || isMerge) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, overflow: 'hidden' }}
            title={[...node.refs, ...node.worktreeNames].join(' · ')}>
            {node.refs.map((r) => renderRefPill(r, nodeColor, remoteBranchNames))}

            {node.worktreeNames.map((wtName) => (
              <span
                key={`wt-${wtName}`}
                data-testid={`graph-wt-pill-${wtName}`}
                style={{
                  ...PILL_BASE_STYLE,
                  background: 'rgba(139, 92, 246, 0.16)',
                  color: 'var(--text-primary)',
                  border: '1px solid rgba(139, 92, 246, 0.42)',
                }}
                title={`关联 Worktree ${wtName}`}
              >
                <GitFork size={9.5} style={{ color: '#8b5cf6' }} />
                {wtName}
              </span>
            ))}

            {isMerge && (
              <span
                style={{
                  fontSize: 10,
                  color: 'var(--text-muted)',
                  flexShrink: 0,
                  fontFamily: 'var(--font-mono)',
                }}
                title={`Merge 提交，含 ${node.parents.length} 个父提交`}
              >
                ({node.parents.length} 个父提交)
              </span>
            )}
          </div>
        )}
      </div>

      {/* Column 3: Author */}
      <div
        style={{
          width: 140,
          flexShrink: 0,
          paddingRight: 10,
          fontSize: 11.5,
          color: 'var(--text-secondary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={
          node.isWip ? '工作区' : node.authorEmail
            ? `${node.authorName} <${node.authorEmail}>`
            : node.authorName
        }
      >
        {node.isWip ? '工作区' : node.authorName}
      </div>

      {/* Column 4: Relative timestamp */}
      <div
        style={{
          width: 82,
          flexShrink: 0,
          paddingRight: 10,
          fontSize: 11,
          color: 'var(--text-muted)',
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        }}
        title={exactDateTitle}
      >
        {relativeDate}
      </div>

      {/* Column 5: Short SHA */}
      <div
        className="mono"
        style={{
          width: 68,
          flexShrink: 0,
          fontSize: 11.5,
          textAlign: 'right',
          color: node.isWip ? 'var(--warn-fg)' : 'var(--text-muted)',
          fontWeight: node.isHead || node.isWip ? 600 : 400,
        }}
        title={node.sha}
      >
        {node.isWip ? '—' : node.shortSha}
      </div>
      <div style={{ width: 34, flexShrink: 0, textAlign: 'right' }}>
        {!node.isWip && (
          <button type="button" className="btn" style={{ padding: 4, border: 0, background: 'transparent' }}
            title="回滚此提交 (Revert)…" aria-label={`回滚提交 ${node.shortSha} (Revert)…`}
            data-testid={`graph-row-revert-${node.sha}`}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(node);
              onRevert(node);
            }}>
            <RotateCcw size={13} />
          </button>
        )}
      </div>
    </div>
  );
});

export function CommitGraphCanvas({
  layout,
  selectedSha,
  remoteBranchNames,
  hasMore,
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
    return Math.min(Math.max(raw, 68), GRAPH_MAX_SVG_WIDTH);
  }, [layout.maxColumns]);

  const virtualizer = useVirtualizer({
    count: layout.rows.length,
    getScrollElement: () => scrollParentRef.current,
    getItemKey: (index) => layout.rows[index]?.node.sha ?? index,
    estimateSize: () => GRAPH_ROW_HEIGHT,
    overscan: 12,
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

  return (
    <div
      data-testid="commit-graph-canvas"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: 'var(--bg-app)',
      }}
    >
      <style>{`
        .wa-graph-row:hover {
          background: var(--bg-hover);
        }
        .wa-graph-row-selected:hover {
          background: var(--bg-selected);
        }
      `}</style>
      {/* Sticky table header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          height: 28,
          paddingRight: 14,
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--text-muted)',
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: graphWidth,
            flexShrink: 0,
            paddingLeft: 12,
            paddingRight: 8,
          }}
        >
          图
        </div>
        <div style={{ flex: 1, minWidth: 0, paddingRight: 12 }}>
          Commit / Ref
        </div>
        <div style={{ width: 140, flexShrink: 0, paddingRight: 10 }}>
          作者
        </div>
        <div
          style={{
            width: 82,
            flexShrink: 0,
            paddingRight: 10,
            textAlign: 'right',
          }}
        >
          日期
        </div>
        <div style={{ width: 68, flexShrink: 0, textAlign: 'right' }}>SHA</div>
        <div style={{ width: 34, flexShrink: 0 }} />
      </div>

      {/* Virtualized scroll area */}
      <div
        ref={scrollParentRef}
        role="table"
        aria-label="提交历史"
        data-testid="graph-scroll-viewport"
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

        {/* Bottom pagination / end-of-history footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '14px 16px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-app)',
          }}
        >
          {hasMore ? (
            <button
              type="button"
              className="btn"
              data-testid="graph-load-more"
              disabled={isLoadingMore}
              onClick={onLoadMore}
              style={{
                height: 28,
                padding: '0 14px',
                fontSize: 12,
                background: 'var(--bg-surface)',
              }}
            >
              <ChevronDown size={13} />
              {isLoadingMore ? '正在载入后续 200 条提交…' : '再载入 200 条'}
            </button>
          ) : (
            <span
              data-testid="graph-end-of-history"
              style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
            >
              已到最早的提交 · {layout.rows.length}{' '}
              {layout.rows.length === 1 ? 'entry' : 'entries'} 条已载入
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
