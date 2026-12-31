import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Check, ChevronsDownUp, Copy, FileDiff, GitCommitHorizontal, GitMerge,
  Pilcrow, RefreshCw, RotateCcw, WrapText, X,
} from 'lucide-react';
import { DiffRendererAdapter } from '../../components/diff/DiffRendererAdapter';
import { useBlameStore } from '../../components/diff/blameStore';
import { formatAppErrorSummary, zhCN } from '../../i18n/zhCN';
import type {
  CommitDetailMeta, CommitGraphNode, DiffBundle, DiffChangeStatus, DiffScope, WorktreeSummary,
} from '../../types/ipc';
import { patchUiPrefs, readUiPrefs } from '../../utils/uiPrefs';
import { FallbackCards } from '../diff/FallbackCards';
import { useDiffStore } from '../diff/diffStore';

interface CommitDetailPaneProps {
  worktree: WorktreeSummary;
  sha: string | null;
  node?: CommitGraphNode;
  refreshTick: number;
  onClose: () => void;
  onInspect: (sha: string) => void;
  onReturn?: () => void;
  onClearFilters?: () => void;
  onExpandCommit: (sha: string) => void;
  onExpandWip?: () => void;
  onRevert: (commit: Pick<CommitDetailMeta, 'sha' | 'subject'>) => void;
}

function useCommitDetail({ worktree, sha, node, refreshTick }: CommitDetailPaneProps) {
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  const wip = !!node?.isWip;
  const lastChange = wip ? worktree.lastRefreshedAt : null;
  const target = useMemo(() => ({
    worktreePath: worktree.path, refreshTick, lastChange, attempt,
    scope: !sha ? null : wip ? { kind: 'uncommitted' } as const : { kind: 'commit', sha } as const,
  } as const), [worktree.path, sha, wip, refreshTick, lastChange, attempt]);
  const [result, setResult] = useState<{ target: typeof target; bundle?: DiffBundle; error?: string }>();

  useEffect(() => {
    const { worktreePath, scope } = target;
    if (!scope) return;
    const id = ++request.current;
    const timer = setTimeout(async () => {
      try {
        if (scope.kind === 'uncommitted') useBlameStore.getState().evictWorkingTree(worktreePath);
        const bundle = await invoke<DiffBundle>('get_worktree_diff', { worktreePath, scope });
        if (id === request.current) setResult({ target, bundle });
      } catch (err) {
        if (id !== request.current) return;
        // The command logs redacted diagnostics. Git stderr can contain paths and source text.
        const error = formatAppErrorSummary({ code: (err as { code?: string })?.code });
        setResult({ target, error });
      }
    }, 100);
    return () => { clearTimeout(timer); request.current = id + 1; };
  }, [target]);

  // Hide the previous Diff immediately, including the frame before effects run.
  const current = result?.target === target ? result : undefined;
  return { ...current, scope: target.scope, retry: () => setAttempt(value => value + 1) };
}

function CopySha({ sha }: { sha: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 1500);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await invoke('copy_to_clipboard', { text: sha }).catch(() => navigator.clipboard.writeText(sha));
      setStatus('已复制');
    } catch {
      setStatus('复制失败');
    }
  }
  return (
    <button type="button" className="wb-button" data-testid="graph-copy-sha" onClick={copy}
      title="复制 SHA" aria-label="复制 SHA">
      {status === '已复制' ? <Check size={12} /> : <Copy size={12} />}
      {status || '复制 SHA'}
    </button>
  );
}

const STATUS: Record<DiffChangeStatus, [string, string]> = {
  added: ['A', '新增'], modified: ['M', '修改'], deleted: ['D', '删除'], renamed: ['R', '重命名'],
  untracked: ['?', '未跟踪'], conflicted: ['U', '冲突'], submodule: ['S', 'Submodule'],
};

function ChangedFiles({ bundle, scope, onInspect }: {
  bundle: DiffBundle;
  scope: DiffScope;
  onInspect: (sha: string) => void;
}) {
  const [active, setActive] = useState(0);
  const [blame, setBlame] = useState(() => readUiPrefs().commitDetailBlameEnabled);
  const layout = useDiffStore(state => state.layout);
  const wordWrap = useDiffStore(state => state.wordWrap);
  const showWhitespace = useDiffStore(state => state.showWhitespace);
  const collapseUnchanged = useDiffStore(state => state.collapseUnchanged);
  const { setLayout, toggleWordWrap, toggleShowWhitespace, toggleCollapseUnchanged } = useDiffStore.getState();
  const file = bundle.files[active];
  // Partially staged hunks use index coordinates. All read-only renderers need the combined patch.
  const preview = useMemo(() => file?.staged && file.unstaged && file.patchText
    ? { ...file, hunks: [] } : file, [file]);
  if (!preview) return <div className="graph-placeholder">没有文件改动</div>;

  return (
    <>
      <div className="graph-files" data-testid="commit-detail-files" role="group" aria-label="改动文件">
        {bundle.files.map((entry, index) => {
          const [letter, label] = STATUS[entry.status];
          const path = entry.oldPath ? entry.oldPath + ' → ' + entry.path : entry.path;
          return (
            <button type="button" className="graph-file mono" data-testid={'commit-detail-file-' + index}
              key={entry.path} aria-pressed={index === active} onClick={() => setActive(index)} title={path}>
              <span className="graph-status" data-status={entry.status} title={label}>{letter}</span>
              <span className="wb-truncate">{path}</span>
              <span className="graph-ins">+{entry.insertions}</span>
              <span className="graph-del">−{entry.deletions}</span>
            </button>
          );
        })}
      </div>
      <div className="graph-diff-toolbar" role="group" aria-label="Diff 显示选项">
        <div className="wb-segment">
          <button type="button" data-testid="commit-detail-split"
            aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>Split</button>
          <button type="button" data-testid="commit-detail-unified"
            aria-pressed={layout === 'unified'} onClick={() => setLayout('unified')}>Unified</button>
        </div>
        <button type="button" className="wb-button" data-testid="commit-detail-wrap"
          title="自动换行" aria-label="自动换行" aria-pressed={wordWrap} onClick={toggleWordWrap}>
          <WrapText size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-whitespace"
          title="显示空白符" aria-label="显示空白符" aria-pressed={showWhitespace} onClick={toggleShowWhitespace}>
          <Pilcrow size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-collapse"
          title="折叠未改动上下文" aria-label="折叠未改动上下文"
          aria-pressed={collapseUnchanged} onClick={toggleCollapseUnchanged}>
          <ChevronsDownUp size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-blame-toggle"
          title={zhCN.blame} aria-pressed={blame} onClick={() => {
            patchUiPrefs({ commitDetailBlameEnabled: !blame });
            setBlame(!blame);
          }}>Blame</button>
      </div>
      <div className="graph-preview" data-testid="commit-detail-preview" key={preview.path}>
        {preview.kind === 'text'
          ? <DiffRendererAdapter file={preview} scope={scope} oldRef={bundle.oldRef} newRef={bundle.newRef}
              layout={layout} wordWrap={wordWrap} showWhitespace={showWhitespace} collapseUnchanged={collapseUnchanged}
              virtualized hideFileHeader blameEnabled={blame} compactBlame onInspectCommit={onInspect} />
          : <FallbackCards file={preview} />}
      </div>
    </>
  );
}

export function CommitDetailPane(props: CommitDetailPaneProps) {
  const { node, sha, worktree, onReturn, onClearFilters, onInspect, onRevert, onExpandCommit, onExpandWip } = props;
  const { bundle, scope, error, retry } = useCommitDetail(props);
  const wip = scope?.kind === 'uncommitted';
  const commit = wip ? null : bundle?.commitMeta ?? node;
  const committedAt = node?.committedAt ?? commit?.committedAt;
  const timestamp = committedAt ?? commit?.timestamp;
  const date = timestamp != null ? new Date(timestamp * 1000) : null;
  const body = bundle?.commitMeta?.body?.trim();
  const parents = commit?.parents ?? node?.parents ?? [];
  const subject = wip ? zhCN.uncommitted : commit?.subject ?? sha ?? '';

  return (
    <section className="graph-detail" aria-label={zhCN.commitDetail} data-testid="commit-detail-pane">
      {sha && scope ? (
        <>
          <header key={sha} className="graph-detail-header">
            {!node && (
              <div className="graph-detached wb-row" data-testid="commit-detail-detached">
                <span>此提交不在当前提交图视图中</span>
                {onReturn && <button className="wb-button" onClick={onReturn} data-testid="commit-detail-return">
                  返回当前选中提交
                </button>}
                {onClearFilters && <button className="wb-button" onClick={onClearFilters}>清空筛选</button>}
              </div>
            )}
            <div className="graph-subject">
              {parents.length > 1 ? <GitMerge size={15} /> : <GitCommitHorizontal size={15} />}
              <strong className="wb-truncate" title={subject}>{subject}</strong>
              <button type="button" className="btn btn-primary" data-testid="commit-detail-expand"
                disabled={wip && !onExpandWip} onClick={wip ? onExpandWip : () => onExpandCommit(sha)}>
                <FileDiff size={12} />展开到改动页
              </button>
              <button type="button" className="wb-button" data-testid="commit-detail-close"
                title={zhCN.closeCommitDetail} aria-label={zhCN.closeCommitDetail} onClick={props.onClose}>
                <X size={15} />
              </button>
            </div>
            {commit && (
              <div className="wb-row">
                <span>{commit.authorName}{commit.authorEmail && ' <' + commit.authorEmail + '>'}</span>
                {date && Number.isFinite(date.getTime()) && (
                  <time title={committedAt != null ? '提交时间' : '作者时间'}>
                    {date.toLocaleString('zh-CN')}
                  </time>
                )}
              </div>
            )}
            <div className="wb-row">
              {wip ? <span className="badge badge-warn">{worktree.name}</span> : (
                <>
                  <span className="mono" title={sha}>{commit?.shortSha ?? sha.slice(0, 7)}</span>
                  <CopySha sha={sha} />
                </>
              )}
              {parents.length > 0 && (
                <div className="graph-parents wb-row">
                  父提交
                  {parents.map(parent =>
                    <button type="button" key={parent} className="badge mono" title={parent}
                      data-testid={'commit-detail-parent-' + parent} onClick={() => onInspect(parent)}>
                      {parent.slice(0, 7)}
                    </button>
                  )}
                </div>
              )}
              {commit && <button type="button" className="wb-button graph-revert"
                data-testid="graph-revert-commit" onClick={() => onRevert(commit)}>
                <RotateCcw size={12} />回滚此提交 (Revert)…
              </button>}
            </div>
            {/* The body arrives with the Diff. Keep the actions above it stationary. */}
            {body && (
              <details className="graph-description">
                <summary>提交说明</summary>
                <div>{body}</div>
              </details>
            )}
          </header>
          {error ? (
            <div className="graph-placeholder" role="alert">
              <span>{error}</span>
              <button type="button" className="btn" onClick={retry} data-testid="commit-detail-retry">
                <RefreshCw size={12} />{zhCN.retry}
              </button>
            </div>
          ) : bundle ? (
            <ChangedFiles bundle={bundle} scope={scope} onInspect={onInspect} />
          ) : <div role="status" className="graph-placeholder">正在载入改动…</div>}
        </>
      ) : <div className="graph-placeholder">选择提交以查看改动</div>}
    </section>
  );
}
