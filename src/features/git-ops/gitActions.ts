import { invoke } from '@tauri-apps/api/core';
import type { AppError, WorktreeSummary, ExternalEditor } from '../../types/ipc';
import { formatAppErrorSummary } from '../../i18n/zhCN';
import { useRadarStore } from '../radar/radarStore';
import { useDiffStore } from '../diff/diffStore';
import type { ConfirmModalRequest } from './ConfirmModals';

type ContextOperation = Extract<ConfirmModalRequest, {kind:
  'discard_tracked_file' | 'discard_tracked_hunk' | 'discard_untracked_path' | 'revert_commit'
}>;
type AsEvent<T> = T extends {kind: infer K} ? Omit<T, 'kind'> & {type: K} : never;
export type GitOpCustomEventDetail = AsEvent<ContextOperation>;
export type ConfirmAction = (opts?: { forceDeleteBranch?: boolean }) => Promise<void>;
export type GitOverlayEvent =
  | { type: 'confirm'; request: ConfirmModalRequest; action: ConfirmAction }
  | { type: 'notice'; message: string; isError: boolean }
  | { type: 'error'; error: AppError; retry?: () => Promise<void> };

export function requestGitOp(detail: GitOpCustomEventDetail) {
  window.dispatchEvent(new window.CustomEvent('wa-diff:git-op', { detail }));
}

function dispatch(detail: GitOverlayEvent) {
  window.dispatchEvent(new window.CustomEvent('wa-diff:git-feedback', { detail }));
}

export function requestConfirm(request: ConfirmModalRequest, action: ConfirmAction) {
  dispatch({ type: 'confirm', request, action });
}

export function reportError(error: AppError, retry?: () => Promise<void>) {
  dispatch({ type: 'error', error, retry });
}

export function showNotice(message: string, isError = false) {
  dispatch({ type: 'notice', message, isError });
}

export function refreshAfterMutation(worktree: WorktreeSummary, onMutated: () => void) {
  useDiffStore.getState().invalidateRepoCache(worktree.repoCommonGitDir || worktree.repoId);
  onMutated();
}

export async function openExternal(targetPath: string, kind: ExternalEditor['kind']) {
  try {
    const store = useRadarStore.getState();
    const available = (store.editors.length ? store.editors : await store.loadEditors())
      .filter((editor) => editor.available && editor.kind === kind);
    const chosen = available.find((editor) => editor.id === store.defaultEditorId)
      ?? available.find((editor) => editor.id === 'iterm2') ?? available[0];
    if (!chosen) {
      showNotice(kind === 'editor' ? '没有可用的外部编辑器，请在偏好设置中重新检测'
        : kind === 'terminal' ? '未检测到终端' : '无法打开 Finder', true);
      return;
    }
    await invoke('open_in_external_tool', { editorId: chosen.id, targetPath, line: null });
  } catch (err) {
    showNotice(formatAppErrorSummary(err), true);
  }
}
