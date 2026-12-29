import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, CheckCircle2, ExternalLink, Terminal } from 'lucide-react';
import type { WorktreeSummary } from '../../types/ipc';
import { zhCN } from '../../i18n/zhCN';
import { openExternal, requestConfirm, refreshAfterMutation, showNotice } from './gitActions';

export interface ConflictBannerProps {
  worktree: WorktreeSummary;
  onComplete: () => void;
  onMutated: () => void;
}

export function ConflictBanner({ worktree, onComplete, onMutated }: ConflictBannerProps) {
  const { kind, conflictedFiles, readyToComplete, canAbort, preparedMessage } = worktree.conflictState;
  if (kind === 'none' && !conflictedFiles.length) return null;

  const abortable = kind === 'merge' || kind === 'revert';
  const ready = readyToComplete && abortable && !conflictedFiles.length;
  const name = kind === 'merge' ? 'Merge' : kind === 'revert' ? 'Revert' : kind === 'stash' ? 'Stash' : '';
  const open = (file?: string) => void openExternal(
    file ? `${worktree.path}/${file}` : worktree.path, 'editor'
  );

  function abort() {
    if (!abortable || !canAbort) return;
    requestConfirm({
      kind: 'abort_conflict', conflictKind: kind, worktreePath: worktree.path,
      repoName: worktree.repoName, conflictedCount: conflictedFiles.length,
    }, async () => {
      await invoke('abort_conflict', { worktreePath: worktree.path });
      refreshAfterMutation(worktree, onMutated);
      showNotice(`已中止 ${name}`);
    });
  }

  return (
    <section className="wb-conflict" role="status" data-testid="conflict-banner"
      data-conflict-kind={kind} data-ready-to-complete={ready}>
      <div className="wb-row">
        {ready ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
        <strong data-testid="conflict-banner-title">{ready ? `可以完成 ${name}` : `${name} 冲突`}</strong>
        {conflictedFiles.length > 0 && <span data-testid="conflict-file-count">{conflictedFiles.length} 个文件</span>}
        {kind === 'stash' && <span data-testid="stash-abort-disabled-badge">已保留 Stash</span>}
        <span style={{ flex: 1 }} />
        {ready && <button className="btn btn-primary" data-testid="conflict-complete-btn"
          onClick={onComplete}>完成 {name} Commit</button>}
        <button className="btn" data-testid="conflict-open-ide-btn" onClick={() => open(conflictedFiles[0])}>
          <ExternalLink size={12} />{zhCN.externalEditor}
        </button>
        <button className="btn" data-testid="conflict-open-terminal-btn"
          onClick={() => void openExternal(worktree.path, 'terminal')}><Terminal size={12} />{zhCN.terminal}</button>
        <button className="btn" data-testid="conflict-abort-btn" disabled={!abortable || !canAbort}
          title={abortable ? `中止 ${name}` : '为避免丢失本地改动，此操作无法中止'} onClick={abort}>
          {abortable ? `中止 ${name}` : '无法中止'}
        </button>
      </div>
      {kind === 'stash' && <div data-testid="stash-conflict-guidance">
        为保护本地改动，Stash 冲突无法中止。请在编辑器中解决冲突，再用 Stage 标记已解决。
      </div>}
      {ready && preparedMessage && <div className="wb-truncate" data-testid="conflict-prepared-message-preview">
        {preparedMessage.split('\n')[0]}
      </div>}
      {conflictedFiles.length > 0 && <div className="wb-row" data-testid="conflict-files-list">
        {conflictedFiles.map((file) => <span key={file} data-testid={`conflict-file-chip-${file}`}>
          <button className="wb-button mono" title={file} data-testid={`conflict-open-file-${file}`}
            onClick={() => open(file)}><ExternalLink size={11} /><span className="wb-truncate">{file}</span></button>
        </span>)}
      </div>}
    </section>
  );
}
