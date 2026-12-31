import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Trash2,
  Folder,
  FolderOpen,
  GitBranch,
  Search,
  X,
} from 'lucide-react';
import type { DiffChangeStatus, DiffFileEntry, DiffFileKind } from '../../types/ipc';
import { invoke } from '@tauri-apps/api/core';
import { normalizeAppError, useCommitStore } from '../commit-drawer/commitStore';
import { requestGitOp } from '../git-ops/gitActions';
import { FileMenu, type FileActions } from './FileActions';
import { Popover } from './Popover';
import { makeFileKey } from './diffStore';

export interface DiffFileTreeProps {
  files: DiffFileEntry[];
  actions?: FileActions;
  stage?: boolean;
  untrackedDirs?: string[];
  children?: ReactNode;
  activeFileKey: string | null;
  searchQuery: string;
  collapsedDirs: Record<string, boolean>;
  groupByWorktree: boolean;
  viewedCount: number;
  totalFiles: number;
  onSearchChange: (query: string) => void;
  onSelectFile: (fileKey: string) => void;
  onToggleDir: (dirKey: string) => void;
}

interface TreeDirNode {
  kind: 'dir';
  key: string;
  label: string;
  sublabel?: string;
  isWorktreeGroup?: boolean;
  fileCount: number;
  children: TreeNode[];
}

interface TreeFileNode {
  kind: 'file';
  key: string;
  name: string;
  file: DiffFileEntry;
}

export type TreeNode = TreeDirNode | TreeFileNode;

const STATUS_BADGE: Record<
  DiffChangeStatus,
  { letter: string; label: string; color: string; bg: string }
> = {
  added: { letter: 'A', label: '新增', color: 'var(--add-fg)', bg: 'var(--add-bg)' },
  modified: { letter: 'M', label: '修改', color: 'var(--accent)', bg: 'var(--bg-selected)' },
  deleted: { letter: 'D', label: '删除', color: 'var(--del-fg)', bg: 'var(--del-bg)' },
  renamed: { letter: 'R', label: '重命名', color: 'var(--warn-fg)', bg: 'var(--warn-bg)' },
  untracked: { letter: '?', label: '未跟踪', color: 'var(--add-fg)', bg: 'var(--add-bg)' },
  conflicted: { letter: 'U', label: '冲突', color: 'var(--danger-fg)', bg: 'var(--danger-bg)' },
  submodule: { letter: 'S', label: 'Submodule', color: 'var(--warn-fg)', bg: 'var(--warn-bg)' },
};

const KIND_TAG: Partial<Record<DiffFileKind, string>> = {
  large: '大文件',
  minified: '压缩',
  binary: '二进制',
  image: '图像',
  symlink: 'Symlink',
  lfs: 'LFS',
  submodule: 'Submodule',
};

interface MutableDir {
  key: string;
  name: string;
  dirs: Map<string, MutableDir>;
  files: TreeFileNode[];
}

export function buildNestedDirChildren(
  files: DiffFileEntry[],
  prefixKey: string,
  trashable = new Set<string>()
): TreeNode[] {
  const root: MutableDir = {
    key: prefixKey,
    name: '',
    dirs: new Map(),
    files: [],
  };

  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean);
    const fileName = segments.pop() ?? file.path;
    let cursor = root;
    let accum = prefixKey;

    for (const dirName of segments) {
      accum = accum ? `${accum}/${dirName}` : dirName;
      let child = cursor.dirs.get(dirName);
      if (!child) {
        child = {
          key: accum,
          name: dirName,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(dirName, child);
      }
      cursor = child;
    }

    cursor.files.push({
      kind: 'file',
      key: makeFileKey(file),
      name: fileName,
      file,
    });
  }

  function finalize(dir: MutableDir): { nodes: TreeNode[]; count: number } {
    const dirNodes: TreeDirNode[] = [];
    let count = dir.files.length;

    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    for (const sub of sortedDirs) {
      // Compact single-child directory chains (e.g., `src/features/diff`).
      let compacted = sub;
      let label = sub.name;
      while (compacted.files.length === 0 && compacted.dirs.size === 1 && !trashable.has(compacted.key)) {
        const onlyChild = Array.from(compacted.dirs.values())[0];
        label = `${label}/${onlyChild.name}`;
        compacted = onlyChild;
      }
      const nested = finalize(compacted);
      count += nested.count;
      dirNodes.push({
        kind: 'dir',
        key: compacted.key,
        label,
        fileCount: nested.count,
        children: nested.nodes,
      });
    }

    const sortedFiles = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
    return {
      nodes: [...dirNodes, ...sortedFiles],
      count,
    };
  }

  return finalize(root).nodes;
}

function buildTree(files: DiffFileEntry[], groupByWorktree: boolean, trashable: Set<string>): TreeNode[] {
  if (!groupByWorktree) {
    return buildNestedDirChildren(files, '', trashable);
  }

  const groups = new Map<
    string,
    { label: string; sublabel: string; files: DiffFileEntry[] }
  >();

  for (const file of files) {
    const groupKey = `wt::${file.worktreePath}`;
    let existing = groups.get(groupKey);
    if (!existing) {
      existing = {
        label: file.repoName,
        sublabel: `${file.worktreeName} · ${file.branchOrSha}`,
        files: [],
      };
      groups.set(groupKey, existing);
    }
    existing.files.push(file);
  }

  return Array.from(groups.entries()).map(([groupKey, group]) => ({
    kind: 'dir',
    key: groupKey,
    label: group.label,
    sublabel: group.sublabel,
    isWorktreeGroup: true,
    fileCount: group.files.length,
    children: buildNestedDirChildren(group.files, groupKey),
  }));
}

export function DiffFileTree({
  files, activeFileKey, searchQuery, collapsedDirs, groupByWorktree, viewedCount, totalFiles,
  onSearchChange, onSelectFile, onToggleDir, stage, actions, untrackedDirs, children,
}: DiffFileTreeProps) {
  const trashable = useMemo(() => new Set(actions?.canDiscard && !groupByWorktree ? untrackedDirs : []),
    [actions?.canDiscard, untrackedDirs, groupByWorktree]);
  const treeNodes = useMemo(() => buildTree(files, groupByWorktree, trashable),
    [files, groupByWorktree, trashable]);
  const [menu, setMenu] = useState<{key: string; anchor: HTMLElement} | null>(null);
  const [busy, setBusy] = useState(false);
  const staged = files.filter((file) => file.staged && file.kind !== 'submodule');
  const unstaged = files.filter((file) => (file.unstaged || file.status === 'untracked')
    && file.kind !== 'submodule' && file.status !== 'conflicted');

  async function toggleStage(targets: DiffFileEntry[], unstage: boolean) {
    if (busy || !stage || !targets.length) return;
    const worktreePath = targets[0].worktreePath;
    const store = useCommitStore.getState();
    setBusy(true);
    store.clearError(worktreePath);
    try {
      await invoke(unstage ? 'unstage_files' : 'stage_files', {
        worktreePath, paths: targets.map((file) => file.path),
      });
      actions?.onRefresh();
    } catch (err) {
      store.setLastError(normalizeAppError(err), worktreePath, () => toggleStage(targets, unstage));
    } finally { setBusy(false); }
  }

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    const style = { paddingInlineStart: 6 + Math.min(depth, 5) * 10 };
    if (node.kind === 'dir') {
      const collapsed = !!collapsedDirs[node.key];
      const trash = trashable.has(node.key);
      return <div key={node.key} data-dir-key={node.key}>
        <div className="wb-tree-row" style={style} onContextMenu={(e) => {
          if (trash) { e.preventDefault(); setMenu({ key: node.key, anchor: e.currentTarget }); }
        }}>
          <button className="wb-node wb-folder" data-testid={`tree-dir-${node.key}`} aria-expanded={!collapsed}
            onClick={() => onToggleDir(node.key)} title={node.key}>
            {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            {node.isWorktreeGroup ? <GitBranch size={14} /> : collapsed ? <Folder size={14} /> : <FolderOpen size={14} />}
            <span className="wb-truncate">{node.label} {node.sublabel}</span>
            <small>{node.fileCount}</small>
          </button>
          {trash && <button className="wb-button" data-testid={`directory-menu-${node.key}`}
            aria-label={`目录操作 · ${node.key}`} onClick={(e) => setMenu({ key: node.key, anchor: e.currentTarget })}>
            <Ellipsis size={14} />
          </button>}
          {trash && menu?.key === node.key && files.length > 0 && <Popover label="目录操作"
            anchor={menu.anchor} onClose={() => setMenu(null)}>
            <button className="wb-caution" data-testid={`discard-directory-${node.key}`} onClick={() => {
              setMenu(null);
              requestGitOp({ type: 'discard_untracked_path', relPath: node.key, isDirectory: true,
                worktreePath: files[0].worktreePath, repoName: files[0].repoName });
            }}><Trash2 size={14} />将未跟踪目录移到废纸篓…</button>
          </Popover>}
        </div>
        {!collapsed && node.children.map((child) => renderNode(child, depth + 1))}
      </div>;
    }
    const { file } = node;
    const status = STATUS_BADGE[file.status];
    const partial = file.staged && file.unstaged;
    const unstage = file.staged && !partial;
    const verb = unstage ? 'Unstage' : 'Stage';
    const locked = file.status === 'conflicted' || file.kind === 'submodule';
    const title = locked ? '请在外部工具中处理' : partial ? '部分已暂存，点击 Stage 剩余改动' : verb;
    return <div key={node.key} style={style} className="wb-tree-row" data-selected={activeFileKey === node.key}
      data-testid={`${file.staged ? 'staged' : 'unstaged'}-file-row-${file.path}`}
      onContextMenu={(e) => {
        if (actions) { e.preventDefault(); setMenu({ key: node.key, anchor: e.currentTarget }); }
      }}>
      {stage && <input type="checkbox" title={title} aria-label={`${verb} ${file.path}`}
        data-testid={`${unstage ? 'unstage' : 'stage'}-file-${file.path}`}
        ref={(el) => { if (el) el.indeterminate = partial; }}
        checked={unstage} disabled={busy || locked} onChange={() => void toggleStage([file], unstage)} />}
      <button className="wb-node" data-testid={`tree-file-${file.path}`} data-file-key={node.key}
        data-active={activeFileKey === node.key} data-viewed-status={file.viewedStatus}
        onClick={() => onSelectFile(node.key)} title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
        <span className="wb-truncate">{node.name}</span>
        {KIND_TAG[file.kind] && <small>{KIND_TAG[file.kind]}</small>}
        {file.viewedStatus === 'viewed' && <CheckCircle2 size={12} aria-label="已审阅" color="var(--add-fg)" />}
        {file.viewedStatus === 'stale' && <AlertCircle size={12} aria-label="需重审" color="var(--warn-fg)" />}
        <strong className="mono" style={{ color: status.color }} title={status.label}>{status.letter}</strong>
      </button>
      {actions && menu?.key === node.key && <FileMenu file={file} tree actions={actions} anchor={menu.anchor}
        onClose={() => setMenu(null)} />}
    </div>;
  };

  return <aside className="wb-tree" data-testid="diff-file-tree" aria-label="改动文件">
    <div className="wb-tree-head">
      <div className="wb-row">
        <strong>文件 · {totalFiles}</strong>
        {stage && <div>
          <button className="wb-button" data-testid="stage-all-btn" disabled={busy || !unstaged.length}
            title={searchQuery ? 'Stage 匹配的文件' : 'Stage 全部文件'}
            onClick={() => void toggleStage(unstaged, false)}>Stage</button>
          <button className="wb-button" data-testid="unstage-all-btn" disabled={busy || !staged.length}
            title={searchQuery ? 'Unstage 匹配的文件' : 'Unstage 全部文件'}
            onClick={() => void toggleStage(staged, true)}>Unstage</button>
        </div>}
      </div>
      <label className="wb-search">
        <Search size={13} />
        <input type="text" aria-label="筛选文件" placeholder="筛选文件" data-testid="file-tree-search"
          value={searchQuery} onChange={(e) => onSearchChange(e.target.value)} />
        {searchQuery && <button className="wb-button" aria-label="清除筛选" onClick={() => onSearchChange('')}><X size={12} /></button>}
      </label>
    </div>
    <div className="wb-tree-list" role="tree" aria-label="改动文件树">
      {treeNodes.length ? treeNodes.map((node) => renderNode(node, 0))
        : <div className="wb-empty">{searchQuery ? '没有匹配的文件' : '没有改动'}</div>}
    </div>
    <div className="wb-progress" data-testid="file-tree-progress">
      已审阅 <progress value={viewedCount} max={totalFiles || 1} />{viewedCount}/{totalFiles}
    </div>
    {children}
  </aside>;
}
