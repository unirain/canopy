import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilterX,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  Globe,
  List,
  RefreshCw,
  SlidersHorizontal,
  Tag,
  Search,
  User,
  X,
} from 'lucide-react';
import { RepoGlyph } from '../../components/RepoGlyph';
import { zhCN } from '../../i18n/zhCN';
import { normalizeAppError } from '../commit-drawer/commitStore';
import { refreshAfterMutation, reportError, showNotice } from '../git-ops/gitActions';
import { useRadarStore } from '../radar/radarStore';
import { SyncButton } from '../diff/ScopeBar';
import { Popover } from '../diff/Popover';
import type { BranchInfo, WorktreeSummary } from '../../types/ipc';

export interface GraphFilterValues {
  branch: string;
  author: string;
  message: string;
  fromDate: string;
  toDate: string;
  path: string;
  worktreeScope: 'all' | 'current';
}

export const EMPTY_GRAPH_FILTERS: GraphFilterValues = {
  branch: '',
  author: '',
  message: '',
  fromDate: '',
  toDate: '',
  path: '',
  worktreeScope: 'current',
};

export interface GraphFilterBarProps {
  worktree: WorktreeSummary;
  values: GraphFilterValues;
  availableBranches: string[];
  branches: readonly BranchInfo[];
  hasWip: boolean;
  isLoading: boolean;
  onChange: (next: GraphFilterValues, immediate?: boolean) => void;
  onClear: () => void;
  onRefresh: () => void;
  compact: boolean;
  onToggleCompact: () => void;
  onOpenDetail?: () => void;
}

const FIELDS = [
  { name: 'branch', label: '分支', Icon: GitBranch },
  { name: 'author', label: '作者', Icon: User },
  { name: 'message', label: '提交信息', Icon: Search },
  { name: 'path', label: '文件路径', Icon: FileCode2 },
] as const;

export function countActiveGraphFilters(values: GraphFilterValues): number {
  return FIELDS.filter(({ name }) => values[name].trim()).length + Number(!!(values.fromDate || values.toDate));
}

function BranchScope({ values, worktree, branches, onChange, busy, setBusy }:
  Pick<GraphFilterBarProps, 'values' | 'worktree' | 'branches' | 'onChange'> &
  { busy: boolean; setBusy: (busy: boolean) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const branch = values.branch.trim();
  const current = branch ? !worktree.detached && branch === worktree.branch : values.worktreeScope === 'current';
  const head = worktree.detached ? 'HEAD · ' + (worktree.headShortSha || '—') : worktree.branch || 'HEAD';
  const here = worktree.detached ? head : '当前分支 · ' + head;
  const label = current ? head : branch.replace(/^refs\/tags\//, '') || '全部分支';
  const { kind, conflictedFiles } = worktree.conflictState;
  const blocked = kind === 'merge' || kind === 'revert' || conflictedFiles.length > 0;
  const close = () => {
    setAnchor(null);
    setQuery('');
  };
  const choose = (worktreeScope: GraphFilterValues['worktreeScope'], name = '') => {
    onChange({ ...values, branch: name, worktreeScope }, true);
    close();
    anchor?.focus({ preventScroll: true });
  };
  const switchBranch = async (name: string) => {
    if (busy || blocked) return;
    setBusy(true);
    try {
      const confirmed = await useRadarStore.getState().switchBranch(worktree, name);
      refreshAfterMutation(worktree, () => choose('current'));
      if (confirmed) showNotice(`已切换到 ${name}`);
    } catch (err) {
      close();
      reportError(normalizeAppError(err));
    } finally {
      setBusy(false);
    }
  };
  const needle = query.trim().toLowerCase();
  // Decorations can also name tags, symbolic HEADs and stash. Only offer
  // branches returned by list_branches in these two groups.
  const matches = anchor ? branches.filter(({ name, isCurrent }) =>
    (worktree.detached || (!isCurrent && name !== worktree.branch)) && name.toLowerCase().includes(needle)) : [];
  const showCurrent = !needle || here.toLowerCase().includes(needle);
  const ScopeIcon = (!current && !branch) || (branch && branches.some(b => b.name === branch && b.isRemote))
    ? Globe : branch.startsWith('refs/tags/') ? Tag
    : worktree.detached && current ? GitCommitHorizontal : GitBranch;
  const groups = [
    { label: '本地分支', items: matches.filter(b => !b.isRemote), Icon: GitBranch },
    { label: '远端分支', items: matches.filter(b => b.isRemote), Icon: Globe },
  ];

  return (
    <>
      <button type="button" className="wb-button graph-scope-trigger" data-testid="graph-scope-trigger"
        aria-expanded={!!anchor} aria-haspopup="dialog" title={current ? here : '查看范围 · ' + label + '（' + here + '）'}
        onClick={event => anchor ? close() : setAnchor(event.currentTarget)}>
        <ScopeIcon size={14} /><span className="wb-truncate">{label}</span><ChevronDown size={12} />
      </button>
      {anchor && (
        <Popover anchor={anchor} panel label="选择提交范围" onClose={close}>
          <div className="graph-scope-menu" onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
            const container = event.currentTarget;
            // Arrow keys browse history only. Tab reaches the explicit checkout actions.
            const controls = Array.from(container.querySelectorAll<HTMLElement>('input, button[aria-pressed]'));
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
              {showCurrent && <button type="button" data-testid="graph-scope-worktree" aria-pressed={current}
                title={here} onClick={() => choose('current')}>
                <GitCommitHorizontal size={14} />
                <span className="wb-truncate">{here}<small>从当前 HEAD 回溯，包含已合并的提交</small></span>
                {current && <Check size={14} />}
              </button>}
              {!needle && <button type="button" data-testid="graph-scope-all" aria-pressed={!current && !branch}
                onClick={() => choose('all')}>
                <Globe size={14} />
                <span>全部分支<small>包括远端分支、标签和其他工作区的历史</small></span>
                {!current && !branch && <Check size={14} />}
              </button>}
              {groups.map(({ items, Icon, label }) => items.length > 0 && (
                <section key={label} aria-label={label}>
                  <h4>{label}</h4>
                  {items.map(({ name, isRemote }) => (
                    <div key={name} className="graph-branch-row">
                      <button type="button" title={'查看提交 · ' + name} aria-pressed={branch === name}
                        onClick={() => choose('all', name)}>
                        <Icon size={13} /><span className="wb-truncate">{name}</span>
                        {branch === name && <Check size={14} />}
                      </button>
                      {!isRemote && <button type="button" className="graph-switch" disabled={busy || blocked}
                        title={blocked ? '请先解决冲突或完成当前操作' : '切换到 ' + name}
                        aria-label={'切换到 ' + name} onClick={() => void switchBranch(name)}>切换</button>}
                    </div>
                  ))}
                </section>
              ))}
              {!showCurrent && !matches.length && <p role="status">没有匹配的分支</p>}
            </div>
            <footer>点击分支名查看历史，点击「切换」更改工作区分支</footer>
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
  hasWip,
  isLoading,
  onChange,
  onClear,
  onRefresh,
  compact,
  onToggleCompact,
  onOpenDetail,
}: GraphFilterBarProps) {
  const datalistId = useId();
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRadarStore(state => state.branchSwitches[worktree.path]);
  const refresh = () => {
    if (pending) void useRadarStore.getState().retryBranchRefresh(worktree);
    onRefresh();
  };
  const branch = values.branch.trim();
  const preview = !!branch && branch !== worktree.branch;
  const fieldCount = countActiveGraphFilters(values);
  const canReset = fieldCount > 0 || values.worktreeScope !== EMPTY_GRAPH_FILTERS.worktreeScope;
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
      <div className="graph-toolbar">
        {!expanded && <div className="graph-field graph-quick-search">
          <Search size={13} />
          <input placeholder="提交信息或 SHA" aria-label="搜索提交信息或 SHA" data-testid="graph-quick-search"
            title="输入提交信息筛选，或输入 SHA 后按回车查看该提交及其历史"
            value={values.message} onChange={event => updateField('message', event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              const text = values.message.trim();
              if (event.key === 'Escape') updateField('message', '', true);
              if (event.key === 'Enter') {
                // The existing ref filter accepts an abbreviated commit ID.
                if (/^[a-f0-9]{7,40}$/i.test(text)) {
                  onChange({ ...values, message: '', branch: text, worktreeScope: 'all' }, true);
                } else onChange(values, true);
              }
            }} />
          {values.message && <button type="button" aria-label="清除提交搜索"
            onClick={() => updateField('message', '', true)}><X size={12} /></button>}
        </div>}
        <div className="graph-scope-row">
          <span className="graph-worktree" data-testid="graph-worktree"
            title={`${worktree.isMain ? '主 Worktree' : 'Worktree'} · ${worktree.path}${hasWip ? ' · 待提交' : ''}`}>
            <GitFork size={14} /><span className="wb-truncate">{worktree.name}</span>
            {hasWip && <i aria-label="待提交" />}
          </span>
          <ChevronRight size={13} />
          {pending ? (
            <button className="wb-button wb-caution" disabled={pending.busy} type="button" data-testid="graph-branch-retry"
              title={`正在确认分支 ${pending.name}，点击重新刷新工作区`} onClick={refresh}>
              <RefreshCw size={13} /><span className="wb-truncate">{pending.busy ? '切换中…' : '重试刷新分支'}</span>
            </button>
          ) : (
            <BranchScope values={values} worktree={worktree} branches={branches} onChange={onChange}
              busy={busy} setBusy={setBusy} />
          )}
        </div>
        <SyncButton worktree={worktree} graph={{ preview, busy, setBusy }} onRequestRefresh={() => {
          void useRadarStore.getState().refreshWorkspace();
          onRefresh();
        }} />
        <div className="graph-filter-actions">
          <button type="button" className="wb-button graph-advanced" data-testid="graph-advanced-search"
            aria-expanded={expanded} aria-controls={formId} aria-label="高级搜索"
            title={expanded ? '收起高级搜索' : '高级搜索'} onClick={() => setExpanded(open => !open)}>
            <SlidersHorizontal size={14} /><span>高级搜索</span>
            {fieldCount > 0 && <b>{fieldCount}</b>}
            <ChevronDown size={12} />
          </button>
          {canReset && <button type="button" className="wb-button" data-testid="graph-clear-filters"
            title="清空筛选" aria-label="清空筛选" onClick={onClear}><FilterX size={14} /></button>}
          <button type="button" className="wb-button graph-log-toggle" data-testid="graph-compact-history"
            title={compact ? '显示完整列' : '精简日志'} aria-label="精简日志"
            aria-pressed={compact} onClick={onToggleCompact}><List size={15} /></button>
          <button type="button" className="wb-button" data-testid="graph-refresh-btn"
            title="刷新提交图" aria-label="刷新提交图" disabled={isLoading || busy || pending?.busy} onClick={refresh}>
            <RefreshCw size={14} />
          </button>
          {onOpenDetail && (
            <button type="button" className="wb-button" data-testid="commit-detail-open"
              title={zhCN.openCommitDetail + ' · ' + worktree.repoName} aria-label={zhCN.openCommitDetail} onClick={onOpenDetail}>
              <RepoGlyph name={worktree.repoName} />
            </button>
          )}
        </div>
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
        <div className="graph-dates">
          <label className="graph-field">从<input type="date" aria-label="提交开始日期" value={values.fromDate}
            max={values.toDate || undefined} onChange={e => updateField('fromDate', e.currentTarget.value)} /></label>
          <label className="graph-field">至<input type="date" aria-label="提交结束日期" value={values.toDate}
            min={values.fromDate || undefined} onChange={e => updateField('toDate', e.currentTarget.value)} /></label>
          {(values.fromDate || values.toDate) && <button type="button" className="wb-button" aria-label="清除日期筛选"
            onClick={() => onChange({ ...values, fromDate: '', toDate: '' }, true)}><X size={13} /></button>}
        </div>
        <button type="submit" className="btn" data-testid="graph-filter-apply">应用</button>
      </form>
    </div>
  );
}
