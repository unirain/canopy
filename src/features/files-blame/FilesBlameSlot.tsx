import { formatAppErrorSummary } from '../../i18n/zhCN';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  History,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import type { AppError, BlameLine } from '../../types/ipc';
import type { FilesBlameSlotProps } from '../../types/slots';
import './files.css';
import { RepoFilesTree } from './RepoFilesTree';
import { FileViewerWithBlame } from './FileViewerWithBlame';
import type { LineRangeSelection } from './FileViewerWithBlame';
import { HistoryPanel } from './HistoryPanel';

function formatIpcError(err: unknown, fallback: string): string {
  const message = (err as Partial<AppError>)?.message ?? '';
  if (/binary file/i.test(message)) return '无法以文本方式显示二进制文件';
  return message ? formatAppErrorSummary(err) : fallback;
}

export function FilesBlameSlot({
  worktree,
  initialFilePath,
  mode,
  lineRange: initialLineRange,
  onInspectCommit,
  onClose,
}: FilesBlameSlotProps) {
  const isFilesTab = mode === 'files_tab';

  // Drawer sub-view toggles between compact Blame viewer and History panel.
  const [drawerView, setDrawerView] = useState<'blame' | 'history'>(
    mode === 'history_drawer' ? 'history' : 'blame'
  );

  // Full `files_tab` pane toggles.
  const [treeOpen, setTreeOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(Boolean(initialLineRange));
  const [historyTab, setHistoryTab] = useState<'file' | 'line'>(
    initialLineRange ? 'line' : 'file'
  );
  const [selectedRange, setSelectedRange] = useState<LineRangeSelection | null>(
    initialLineRange ?? null
  );

  // On a narrow work surface leave room for the viewer between the two inspectors.
  const browser = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = browser.current;
    if (!el || !historyOpen || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width < 860) setTreeOpen(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [historyOpen]);

  // Repo files tree state (`files_tab` only).
  const [repoFiles, setRepoFiles] = useState<string[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesRefreshTick, setFilesRefreshTick] = useState(0);

  // Selected file & file content state.
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(
    initialFilePath ?? null
  );
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);

  // On-demand Git Blame state (enabled by default in `blame_drawer`, toggleable in `files_tab`).
  const [blameEnabled, setBlameEnabled] = useState(mode === 'blame_drawer');
  const [blameLines, setBlameLines] = useState<BlameLine[]>([]);
  const [isLoadingBlame, setIsLoadingBlame] = useState(false);
  const [blameError, setBlameError] = useState<string | null>(null);

  // Sync mode switches when embedded in `DiffWorkbench` right drawer.
  useEffect(() => {
    if (mode === 'blame_drawer') {
      setDrawerView('blame');
      setBlameEnabled(true);
    } else if (mode === 'history_drawer') {
      setDrawerView('history');
    }
  }, [mode]);

  // Sync `initialFilePath` prop changes (e.g. clicking Blame/History on another file in Diff).
  useEffect(() => {
    if (initialFilePath !== undefined) {
      setSelectedFilePath(initialFilePath);
      setSelectedRange(initialLineRange ?? null);
    }
  }, [initialFilePath, initialLineRange]);

  // Sync `lineRange` prop changes.
  useEffect(() => {
    if (initialLineRange) {
      setSelectedRange(initialLineRange);
      setHistoryTab('line');
      if (isFilesTab) {
        setHistoryOpen(true);
      }
    }
  }, [initialLineRange, isFilesTab]);

  // Load tracked repository files in `files_tab` mode (`DEC-003`, `FR-008`).
  useEffect(() => {
    if (!isFilesTab) return;

    let cancelled = false;
    setIsLoadingFiles(true);
    setFilesError(null);

    const loadFiles = async () => {
      try {
        const files = await invoke<string[]>('list_repo_files', {
          worktreePath: worktree.path,
        });
        if (cancelled) return;
        setRepoFiles(Array.isArray(files) ? files : []);
        const validFiles = Array.isArray(files) ? files : [];
        setSelectedFilePath((prev) => {
          if (prev && validFiles.includes(prev)) return prev;
          if (initialFilePath && validFiles.includes(initialFilePath)) return initialFilePath;
          return validFiles[0] ?? null;
        });
      } catch (err) {
        if (!cancelled) {
          setFilesError(formatIpcError(err, '无法获取仓库文件列表'));
          setRepoFiles([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingFiles(false);
        }
      }
    };

    void loadFiles();
    return () => {
      cancelled = true;
    };
  }, [isFilesTab, worktree.path, initialFilePath, filesRefreshTick]);

  // Load file contents when viewing the file (either `files_tab` or `blame_drawer` in blame view).
  const showBlameDrawer = mode === 'blame_drawer' && drawerView === 'blame';
  const needsFileContent = Boolean(selectedFilePath) && (isFilesTab || showBlameDrawer);

  useEffect(() => {
    if (!needsFileContent || !selectedFilePath) {
      return;
    }

    let cancelled = false;
    setIsLoadingContent(true);
    setContentError(null);
    setFileContent(null);

    const loadContent = async () => {
      try {
        const text = await invoke<string>('read_repo_file', {
          worktreePath: worktree.path,
          filePath: selectedFilePath,
        });
        if (!cancelled) {
          setFileContent(typeof text === 'string' ? text : '');
        }
      } catch (err) {
        if (!cancelled) {
          setContentError(formatIpcError(err, '无法读取文件'));
          setFileContent(null);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingContent(false);
        }
      }
    };

    void loadContent();
    return () => {
      cancelled = true;
    };
  }, [needsFileContent, worktree.path, selectedFilePath]);

  // Load Git Blame on demand when Blame is enabled and viewer is active.
  const shouldFetchBlame = needsFileContent && blameEnabled;

  useEffect(() => {
    if (!shouldFetchBlame || !selectedFilePath) {
      if (!blameEnabled) {
        setBlameLines([]);
        setBlameError(null);
        setIsLoadingBlame(false);
      }
      return;
    }

    let cancelled = false;
    setIsLoadingBlame(true);
    setBlameError(null);

    const loadBlame = async () => {
      try {
        const lines = await invoke<BlameLine[]>('get_file_blame', {
          worktreePath: worktree.path,
          filePath: selectedFilePath,
          rev: null,
        });
        if (!cancelled) {
          setBlameLines(Array.isArray(lines) ? lines : []);
        }
      } catch (err) {
        if (!cancelled) {
          setBlameError(formatIpcError(err, '无法载入 Blame'));
          setBlameLines([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingBlame(false);
        }
      }
    };

    void loadBlame();
    return () => {
      cancelled = true;
    };
  }, [shouldFetchBlame, blameEnabled, worktree.path, selectedFilePath]);

  const handleSelectFile = useCallback((path: string) => {
    setSelectedFilePath(path);
    setSelectedRange(null);
  }, []);

  const handleOpenLineHistory = useCallback(
    (range: LineRangeSelection) => {
      setSelectedRange(range);
      setHistoryTab('line');
      if (isFilesTab) {
        setHistoryOpen(true);
      } else {
        setDrawerView('history');
      }
    },
    [isFilesTab]
  );

  const handleOpenFileHistory = useCallback(() => {
    setHistoryTab('file');
    if (isFilesTab) {
      setHistoryOpen(true);
    } else {
      setDrawerView('history');
    }
  }, [isFilesTab]);

  // Compact Drawer Modes (`blame_drawer` and `history_drawer` inside `DiffWorkbench`).
  if (!isFilesTab) {
    return (
      <div
        data-testid="files-blame-stub"
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          width: '100%',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <div
          data-testid={`files-blame-slot-${mode}`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            minHeight: 0,
            overflow: 'hidden',
            background: 'var(--bg-surface)',
          }}
        >
        {mode === 'blame_drawer' && <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '6px 10px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-sidebar)',
            flexShrink: 0,
          }}
        >
          <div
            role="tablist"
            aria-label="面板视图"
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 6,
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              gap: 2,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={drawerView === 'blame'}
              data-testid="drawer-switch-blame"
              onClick={() => {
                setDrawerView('blame');
                setBlameEnabled(true);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                height: 22,
                borderRadius: 4,
                border: 'none',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: drawerView === 'blame' ? 600 : 500,
                background: drawerView === 'blame' ? 'var(--accent-hover)' : 'transparent',
                color: drawerView === 'blame' ? 'var(--on-accent)' : 'var(--text-secondary)',
              }}
            >
              <GitCommitHorizontal size={11} />
              Blame
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={drawerView === 'history'}
              data-testid="drawer-switch-history"
              onClick={() => setDrawerView('history')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                height: 22,
                borderRadius: 4,
                border: 'none',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: drawerView === 'history' ? 600 : 500,
                background: drawerView === 'history' ? 'var(--accent-hover)' : 'transparent',
                color: drawerView === 'history' ? 'var(--on-accent)' : 'var(--text-secondary)',
              }}
            >
              <History size={11} />
              历史
            </button>
          </div>

          <span
            className="mono"
            style={{
              fontSize: 10.5,
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={worktree.branch || worktree.headShortSha || 'HEAD'}
          >
            {worktree.branch || worktree.headShortSha || 'HEAD'}
          </span>
        </div>}

        {/* Drawer Body */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          {showBlameDrawer ? (
            <FileViewerWithBlame
              filePath={selectedFilePath}
              content={fileContent}
              isLoadingContent={isLoadingContent}
              contentError={contentError}
              blameEnabled={blameEnabled}
              blameLines={blameLines}
              isLoadingBlame={isLoadingBlame}
              blameError={blameError}
              selectedRange={selectedRange}
              compact={true}
              onToggleBlame={() => setBlameEnabled((v) => !v)}
              onSelectRange={setSelectedRange}
              onOpenLineHistory={handleOpenLineHistory}
              onOpenFileHistory={handleOpenFileHistory}
              onInspectCommit={onInspectCommit}
            />
          ) : (
            <HistoryPanel
              worktreePath={worktree.path}
              filePath={selectedFilePath}
              lineRange={selectedRange}
              activeTab={historyTab}
              compact={true}
              onTabChange={setHistoryTab}
              onLineRangeChange={setSelectedRange}
              onInspectCommit={onInspectCommit}
              onClose={onClose}
            />
          )}
        </div>
        </div>
      </div>
    );
  }

  // Full-Width `files_tab` 3-Pane Mode (`RepoFilesTree` | `FileViewerWithBlame` | collapsible `HistoryPanel`).
  return (
    <div
      data-testid="files-blame-slot-files_tab" className="files-browser" ref={browser}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        background: 'var(--bg-app)',
      }}
    >
      {/* Top Context & Pane Toggle Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '7px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button
            type="button"
            className="btn"
            data-testid="files-tab-toggle-tree"
            aria-pressed={treeOpen}
            title={treeOpen ? '隐藏文件列表' : '显示文件列表'}
            style={{ padding: '3px 7px', height: 24, fontSize: 11 }}
            onClick={(event) => {
              const narrow = event.currentTarget.closest('.files-browser')?.clientWidth;
              if (!treeOpen && narrow && narrow < 860) setHistoryOpen(false);
              setTreeOpen(!treeOpen);
            }}
          >
            {treeOpen ? <PanelLeftClose size={12} /> : <PanelLeftOpen size={12} />}
            文件
          </button>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontWeight: 600,
              fontSize: 12.5,
              whiteSpace: 'nowrap',
            }}
          >
            <FolderTree size={13} style={{ color: 'var(--accent)' }} />
            {worktree.repoName}
          </span>

          <span className="badge mono" style={{ fontSize: 10.5 }}>
            <GitBranch size={10} />
            {worktree.branch || worktree.headShortSha || 'HEAD'}
          </span>

          <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            已跟踪文件（含未改动文件）
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className={`btn ${historyOpen ? 'btn-primary' : ''}`}
            data-testid="files-tab-toggle-history"
            aria-pressed={historyOpen}
            style={{ padding: '3px 8px', height: 24, fontSize: 11 }}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            {historyOpen ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}
            历史面板
          </button>
        </div>
      </header>

      {/* 3-Pane Split Surface */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: 'flex',
          overflow: 'hidden',
        }}
      >
        {treeOpen && (
          <RepoFilesTree
            files={repoFiles}
            selectedFilePath={selectedFilePath}
            isLoading={isLoadingFiles}
            error={filesError}
            onSelectFile={handleSelectFile}
            onRefresh={() => setFilesRefreshTick((t) => t + 1)}
          />
        )}

        <FileViewerWithBlame
          filePath={selectedFilePath}
          content={fileContent}
          isLoadingContent={isLoadingContent}
          contentError={contentError}
          blameEnabled={blameEnabled}
          blameLines={blameLines}
          isLoadingBlame={isLoadingBlame}
          blameError={blameError}
          selectedRange={selectedRange}
          compact={false}
          onToggleBlame={() => setBlameEnabled((v) => !v)}
          onSelectRange={setSelectedRange}
          onOpenLineHistory={handleOpenLineHistory}
          onOpenFileHistory={handleOpenFileHistory}
          onInspectCommit={onInspectCommit}
        />

        {historyOpen && (
          <HistoryPanel
            worktreePath={worktree.path}
            filePath={selectedFilePath}
            lineRange={selectedRange}
            activeTab={historyTab}
            compact={false}
            onTabChange={setHistoryTab}
            onLineRangeChange={setSelectedRange}
            onInspectCommit={onInspectCommit}
            onClose={() => setHistoryOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
