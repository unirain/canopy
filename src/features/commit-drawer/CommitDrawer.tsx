import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, ChevronUp, Copy, X } from 'lucide-react';
import type { AppError, WorktreeSummary } from '../../types/ipc';
import type { EmbeddedCommitBoxProps } from '../../types/slots';
import { formatAppErrorSummary, zhCN } from '../../i18n/zhCN';
import {
  composeCommitMessage, extractLockPathFromText, normalizeAppError, useCommitStore,
} from './commitStore';

export interface CommitDrawerProps {
  worktree: WorktreeSummary | null;
  onClose: () => void;
  onMutated: () => void;
}

export function CommitDrawer({ worktree, onMutated }: CommitDrawerProps) {
  return worktree ? <EmbeddedCommitBox worktree={worktree} onMutated={onMutated} /> : null;
}

function OutputDialog({ error, close }: {error: AppError; close: () => void}) {
  const [status, setStatus] = useState<string>(zhCN.copy);
  const text = [error.stderr, error.stdout].filter(Boolean).join('\n--- stdout ---\n')
    || formatAppErrorSummary(error);
  const copy = async () => {
    try {
      await invoke('copy_to_clipboard', { text });
      setStatus('已复制');
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('已复制');
      } catch { setStatus('复制失败'); }
    }
  };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [close]);

  return createPortal(<div className="wb-backdrop" onClick={(e) => { if (e.currentTarget === e.target) close(); }}>
    <section role="dialog" aria-modal="true" aria-label="Git 输出" className="wb-output">
      <div className="wb-row">
        <strong style={{ flex: 1 }}>Git 输出</strong>
        <button className="btn" data-testid="copy-hook-output" onClick={() => void copy()}><Copy size={13} />{status}</button>
        <button className="wb-button" aria-label={zhCN.close} onClick={close}><X size={16} /></button>
      </div>
      <pre data-testid="hook-rejected-output" className="mono">{text}</pre>
    </section>
  </div>, document.body);
}

export function EmbeddedCommitBox(props: EmbeddedCommitBoxProps) {
  return <CommitForm key={props.worktree.path} {...props} />;
}

function CommitForm({ worktree, onMutated }: EmbeddedCommitBoxProps) {
  const { path, headShortSha, unborn, conflictState, stagedCount } = worktree;
  const { kind, readyToComplete, preparedMessage, conflictedFiles } = conflictState;
  const ready = readyToComplete && (kind === 'merge' || kind === 'revert') && !conflictedFiles.length;
  const clean = !worktree.dirtyFileCount && !unborn && kind === 'none' && !conflictedFiles.length;
  const draft = useCommitStore((s) => s.getDraft(path));
  const error = useCommitStore((s) => s.errorsByWorktree[path]);
  const retry = useCommitStore((s) => s.retryByWorktree[path]);
  const last = useCommitStore((s) => s.lastCommitByWorktree[path]);
  const { setAmend, setSummary, setDescription, clearError, setLastError, recordCommitSuccess } = useCommitStore.getState();
  const [expanded, setExpanded] = useState(!!draft.description);
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const [pushed, setPushed] = useState<boolean | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [checkVersion, setCheckVersion] = useState(0);
  const [checkFailed, setCheckFailed] = useState(false);
  const summary = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  const amend = !unborn && !ready && draft.amend;
  const blocked = !!conflictedFiles.length || ((kind === 'merge' || kind === 'revert') && !ready);
  const lockPath = error?.lockPath || extractLockPathFromText(error?.stderr) || '.git/index.lock';
  const isLock = error?.code === 'INDEX_LOCKED';
  const isHook = error?.code === 'HOOK_REJECTED';

  // Only fill empty fields. Re-renders and Hook errors must preserve the user's draft.
  useEffect(() => {
    if (!ready) return;
    setAmend(path, false);
    const message = (preparedMessage ?? '').split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#')).join('\n').trim();
    const current = useCommitStore.getState().getDraft(path);
    if (!message || current.summary.trim()) return;
    const [first, ...body] = message.split('\n');
    setSummary(path, first.trim());
    if (!current.description.trim()) {
      const description = body.join('\n').trim();
      setDescription(path, description);
      setExpanded(!!description);
    }
  }, [ready, preparedMessage, path, setAmend, setDescription, setSummary]);

  useEffect(() => {
    setPushed(null);
    setAcknowledged(false);
    setCheckFailed(false);
    if (!amend) return;
    let current = true;
    void invoke<boolean>('check_head_pushed', { worktreePath: path }).then((result) => {
      if (current) setPushed(result);
    }).catch(() => { if (current) setCheckFailed(true); });
    return () => { current = false; };
  }, [path, amend, headShortSha, checkVersion, worktree.ahead, worktree.behind]);

  const canCommit = !busy && !blocked && !!draft.summary.trim()
    && (amend ? pushed === false || (pushed === true && acknowledged) : stagedCount > 0 || ready);

  async function commit() {
    if (!canCommit) return;
    setBusy(true);
    clearError(path);
    try {
      const sha = await invoke<string>('commit_changes', {
        worktreePath: path, message: composeCommitMessage(draft), amend,
      });
      recordCommitSuccess(path, sha, draft.summary.trim());
      setExpanded(false);
      onMutated();
    } catch (err) {
      setLastError(normalizeAppError(err), path);
    } finally { setBusy(false); }
  }

  if (clean && !amend && !error) return (
    <button className="wb-button wb-clean" data-testid="commit-clean-strip"
      onClick={() => { setAmend(path, true); window.requestAnimationFrame(() => summary.current?.focus()); }}>
      工作区干净 · Amend 上一次 Commit
    </button>
  );

  const action = ready ? `完成 ${kind === 'merge' ? 'Merge' : 'Revert'} Commit` : amend ? 'Amend Commit' : 'Commit';
  return (
    <section className="wb-commit" data-testid="embedded-commit-box" data-expanded={expanded || !!pushed || !!error}
      aria-label="Commit" onKeyDown={(event) => {
        if (event.metaKey && event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!event.repeat) void commit();
        }
      }}>
      <div className="wb-row">
        <strong data-testid="staged-file-count">已暂存 {stagedCount} 个文件</strong>
        <label><input type="checkbox" data-testid="commit-amend-checkbox"
          checked={amend} disabled={busy || unborn || ready || blocked}
          onChange={(e) => setAmend(path, e.target.checked)} />Amend</label>
      </div>
      {amend && pushed && <label className="wb-warning" data-testid="amend-pushed-warning">
        <input type="checkbox" checked={acknowledged} data-testid="amend-confirm-checkbox"
          onChange={(e) => setAcknowledged(e.target.checked)} />
        我确认改写已 Push 的 HEAD（{headShortSha}）
      </label>}
      {checkFailed && <button className="wb-button wb-caution" onClick={() => setCheckVersion((n) => n + 1)}>
        无法检查 HEAD，点此重试
      </button>}
      <div className="wb-row">
        <input ref={summary} type="text" placeholder="Commit 摘要" aria-label="Commit 摘要"
          data-testid="commit-summary-input" value={draft.summary} disabled={busy}
          onChange={(e) => setSummary(path, e.target.value)} onInput={(e) => setSummary(path, e.currentTarget.value)} />
        <button className="wb-button" title="提交说明" aria-label="提交说明" aria-expanded={expanded}
          data-testid="commit-description-toggle" onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>
      {expanded && <textarea rows={3} aria-label="提交说明" placeholder="说明（可选）"
        data-testid="commit-description-input" disabled={busy} value={draft.description}
        onChange={(e) => setDescription(path, e.target.value)} onInput={(e) => setDescription(path, e.currentTarget.value)} />}
      {error && <div ref={alert} className="wb-warning" role="alert"
        data-testid={isHook ? 'hook-rejected-panel' : isLock ? 'index-locked-panel' : 'commit-error'}>
        <div className="wb-row">
          <span>{isHook ? 'Hook 拒绝提交，已保留草稿与暂存内容' : formatAppErrorSummary(error)}</span>
          <button className="wb-button" aria-label="关闭提示" onClick={() => { clearError(path); setDetails(false); }}>
            <X size={12} />
          </button>
        </div>
        {isLock && <>
          <span data-testid="index-locked-path" className="mono" title={lockPath}>{lockPath}</span>
          <span> 不会自动删除锁文件。</span>
          <button className="btn" data-testid="index-locked-retry-btn"
            disabled={busy || (!retry && !canCommit)} onClick={() => retry ? void retry() : void commit()}>{zhCN.retry}</button>
        </>}
        {(isHook || error.stderr || error.stdout) && <button className="btn" data-testid="show-hook-output"
          onClick={() => setDetails(true)}>查看完整输出</button>}
        {details && <OutputDialog error={error} close={() => setDetails(false)} />}
      </div>}
      {last && !error && !draft.summary && <span data-testid="commit-success-badge">已提交 {last.sha.slice(0, 7)}</span>}
      <button className="btn btn-primary" data-testid="commit-submit-btn" disabled={!canCommit}
        title={blocked ? '请先解决文件冲突' : !amend && !stagedCount && !ready ? '请先 Stage 要提交的文件或 Hunk' : action}
        onClick={() => void commit()}>{busy ? '提交中…' : action}<kbd>⌘↵</kbd></button>
    </section>
  );
}
