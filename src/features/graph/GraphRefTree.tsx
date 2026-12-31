import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Folder, GitBranch, GitCommitHorizontal, Globe, Search, Tag, X } from 'lucide-react';
import { zhCN } from '../../i18n/zhCN';
import type { BranchInfo } from '../../types/ipc';
import type { GraphFilterBarProps } from './GraphFilterBar';

type Props = Pick<GraphFilterBarProps, 'worktree' | 'branches' | 'values' | 'onChange' | 'isLoading' | 'onRefresh'> & {
  tags?: string[];
};

interface RefGroup {
  folders: Map<string, RefGroup>;
  branches: BranchInfo[];
}

function groupBranches(branches: readonly BranchInfo[], remote: boolean, query: string) {
  const root: RefGroup = { folders: new Map(), branches: [] };
  for (const branch of branches) {
    if (!!branch.isRemote !== remote || !branch.name.toLowerCase().includes(query)) continue;
    let group = root;
    for (const part of branch.name.split('/').slice(0, -1)) {
      if (!group.folders.has(part)) group.folders.set(part, { folders: new Map(), branches: [] });
      group = group.folders.get(part)!;
    }
    group.branches.push(branch);
  }
  return root;
}

export function GraphRefTree({ worktree, branches, values, onChange, tags, isLoading, onRefresh }: Props) {
  const [search, setSearch] = useState('');
  const [folded, setFolded] = useState(new Set(['tags']));
  const query = search.trim().toLowerCase();
  const local = useMemo(() => groupBranches(branches, false, query), [branches, query]);
  const remote = useMemo(() => groupBranches(branches, true, query), [branches, query]);
  const matchingTags = useMemo(() => query ? tags?.filter(tag => tag.toLowerCase().includes(query)) : tags,
    [tags, query]);
  const selected = values.branch.trim();
  const current = !selected && values.worktreeScope === 'current';
  const choose = (branch = '', head = false) => {
    onChange({ ...values, branch, worktreeScope: head ? 'current' : 'all' }, true);
  };
  function group(key: string, label: string, depth: number, children: () => ReactNode) {
    const closed = !query && folded.has(key);
    return <div key={key}>
      <button type="button" className="ref-folder" disabled={!!query} aria-expanded={!closed}
        style={{ paddingInlineStart: 5 + 14 * depth }} onClick={() => {
          const next = new Set(folded);
          if (closed) next.delete(key);
          else next.add(key);
          setFolded(next);
        }}>
        {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        {depth > 0 && <Folder size={14} />}<span className="wb-truncate">{label}</span>
      </button>
      {!closed && children()}
    </div>;
  }

  function renderBranches(tree: RefGroup, key: string, depth: number): ReactNode {
    return <>
      {tree.branches.map(({ name, isCurrent, ahead, behind, isRemote }) => {
        const head = !worktree.detached && !isRemote && (isCurrent || name === worktree.branch);
        const Icon = head ? Tag : GitBranch;
        return <button type="button" key={name} data-testid={'graph-tree-branch-' + name}
          aria-label={'查看分支 ' + name} aria-pressed={selected === name || (head && current)}
          style={{ paddingInlineStart: 23 + depth * 14 }} title={'查看提交 · ' + name}
          onClick={() => choose(head ? '' : name, head)}>
          <Icon className={head ? 'ref-current' : undefined} size={13} />
          <span className="wb-truncate">{name.split('/').at(-1)}</span>
          {ahead > 0 && <small>↑{ahead}</small>}{behind > 0 && <small>↓{behind}</small>}
        </button>;
      })}
      {Array.from(tree.folders, ([label, sub]) => group(key + '/' + label, label, depth,
        () => renderBranches(sub, key + '/' + label, Math.min(depth + 1, 6))))}
    </>;
  }

  const hasLocal = local.branches.length + local.folders.size > 0;
  const hasRemote = remote.branches.length + remote.folders.size > 0;
  return <>
    <div className="radar-search">
      <Search size={13} />
      <input data-testid="graph-ref-search" placeholder={zhCN.searchRefs} aria-label={zhCN.searchRefs}
        value={search} onChange={e => setSearch(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Escape') setSearch(''); }} />
      {search && <button className="radar-icon" aria-label="清除分支搜索" onClick={() => setSearch('')}><X size={12} /></button>}
    </div>
    <div className="graph-ref-tree" role="group" aria-label="提交范围">
      {!query && <>
        <button type="button" onClick={() => choose('', true)} title="从当前 HEAD 回溯">
          <GitCommitHorizontal size={14} />HEAD（当前分支）
        </button>
        <button type="button" aria-pressed={!selected && !current} onClick={() => choose()}>
          <Globe size={13} />全部分支
        </button>
      </>}
      {hasLocal && group('local', '本地分支', 0, () => renderBranches(local, 'local', 1))}
      {hasRemote && group('remote', '远端分支', 0, () => renderBranches(remote, 'remote', 1))}
      {(!query || !matchingTags || matchingTags.length > 0) && group('tags', '标签', 0, () => {
        if (!matchingTags) return isLoading ? <p role="status">正在读取标签…</p>
          : <button type="button" onClick={onRefresh}>读取标签失败，重试</button>;
        if (!matchingTags.length) return <p>暂无标签</p>;
        return matchingTags.map(tag => (
          <button type="button" key={tag} title={tag} aria-pressed={selected === 'refs/tags/' + tag}
            onClick={() => choose('refs/tags/' + tag)}>
            <Tag size={13} /><span className="wb-truncate">{tag}</span>
          </button>
        ));
      })}
      {query && !hasLocal && !hasRemote && matchingTags?.length === 0 && <p>没有匹配的分支或标签</p>}
    </div>
  </>;
}
