import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Check, Copy, FileDiff, GitCommitHorizontal, GitMerge, PanelRightClose, RefreshCw, RotateCcw,
} from 'lucide-react';
import { RepoGlyph } from '../../components/RepoGlyph';
import { useBlameStore } from '../../components/diff/blameStore';
import { formatAppErrorSummary, zhCN } from '../../i18n/zhCN';
import type {
  CommitDetailMeta, CommitGraphNode, DiffBundle, WorktreeSummary,
} from '../../types/ipc';
import { CommitFileTree } from './CommitFileTree';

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

  // Drop stale files and their open dialog immediately, even before effects run.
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
          <header className="graph-detail-header">
            <RepoGlyph name={worktree.repoName} />
            <strong className="wb-truncate" title={worktree.path}>{worktree.repoName}</strong>
            {bundle && <span>{bundle.files.length} 个文件</span>}
            <button type="button" className="wb-button" data-testid="commit-detail-expand"
              title="展开到改动页" aria-label="展开到改动页" disabled={wip && !onExpandWip}
              onClick={wip ? onExpandWip : () => onExpandCommit(sha)}><FileDiff size={15} /></button>
            <button type="button" className="wb-button" data-testid="commit-detail-close"
              title={zhCN.closeCommitDetail} aria-label={zhCN.closeCommitDetail} onClick={props.onClose}>
              <PanelRightClose size={15} />
            </button>
          </header>
          {error ? (
            <div className="graph-placeholder" role="alert">
              <span>{error}</span>
              <button type="button" className="btn" onClick={retry} data-testid="commit-detail-retry">
                <RefreshCw size={12} />{zhCN.retry}
              </button>
            </div>
          ) : bundle ? (
            <CommitFileTree bundle={bundle} scope={scope} onInspect={onInspect} />
          ) : <div role="status" className="graph-placeholder">正在载入改动…</div>}
          <footer key={sha} className="graph-detail-meta">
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
              <strong>{subject}</strong>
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
            {body && (
              <details className="graph-description">
                <summary>提交说明</summary>
                <div>{body}</div>
              </details>
            )}
          </footer>
        </>
      ) : <div className="graph-placeholder">选择提交以查看改动</div>}
    </section>
  );
}
