import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, Copy, ShieldAlert, X } from 'lucide-react';
import { formatAppErrorSummary, zhCN } from '../../i18n/zhCN';
import type { AppError, DirtyWorktreeSummary } from '../../types/ipc';

export type ConfirmModalRequest =
  | {
      kind: 'discard_tracked_file';
      worktreePath: string;
      repoName: string;
      filePath: string;
      insertions?: number;
      deletions?: number;
      hasStagedHunks?: boolean;
    }
  | {
      kind: 'discard_tracked_hunk';
      worktreePath: string;
      repoName: string;
      filePath: string;
      hunkHeader: string;
      patch: string;
      hasStagedHunks?: boolean;
    }
  | {
      kind: 'discard_untracked_path';
      worktreePath: string;
      repoName: string;
      relPath: string;
      isDirectory?: boolean;
    }
  | {
      kind: 'revert_commit';
      worktreePath: string;
      repoName: string;
      sha: string;
      subject?: string;
    }
  | {
      kind: 'stash_drop';
      worktreePath: string;
      repoName: string;
      index: number;
      refName: string;
      message: string;
    }
  | {
      kind: 'delete_branch';
      worktreePath: string;
      repoName: string;
      branchName: string;
      merged: boolean;
      force: boolean;
    }
  | {
      kind: 'remove_worktree_clean';
      repoPath: string;
      repoName: string;
      worktreePath: string;
      branchLabel?: string;
    }
  | {
      kind: 'abort_conflict';
      worktreePath: string;
      repoName: string;
      conflictKind: 'merge' | 'revert';
      conflictedCount: number;
    }
  | {
      kind: 'force_push_lease';
      worktreePath: string;
      repoName: string;
      branch: string;
      remoteBranch: string;
      ahead: number;
      behind: number;
    }
  | {
      kind: 'remove_worktree_dirty';
      repoPath: string;
      repoName: string;
      dirtySummary: DirtyWorktreeSummary;
    };

export interface ConfirmModalProps {
  request: ConfirmModalRequest | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (options?: { forceDeleteBranch?: boolean }) => void;
}

export function isStrongConfirmRequest(req: ConfirmModalRequest): boolean {
  return req.kind === 'force_push_lease' || req.kind === 'remove_worktree_dirty';
}

export function ConfirmModal({
  request,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  const [strongChecked, setStrongChecked] = useState(false);
  const [forceBranchChecked, setForceBranchChecked] = useState(false);

  useEffect(() => {
    setStrongChecked(false);
    setForceBranchChecked(
      request?.kind === 'delete_branch' ? Boolean(request.force) : false
    );
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, busy, onCancel]);

  if (!request) return null;

  const isStrong = isStrongConfirmRequest(request);
  const isMainWorktreeBlocked =
    request.kind === 'remove_worktree_dirty' && request.dirtySummary.isMain;

  const canSubmit =
    !busy && !isMainWorktreeBlocked && (!isStrong || strongChecked);

  const labels = {
    discard_tracked_file: '放弃此文件改动',
    discard_tracked_hunk: '放弃此 Hunk',
    discard_untracked_path: '移到废纸篓',
    revert_commit: '回滚此提交 (Revert)',
    stash_drop: '删除 Stash',
    delete_branch: forceBranchChecked ? '强制删除 Branch' : '删除 Branch',
    remove_worktree_clean: '移除 Worktree',
    abort_conflict: request.kind === 'abort_conflict' && request.conflictKind === 'merge' ? '中止 Merge' : '中止 Revert',
    force_push_lease: '安全强推 (--force-with-lease)',
    remove_worktree_dirty: isMainWorktreeBlocked ? '无法移除主 Worktree' : '强制移除 Worktree',
  };
  const label = labels[request.kind];
  const body = () => {
    switch (request.kind) {
      case 'discard_tracked_file':
        return <>
          <p>确定放弃 <code>{request.filePath}</code> 的未暂存改动？此操作无法撤销。</p>
          <div className="wb-row">
            <span className="badge badge-add mono">+{request.insertions ?? 0}</span>
            <span className="badge badge-del mono">−{request.deletions ?? 0}</span>
          </div>
          {request.hasStagedHunks && <p className="wb-warning" data-testid="confirm-partial-staged-notice">
            只还原工作区中的改动，已暂存的 Hunk 会保留。
          </p>}
        </>;
      case 'discard_tracked_hunk':
        return <>
          <p>确定放弃 <code>{request.filePath}</code> 中的这个 Hunk？此操作无法撤销。</p>
          <code>{request.hunkHeader}</code>
          <p className="wb-warning" data-testid="confirm-partial-staged-notice">
            仅在工作区应用反向补丁，已暂存的 Hunk 会保留。
          </p>
        </>;
      case 'discard_untracked_path':
        return <>
          <p>将未跟踪{request.isDirectory ? '目录及其全部内容' : '文件'} <code>{request.relPath}</code> 移到废纸篓？</p>
          <p data-testid="confirm-macos-trash-notice">
            可在 macOS 废纸篓中恢复。移动失败时会停止操作，不会永久删除。
          </p>
        </>;
      case 'revert_commit':
        return <>
          <p>创建新的 Revert Commit，撤销以下提交的改动？</p>
          <code>{request.sha}</code>
          <strong>{request.subject}</strong>
          <p>如果发生冲突，可以在外部工具中处理，或中止 Revert。</p>
        </>;
      case 'stash_drop':
        return <><p>确定永久删除 <code>{request.refName}</code>？</p><p>{request.message}</p></>;
      case 'delete_branch':
        return <>
          <p>确定删除本地 Branch <code>{request.branchName}</code>？</p>
          {request.merged ? <p>已合并到 HEAD。</p> : <label className="wb-warning">
            <input type="checkbox" data-testid="branch-force-delete-checkbox" checked={forceBranchChecked}
              onChange={(e) => setForceBranchChecked(e.target.checked)} />
            还有未合并的提交，强制删除此分支（git branch -D）
          </label>}
        </>;
      case 'remove_worktree_clean':
        return <>
          <p>确定移除关联的 Worktree {request.branchLabel}？</p>
          <code>{request.worktreePath}</code>
          <p>如果还有未提交或未跟踪的文件、未推送或未合并的提交，需要再次确认。</p>
        </>;
      case 'abort_conflict':
        return <>
          <p>确定{label}？</p>
          <p>将执行 <code>git {request.conflictKind} --abort</code>。冲突文件中的手动修改会丢失
            {request.conflictedCount > 0 ? `（${request.conflictedCount} 个文件）` : ''}。</p>
        </>;
      case 'force_push_lease':
        return <>
          <div data-testid="strong-confirm-impact">
            <strong>Force Push (with lease)</strong>
            <p>将使用本地 <code>{request.branch}</code> 改写远端 <code>{request.remoteBranch}</code> 的历史。</p>
            <p>本地领先 {request.ahead} 个提交，远端可能被覆盖 {request.behind} 个提交。</p>
            <p>Git 会通过 <code>--force-with-lease</code> 检查远端 Ref。如果远端已更新，推送会停止。</p>
          </div>
          <label className="wb-warning">
            <input type="checkbox" data-testid="strong-confirm-checkbox" checked={strongChecked}
              onChange={(e) => setStrongChecked(e.target.checked)} />
            我确认改写远端历史
          </label>
        </>;
      case 'remove_worktree_dirty': {
        const summary = request.dirtySummary;
        if (summary.isMain) return <p data-testid="main-worktree-blocked-notice">
          主 Worktree 受保护，无法删除 <code>{summary.worktreePath}</code>。
        </p>;
        return <>
          <div data-testid="strong-confirm-impact">
            <code>{summary.worktreePath}</code>
            <div className="wb-row" data-testid="dirty-worktree-summary-counts">
              <span>{summary.uncommittedCount} 个未提交文件</span>
              <span>{summary.untrackedCount} 个未跟踪文件</span>
              <span>{summary.unpushedCommits} 个未推送提交</span>
              <span>{summary.unmergedCommits} 个未合并提交</span>
            </div>
            <p>强制移除会永久删除此 Worktree 中尚未提交的文件。</p>
          </div>
          <label className="wb-warning">
            <input type="checkbox" data-testid="strong-confirm-checkbox" checked={strongChecked}
              onChange={(e) => setStrongChecked(e.target.checked)} />
            我确认永久放弃此 Worktree 的改动
          </label>
        </>;
      }
    }
  };

  return <div className="wb-backdrop" data-testid="confirm-modal-backdrop"
    onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
    <section className="wb-output wb-confirm" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title"
      data-testid="confirm-modal" data-confirm-tier={isStrong ? 'strong' : 'normal'} data-confirm-kind={request.kind}>
      <div className="wb-row">
        {isStrong ? <ShieldAlert color="var(--del-fg)" size={17} /> : <AlertTriangle size={16} color="var(--warn-fg)" />}
        <strong id="confirm-modal-title">{label}</strong>
        <button className="wb-button" style={{marginLeft: 'auto'}} aria-label="关闭确认框" disabled={busy} onClick={onCancel}>
          <X size={14} />
        </button>
      </div>
      <small>{request.repoName}</small>
      {body()}
      <div className="wb-row" style={{justifyContent: 'flex-end'}}>
        <button className="btn" data-testid="confirm-modal-cancel" disabled={busy} onClick={onCancel}>
          {isMainWorktreeBlocked ? zhCN.close : zhCN.cancel}
        </button>
        {!isMainWorktreeBlocked && <button className="btn btn-danger" data-testid="confirm-modal-submit"
          disabled={!canSubmit} onClick={() => onConfirm({
            forceDeleteBranch: request.kind === 'delete_branch' ? forceBranchChecked : undefined,
          })}>
          {busy ? '正在处理…' : label}
        </button>}
      </div>
    </section>
  </div>;
}

export interface GitOpDiagnosticBannerProps {
  error: AppError;
  busy?: boolean;
  onRetry?: () => void;
  onDismiss: () => void;
}

export function GitOpDiagnosticBanner({ error, busy, onRetry, onDismiss }: GitOpDiagnosticBannerProps) {
  const [copied, setCopied] = useState(false);
  const hook = error.code === 'HOOK_REJECTED';
  const auth = error.code === 'AUTH_REQUIRED';
  const lock = error.code === 'INDEX_LOCKED';
  const hints = error.envHints;
  const output = [error.stderr, error.stdout].filter(Boolean).join('\n--- stdout ---\n');
  const copy = async () => {
    try {
      await invoke('copy_to_clipboard', { text: output });
      setCopied(true);
    } catch {
      try {
        await navigator.clipboard.writeText(output);
        setCopied(true);
      } catch { setCopied(false); }
    }
  };

  return (
    <section role="alert" data-testid={hook ? 'git-op-hook-rejected-panel' : auth ? 'git-op-auth-required-panel'
      : lock ? 'git-op-index-locked-panel' : 'git-op-generic-error-panel'}>
      <div className="wb-row">
        <strong style={{flex: 1}}>{hook ? 'Git Hook 拒绝操作，本地提交已保留' : formatAppErrorSummary(error)}</strong>
        {output && <button className="btn" data-testid="git-op-copy-hook-output" onClick={() => void copy()}>
          <Copy size={12} />{copied ? '已复制' : zhCN.copy}
        </button>}
        {onRetry && <button className="btn" disabled={busy} onClick={onRetry}
          data-testid={auth ? 'git-op-auth-retry-btn' : lock ? 'git-op-lock-retry-btn' : 'git-op-retry-btn'}>
          {zhCN.retry}
        </button>}
        <button className="wb-button" aria-label="关闭错误提示" onClick={onDismiss}><X size={14} /></button>
      </div>
      {auth && <>
        {hints && <div className="wb-row" data-testid="auth-env-hints">
          <span>{hints.shell || '/bin/zsh'}</span>
          <span>PATH {hints.pathPresent ? '已设置' : '使用备用值'}</span>
          <span>SSH_AUTH_SOCK {hints.sshAuthSockPresent ? '已设置' : '未设置'}</span>
          <span>GNUPGHOME {hints.gnupgHomePresent ? '已设置' : '使用默认值'}</span>
          {hints.probeTimedOut && <span>登录 Shell 检测超时</span>}
        </div>}
        <p>请确认已加载 SSH 密钥（ssh-add --apple-use-keychain），或检查 macOS 钥匙串的 HTTPS 凭据。</p>
      </>}
      {lock && <>
        <p>请等待其他 Git 进程结束后重试。不会自动删除锁文件。</p>
        <code data-testid="git-op-lock-path">{error.lockPath}</code>
      </>}
      {error.conflictedFiles?.map((file) => <code key={file}>{file}</code>)}
      {output && <pre className="mono" data-testid="git-op-hook-stderr">{output}</pre>}
    </section>
  );
}
