import { Copy, ExternalLink, History, Pencil, Trash2, Undo2 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { zhCN } from '../../i18n/zhCN';
import type { DiffFileEntry } from '../../types/ipc';
import { ViewedBadge } from '../review/ViewedBadge';
import { openExternal, requestGitOp, showNotice } from '../git-ops/gitActions';
import { Popover } from './Popover';

export interface FileActions {
  scopeKey: string;
  canDiscard: boolean;
  onRefresh: () => void;
  onEdit: (file: DiffFileEntry) => void;
  onInspect: (filePath: string, mode: 'blame_drawer' | 'history_drawer') => void;
}

export function FileMenu({ file, actions, anchor, onClose, tree }: {
  file: DiffFileEntry; actions: FileActions; anchor: HTMLElement; onClose: () => void; tree?: boolean;
}) {
  const { worktreePath, repoName, path } = file;
  const untracked = file.status === 'untracked';
  const inspectable = !untracked && file.kind === 'text';
  const discard = () => {
    onClose();
    requestGitOp(untracked ? { type: 'discard_untracked_path', worktreePath, repoName, relPath: path } : {
      type: 'discard_tracked_file', worktreePath, repoName, filePath: path,
      insertions: file.insertions, deletions: file.deletions, hasStagedHunks: file.staged,
    });
  };
  const copy = async () => {
    onClose();
    try {
      await invoke('copy_to_clipboard', { text: path });
      showNotice('已复制相对路径');
    } catch {
      showNotice('无法复制相对路径', true);
    }
  };

  return (
    <Popover label="文件操作" anchor={anchor} align={tree ? 'start' : 'end'} onClose={onClose}>
      {tree && <>
        <ViewedBadge file={file} scopeKey={actions.scopeKey} onRefreshRequested={actions.onRefresh} />
        {file.editable && <button onClick={() => { onClose(); actions.onEdit(file); }}>
          <Pencil size={14} />编辑
        </button>}
        {inspectable && <button onClick={() => { onClose(); actions.onInspect(path, 'blame_drawer'); }}>Blame</button>}
        <button onClick={() => { onClose(); void openExternal(`${worktreePath}/${path}`, 'editor'); }}>
          <ExternalLink size={14} />{zhCN.externalEditor}
        </button>
        <hr />
      </>}
      {inspectable && <button data-testid={`file-history-btn-${path}`}
        onClick={() => { onClose(); actions.onInspect(path, 'history_drawer'); }}><History size={14} />查看文件历史</button>}
      <button data-testid={`file-copy-path-${path}`} onClick={() => void copy()}><Copy size={14} />复制相对路径</button>
      {actions.canDiscard && (file.unstaged || untracked) && file.status !== 'conflicted' && file.kind !== 'submodule' &&
        <><hr /><button className="wb-caution" data-testid={`discard-item-btn-${path}`} onClick={discard}>
          {untracked ? <><Trash2 size={14} />移到废纸篓…</> : <><Undo2 size={14} />放弃此文件改动…</>}
        </button></>}
    </Popover>
  );
}
