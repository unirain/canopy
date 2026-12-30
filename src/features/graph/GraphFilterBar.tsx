import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  FileCode2,
  FilterX,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  RefreshCw,
  SlidersHorizontal,
  Search,
  User,
  X,
} from 'lucide-react';
import { Popover } from '../diff/Popover';
import type { BranchInfo, WorktreeSummary } from '../../types/ipc';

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
  branches: readonly BranchInfo[];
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

function BranchScope({ values, worktree, branches, onChange }:
  Pick<GraphFilterBarProps, 'values' | 'worktree' | 'branches' | 'onChange'>) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const branch = values.branch.trim();
  const current = branch ? !worktree.detached && branch === worktree.branch : values.worktreeScope === 'current';
  const here = worktree.detached ? '当前 HEAD · ' + (worktree.headShortSha ?? 'HEAD')
    : '当前分支 · ' + (worktree.branch || 'HEAD');
  const label = current ? here : branch || '全部分支';
  const close = () => {
    setAnchor(null);
    setQuery('');
  };
  const choose = (worktreeScope: GraphFilterValues['worktreeScope'], name = '') => {
    onChange({ ...values, branch: name, worktreeScope }, true);
    close();
    anchor?.focus({ preventScroll: true });
  };
  const needle = query.trim().toLowerCase();
  // Decorations can also name tags, symbolic HEADs and stash. Only offer
  // branches returned by list_branches in these two groups.
  const matches = anchor ? branches.filter(({ name, isCurrent }) =>
    (worktree.detached || (!isCurrent && name !== worktree.branch)) && name.toLowerCase().includes(needle)) : [];
  const showCurrent = !needle || here.toLowerCase().includes(needle);
  const ScopeIcon = (!current && !branch) || (branch && branches.some(b => b.name === branch && b.isRemote))
    ? Globe : worktree.detached && current ? GitCommitHorizontal : GitBranch;
  const groups = [
    { label: '本地分支', items: matches.filter(b => !b.isRemote), Icon: GitBranch },
    { label: '远端分支', items: matches.filter(b => b.isRemote), Icon: Globe },
  ];

  return (
    <>
      <button type="button" className="wb-button graph-scope-trigger" data-testid="graph-scope-trigger"
        aria-expanded={!!anchor} aria-haspopup="dialog" title={'查看范围 · ' + label}
        onClick={event => anchor ? close() : setAnchor(event.currentTarget)}>
        <ScopeIcon size={13} /><span className="wb-truncate">{label}</span><ChevronDown size={12} />
      </button>
      {anchor && (
        <Popover anchor={anchor} panel label="选择提交范围" onClose={close}>
          <div className="graph-scope-menu" onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
            const container = event.currentTarget;
            const controls = Array.from(container.querySelectorAll<HTMLElement>('input, button'));
            const index = controls.indexOf(event.target as HTMLElement);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              controls[(index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length].focus();
            } else if (event.key === 'Enter' && index === 0) {
              event.preventDefault();
              controls[1]?.click();
            }
          }}>
            <label className="graph-field">
              <Search size={13} />
              <input autoFocus aria-label="搜索分支" data-testid="graph-scope-query" placeholder="搜索分支"
                value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <div className="graph-scope-list">
              {!needle && <button type="button" data-testid="graph-scope-all" aria-pressed={!current && !branch}
                onClick={() => choose('all')}>
                <Globe size={14} />
                <span>全部分支<small>包括远端分支、标签和其他工作区的历史</small></span>
                {!current && !branch && <Check size={14} />}
              </button>}
              {showCurrent && <button type="button" data-testid="graph-scope-worktree" aria-pressed={current}
                title={here} onClick={() => choose('current')}>
                <GitCommitHorizontal size={14} />
                <span className="wb-truncate">{here}<small>从当前 HEAD 回溯，包含已合并的提交</small></span>
                {current && <Check size={14} />}
              </button>}
              {groups.map(({ items, Icon, label }) => items.length > 0 && (
                <section key={label} aria-label={label}>
                  <h4>{label}</h4>
                  {items.map(({ name }) => (
                    <button key={name} type="button" title={name} aria-pressed={branch === name}
                      onClick={() => choose('all', name)}>
                      <Icon size={13} /><span className="wb-truncate">{name}</span>
                      {branch === name && <Check size={14} />}
                    </button>
                  ))}
                </section>
              ))}
              {!showCurrent && !matches.length && <p role="status">没有匹配的分支</p>}
            </div>
            <footer>仅筛选提交，工作区保持原分支</footer>
          </div>
        </Popover>
      )}
    </>
  );
}

export function GraphFilterBar({
  worktree,
  values,
  availableBranches,
  branches,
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
        <BranchScope values={values} worktree={worktree} branches={branches} onChange={onChange} />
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
