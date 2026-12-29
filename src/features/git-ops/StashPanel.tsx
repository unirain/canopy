import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Archive,
  ArrowDownToLine,
  PackageOpen,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AppError, StashEntry, WorktreeSummary } from '../../types/ipc';
import { normalizeAppError } from '../commit-drawer/commitStore';

export interface StashPanelProps {
  worktree: WorktreeSummary;
  onMutated: () => void;
  onError: (err: AppError, retry?: () => Promise<void>) => void;
  onNotice: (msg: string) => void;
  onRequestDropConfirm: (entry: StashEntry, onConfirmDrop: () => Promise<void>) => void;
  onClose: () => void;
}

export function StashPanel({
  worktree,
  onMutated,
  onError,
  onNotice,
  onRequestDropConfirm,
  onClose,
}: StashPanelProps) {
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const blocked = worktree.conflictState.conflictedFiles.length > 0;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);

  const loadStashes = useCallback(async () => {
    setLoading(true);
    try {
      const list = await invoke<StashEntry[]>('list_stashes', {
        worktreePath: worktree.path,
      });
      setStashes(list ?? []);
    } catch (err) {
      onError(normalizeAppError(err), loadStashes);
    } finally {
      setLoading(false);
    }
  }, [worktree.path, onError]);

  useEffect(() => {
    void loadStashes();
  }, [loadStashes]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const trimmed = message.trim();
    const run = async () => {
      await invoke('stash_save', {
        worktreePath: worktree.path,
        message: trimmed.length > 0 ? trimmed : null,
        includeUntracked,
      });
      setMessage('');
      await loadStashes();
      onMutated();
      onNotice('已将改动保存到 Stash');
    };
    try {
      await run();
    } catch (err) {
      onError(normalizeAppError(err), run);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyOrPop = async (entry: StashEntry, mode: 'apply' | 'pop') => {
    if (busy) return;
    setBusy(true);
    const cmd = mode === 'apply' ? 'stash_apply' : 'stash_pop';
    const run = async () => {
      await invoke(cmd, {
        worktreePath: worktree.path,
        index: entry.index,
      });
      await loadStashes();
      onMutated();
      onNotice(
        mode === 'apply'
          ? `已应用 ${entry.refName}`
          : `已取出 ${entry.refName}`
      );
    };
    try {
      await run();
    } catch (err) {
      const appErr = normalizeAppError(err);
      onError(appErr, run);
      if (appErr.code === 'MERGE_CONFLICT') {
        await loadStashes();
        onMutated();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDrop = (entry: StashEntry) => {
    onRequestDropConfirm(entry, async () => {
      setBusy(true);
      try {
        await invoke('stash_drop', {
          worktreePath: worktree.path,
          index: entry.index,
        });
        await loadStashes();
        onMutated();
        onNotice(`已删除 ${entry.refName}`);
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <div
      data-testid="stash-panel"
      style={{
        width: 'min(440px, calc(100vw - 32px))',
        maxHeight: '62vh',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 11,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-strong)',
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.24)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '9px 12px',
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Archive size={14} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: 12.5 }} >Stash 暂存管理</strong>
          <span className="badge mono" style={{ fontSize: 10.5 }}>
            {stashes.length}
          </span>
        </div>
        <div style={{ display: 'inline-flex', gap: 4 }}>
          <button
            type="button"
            className="btn"
            aria-label="刷新 Stash"
            disabled={loading || busy}
            onClick={() => void loadStashes()}
            style={{ padding: '2px 6px' }}
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            className="btn"
            aria-label="关闭 Stash 管理"
            onClick={onClose}
            style={{ padding: '2px 6px' }}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* 保存 Stash Form */}
      <form
        onSubmit={(e) => void handleSave(e)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          padding: '10px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-app)',
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            data-testid="stash-message-input"
            placeholder="Stash 说明（可选）"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onInput={(e) => setMessage(e.currentTarget.value)}
            style={{
              flex: 1,
              minWidth: 0,
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-surface)',
              fontSize: 12,
            }}
          />
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="stash-save-btn"
            disabled={busy || blocked}
            style={{ padding: '5px 10px', fontSize: 11.5 }}
          >
            <Plus size={12} />
            保存 Stash
          </button>
        </div>
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            data-testid="stash-include-untracked"
            checked={includeUntracked}
            onChange={(e) => setIncludeUntracked(e.target.checked)}
          />
          <span>
            包含未跟踪文件 (<code className="mono">-u</code>)
          </span>
        </label>
      </form>

      {/* Stash List */}
      <div style={{ overflowY: 'auto', flex: 1 }}>
        {loading && stashes.length === 0 ? (
          <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>
            正在加载 Stash…
          </div>
        ) : stashes.length === 0 ? (
          <div
            data-testid="stash-empty-state"
            style={{ padding: 16, fontSize: 12, color: 'var(--text-muted)' }}
          >
            此仓库没有 Stash
          </div>
        ) : (
          stashes.map((entry) => (
            <div
              key={entry.refName}
              data-testid={`stash-row-${entry.index}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '9px 12px',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span className="badge mono" style={{ fontSize: 10.5 }}>
                    {entry.refName}
                  </span>
                  {entry.branch && (
                    <span className="badge mono" style={{ fontSize: 10.5 }}>
                      {entry.branch}
                    </span>
                  )}
                </div>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  {entry.createdAt ? entry.createdAt.slice(0, 16).replace('T', ' ') : ''}
                </span>
              </div>

              <div
                style={{
                  fontSize: 12,
                  color: 'var(--text-primary)',
                  wordBreak: 'break-word',
                }}
              >
                {entry.message}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  data-testid={`stash-apply-${entry.index}`}
                  disabled={busy || blocked}
                  onClick={() => void handleApplyOrPop(entry, 'apply')}
                  style={{ padding: '2px 8px', fontSize: 11 }}
                >
                  <ArrowDownToLine size={11} />
                  应用
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid={`stash-pop-${entry.index}`}
                  disabled={busy || blocked}
                  onClick={() => void handleApplyOrPop(entry, 'pop')}
                  style={{ padding: '2px 8px', fontSize: 11 }}
                >
                  <PackageOpen size={11} />
                  取出
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid={`stash-drop-${entry.index}`}
                  disabled={busy || blocked}
                  onClick={() => handleRequestDrop(entry)}
                  style={{ padding: '2px 8px', fontSize: 11, color: 'var(--danger-fg)' }}
                >
                  <Trash2 size={11} />
                  删除
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
