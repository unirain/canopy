import { useId } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import {
  ChevronDown,
  FileCode2,
  FilterX,
  GitBranch,
  GitFork,
  GitGraph,
  Globe,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react';
import type { WorktreeSummary } from '../../types/ipc';

export interface GraphFilterValues {
  branch: string;
  author: string;
  message: string;
  path: string;
  worktreeScope: 'all' | 'current';
}

export const EMPTY_GRAPH_FILTERS: GraphFilterValues = {
  branch: '',
  author: '',
  message: '',
  path: '',
  worktreeScope: 'all',
};

export interface GraphFilterBarProps {
  worktree: WorktreeSummary;
  values: GraphFilterValues;
  availableBranches: string[];
  commitCount: number;
  hasWip: boolean;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  onChange: (next: GraphFilterValues, immediate?: boolean) => void;
  onClear: () => void;
  onRefresh: () => void;
  onLoadMore: () => void;
}

const SEGMENT_GROUP_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 6,
  background: 'var(--bg-surface-elevated)',
  border: '1px solid var(--border-subtle)',
  gap: 2,
};

function segmentBtnStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 8px',
    height: 22,
    borderRadius: 4,
    border: 'none',
    background: active ? 'var(--accent)' : 'transparent',
    color: active ? '#ffffff' : 'var(--text-secondary)',
    fontSize: 11,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

const INPUT_WRAP_STYLE: CSSProperties = {
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  minWidth: 0,
};

const INPUT_ICON_STYLE: CSSProperties = {
  position: 'absolute',
  left: 8,
  color: 'var(--text-muted)',
  pointerEvents: 'none',
  flexShrink: 0,
};

const FILTER_INPUT_STYLE: CSSProperties = {
  width: '100%',
  height: 26,
  padding: '0 22px 0 26px',
  borderRadius: 6,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-app)',
  color: 'var(--text-primary)',
  fontSize: 11.5,
  outline: 'none',
};

const CLEAR_FIELD_BTN_STYLE: CSSProperties = {
  position: 'absolute',
  right: 4,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 16,
  height: 16,
  borderRadius: 4,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-muted)',
  cursor: 'pointer',
  padding: 0,
};

export function countActiveGraphFilters(values: GraphFilterValues): number {
  let count = 0;
  if (values.branch.trim()) count += 1;
  if (values.author.trim()) count += 1;
  if (values.message.trim()) count += 1;
  if (values.path.trim()) count += 1;
  if (values.worktreeScope === 'current') count += 1;
  return count;
}

export function GraphFilterBar({
  worktree,
  values,
  availableBranches,
  commitCount,
  hasWip,
  hasMore,
  isLoading,
  isLoadingMore,
  onChange,
  onClear,
  onRefresh,
  onLoadMore,
}: GraphFilterBarProps) {
  const datalistId = useId();
  const activeFilterCount = countActiveGraphFilters(values);

  const branchLabel = worktree.detached
    ? `detached@${worktree.headShortSha ?? 'HEAD'}`
    : worktree.branch || worktree.headShortSha || 'HEAD';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onChange(values, true);
  };

  const updateField = <K extends keyof GraphFilterValues>(
    field: K,
    value: GraphFilterValues[K],
    immediate = false
  ) => {
    onChange({ ...values, [field]: value }, immediate);
  };

  return (
    <div
      data-testid="graph-filter-bar"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 14px',
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-subtle)',
        flexShrink: 0,
      }}
    >
      {/* Row 1: Title, worktree scope switch, count readout, and pagination/refresh actions */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minWidth: 0,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 600,
              fontSize: 13,
              color: 'var(--text-primary)',
            }}
          >
            <GitGraph size={15} style={{ color: 'var(--accent)' }} />
            提交图
          </span>

          <span className="badge mono" style={{ fontSize: 11, overflow: 'hidden', maxWidth: 220 }}>
            {worktree.repoName} · {branchLabel}
          </span>

          <div
            role="group"
            aria-label="Worktree 范围"
            style={SEGMENT_GROUP_STYLE}
          >
            <button
              type="button"
              data-testid="graph-scope-all"
              aria-pressed={values.worktreeScope === 'all'}
              style={segmentBtnStyle(values.worktreeScope === 'all')}
              onClick={() => updateField('worktreeScope', 'all', true)}
            >
              <Globe size={11} />
              全部 Ref
            </button>
            <button
              type="button"
              data-testid="graph-scope-worktree"
              aria-pressed={values.worktreeScope === 'current'}
              style={segmentBtnStyle(values.worktreeScope === 'current')}
              onClick={() => updateField('worktreeScope', 'current', true)}
              title={`仅显示此 Worktree 的提交 ${worktree.path}`}
            >
              <GitFork size={11} />
              当前 Worktree
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span
            className="badge mono"
            data-testid="graph-commit-count"
            style={{ fontSize: 11 }}
          >
            {commitCount}
            {hasMore ? '+' : ''} 条提交
          </span>

          {hasWip && (
            <span className="badge badge-warn mono" style={{ fontSize: 10.5 }}>
              待提交
            </span>
          )}

          {hasMore && (
            <button
              type="button"
              className="btn"
              data-testid="graph-toolbar-load-more"
              disabled={isLoading || isLoadingMore}
              onClick={onLoadMore}
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            >
              <ChevronDown size={12} />
              {isLoadingMore ? '正在载入…' : '再载入 200 条'}
            </button>
          )}

          <button
            type="button"
            className="btn"
            data-testid="graph-clear-filters"
            disabled={activeFilterCount === 0}
            onClick={onClear}
            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
          >
            <FilterX size={12} />
            清空筛选
            {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>

          <button
            type="button"
            className="btn"
            data-testid="graph-refresh-btn"
            disabled={isLoading}
            onClick={onRefresh}
            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            title="刷新提交图"
          >
            <RefreshCw size={12} />
            刷新
          </button>
        </div>
      </div>

      {/* Row 2: 4 compact text/ref filter controls */}
      <form
        data-testid="graph-filter-form"
        onSubmit={handleSubmit}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr)) auto',
          gap: 6,
          alignItems: 'center',
        }}
      >
        <div style={INPUT_WRAP_STYLE}>
          <GitBranch size={12} style={INPUT_ICON_STYLE} />
          <input
            type="text"
            data-testid="graph-filter-branch"
            aria-label="按分支筛选"
            list={datalistId}
            value={values.branch}
            placeholder="Branch / Ref"
            onChange={(e) => updateField('branch', e.target.value)}
            style={FILTER_INPUT_STYLE}
          />
          {values.branch && (
            <button
              type="button"
              aria-label="清除分支筛选"
              style={CLEAR_FIELD_BTN_STYLE}
              onClick={() => updateField('branch', '', true)}
            >
              <X size={11} />
            </button>
          )}
          <datalist id={datalistId}>
            {availableBranches.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </div>

        <div style={INPUT_WRAP_STYLE}>
          <User size={12} style={INPUT_ICON_STYLE} />
          <input
            type="text"
            data-testid="graph-filter-author"
            aria-label="按作者筛选"
            value={values.author}
            placeholder="作者"
            onChange={(e) => updateField('author', e.target.value)}
            style={FILTER_INPUT_STYLE}
          />
          {values.author && (
            <button
              type="button"
              aria-label="清除作者筛选"
              style={CLEAR_FIELD_BTN_STYLE}
              onClick={() => updateField('author', '', true)}
            >
              <X size={11} />
            </button>
          )}
        </div>

        <div style={INPUT_WRAP_STYLE}>
          <Search size={12} style={INPUT_ICON_STYLE} />
          <input
            type="text"
            data-testid="graph-filter-message"
            aria-label="按提交信息筛选"
            value={values.message}
            placeholder="提交信息"
            onChange={(e) => updateField('message', e.target.value)}
            style={FILTER_INPUT_STYLE}
          />
          {values.message && (
            <button
              type="button"
              aria-label="清除提交信息筛选"
              style={CLEAR_FIELD_BTN_STYLE}
              onClick={() => updateField('message', '', true)}
            >
              <X size={11} />
            </button>
          )}
        </div>

        <div style={INPUT_WRAP_STYLE}>
          <FileCode2 size={12} style={INPUT_ICON_STYLE} />
          <input
            type="text"
            data-testid="graph-filter-path"
            aria-label="按文件路径筛选"
            value={values.path}
            placeholder="文件路径"
            onChange={(e) => updateField('path', e.target.value)}
            style={{ ...FILTER_INPUT_STYLE, fontFamily: 'var(--font-mono)' }}
          />
          {values.path && (
            <button
              type="button"
              aria-label="清除路径筛选"
              style={CLEAR_FIELD_BTN_STYLE}
              onClick={() => updateField('path', '', true)}
            >
              <X size={11} />
            </button>
          )}
        </div>

        <button
          type="submit"
          className="btn"
          data-testid="graph-filter-apply"
          style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
        >
          应用
        </button>
      </form>
    </div>
  );
}
