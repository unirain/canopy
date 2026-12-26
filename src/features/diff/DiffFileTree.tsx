import { useMemo } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  Search,
  X,
} from 'lucide-react';
import type { DiffChangeStatus, DiffFileEntry, DiffFileKind } from '../../types/ipc';
import { makeFileKey } from './diffStore';

export interface DiffFileTreeProps {
  files: DiffFileEntry[];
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

type TreeNode = TreeDirNode | TreeFileNode;

const STATUS_BADGE: Record<
  DiffChangeStatus,
  { letter: string; label: string; color: string; bg: string }
> = {
  added: { letter: 'A', label: 'Added', color: 'var(--add-fg)', bg: 'var(--add-bg)' },
  modified: { letter: 'M', label: 'Modified', color: 'var(--accent)', bg: 'var(--bg-selected)' },
  deleted: { letter: 'D', label: 'Deleted', color: 'var(--del-fg)', bg: 'var(--del-bg)' },
  renamed: { letter: 'R', label: 'Renamed', color: 'var(--warn-fg)', bg: 'var(--warn-bg)' },
  untracked: { letter: '?', label: 'Untracked', color: 'var(--add-fg)', bg: 'var(--add-bg)' },
  conflicted: { letter: 'U', label: 'Conflicted', color: 'var(--danger-fg)', bg: 'var(--danger-bg)' },
  submodule: { letter: 'S', label: 'Submodule', color: 'var(--warn-fg)', bg: 'var(--warn-bg)' },
};

const KIND_TAG: Partial<Record<DiffFileKind, string>> = {
  large: 'LARGE',
  minified: 'MIN',
  binary: 'BIN',
  image: 'IMG',
  symlink: 'LINK',
  lfs: 'LFS',
  submodule: 'SUB',
};

interface MutableDir {
  key: string;
  name: string;
  dirs: Map<string, MutableDir>;
  files: TreeFileNode[];
}

function buildNestedDirChildren(
  files: DiffFileEntry[],
  prefixKey: string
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
      while (compacted.files.length === 0 && compacted.dirs.size === 1) {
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

function buildTree(files: DiffFileEntry[], groupByWorktree: boolean): TreeNode[] {
  if (!groupByWorktree) {
    return buildNestedDirChildren(files, '');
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
  files,
  activeFileKey,
  searchQuery,
  collapsedDirs,
  groupByWorktree,
  viewedCount,
  totalFiles,
  onSearchChange,
  onSelectFile,
  onToggleDir,
}: DiffFileTreeProps) {
  const treeNodes = useMemo(
    () => buildTree(files, groupByWorktree),
    [files, groupByWorktree]
  );

  const viewedPct = totalFiles > 0 ? Math.round((viewedCount / totalFiles) * 100) : 0;

  const renderNode = (node: TreeNode, depth: number) => {
    if (node.kind === 'dir') {
      const isCollapsed = Boolean(collapsedDirs[node.key]);
      return (
        <div key={node.key} data-dir-key={node.key}>
          <button
            type="button"
            data-testid={`tree-dir-${node.key}`}
            aria-expanded={!isCollapsed}
            onClick={() => onToggleDir(node.key)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              width: '100%',
              padding: `4px 8px 4px ${8 + depth * 12}px`,
              border: 'none',
              background: node.isWorktreeGroup ? 'var(--bg-surface-elevated)' : 'transparent',
              borderRadius: node.isWorktreeGroup ? 6 : 4,
              marginTop: node.isWorktreeGroup ? 4 : 0,
              cursor: 'pointer',
              textAlign: 'left',
              color: 'var(--text-primary)',
              fontWeight: node.isWorktreeGroup ? 600 : 500,
              fontSize: 12,
            }}
          >
            <span style={{ color: 'var(--text-muted)', display: 'inline-flex', flexShrink: 0 }}>
              {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </span>
            <span style={{ color: 'var(--text-muted)', display: 'inline-flex', flexShrink: 0 }}>
              {node.isWorktreeGroup ? (
                <GitBranch size={13} />
              ) : isCollapsed ? (
                <Folder size={13} />
              ) : (
                <FolderOpen size={13} />
              )}
            </span>
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
              title={node.sublabel ? `${node.label} (${node.sublabel})` : node.label}
            >
              {node.label}
              {node.sublabel && (
                <span
                  className="mono"
                  style={{
                    marginLeft: 5,
                    fontSize: 10.5,
                    fontWeight: 400,
                    color: 'var(--text-muted)',
                  }}
                >
                  {node.sublabel}
                </span>
              )}
            </span>
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                color: 'var(--text-muted)',
                flexShrink: 0,
              }}
            >
              {node.fileCount}
            </span>
          </button>
          {!isCollapsed && (
            <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
          )}
        </div>
      );
    }

    const { file } = node;
    const isActive = activeFileKey === node.key;
    const statusInfo = STATUS_BADGE[file.status] ?? STATUS_BADGE.modified;
    const kindTag = KIND_TAG[file.kind];

    return (
      <button
        key={node.key}
        type="button"
        data-testid={`tree-file-${file.path}`}
        data-file-key={node.key}
        data-active={isActive ? 'true' : 'false'}
        data-viewed-status={file.viewedStatus}
        onClick={() => onSelectFile(node.key)}
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          width: '100%',
          padding: `4px 8px 4px ${12 + depth * 12}px`,
          border: 'none',
          borderLeft: isActive ? '2px solid var(--accent)' : '2px solid transparent',
          borderRadius: 4,
          background: isActive ? 'var(--bg-selected)' : 'transparent',
          cursor: 'pointer',
          textAlign: 'left',
          color: 'var(--text-primary)',
          fontSize: 12,
        }}
      >
        {/* Status Letter Badge */}
        <span
          className="mono"
          aria-label={statusInfo.label}
          title={statusInfo.label}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 16,
            height: 16,
            borderRadius: 4,
            fontSize: 10,
            fontWeight: 700,
            color: statusInfo.color,
            background: statusInfo.bg,
            flexShrink: 0,
          }}
        >
          {statusInfo.letter}
        </span>

        {/* File Name */}
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: isActive ? 600 : 400,
            textDecoration: file.status === 'deleted' ? 'line-through' : 'none',
            opacity: file.viewedStatus === 'viewed' ? 0.72 : 1,
          }}
        >
          {node.name}
        </span>

        {/* Special Kind Tag */}
        {kindTag && (
          <span
            className="mono"
            style={{
              fontSize: 9.5,
              padding: '0 4px',
              borderRadius: 3,
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-muted)',
              flexShrink: 0,
            }}
          >
            {kindTag}
          </span>
        )}

        {/* +ins / -del */}
        {(file.insertions > 0 || file.deletions > 0) && (
          <span
            className="mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10.5,
              flexShrink: 0,
            }}
          >
            {file.insertions > 0 && (
              <span style={{ color: 'var(--add-fg)' }}>+{file.insertions}</span>
            )}
            {file.deletions > 0 && (
              <span style={{ color: 'var(--del-fg)' }}>-{file.deletions}</span>
            )}
          </span>
        )}

        {/* Viewed / Stale Indicator */}
        {file.viewedStatus === 'viewed' && (
          <span
            title="Viewed"
            aria-label="Viewed"
            style={{ color: 'var(--add-fg)', display: 'inline-flex', flexShrink: 0 }}
          >
            <CheckCircle2 size={13} />
          </span>
        )}
        {file.viewedStatus === 'stale' && (
          <span
            title="Needs Re-review (Stale)"
            aria-label="Stale"
            style={{ color: 'var(--warn-fg)', display: 'inline-flex', flexShrink: 0 }}
          >
            <AlertCircle size={13} />
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      aria-label="Changed files tree"
      data-testid="diff-file-tree"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: 248,
        minWidth: 220,
        maxWidth: 280,
        height: '100%',
        minHeight: 0,
        borderRight: '1px solid var(--border-subtle)',
        background: 'var(--bg-sidebar)',
        flexShrink: 0,
      }}
    >
      {/* Search Filter */}
      <div
        style={{
          padding: '8px 8px 6px',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            borderRadius: 6,
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-surface)',
          }}
        >
          <Search size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          <input
            type="text"
            aria-label="Filter changed files"
            data-testid="file-tree-search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter files..."
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              fontSize: 12,
              color: 'var(--text-primary)',
            }}
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear file filter"
              onClick={() => onSearchChange('')}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                cursor: 'pointer',
                color: 'var(--text-muted)',
                display: 'inline-flex',
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Tree List */}
      <div
        role="tree"
        aria-label="Diff file tree"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '6px 4px',
        }}
      >
        {treeNodes.length === 0 ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: '24px 12px',
              color: 'var(--text-muted)',
              fontSize: 12,
              textAlign: 'center',
            }}
          >
            <FileCode2 size={18} />
            <span>{searchQuery ? 'No matching files' : 'No changed files'}</span>
          </div>
        ) : (
          treeNodes.map((node) => renderNode(node, 0))
        )}
      </div>

      {/* Review Progress Footer */}
      <div
        data-testid="file-tree-progress"
        style={{
          padding: '8px 10px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: 'var(--text-secondary)',
            marginBottom: 4,
          }}
        >
          <span>Review progress</span>
          <span className="mono">
            {viewedCount}/{totalFiles} ({viewedPct}%)
          </span>
        </div>
        <div
          style={{
            height: 4,
            borderRadius: 999,
            background: 'var(--border-subtle)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${viewedPct}%`,
              height: '100%',
              background: viewedPct === 100 && totalFiles > 0 ? 'var(--add-fg)' : 'var(--accent)',
              transition: 'width 150ms ease',
            }}
          />
        </div>
      </div>
    </aside>
  );
}
