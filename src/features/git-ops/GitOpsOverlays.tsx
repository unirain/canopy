import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { GitOpsOverlaysProps } from '../../types/slots';
import type { AppError } from '../../types/ipc';
import { normalizeAppError } from '../commit-drawer/commitStore';
import { ConflictBanner } from './ConflictBanner';
import { ConfirmModal, GitOpDiagnosticBanner, type ConfirmModalRequest } from './ConfirmModals';
import {
  refreshAfterMutation, showNotice, type GitOpCustomEventDetail, type GitOverlayEvent,
} from './gitActions';

export type { GitOpCustomEventDetail } from './gitActions';

async function applyOperation(op: GitOpCustomEventDetail) {
  const { worktreePath } = op;
  switch (op.type) {
    case 'discard_tracked_file':
      await invoke(op.type, { worktreePath, filePath: op.filePath });
      return `已放弃 ${op.filePath} 的未暂存改动`;
    case 'discard_tracked_hunk':
      await invoke(op.type, { worktreePath, patch: op.patch });
      return `已放弃 ${op.filePath} 中的 Hunk`;
    case 'discard_untracked_path':
      await invoke(op.type, { worktreePath, relPath: op.relPath });
      return `已将 ${op.relPath} 移到废纸篓`;
    case 'revert_commit':
      await invoke(op.type, { worktreePath, sha: op.sha });
      return `已回滚 Commit ${op.sha.slice(0, 7)}`;
  }
}

export function GitOpsOverlays(props: GitOpsOverlaysProps) {
  // Drop pending actions (including retry closures) when leaving a Worktree.
  return props.worktree ? <OverlayHost key={props.worktree.path} {...props} /> : null;
}

function OverlayHost({ worktree, onMutated, hideConflictBanner, onOpenCommitDrawer }: GitOpsOverlaysProps) {
  const [pending, setPending] = useState<Extract<GitOverlayEvent, {type: 'confirm'}> | null>(null);
  const [diagnostic, setDiagnostic] = useState<{error: AppError; retry?: () => Promise<void>} | null>(null);
  const [notice, setNotice] = useState<Extract<GitOverlayEvent, {type: 'notice'}> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const feedback = (event: Event) => {
      const detail = (event as CustomEvent<GitOverlayEvent>).detail;
      switch (detail.type) {
        case 'confirm':
          setPending(detail);
          break;
        case 'error':
          setDiagnostic(detail);
          break;
        case 'notice':
          setNotice(detail);
          break;
      }
    };
    const gitOperation = (event: Event) => {
      const op = (event as CustomEvent<GitOpCustomEventDetail>).detail;
      if (!op || !worktree || op.worktreePath !== worktree.path || busy || pending) return;
      if (worktree.conflictState.conflictedFiles.length) {
        showNotice('请先解决文件冲突', true);
        return;
      }
      setPending({
        type: 'confirm',
        request: { ...op, kind: op.type } as ConfirmModalRequest,
        action: async () => {
          const message = await applyOperation(op);
          refreshAfterMutation(worktree, onMutated);
          showNotice(message);
        },
      });
    };
    window.addEventListener('wa-diff:git-op', gitOperation);
    window.addEventListener('wa-diff:git-feedback', feedback);
    return () => {
      window.removeEventListener('wa-diff:git-op', gitOperation);
      window.removeEventListener('wa-diff:git-feedback', feedback);
    };
  }, [worktree, onMutated, pending, busy]);

  if (!worktree) return null;

  async function run(action: () => Promise<void>, retry?: () => Promise<void>) {
    if (busy || !worktree) return;
    setBusy(true);
    setDiagnostic(null);
    try {
      await action();
    } catch (err) {
      const error = normalizeAppError(err);
      if (error.code === 'MERGE_CONFLICT') refreshAfterMutation(worktree, onMutated);
      else setDiagnostic({ error, retry });
    } finally {
      // Removal of a dirty Worktree replaces the first dialog with a stronger one.
      setPending((current) => current === pending ? null : current);
      setBusy(false);
    }
  }

  return (
    <>
      {!hideConflictBanner && <ConflictBanner worktree={worktree} onComplete={onOpenCommitDrawer} onMutated={onMutated} />}
      {notice && <div className="wb-toast" role="status" data-testid="git-ops-notice"
        data-error={notice.isError}>{notice.message}</div>}
      {diagnostic && <div className="wb-diagnostic" data-testid="git-ops-diagnostic-banner">
        <GitOpDiagnosticBanner error={diagnostic.error} busy={busy}
          onRetry={diagnostic.retry ? () => void run(diagnostic.retry!, diagnostic.retry) : undefined}
          onDismiss={() => setDiagnostic(null)} />
      </div>}
      {pending && <ConfirmModal key={pending.request.kind} request={pending.request} busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={(opts) => void run(() => pending.action(opts))} />}
    </>
  );
}
