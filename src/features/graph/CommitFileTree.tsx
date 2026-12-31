import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown,
  File, FileCode2, FileJson, FileText, Folder, FolderOpen, Image, Search, X,
} from 'lucide-react';
import { zhCN } from '../../i18n/zhCN';
import type { DiffBundle, DiffChangeStatus, DiffFileEntry, DiffScope } from '../../types/ipc';
import { buildNestedDirChildren, type TreeNode } from '../diff/DiffFileTree';
import { CommitDiffDialog } from './CommitDiffDialog';

const STATUS: Record<DiffChangeStatus, [string, string]> = {
  added: ['A', '新增'], modified: ['M', '修改'], deleted: ['D', '删除'], renamed: ['R', '重命名'],
  untracked: ['?', '未跟踪'], conflicted: ['U', '冲突'], submodule: ['S', 'Submodule'],
};

function fileIcon(file: DiffFileEntry) {
  if (file.kind === 'image') return Image;
  if (file.kind !== 'text') return File;
  if (/\.jsonc?$/i.test(file.path)) return FileJson;
  if (/\.(md|txt|rst)$/i.test(file.path)) return FileText;
  return FileCode2;
}

function indexTree(files: DiffFileEntry[], needle: string) {
  const matching = needle ? files.filter(file =>
    file.path.toLowerCase().includes(needle) || file.oldPath?.toLowerCase().includes(needle)) : files;
  const nodes = buildNestedDirChildren(matching, '');
  const ordered: DiffFileEntry[] = [];
  const dirs: string[] = [];
  const indices = new Map(files.map((file, index) => [file, index]));
  const positions = new Map<DiffFileEntry, number>();
  function visit(node: TreeNode) {
    if (node.kind === 'dir') {
      dirs.push(node.key);
      node.children.forEach(visit);
    } else {
      positions.set(node.file, ordered.length);
      ordered.push(node.file);
    }
  }
  nodes.forEach(visit);
  return { nodes, ordered, dirs, indices, positions };
}

export function CommitFileTree({ bundle, scope, onInspect }: {
  bundle: DiffBundle;
  scope: DiffScope;
  onInspect: (sha: string) => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const { nodes, ordered, dirs, indices, positions } = useMemo(() =>
    indexTree(bundle.files, needle), [bundle.files, needle]);
  const [selected, setSelected] = useState<DiffFileEntry>();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const button = useRef<HTMLButtonElement>(null);
  const active = (selected && positions.get(selected)) ?? 0;
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (!open && wasOpen.current) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (!bundle.files.length) return <div className="graph-placeholder">没有文件改动</div>;

  function select(position: number) {
    const file = ordered[position];
    setSelected(file);
    // Stepping across directories must reveal the destination on return.
    if (collapsed.size) setCollapsed(new Set([...collapsed].filter(key => !file.path.startsWith(key + '/'))));
    setOpen(true);
  }

  function renderNode(node: TreeNode, depth: number): ReactNode {
    const indent = Math.min(depth, 6) * 15;
    if (node.kind === 'dir') {
      const folded = collapsed.has(node.key);
      return <div key={node.key}>
        <button type="button" className="graph-folder" style={{ paddingInlineStart: indent + 6 }}
          data-testid={'commit-detail-dir-' + node.key} aria-expanded={!folded} title={node.key}
          onClick={() => {
            const next = new Set(collapsed);
            if (folded) next.delete(node.key);
            else next.add(node.key);
            setCollapsed(next);
          }}>
          {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          {folded ? <Folder size={15} /> : <FolderOpen size={15} />}
          <span className="wb-truncate">{node.label}</span>
          <small>{node.fileCount} 个文件</small>
        </button>
        {!folded && node.children.map(child => renderNode(child, depth + 1))}
      </div>;
    }
    const { file } = node;
    const position = positions.get(file)!;
    const [letter, label] = STATUS[file.status];
    const Icon = fileIcon(file);
    const path = file.oldPath ? file.oldPath + ' → ' + file.path : file.path;
    return (
      <button type="button" className="graph-file" key={node.key} style={{ paddingInlineStart: indent + 24 }}
        ref={active === position ? button : undefined} data-testid={'commit-detail-file-' + indices.get(file)}
        data-status={file.status} title={path} aria-pressed={active === position} aria-haspopup="dialog"
        onClick={() => select(position)}>
        <Icon size={14} />
        <span className="graph-status" aria-label={label} title={label}>{letter}</span>
        <span className="wb-truncate"><bdi>{file.oldPath ? path : node.name}</bdi></span>
        <span className="graph-ins">+{file.insertions}</span>
        <span className="graph-del">−{file.deletions}</span>
      </button>
    );
  }

  return (
    <>
      <div className="graph-file-tools">
        <div className="graph-field">
          <Search size={13} />
          <input aria-label="筛选改动文件" placeholder="筛选文件" value={query}
            onChange={e => { setQuery(e.currentTarget.value); setCollapsed(new Set()); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') setQuery('');
              if (e.key === 'Enter' && ordered.length) select(active);
            }} />
          {query && <button type="button" aria-label="清除文件筛选" onClick={() => setQuery('')}><X size={13} /></button>}
        </div>
        <button className="wb-button" title={zhCN.expandAll} aria-label={zhCN.expandAll}
          disabled={!collapsed.size} onClick={() => setCollapsed(new Set())}><ChevronsUpDown size={15} /></button>
        <button className="wb-button" title={zhCN.collapseAll} aria-label={zhCN.collapseAll}
          disabled={!dirs.length} onClick={() => setCollapsed(new Set(dirs))}><ChevronsDownUp size={15} /></button>
      </div>
      <div className="graph-files" data-testid="commit-detail-files" role="group" aria-label={zhCN.changedFiles}>
        {nodes.map(node => renderNode(node, 0))}
        {!nodes.length && <div className="wb-empty">没有匹配的文件</div>}
      </div>
      {open && <CommitDiffDialog bundle={bundle} scope={scope} files={ordered} active={active} onSelect={select}
        onClose={() => setOpen(false)} onInspect={sha => { setOpen(false); onInspect(sha); }} />}
    </>
  );
}
