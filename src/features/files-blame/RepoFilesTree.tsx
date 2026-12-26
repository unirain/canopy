import { useCallback, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';

export interface RepoFilesTreeProps {
  files: string[];
  selectedFilePath: string | null;
  isLoading: boolean;
  error: string | null;
  onSelectFile: (filePath: string) => void;
  onRefresh?: () => void;
}

interface MutableDir {
  key: string;
  name: string;
  dirs: Map<string, MutableDir>;
  files: { path: string; name: string }[];
}

interface TreeDirNode {
  kind: 'dir';
  key: string;
  label: string;
  fileCount: number;
  children: TreeNode[];
}

interface TreeFileNode {
  kind: 'file';
  key: string;
  path: string;
  name: string;
}

type TreeNode = TreeDirNode | TreeFileNode;

interface FlatRow {
  kind: 'dir' | 'file';
  key: string;
  depth: number;
  label: string;
  filePath?: string;
  fileCount?: number;
  isCollapsed?: boolean;
}

function buildCompactTree(paths: string[]): TreeNode[] {
  const root: MutableDir = {
    key: '',
    name: '',
    dirs: new Map(),
    files: [],
  };

  for (const filePath of paths) {
    const segments = filePath.split('/').filter(Boolean);
    const fileName = segments.pop() ?? filePath;
    let cursor = root;
    let accum = '';

    for (const seg of segments) {
      accum = accum ? `${accum}/${seg}` : seg;
      let child = cursor.dirs.get(seg);
      if (!child) {
        child = {
          key: accum,
          name: seg,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, child);
      }
      cursor = child;
    }

    cursor.files.push({ path: filePath, name: fileName });
  }

  function finalize(dir: MutableDir): { nodes: TreeNode[]; count: number } {
    const dirNodes: TreeDirNode[] = [];
    let count = dir.files.length;

    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    for (const sub of sortedDirs) {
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

    const sortedFiles: TreeFileNode[] = [...dir.files]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => ({
        kind: 'file',
        key: `file::${f.path}`,
        path: f.path,
        name: f.name,
      }));

    return {
      nodes: [...dirNodes, ...sortedFiles],
      count,
    };
  }

  return finalize(root).nodes;
}

function flattenVisibleTree(
  nodes: TreeNode[],
  collapsedDirs: Record<string, boolean>,
  forceExpand: boolean
): FlatRow[] {
  const rows: FlatRow[] = [];

  function walk(list: TreeNode[], depth: number) {
    for (const node of list) {
      if (node.kind === 'dir') {
        const isCollapsed = !forceExpand && Boolean(collapsedDirs[node.key]);
        rows.push({
          kind: 'dir',
          key: `dir::${node.key}`,
          depth,
          label: node.label,
          fileCount: node.fileCount,
          isCollapsed,
        });
        if (!isCollapsed) {
          walk(node.children, depth + 1);
        }
      } else {
        rows.push({
          kind: 'file',
          key: node.key,
          depth,
          label: node.name,
          filePath: node.path,
        });
      }
    }
  }

  walk(nodes, 0);
  return rows;
}

function FileIcon({ fileName }: { fileName: string }) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return <FileJson size={13} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.rst')) {
    return <FileText size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />;
  }
  return <FileCode2 size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />;
}

export function RepoFilesTree({
  files,
  selectedFilePath,
  isLoading,
  error,
  onSelectFile,
  onRefresh,
}: RepoFilesTreeProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredFiles = useMemo(() => {
    if (!normalizedQuery) return files;
    return files.filter((p) => p.toLowerCase().includes(normalizedQuery));
  }, [files, normalizedQuery]);

  const treeNodes = useMemo(() => buildCompactTree(filteredFiles), [filteredFiles]);

  const flatRows = useMemo(
    () => flattenVisibleTree(treeNodes, collapsedDirs, normalizedQuery.length > 0),
    [treeNodes, collapsedDirs, normalizedQuery]
  );

  const toggleDir = useCallback((rawKey: string) => {
    const dirKey = rawKey.startsWith('dir::') ? rawKey.slice(5) : rawKey;
    setCollapsedDirs((prev) => ({
      ...prev,
      [dirKey]: !prev[dirKey],
    }));
  }, []);

  const rowVirtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 26,
    overscan: 16,
    initialRect: { width: 252, height: 600 },
  });

  const virtualItems = rowVirtualizer.getVirtualItems();
  const renderIndices =
    virtualItems.length > 0
      ? virtualItems.map((v) => ({ index: v.index, start: v.start, size: v.size, isVirtual: true }))
      : flatRows.map((_, index) => ({ index, start: index * 26, size: 26, isVirtual: false }));

  return (
    <aside
      aria-label="Repository files tree"
      data-testid="repo-files-tree"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: 224,
        minWidth: 196,
        maxWidth: 280,
        height: '100%',
        minHeight: 0,
        borderRight: '1px solid var(--border-subtle)',
        background: 'var(--bg-sidebar)',
        flexShrink: 0,
      }}
    >
      {/* Search & Refresh Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          padding: '8px 8px 6px',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            flex: 1,
            minWidth: 0,
            padding: '4px 7px',
            borderRadius: 6,
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-surface)',
          }}
        >
          <Search size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          <input
            type="text"
            aria-label="Filter repository files"
            data-testid="repo-files-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter tracked files..."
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
              aria-label="Clear repository file filter"
              data-testid="repo-files-search-clear"
              onClick={() => setSearchQuery('')}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                cursor: 'pointer',
                color: 'var(--text-muted)',
                display: 'inline-flex',
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
        {onRefresh && (
          <button
            type="button"
            className="btn"
            aria-label="Refresh repository files"
            data-testid="repo-files-refresh"
            title="Refresh tracked files"
            style={{ padding: '4px 6px', height: 26 }}
            onClick={onRefresh}
            disabled={isLoading}
          >
            <RefreshCw size={12} />
          </button>
        )}
      </div>

      {/* Virtualized Tree Body */}
      <div
        ref={scrollRef}
        role="tree"
        aria-label="Tracked repository files"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: '4px 4px 48px',
        }}
      >
        {isLoading && files.length === 0 ? (
          <div
            data-testid="repo-files-loading"
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            Loading tracked files…
          </div>
        ) : error ? (
          <div
            data-testid="repo-files-error"
            style={{
              margin: 8,
              padding: 10,
              borderRadius: 6,
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              fontSize: 12,
            }}
          >
            {error}
          </div>
        ) : flatRows.length === 0 ? (
          <div
            data-testid="repo-files-empty"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              padding: '28px 12px',
              color: 'var(--text-muted)',
              fontSize: 12,
              textAlign: 'center',
            }}
          >
            <FileCode2 size={18} />
            <span>
              {normalizedQuery
                ? `No tracked files match "${searchQuery.trim()}"`
                : 'No tracked files in this worktree'}
            </span>
          </div>
        ) : (
          <div
            style={{
              position: 'relative',
              width: '100%',
              height:
                virtualItems.length > 0
                  ? `${rowVirtualizer.getTotalSize()}px`
                  : `${flatRows.length * 26}px`,
            }}
          >
            {renderIndices.map((item) => {
              const row = flatRows[item.index];
              if (!row) return null;

              const rowPositionStyle: React.CSSProperties = item.isVirtual
                ? {
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${item.size}px`,
                    transform: `translateY(${item.start}px)`,
                  }
                : {
                    height: 26,
                    width: '100%',
                  };

              if (row.kind === 'dir') {
                const rawDirKey = row.key.slice(5);
                return (
                  <button
                    key={row.key}
                    type="button"
                    role="treeitem"
                    aria-expanded={!row.isCollapsed}
                    data-testid={`repo-dir-${rawDirKey}`}
                    onClick={() => toggleDir(row.key)}
                    style={{
                      ...rowPositionStyle,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: `0 8px 0 ${8 + row.depth * 12}px`,
                      border: 'none',
                      borderRadius: 4,
                      background: 'transparent',
                      cursor: 'pointer',
                      textAlign: 'left',
                      color: 'var(--text-primary)',
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                    title={rawDirKey}
                  >
                    <span style={{ color: 'var(--text-muted)', display: 'inline-flex', flexShrink: 0 }}>
                      {row.isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </span>
                    <span style={{ color: 'var(--text-muted)', display: 'inline-flex', flexShrink: 0 }}>
                      {row.isCollapsed ? <Folder size={13} /> : <FolderOpen size={13} />}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {row.label}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        color: 'var(--text-muted)',
                        flexShrink: 0,
                      }}
                    >
                      {row.fileCount}
                    </span>
                  </button>
                );
              }

              const filePath = row.filePath ?? row.label;
              const isSelected = selectedFilePath === filePath;
              return (
                <button
                  key={row.key}
                  type="button"
                  role="treeitem"
                  aria-selected={isSelected}
                  data-testid={`repo-file-${filePath}`}
                  data-active={isSelected ? 'true' : 'false'}
                  onClick={() => onSelectFile(filePath)}
                  title={filePath}
                  style={{
                    ...rowPositionStyle,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: `0 8px 0 ${12 + row.depth * 12}px`,
                    border: 'none',
                    borderLeft: isSelected ? '2px solid var(--accent)' : '2px solid transparent',
                    borderRadius: 4,
                    background: isSelected ? 'var(--bg-selected)' : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    color: 'var(--text-primary)',
                    fontSize: 12,
                    fontWeight: isSelected ? 600 : 400,
                  }}
                >
                  <FileIcon fileName={row.label} />
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Counter */}
      <div
        data-testid="repo-files-footer"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 10px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          fontSize: 11,
          color: 'var(--text-secondary)',
          flexShrink: 0,
        }}
      >
        <span>Tracked files</span>
        <span className="mono">
          {normalizedQuery ? `${filteredFiles.length} / ${files.length}` : `${files.length}`}
        </span>
      </div>
    </aside>
  );
}
