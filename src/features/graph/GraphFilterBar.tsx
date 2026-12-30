import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ChevronDown,
  FileCode2,
  FilterX,
  GitBranch,
  GitFork,
  Globe,
  RefreshCw,
  SlidersHorizontal,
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

const FIELDS = [
  { name: 'branch', label: '分支', Icon: GitBranch },
  { name: 'author', label: '作者', Icon: User },
  { name: 'message', label: '提交信息', Icon: Search },
  { name: 'path', label: '文件路径', Icon: FileCode2 },
] as const;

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
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const activeFilterCount = countActiveGraphFilters(values);

  const fieldCount = FIELDS.filter(({ name }) => values[name].trim()).length;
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
    <div data-testid="graph-filter-bar" className="graph-filters">
      <div className="wb-row graph-scope-row">
        <div role="group" aria-label="Worktree 范围" className="wb-segment">
          <button type="button" data-testid="graph-scope-all" aria-pressed={values.worktreeScope === 'all'}
            onClick={() => updateField('worktreeScope', 'all', true)}>
            <Globe size={12} />全部 Ref
          </button>
          <button type="button" data-testid="graph-scope-worktree" aria-pressed={values.worktreeScope === 'current'}
            title={'仅显示此 Worktree 的提交 ' + worktree.path}
            onClick={() => updateField('worktreeScope', 'current', true)}>
            <GitFork size={12} />当前 Worktree
          </button>
        </div>
        <span className="graph-branch wb-truncate mono" title={worktree.repoName + ' · ' + branchLabel}>
          {worktree.repoName} · {branchLabel}
        </span>
        <button type="button" className="wb-button graph-advanced" data-testid="graph-advanced-search"
          aria-expanded={expanded} aria-controls={formId} aria-label="高级搜索"
          title={expanded ? '收起高级搜索' : '高级搜索'} onClick={() => setExpanded(open => !open)}>
          <SlidersHorizontal size={13} /><span>高级搜索</span>
          {fieldCount > 0 && <b>{fieldCount}</b>}
          <ChevronDown size={12} />
        </button>
      </div>
      <form id={formId} hidden={!expanded} data-testid="graph-filter-form" onSubmit={handleSubmit}>
        {FIELDS.map(({ name, label, Icon }) => (
          <div className="graph-field" key={name}>
            <Icon size={12} />
            <input type="text" data-testid={'graph-filter-' + name} aria-label={'按' + label + '筛选'}
              list={name === 'branch' ? datalistId : undefined} value={values[name]}
              placeholder={label} onChange={event => updateField(name, event.target.value)} />
            {values[name] && (
              <button type="button" aria-label={'清除' + label + '筛选'} onClick={() => updateField(name, '', true)}>
                <X size={11} />
              </button>
            )}
          </div>
        ))}
        <datalist id={datalistId}>
          {availableBranches.map(branch => <option key={branch} value={branch} />)}
        </datalist>
      </form>
      <div className="graph-filter-actions wb-row">
        <span data-testid="graph-commit-count">{commitCount}{hasMore ? '+' : ''} 条提交</span>
        {hasWip && <span className="graph-wip badge badge-warn">待提交</span>}
        {hasMore && (
          <button type="button" className="wb-button" data-testid="graph-toolbar-load-more"
            title="再载入 200 条" aria-label="再载入 200 条" disabled={isLoading || isLoadingMore} onClick={onLoadMore}>
            <ChevronDown size={13} /><span>{isLoadingMore ? '正在载入…' : '再载入 200 条'}</span>
          </button>
        )}
        <button type="button" className="wb-button graph-clear" data-testid="graph-clear-filters"
          title="清空筛选" aria-label="清空筛选" disabled={activeFilterCount === 0} onClick={onClear}>
          <FilterX size={13} /><span>清空筛选</span>
        </button>
        <button type="button" className="wb-button" data-testid="graph-refresh-btn"
          title="刷新提交图" aria-label="刷新提交图" disabled={isLoading} onClick={onRefresh}>
          <RefreshCw size={13} />
        </button>
        {expanded && <button type="submit" form={formId} className="btn" data-testid="graph-filter-apply">应用</button>}
      </div>
    </div>
  );
}
