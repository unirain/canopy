import type { AppErrorCode } from '../types/ipc';

export const gitGlossary = [
  'Git', 'Commit', 'Push', 'Pull', 'Fetch', 'Stash', 'Worktree', 'Branch', 'Tag',
  'Ref', 'SHA', 'HEAD', 'Blame', 'Diff', 'Hunk', 'Amend', 'Revert', 'Stage',
  'Unstage', 'Discard', 'Force Push (with lease)', 'Split', 'Unified', 'Markdown',
  'LFS', 'Submodule', 'Symlink', 'PATH', 'SSH',
] as const;

export const zhCN = {
  intake: '选择文件夹或仓库…', all: '全部',
  dirtyOnly: '仅看有改动', inspectCommit: '查看此提交', expandDiff: '在改动中打开',
  expandRepos: '展开仓库栏', collapseRepos: '收起仓库栏', searchRefs: '搜索分支或标签',
  expandAll: '全部展开', collapseAll: '全部折叠', changedFiles: '改动文件',
  previousFile: '上一个文件', nextFile: '下一个文件', closeDiff: '关闭 Diff',
  commitDetail: '提交详情', openCommitDetail: '展开提交详情', closeCommitDetail: '关闭提交详情',
  blame: '显示 Blame', loadBlame: '加载 Blame', uncommittedLine: '未提交',
  notes: '批注', preferences: '偏好设置', diagnostics: '运行状态与日志',
  externalEditor: '在外部编辑器打开', terminal: '在终端打开', finder: '在 Finder 显示',
  viewed: '已审阅', stale: '需重审', uncommitted: '未提交改动',
  cancel: '取消', retry: '重试', close: '关闭', copy: '复制', refresh: '刷新',
} as const;

const summaries: Record<AppErrorCode, string> = {
  INDEX_LOCKED: 'Git 索引被占用，请稍后重试',
  HOOK_REJECTED: 'Git Hook 拒绝了本次 Commit',
  MERGE_CONFLICT: '请先解决文件冲突',
  EXTERNAL_EDIT_CONFLICT: '文件已被外部修改',
  SYMLINK_READ_ONLY: 'Symlink 仅可读取',
  AUTH_REQUIRED: '请检查 Git 身份验证和 SSH 配置',
  DIRTY_WORKTREE_BLOCKED: '请先处理 Worktree 中的改动',
  TRASH_FAILED: '无法移到废纸篓',
  REPO_MISSING: '找不到仓库，请重新定位',
  TIMEOUT: '操作超时，请重试',
  NOT_IMPLEMENTED: '此操作暂不可用',
  INVALID_PATH: '路径无效或不在允许的范围内',
  GIT_ERROR: 'Git 操作失败',
  IO_ERROR: '无法读写文件',
  STORE_ERROR: '无法读写本地数据',
};

// Apply to application messages only. File contents, paths and Git output stay verbatim.
export function cleanAppMessage(message: string): string {
  return message.replace(/\(?\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b\)?/g, '')
    .replace(/scope:\s*uncommitted/g, zhCN.uncommitted).trim();
}

export function formatAppErrorSummary(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: AppErrorCode; message?: unknown };
  const detail = cleanAppMessage(typeof error === 'string' ? error : typeof message === 'string' ? message : '');
  if (/[\u3400-\u9fff]/.test(detail)) return detail;
  return (code && Object.hasOwn(summaries, code) && summaries[code]) || '操作失败，请重试';
}
