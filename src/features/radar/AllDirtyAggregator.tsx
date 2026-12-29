import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowUpRight, Check, ChevronDown, ChevronRight, ExternalLink, FolderGit2,
  MessageSquare, PanelLeftClose, PanelLeftOpen, Settings2,
} from 'lucide-react';
import { zhCN } from '../../i18n/zhCN';
import { patchUiPrefs, readUiPrefs, type UiPrefs } from '../../utils/uiPrefs';
import { useDiffStore } from '../diff/diffStore';
import { ReviewCardHeader, ReviewOverlaySlot } from '../review/ReviewOverlaySlot';
import { useReviewStore } from '../review/reviewStore';
import { OnboardingEmptyState } from './OnboardingEmptyState';
import './inbox.css';
import {
  canonicalScopeKey,
  type Annotation,
  type DiffChangeStatus,
  type DiffFileEntry,
  type WorktreeSummary,
} from '../../types/ipc';
import {
  COMPACT_VIRTUALIZER_CONFIG,
  DiffRendererAdapter,
  DiffVirtualizer,
  DiffWorkerPoolProvider,
  supportsPierreWorkerRuntime,
} from '../../components/diff/DiffRendererAdapter';
import { isTauriRuntime, useRadarStore } from './radarStore';

export interface AllDirtyAggregatorProps {
  refreshNonce: number;
  onToggleNotes?: () => void;
  notesOpen?: boolean;
  onRequestRefresh?: () => void;
  onSelectWorktree: (wt: WorktreeSummary) => void;
}

export interface GroupedWorktreeFiles {
  worktreeId: string;
  worktreePath: string;
  worktreeName: string;
  repoId: string;
  repoCommonGitDir: string;
  repoName: string;
  branchOrSha: string;
  files: DiffFileEntry[];
  insertions: number;
  deletions: number;
  viewedCount: number;
}

const inboxScope = { kind: 'uncommitted' } as const;
const UNCOMMITTED_SCOPE_KEY = canonicalScopeKey(inboxScope);

function fileKeyOf(file: DiffFileEntry): string {
  return `${file.worktreeId}:${file.path}`;
}

function statusBadgeProps(status: DiffChangeStatus): {
  label: string;
  color: string;
} {
  switch (status) {
    case 'added':
      return { label: 'A', color: 'var(--add-fg)' };
    case 'deleted':
      return { label: 'D', color: 'var(--del-fg)' };
    case 'renamed':
      return { label: 'R', color: 'var(--accent)' };
    case 'untracked':
      return { label: '?', color: 'var(--add-fg)' };
    case 'conflicted':
      return { label: '!', color: 'var(--danger-fg)' };
    case 'submodule':
      return { label: 'S', color: 'var(--warn-fg)' };
    default:
      return { label: 'M', color: 'var(--warn-fg)' };
  }
}

function splitFilePath(path: string): { dir: string; base: string } {
  const idx = path.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: path };
  return { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) };
}

function synthesizeWorktreeFromGroup(
  group: GroupedWorktreeFiles,
  existing?: WorktreeSummary
): WorktreeSummary {
  if (existing) return existing;
  return {
    id: group.worktreeId,
    repoId: group.repoId,
    repoCommonGitDir: group.repoCommonGitDir,
    repoName: group.repoName,
    name: group.worktreeName,
    path: group.worktreePath,
    isMain: group.worktreeName === group.repoName || group.worktreeName === 'main',
    branch: group.branchOrSha,
    headShortSha: undefined,
    detached: false,
    unborn: false,
    dirtyFileCount: group.files.length,
    stagedCount: group.files.filter((f) => f.staged).length,
    unstagedCount: group.files.filter((f) => f.unstaged).length,
    untrackedCount: group.files.filter((f) => f.status === 'untracked').length,
    insertions: group.insertions,
    deletions: group.deletions,
    ahead: 0,
    behind: 0,
    openNoteCount: 0,
    outdatedNoteCount: 0,
    conflictState: {
      kind: 'none',
      conflictedFiles: [],
      readyToComplete: false,
      canAbort: false,
    },
    missingOnDisk: false,
    isLocalVolume: true,
    manualRefreshOnly: false,
    hasSubmodules: false,
    lastRefreshedAt: new Date().toISOString(),
  };
}

function DiffScrollSurface({ children }: { children: ReactNode }) {
  if (supportsPierreWorkerRuntime()) {
    return (
      <DiffVirtualizer
        config={COMPACT_VIRTUALIZER_CONFIG}
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: 'auto',
          padding: 12,
        }}
      >
        {children}
      </DiffVirtualizer>
    );
  }
  return (
    <div
      data-testid="all-dirty-diff-scroll"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        padding: 12,
      }}
    >
      {children}
    </div>
  );
}

export function AllDirtyAggregator({
  refreshNonce,
  onSelectWorktree,
  notesOpen,
  onToggleNotes,
  onRequestRefresh,
}: AllDirtyAggregatorProps) {
  const byWorktreeId = useRadarStore((s) => s.byWorktreeId);
  const worktreeIdByPath = useRadarStore((s) => s.worktreeIdByPath);
  const repoIds = useRadarStore((s) => s.repoIds);
  const allDirtyBundle = useRadarStore((s) => s.allDirtyBundle);
  const allDirtyLoading = useRadarStore((s) => s.allDirtyLoading);
  const allDirtyError = useRadarStore((s) => s.allDirtyError);
  const hasRoots = useRadarStore((s) => s.roots.length > 0);
  const hasWorkspace = repoIds.length > 0 || hasRoots;
  const annotations = useReviewStore((s) => s.annotations);
  const loadAnnotations = useReviewStore((s) => s.loadAnnotations);
  const repoFilter = useRadarStore((s) => s.allDirtyRepoFilter);
  const layout = useDiffStore((s) => s.layout);
  const viewMode = useDiffStore((s) => s.viewMode);
  const wordWrap = useDiffStore((s) => s.wordWrap);
  const showWhitespace = useDiffStore((s) => s.showWhitespace);
  const collapseUnchanged = useDiffStore((s) => s.collapseUnchanged);
  const selectedFileKey = useRadarStore((s) => s.selectedAllDirtyFileKey);

  const loadAllDirtyDiff = useRadarStore((s) => s.loadAllDirtyDiff);
  const setRepoFilter = useRadarStore((s) => s.setAllDirtyRepoFilter);
  const setSelectedFileKey = useRadarStore((s) => s.setSelectedAllDirtyFileKey);

  const [treeOpen, setTreeOpen] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    {}
  );
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const dirtyWorktreesFromRadar = useMemo(
    () =>
      Object.values(byWorktreeId)
        .filter((wt) => !wt.missingOnDisk && wt.dirtyFileCount > 0)
        .sort((a, b) =>
          a.repoName
            .localeCompare(b.repoName)
            .valueOf() ||
          Number(b.isMain) - Number(a.isMain) ||
          a.name.localeCompare(b.name)
        ),
    [byWorktreeId]
  );

  const fetchAllDirty = useCallback(() => {
    if (!hasWorkspace || !isTauriRuntime()) return;
    void loadAllDirtyDiff(dirtyWorktreesFromRadar.map((w) => w.id));
  }, [dirtyWorktreesFromRadar, hasWorkspace, loadAllDirtyDiff]);

  useEffect(() => {
    fetchAllDirty();
  }, [fetchAllDirty, refreshNonce]);

  useEffect(() => {
    // Refresh after the Diff service has reconciled outdated snippets.
    if (allDirtyBundle && isTauriRuntime()) void loadAnnotations(null, null);
  }, [allDirtyBundle, loadAnnotations]);

  const annotationsByFile = useMemo(() => {
    const map = new Map<string, Annotation[]>();
    for (const annotation of annotations) {
      if (annotation.scopeKey !== UNCOMMITTED_SCOPE_KEY) continue;
      const key = annotation.worktreePath + '/' + annotation.filePath;
      const notes = map.get(key) ?? [];
      notes.push(annotation);
      map.set(key, notes);
    }
    return map;
  }, [annotations]);

  // Compute repo filter pill list from either the loaded DiffBundle or live Radar dirty worktrees.
  const repoPillItems = useMemo(() => {
    const map = new Map<string, { repoId: string; repoName: string; fileCount: number }>();
    if (allDirtyBundle && allDirtyBundle.files.length > 0) {
      for (const file of allDirtyBundle.files) {
        const entry = map.get(file.repoId) ?? {
          repoId: file.repoId,
          repoName: file.repoName,
          fileCount: 0,
        };
        entry.fileCount += 1;
        map.set(file.repoId, entry);
      }
    } else {
      for (const wt of dirtyWorktreesFromRadar) {
        const entry = map.get(wt.repoId) ?? {
          repoId: wt.repoId,
          repoName: wt.repoName,
          fileCount: 0,
        };
        entry.fileCount += wt.dirtyFileCount;
        map.set(wt.repoId, entry);
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.repoName.localeCompare(b.repoName)
    );
  }, [allDirtyBundle, dirtyWorktreesFromRadar]);

  // Clear stale repo filter if that repo is no longer dirty.
  useEffect(() => {
    if (
      repoFilter &&
      !repoPillItems.some((item) => item.repoId === repoFilter)
    ) {
      setRepoFilter(null);
    }
  }, [repoFilter, repoPillItems, setRepoFilter]);

  const visibleFiles = useMemo(() => {
    const files = allDirtyBundle?.files ?? [];
    if (!repoFilter) return files;
    return files.filter((f) => f.repoId === repoFilter);
  }, [allDirtyBundle, repoFilter]);

  const groupedWorktrees = useMemo<GroupedWorktreeFiles[]>(() => {
    const map = new Map<string, GroupedWorktreeFiles>();
    for (const file of visibleFiles) {
      let group = map.get(file.worktreeId);
      if (!group) {
        group = {
          worktreeId: file.worktreeId,
          worktreePath: file.worktreePath,
          worktreeName: file.worktreeName,
          repoId: file.repoId,
          repoCommonGitDir: file.repoCommonGitDir,
          repoName: file.repoName,
          branchOrSha: file.branchOrSha,
          files: [],
          insertions: 0,
          deletions: 0,
          viewedCount: 0,
        };
        map.set(file.worktreeId, group);
      }
      group.files.push(file);
      group.insertions += file.insertions;
      group.deletions += file.deletions;
      if (file.viewedStatus === 'viewed') {
        group.viewedCount += 1;
      }
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        a.repoName.localeCompare(b.repoName) ||
        a.worktreeName.localeCompare(b.worktreeName)
    );
  }, [visibleFiles]);

  const totals = useMemo(() => {
    if (visibleFiles.length > 0) {
      let insertions = 0;
      let deletions = 0;
      let viewed = 0;
      for (const f of visibleFiles) {
        insertions += f.insertions;
        deletions += f.deletions;
        if (f.viewedStatus === 'viewed') viewed += 1;
      }
      return {
        totalFiles: visibleFiles.length,
        viewedCount: viewed,
        insertions,
        deletions,
      };
    }
    return {
      totalFiles: allDirtyBundle?.totalFiles ?? 0,
      viewedCount: allDirtyBundle?.viewedCount ?? 0,
      insertions: allDirtyBundle?.totalInsertions ?? 0,
      deletions: allDirtyBundle?.totalDeletions ?? 0,
    };
  }, [allDirtyBundle, visibleFiles]);

  const activeFile = useMemo(() => {
    if (visibleFiles.length === 0) return null;
    if (selectedFileKey) {
      const hit = visibleFiles.find((f) => fileKeyOf(f) === selectedFileKey);
      if (hit) return hit;
    }
    return visibleFiles[0];
  }, [selectedFileKey, visibleFiles]);

  const displayedDiffFiles = useMemo(() => {
    if (viewMode === 'single') {
      return activeFile ? [activeFile] : [];
    }
    return visibleFiles;
  }, [activeFile, viewMode, visibleFiles]);

  const resolveWorktreeSummary = useCallback(
    (group: GroupedWorktreeFiles): WorktreeSummary => {
      const existing =
        byWorktreeId[group.worktreeId] ??
        byWorktreeId[worktreeIdByPath[group.worktreePath] ?? ''];
      return synthesizeWorktreeFromGroup(group, existing);
    },
    [byWorktreeId, worktreeIdByPath]
  );

  const handleSelectFileInTree = useCallback(
    (file: DiffFileEntry) => {
      const key = fileKeyOf(file);
      setSelectedFileKey(key);
      if (viewMode === 'continuous') {
        const el = cardRefs.current.get(key);
        el?.scrollIntoView?.({ block: 'start' });
      }
    },
    [setSelectedFileKey, viewMode]
  );

  const filteredRadarDirtyWorktrees = useMemo(() => {
    if (!repoFilter) return dirtyWorktreesFromRadar;
    return dirtyWorktreesFromRadar.filter((wt) => wt.repoId === repoFilter);
  }, [dirtyWorktreesFromRadar, repoFilter]);

  useEffect(() => {
    const move = (e: KeyboardEvent) => {
      if (!activeFile || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
          document.querySelector('dialog[open], [role=dialog]') ||
          (e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable],.cm-editor'))) return;
      if (e.key !== 'j' && e.key !== 'k') return;
      const file = visibleFiles[visibleFiles.indexOf(activeFile) + (e.key === 'j' ? 1 : -1)];
      if (file) {
        e.preventDefault();
        handleSelectFileInTree(file);
      }
    };
    window.addEventListener('keydown', move);
    return () => window.removeEventListener('keydown', move);
  }, [activeFile, handleSelectFileInTree, visibleFiles]);

  const noteCount = annotations.length
    ? annotations.filter((ann) => ann.status !== 'resolved').length
    : Object.values(byWorktreeId).reduce((n, wt) => n + wt.openNoteCount + wt.outdatedNoteCount, 0);
  const reviewChanged = onRequestRefresh ?? fetchAllDirty;
  if (!hasWorkspace) return <OnboardingEmptyState />;

  return (
    <section data-testid="all-dirty-aggregator" className="inbox" data-scope-key={UNCOMMITTED_SCOPE_KEY}>
      <header className="inbox-bar" data-testid="inbox-topbar">
        <h2>{zhCN.inbox}</h2>
        <span className="inbox-stats">· {repoFilter ? 1 : repoPillItems.length} 仓库 · {totals.totalFiles} 文件</span>
        <span className="radar-plus mono">+{totals.insertions}</span>
        <span className="radar-minus mono">−{totals.deletions}</span>
        <div className="inbox-filters" aria-label="按仓库筛选">
          {repoPillItems.length > 0 && <button data-testid="all-dirty-repo-pill-all" aria-pressed={!repoFilter}
            onClick={() => setRepoFilter(null)}>{zhCN.all}</button>}
          {repoPillItems.map(({ repoId, repoName, fileCount }) => (
            <button key={repoId} data-testid={`all-dirty-repo-pill-${repoId}`} title={`${repoName} · ${fileCount} 个文件`}
              aria-pressed={repoId === repoFilter} onClick={() => setRepoFilter(repoId)}>
              {repoName}
            </button>
          ))}
        </div>
        <InboxOptions />
        <button className="inbox-notes" data-testid="inbox-notes" title="批注 (⌘⇧N)"
          aria-pressed={!!notesOpen} onClick={onToggleNotes}>
          <MessageSquare size={14} />{zhCN.notes} ({noteCount})
        </button>
      </header>
      {allDirtyError && <div className="radar-notice" role="alert" data-testid="all-dirty-error">
        {allDirtyError}<button className="radar-link" onClick={fetchAllDirty}>{zhCN.retry}</button>
      </div>}
      {visibleFiles.length > 0 ? (
        <div className="inbox-body">
          {treeOpen ? (
            <aside className="inbox-tree" data-testid="all-dirty-file-tree">
              <div className="inbox-tree-header">
                <strong>文件</strong>
                <span data-testid="all-dirty-viewed-progress">{zhCN.viewed} {totals.viewedCount}/{totals.totalFiles}</span>
                <button className="radar-icon" title="收起文件列表" aria-label="收起文件列表" onClick={() => setTreeOpen(false)}>
                  <PanelLeftClose size={14} />
                </button>
              </div>
              <div className="inbox-groups">
                {groupedWorktrees.map((group) => {
                  const id = group.worktreeId;
                  const collapsed = collapsedGroups[id];
                  const title = `${group.repoName} / ${group.branchOrSha}`;
                  return (
                    <section data-testid={`all-dirty-group-${id}`} key={id}>
                      <div className="inbox-group">
                        <button className="inbox-group-title" title={title} aria-expanded={!collapsed}
                          onClick={() => setCollapsedGroups((groups) => ({ ...groups, [id]: !collapsed }))}>
                          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          <span className="radar-ellipsis">{group.repoName} <span>/ {group.branchOrSha}</span></span>
                        </button>
                        <button className="radar-icon" data-testid={`all-dirty-open-wt-${id}`}
                          title="进入此 Worktree" aria-label={`进入此 Worktree · ${title}`}
                          onClick={() => onSelectWorktree(resolveWorktreeSummary(group))}><ArrowUpRight size={13} /></button>
                      </div>
                      {!collapsed && group.files.map((file) => {
                        const { base, dir } = splitFilePath(file.path);
                        const status = statusBadgeProps(file.status);
                        return (
                          <button className="inbox-file" key={file.path} title={file.path}
                            data-testid={`all-dirty-tree-file-${id}-${file.path}`} aria-current={file === activeFile}
                            onClick={() => handleSelectFileInTree(file)}>
                            <span className="mono" style={{ color: status.color }}>{status.label}</span>
                            <span className="radar-ellipsis">{base}</span>
                            <span className="radar-ellipsis inbox-dir">{dir}</span>
                            {file.viewedStatus === 'viewed' && <Check size={12} className="radar-plus" />}
                            {file.viewedStatus === 'stale' && <span title={zhCN.stale} className="radar-warning">!</span>}
                          </button>
                        );
                      })}
                    </section>
                  );
                })}
              </div>
            </aside>
          ) : (
            <button className="radar-icon inbox-expand" title="展开文件列表" aria-label="展开文件列表"
              onClick={() => setTreeOpen(true)}><PanelLeftOpen size={15} /></button>
          )}
          <DiffWorkerPoolProvider>
            <DiffScrollSurface>
              <div className="inbox-stream" data-testid="all-dirty-diff-stream">
                {displayedDiffFiles.map((file) => {
                  const key = fileKeyOf(file);
                  const group = groupedWorktrees.find((group) => group.worktreeId === file.worktreeId)!;
                  const identity = `${file.repoName} / ${file.branchOrSha}`;
                  const { base, dir } = splitFilePath(file.path);
                  return (
                    <article key={key} ref={(node) => {
                      if (node) cardRefs.current.set(key, node);
                      else cardRefs.current.delete(key);
                    }} data-active-card={file === activeFile} onPointerDownCapture={() => setSelectedFileKey(key)}
                      data-testid={`all-dirty-file-card-${file.worktreeId}-${file.path}`}>
                      <ReviewCardHeader>
                        <div className="inbox-path" title={`${identity}\n${file.path}`}>
                          <span className="radar-ellipsis">{identity}</span>
                          <div><span className="radar-ellipsis">{dir}</span><strong className="radar-ellipsis">{base}</strong></div>
                        </div>
                        <span className="mono radar-plus">+{file.insertions}</span>
                        <span className="mono radar-minus">−{file.deletions}</span>
                        <ReviewOverlaySlot file={file} scopeKey={UNCOMMITTED_SCOPE_KEY}
                          annotations={annotationsByFile.get(file.worktreePath + '/' + file.path) ?? NO_NOTES}
                          onRefreshRequested={reviewChanged} />
                        <button className="radar-icon" disabled={file.status === 'deleted'}
                          data-testid={`inbox-external-${file.worktreeId}-${file.path}`} title={zhCN.externalEditor}
                          aria-label={zhCN.externalEditor} onClick={() => void openInEditor(file)}>
                          <ExternalLink size={14} />
                        </button>
                        <button className="radar-icon" data-testid={`all-dirty-card-jump-${file.worktreeId}-${file.path}`}
                          title="进入此 Worktree" aria-label="进入此 Worktree"
                          onClick={() => onSelectWorktree(resolveWorktreeSummary(group))}>
                          <ArrowUpRight size={15} />
                        </button>
                      </ReviewCardHeader>
                      {file.kind === 'text' ? (
                        <DiffRendererAdapter file={file} scope={inboxScope} layout={layout} wordWrap={wordWrap} showWhitespace={showWhitespace}
                          collapseUnchanged={collapseUnchanged} hideFileHeader
                          onSelectLineRange={(side, startLine, endLine, snippetText) =>
                            useReviewStore.getState().openComposerForFile(file, UNCOMMITTED_SCOPE_KEY, {
                              side, startLine, endLine, snippetText,
                            })} />
                      ) : (
                        <div className="inbox-summary" data-testid={`all-dirty-summary-card-${file.kind}`}>
                          {fileKinds[file.kind]} · {(file.byteSize / 1024).toFixed(1)} KB · 只读
                          {file.symlinkTarget && <p>指向 {file.symlinkTarget}</p>}
                          {file.submoduleStatus && <p>{file.submoduleStatus}</p>}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </DiffScrollSurface>
          </DiffWorkerPoolProvider>
        </div>
      ) : allDirtyLoading ? (
        <div className="inbox-empty" data-testid="all-dirty-loading">正在读取改动…</div>
      ) : filteredRadarDirtyWorktrees.length ? (
        <div className="inbox-empty" data-testid="all-dirty-fallback-summary">
          <strong>进入 Worktree 查看改动</strong>
          {filteredRadarDirtyWorktrees.map((wt) => (
            <button key={wt.id} data-testid={`all-dirty-fallback-wt-${wt.id}`} className="btn"
              onClick={() => onSelectWorktree(wt)}>{wt.repoName} / {wt.branch || wt.name} · {wt.dirtyFileCount} 个文件</button>
          ))}
        </div>
      ) : !allDirtyError && (
        <div className="inbox-empty" data-testid="all-dirty-clean-empty">
          <FolderGit2 size={32} strokeWidth={1.4} />
          <strong>暂无未提交改动</strong>
          <p>仓库有新改动时会显示在这里。</p>
        </div>
      )}
    </section>
  );
}

const NO_NOTES: Annotation[] = [];
const fileKinds = {
  large: '大文件', minified: '压缩文件', binary: '二进制文件', image: '图片',
  lfs: 'LFS', symlink: 'Symlink', submodule: 'Submodule',
};

async function openInEditor(file: DiffFileEntry) {
  const { defaultEditorId, loadEditors, editors, reportError } = useRadarStore.getState();
  const available = (editors.length ? editors : await loadEditors()).filter((e) => e.kind === 'editor' && e.available);
  const editor = available.find((e) => e.id === defaultEditorId) ?? available[0];
  if (!editor) return reportError('未检测到编辑器，请前往偏好设置重新检测');
  try {
    await invoke('open_in_external_tool', {
      editorId: editor.id, targetPath: `${file.worktreePath}/${file.path}`, line: null,
    });
  } catch (err) {
    reportError(err);
  }
}

type DiffOptions = Omit<UiPrefs, 'sidebarFilter'>;

function updateView(patch: Partial<DiffOptions>) {
  useDiffStore.setState(patch);
  patchUiPrefs(patch);
}

function InboxOptions() {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const layout = useDiffStore((s) => s.layout);
  const mode = useDiffStore((s) => s.viewMode);
  const wrap = useDiffStore((s) => s.wordWrap);
  const collapse = useDiffStore((s) => s.collapseUnchanged);
  const whitespace = useDiffStore((s) => s.showWhitespace);
  useEffect(() => {
    const { layout, viewMode, wordWrap, collapseUnchanged, showWhitespace } = readUiPrefs();
    useDiffStore.setState({ layout, viewMode, wordWrap, collapseUnchanged, showWhitespace });
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!host.current?.contains(e.target as Node)) setOpen(false); };
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <div ref={host} className="inbox-options">
      <button className="radar-icon" aria-label="视图选项" title="视图选项" aria-expanded={open}
        data-testid="inbox-view-options" onClick={() => setOpen(!open)}><Settings2 size={16} /></button>
      {open && <div className="radar-popover">
        <div className="radar-segment">
          {(['split', 'unified'] as const).map((key) => (
            <button key={key} data-testid={`all-dirty-layout-${key}`} aria-pressed={layout === key}
              onClick={() => updateView({ layout: key })}>{key === 'split' ? 'Split' : 'Unified'}</button>
          ))}
        </div>
        <div className="radar-segment">
          {(['continuous', 'single'] as const).map((key) => (
            <button key={key} aria-pressed={mode === key} onClick={() => updateView({ viewMode: key })}>
              {key === 'continuous' ? '连续' : '单文件'}
            </button>
          ))}
        </div>
        <button aria-pressed={wrap} data-testid="all-dirty-wrap-toggle"
          onClick={() => updateView({ wordWrap: !wrap })}>自动换行{wrap && <Check size={14} />}</button>
        <button aria-pressed={collapse} onClick={() => updateView({ collapseUnchanged: !collapse })}>
          折叠未改动行{collapse && <Check size={14} />}
        </button>
        <button aria-pressed={whitespace} onClick={() => updateView({ showWhitespace: !whitespace })}>
          显示空白符{whitespace && <Check size={14} />}
        </button>
      </div>}
    </div>
  );
}
