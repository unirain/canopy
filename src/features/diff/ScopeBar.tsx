import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Archive, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpFromLine, Check, ChevronDown, ExternalLink,
  FolderGit2, FolderOpen, GitBranch, MessageSquare, RefreshCw, Settings2, ShieldAlert, Terminal,
} from 'lucide-react';
import type { BranchInfo, DiffScope, StashEntry, WorktreeSummary } from '../../types/ipc';
import type { WorkbenchTopbarProps } from '../../types/slots';
import { zhCN } from '../../i18n/zhCN';
import { normalizeAppError } from '../commit-drawer/commitStore';
import { BranchWorktreeControls } from '../git-ops/BranchWorktreeControls';
import { StashPanel } from '../git-ops/StashPanel';
import {
  openExternal, refreshAfterMutation, reportError, requestConfirm, showNotice,
} from '../git-ops/gitActions';
import { useRadarStore } from '../radar/radarStore';
import { useDiffStore } from './diffStore';
import { Popover } from './Popover';
import './workbench.css';

export function ViewOptions() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const store = useDiffStore();
  return (
    <>
      <button className="wb-button" aria-expanded={!!anchor} title="视图选项" aria-label="视图选项"
        data-testid="view-options-btn" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <Settings2 size={16} />
      </button>
      {anchor && <Popover label="视图选项" align="end" anchor={anchor} onClose={() => setAnchor(null)}>
        <div className="wb-segment">
          {(['split', 'unified'] as const).map((layout) => (
            <button key={layout} data-testid={`layout-btn-${layout}`} aria-pressed={store.layout === layout}
              onClick={() => store.setLayout(layout)}>{layout === 'split' ? 'Split' : 'Unified'}</button>
          ))}
        </div>
        <div className="wb-segment">
          {(['continuous', 'single'] as const).map((view) => (
            <button key={view} data-testid={`viewmode-btn-${view}`} aria-pressed={store.viewMode === view}
              onClick={() => store.setViewMode(view)}>{view === 'single' ? '单文件' : '连续滚动'}</button>
          ))}
        </div>
        <hr />
        {([
          ['collapse-unchanged', '折叠未改动上下文', store.collapseUnchanged, store.toggleCollapseUnchanged],
          ['word-wrap', '自动换行', store.wordWrap, store.toggleWordWrap],
          ['whitespace', '显示空白符', store.showWhitespace, store.toggleShowWhitespace],
          ['diff-blame', '行提交者 (Blame)', store.diffBlameEnabled, store.toggleDiffBlame],
          ['file-tree', '折叠文件列表', store.fileTreeCollapsed, store.toggleFileTreeCollapsed],
        ] as const).map(([id, title, value, change]) => (
          <button key={id} data-testid={`toggle-${id}`} aria-pressed={value} onClick={change}>
            <Check size={14} opacity={value ? 1 : 0} />{title}
          </button>
        ))}
      </Popover>}
    </>
  );
}

function ScopeDropdown({ scope, worktree, onScopeChange, onModeChange }: WorkbenchTopbarProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [base, setBase] = useState(scope.kind === 'branch_base' ? scope.baseRef : 'main');
  const [commits, setCommits] = useState(scope.kind === 'commit' ? scope.sha :
    scope.kind === 'range' ? `${scope.fromSha}..${scope.toSha}` : worktree?.headShortSha || 'HEAD');
  const [a, setA] = useState(scope.kind === 'refs' ? scope.refA : 'main');
  const [b, setB] = useState(scope.kind === 'refs' ? scope.refB : 'HEAD');
  const path = worktree?.path;

  useEffect(() => {
    if (!anchor || !path || scope.kind !== 'branch_base') return;
    let current = true;
    void invoke<BranchInfo[]>('list_branches', { worktreePath: path }).then((list) => {
      if (current) setBranches((list ?? []).map((branch) => branch.name));
    }).catch(() => {});
    return () => { current = false; };
  }, [path, anchor, scope.kind]);

  useEffect(() => {
    switch (scope.kind) {
      case 'branch_base': setBase(scope.baseRef); break;
      case 'commit': setCommits(scope.sha); break;
      case 'range': setCommits(`${scope.fromSha}..${scope.toSha}`); break;
      case 'refs': setA(scope.refA); setB(scope.refB); break;
    }
  }, [scope]);

  const choices: [string, string, DiffScope][] = [
    ['uncommitted', zhCN.uncommitted, { kind: 'uncommitted' }],
    ['branch-base', '当前分支 vs Base', { kind: 'branch_base', baseRef: base.trim() || 'main' }],
    ['commits', '指定提交 / 区间', { kind: 'commit', sha: worktree?.headShortSha || 'HEAD' }],
    ['refs', '任意两 Ref 对比', { kind: 'refs', refA: a.trim() || 'main', refB: b.trim() || 'HEAD' }],
  ];
  const label = scope.kind === 'branch_base' ? `vs ${scope.baseRef}`
    : scope.kind === 'refs' ? `${scope.refA} ↔ ${scope.refB}`
    : scope.kind === 'commit' ? `Commit ${scope.sha.slice(0, 8)}`
    : scope.kind === 'range' ? `${scope.fromSha.slice(0, 7)}..${scope.toSha.slice(0, 7)}`
    : zhCN.uncommitted;
  const apply = (next: DiffScope) => {
    onScopeChange(next);
    setAnchor(null);
  };
  const [from, to, extra] = commits.split('..').map((value) => value.trim());
  const validCommits = !!from && to !== '' && extra === undefined;
  return (
    <>
      <button className="wb-button" data-testid="scope-dropdown" aria-expanded={!!anchor} title={label}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <span className="wb-truncate">{label}</span><ChevronDown size={13} />
      </button>
      {anchor && <Popover label="对比范围" anchor={anchor} onClose={() => setAnchor(null)}>
        {choices.map(([id, title, value]) => {
          const current = value.kind === scope.kind || (scope.kind === 'range' && id === 'commits');
          return <button key={id} data-testid={`scope-btn-${id}`} aria-pressed={current}
            onClick={() => value.kind === 'uncommitted' ? apply(value) : !current && onScopeChange(value)}>
            <Check size={14} opacity={current ? 1 : 0} />{title}
          </button>;
        })}
        {scope.kind === 'branch_base' && <form data-testid="scope-branch-base-form"
          onSubmit={(e) => { e.preventDefault(); if (base.trim()) apply({ kind: 'branch_base', baseRef: base.trim() }); }}>
          <input list="wb-branches" data-testid="input-base-ref" aria-label="Base 分支" value={base}
            onChange={(e) => setBase(e.target.value)} />
          <datalist id="wb-branches">{branches.map((name) => <option key={name} value={name} />)}</datalist>
          <button className="btn" disabled={!base.trim()}>对比</button>
        </form>}
        {(scope.kind === 'commit' || scope.kind === 'range') && <form data-testid="scope-commits-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (validCommits) apply(to ? { kind: 'range', fromSha: from, toSha: to } : { kind: 'commit', sha: from });
          }}>
          <input placeholder="SHA 或 A..B" aria-label="提交或区间" data-testid="input-commit-sha"
            value={commits} onChange={(e) => setCommits(e.target.value)} />
          <button className="btn" disabled={!validCommits}>查看</button>
        </form>}
        {scope.kind === 'refs' && <form data-testid="scope-refs-form" onSubmit={(e) => {
          e.preventDefault();
          if (a.trim() && b.trim()) apply({ kind: 'refs', refA: a.trim(), refB: b.trim() });
        }}>
          <input data-testid="input-ref-a" aria-label="起始 Ref" value={a} onChange={(e) => setA(e.target.value)} />
          <input data-testid="input-ref-b" aria-label="目标 Ref" value={b} onChange={(e) => setB(e.target.value)} />
          <button className="btn" disabled={!a.trim() || !b.trim()}>对比</button>
        </form>}
        <hr />
        <button data-testid="mode-tab-files" onClick={() => { setAnchor(null); onModeChange('files'); }}>
          <FolderOpen size={14} />浏览仓库全部文件 <kbd>⌘P</kbd>
        </button>
      </Popover>}
    </>
  );
}

// The graph shows both frequent actions inline. Other modes keep the single priority action.
export function SyncButton({ worktree, onRequestRefresh, graph }: {
  worktree: WorktreeSummary;
  onRequestRefresh: () => void;
  graph?: { preview: boolean; busy: boolean; setBusy: (busy: boolean) => void };
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [stashOpen, setStashOpen] = useState(false);
  const [stashCount, setStashCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const pending = useRadarStore(state => state.branchSwitches[worktree.path]);
  const busy = pending?.busy || (graph?.busy ?? syncing);
  const setBusy = graph?.setBusy ?? setSyncing;
  const { path: worktreePath, ahead, behind, repoName } = worktree;
  const branch = worktree.branch || worktree.headShortSha || 'HEAD';
  const blocked = worktree.conflictState.conflictedFiles.length > 0;
  const pushBlock = pending ? '请先刷新工作区，确认当前分支' : blocked ? '请先解决文件冲突'
    : graph?.preview ? '请先返回当前分支 ' + branch
    : graph && worktree.detached ? '请先切换到本地分支'
    : graph && worktree.unborn ? '请先创建提交' : '';
  const primary = pending ? 'git_fetch' : ahead > 0 ? 'git_push' : behind > 0 ? 'git_pull' : 'git_fetch';
  const title = pending ? 'Fetch' : ahead > 0 ? `↑ Push ${ahead}` : behind > 0 ? `↓ Pull ${behind}` : 'Fetch';
  const close = () => { setAnchor(null); setStashOpen(false); };
  const mutated = () => refreshAfterMutation(worktree, onRequestRefresh);
  useEffect(() => {
    if (!anchor || stashOpen) return;
    let current = true;
    void invoke<StashEntry[]>('list_stashes', { worktreePath }).then((list) => {
      if (current) setStashCount(list?.length || 0);
    }).catch(() => { if (current) setStashCount(0); });
    return () => { current = false; };
  }, [anchor, stashOpen, worktreePath]);

  const sync = async (command: 'git_fetch' | 'git_push' | 'git_pull') => {
    if (busy || blocked || (command === 'git_push' && pushBlock)) return;
    // An error banner can retry a command captured before a branch switch.
    const { branchSwitches, byWorktreeId } = useRadarStore.getState();
    const current = byWorktreeId[worktree.id];
    if (command !== 'git_fetch' && (branchSwitches[worktreePath] ||
        (current && (current.path !== worktreePath || current.branch !== worktree.branch)))) {
      showNotice('分支已变化，请刷新工作区后重试', true);
      return;
    }
    close();
    setBusy(true);
    try {
      await invoke(command, command === 'git_push' ? { worktreePath, forceWithLease: false } : { worktreePath });
      mutated();
      showNotice(command === 'git_push' ? `已 Push 到远端 · ${branch}`
        : command === 'git_pull' ? `已 Pull · ${branch}` : `已 Fetch · ${repoName}`);
    } catch (err) {
      const error = normalizeAppError(err);
      if (error.code === 'MERGE_CONFLICT') mutated();
      else reportError(error, () => sync(command));
    } finally { setBusy(false); }
  };
  const readLease = async () => {
    const rows = await invoke<BranchInfo[]>('list_branches', { worktreePath });
    const local = rows?.find(row => row.isCurrent && !row.isRemote && row.name === branch);
    const tip = rows?.find(row => row.isRemote && row.name === local?.upstream);
    if (!local?.upstream || !tip?.headSha || !local.headSha) return null;
    return { branch, upstream: local.upstream, head: local.headSha, expected: tip.headSha,
      ahead: local.ahead, behind: local.behind };
  };
  const forcePush = async () => {
    if (busy || pushBlock) return;
    close();
    setBusy(true);
    try {
      const lease = await readLease();
      if (!lease) {
        showNotice('无法确认远端分支，请先 Fetch 并检查上游设置', true);
        return;
      }
      requestConfirm({
        kind: 'force_push_lease', worktreePath, repoName, branch,
        remoteBranch: lease.upstream, ahead: lease.ahead, behind: lease.behind,
      }, async () => {
        const latest = await readLease();
        if (useRadarStore.getState().branchSwitches[worktreePath] || !latest ||
          latest.upstream !== lease.upstream || latest.head !== lease.head ||
          latest.expected !== lease.expected || latest.ahead !== lease.ahead || latest.behind !== lease.behind) {
          showNotice('分支、提交或推送目标已变化，请重新确认', true);
          return;
        }
        await invoke('git_push', { worktreePath, forceWithLease: true });
        mutated();
        showNotice(`已安全强推到 ${lease.upstream}`);
      });
    } catch (err) {
      reportError(normalizeAppError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={graph ? 'graph-sync' : 'wb-sync'} data-anchor="sync" aria-busy={busy}>
      {graph ? <>
        <button type="button" className="wb-button" data-testid="graph-push" disabled={busy || !!pushBlock}
          title={pushBlock || `Push · ${branch}`} onClick={() => void sync('git_push')}>
          <ArrowUpFromLine size={14} />Push{ahead > 0 && !pushBlock && <b>{ahead}</b>}
        </button>
        <button type="button" className="wb-button" data-testid="graph-fetch" disabled={busy || blocked}
          title={blocked ? '请先解决文件冲突' : `Fetch · ${repoName}`} onClick={() => void sync('git_fetch')}>
          <ArrowDownToLine size={14} />Fetch
        </button>
      </> : (
        <button className="wb-button" data-testid="sync-primary" disabled={busy || blocked}
          title={blocked ? '请先解决文件冲突' : title} onClick={() => void sync(primary)}>
          {busy ? '同步中…' : title}
        </button>
      )}
      <button className="wb-button" data-testid="sync-dropdown" aria-label="同步与外部工具"
        aria-expanded={!!anchor} onClick={(e) => anchor ? close() : setAnchor(e.currentTarget)}>
        <ChevronDown size={13} />
      </button>
      {anchor && <Popover anchor={anchor} align="end" onClose={close} panel={stashOpen}
        label={stashOpen ? 'Stash 暂存管理' : '同步与外部工具'}>
        {stashOpen ? <StashPanel worktree={worktree} onMutated={mutated} onError={reportError}
          onNotice={showNotice} onClose={close} onRequestDropConfirm={(entry, action) => requestConfirm({
            kind: 'stash_drop', worktreePath, repoName, index: entry.index, refName: entry.refName, message: entry.message,
          }, action)} /> : <>
          {([['git_fetch', 'Fetch', RefreshCw], ['git_pull', 'Pull', ArrowDown], ['git_push', 'Push', ArrowUp]] as const)
            .filter(([command]) => !graph || command === 'git_pull')
            .map(([command, name, Icon]) => <button key={command} data-testid={`git-op-${name.toLowerCase()}`}
              disabled={busy || blocked || graph?.preview || (command !== 'git_fetch' && !!pending)}
              onClick={() => void sync(command)}>
              <Icon size={14} />{name}{graph && behind > 0 && ` ↓ ${behind}`}
            </button>)}
          <hr />
          <button data-testid="git-op-stashes-btn" onClick={() => setStashOpen(true)}>
            <Archive size={14} />Stash 暂存管理…{stashCount > 0 && <span className="badge">{stashCount}</span>}
          </button>
          {([['editor', zhCN.externalEditor, ExternalLink], ['terminal', zhCN.terminal, Terminal],
            ['finder', zhCN.finder, FolderOpen]] as const).map(([kind, name, Icon]) => (
            <button key={kind} data-testid={`sync-open-${kind}`} onClick={() => { close(); void openExternal(worktreePath, kind); }}>
              <Icon size={14} />{name}
            </button>
          ))}
          <hr />
          <button data-testid="git-op-force-push-lease" className="wb-caution" disabled={busy || !!pushBlock}
            onClick={forcePush}><ShieldAlert size={14} />安全强推 (--force-with-lease)…</button>
        </>}
      </Popover>}
    </div>
  );
}

export function WorkbenchTopbar(props: WorkbenchTopbarProps) {
  const { mode, worktree, onModeChange, onRequestRefresh, onSelectWorktree, onToggleNotes, notesOpen, openNoteCount } = props;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const repo = useRadarStore((s) => worktree ? s.reposById[worktree.repoId] : undefined);
  const byId = useRadarStore((s) => s.byWorktreeId);
  const pending = useRadarStore(s => worktree && s.branchSwitches[worktree.path]);
  useEffect(() => { setAnchor(null); }, [worktree?.path, mode]);
  if (!worktree) return null;
  const IdentityIcon = mode === 'graph' ? FolderGit2 : GitBranch;
  const identity = pending ? worktree.repoName + ' / 待刷新'
    : `${worktree.repoName} / ${worktree.branch || worktree.headShortSha || 'HEAD'}`;

  return (
    <header data-testid="workbench-topbar" className="wb-topbar">
      <div data-anchor="branch" className="wb-identity">
        <button className="wb-button" data-testid="git-op-branches-btn" disabled={!!pending} title={identity} aria-expanded={!!anchor}
          onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
          <IdentityIcon size={15} />
          <span className="wb-truncate">{mode === 'graph' ? worktree.repoName : identity}</span>
          <ChevronDown size={13} />
        </button>
        {anchor && <Popover anchor={anchor} panel label="Branch 与 Worktree" onClose={() => setAnchor(null)}>
          <BranchWorktreeControls worktree={worktree} onError={reportError} onNotice={showNotice}
            siblingWorktrees={repo?.worktreeIds.map((id) => byId[id]).filter(Boolean) ?? [worktree]}
            onMutated={() => refreshAfterMutation(worktree, onRequestRefresh)}
            onRequestConfirm={requestConfirm} onClose={() => setAnchor(null)}
            onOpenPath={(path) => void openExternal(path, 'finder')}
            onSelectWorktree={(id) => { setAnchor(null); onSelectWorktree(id); }} />
        </Popover>}
      </div>
      <div data-anchor="mode" className="wb-segment">
        <button data-testid="mode-tab-diff" aria-pressed={mode === 'diff'} onClick={() => onModeChange('diff')}>改动</button>
        <button data-testid="mode-tab-graph" aria-pressed={mode === 'graph'} onClick={() => onModeChange('graph')}>提交图</button>
      </div>
      {mode !== 'graph' && <div data-anchor="scope" className="wb-scope">
        {mode === 'files' ? <button className="wb-button" aria-pressed="true" data-testid="files-exit"
          onClick={() => onModeChange('diff')}>仓库文件 · 返回改动</button>
          : <ScopeDropdown key={worktree.path} {...props} />}
      </div>}
      <div data-anchor="review" className="wb-utilities">
        {mode === 'diff' && <ViewOptions />}
        <button className="wb-button" data-testid="toggle-notes" title="审阅批注 (⌘⇧N)"
          aria-pressed={!!notesOpen} onClick={onToggleNotes}>
          <MessageSquare size={14} />批注 ({openNoteCount})
        </button>
      </div>
      {mode !== 'graph' && <SyncButton key={worktree.path} worktree={worktree} onRequestRefresh={onRequestRefresh} />}
    </header>
  );
}
