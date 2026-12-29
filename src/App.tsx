import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listen, type EventCallback } from '@tauri-apps/api/event';
import { FolderOpen } from 'lucide-react';
import type { AppMenuAction, DiffScope, IntakeOutcome, WorktreeSummary } from './types/ipc';
import { WA_DIFF_CREATE_ANNOTATION_EVENT, type ActiveWorkbenchMode, type PreferencesTab } from './types/slots';
import { RadarSidebar, useRadarWorkspace } from './features/radar/RadarSidebar';
import { isTauriRuntime, useRadarStore } from './features/radar/radarStore';
import { RadarOverlays } from './features/radar/IntakeConfirmSheet';
import { OnboardingEmptyState } from './features/radar/OnboardingEmptyState';
import { PreferencesModal } from './features/radar/PreferencesModal';
import { AllDirtyAggregator } from './features/radar/AllDirtyAggregator';
import { DiffWorkbench, guardDiffNavigation } from './features/diff/DiffWorkbench';
import { WorkbenchTopbar } from './features/diff/ScopeBar';
import { useDiffStore } from './features/diff/diffStore';
import { NotesDrawer } from './features/review/NotesDrawer';
import { isEditableTarget } from './features/review/ReviewOverlaySlot';
import { useReviewStore } from './features/review/reviewStore';
import { GitOpsOverlays } from './features/git-ops/GitOpsOverlays';
import { ConflictBanner } from './features/git-ops/ConflictBanner';
import { CommitGraphView } from './features/graph/CommitGraphView';
import { FilesBlameSlot } from './features/files-blame/FilesBlameSlot';
import { BenchHarness } from './features/prototype/BenchHarness';

const uncommitted: DiffScope = { kind: 'uncommitted' };
const shortcuts: Record<string, AppMenuAction> = {
  o: 'open_intake', ',': 'open_preferences', r: 'refresh_workspace', '1': 'focus_inbox',
  p: 'browse_repo_files', 'shift+n': 'toggle_notes', 'alt+d': 'open_diagnostics',
};

// Never mount the production workspace or watchers in the performance harness.
export function App() {
  if (new URLSearchParams(window.location.search).get('mode') === 'prototype') {
    return <BenchHarness />;
  }
  return <Workspace />;
}

function Workspace() {
  const [mode, setMode] = useState<ActiveWorkbenchMode>('all_dirty');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scope, setScope] = useState<DiffScope>(uncommitted);
  const [notesOpen, setNotesOpen] = useState(false);
  const [preferences, setPreferences] = useState<PreferencesTab | null>(null);
  const [dragging, setDragging] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  useRadarWorkspace(refreshNonce);

  const registered = useRadarStore(s => s.roots.length > 0 || s.repoIds.length > 0);
  const ready = useRadarStore(s => s.scannedAt !== null || !!s.error) || !isTauriRuntime();
  const selected = useRadarStore(s => selectedId ? s.byWorktreeId[selectedId] : null);
  const draft = useDiffStore(s => s.draftOwner);
  const unavailable = !!draft && draft.id === selectedId && (
    !selected || selected.missingOnDisk || selected.path !== draft.path ||
    selected.repoCommonGitDir !== draft.repoCommonGitDir
  );
  // A live rescan can remove or relocate the selected tree. Preserve the same
  // editor instance until its owner returns or the user resolves the draft.
  const hasWorkspace = registered || unavailable;
  const worktree = unavailable ? draft : selected && !selected.missingOnDisk ? selected : null;
  const inbox = !worktree || mode === 'all_dirty';

  const refresh = useCallback(() => setRefreshNonce(current => current + 1), []);
  const toggleNotes = useCallback(() => setNotesOpen(open => !open), []);
  const closeNotes = useCallback(() => setNotesOpen(false), []);
  const showInbox = useCallback(() => guardDiffNavigation(() => {
    setPreferences(null);
    setSelectedId(null);
    setScope(uncommitted);
    setMode('all_dirty');
    useReviewStore.getState().closeOverlay();
  }), []);
  const selectTree = useCallback((wt: WorktreeSummary) => guardDiffNavigation(() => {
    setPreferences(null);
    setSelectedId(wt.id);
    setScope(uncommitted);
    setMode('diff');
    useReviewStore.getState().closeOverlay();
  }), []);
  const changeMode = useCallback((next: ActiveWorkbenchMode) => {
    if (next === 'all_dirty') return showInbox();
    if (next !== 'prototype') guardDiffNavigation(() => setMode(next));
  }, [showInbox]);
  const changeScope = useCallback((next: DiffScope) => guardDiffNavigation(() => {
    setScope(next);
    setMode('diff');
  }), []);
  const inspectCommit = useCallback((sha: string) => changeScope({ kind: 'commit', sha }), [changeScope]);
  const showCommit = useCallback(() => guardDiffNavigation(() => {
    useDiffStore.getState().setFileTreeCollapsed(false);
    setScope(uncommitted);
    setMode('diff');
  }), []);

  // Keep subscriptions stable across renders, but always act on the current selection.
  function runMenu(action: AppMenuAction) {
    if (action === 'open_preferences' || action === 'open_diagnostics') {
      if (!useRadarStore.getState().intakePreview) {
        setPreferences(action === 'open_preferences' ? 'repos' : 'diagnostics');
      }
      return;
    }
    if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
    switch (action) {
      case 'open_intake': void useRadarStore.getState().pickFoldersForIntake(); break;
      case 'focus_inbox': showInbox(); break;
      case 'browse_repo_files': if (!inbox) changeMode('files'); break;
      case 'toggle_notes': if (hasWorkspace) toggleNotes(); break;
      case 'refresh_workspace':
        useDiffStore.getState().invalidateRepoCache();
        refresh();
        break;
      case 'create_annotation':
        if (!isEditableTarget(document.activeElement)) {
          window.dispatchEvent(new window.CustomEvent(WA_DIFF_CREATE_ANNOTATION_EVENT));
        }
        break;
    }
  }

  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.key === 'Escape') {
      if (mode === 'files' && !notesOpen && !isEditableTarget(event.target)
        && !document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) {
        event.preventDefault();
        changeMode('diff');
      }
      return;
    }
    // Inline edit, Commit and annotation controls own their contextual shortcuts.
    if (isTauriRuntime() || !(event.metaKey || event.ctrlKey)) return;
    const key = event.code === 'KeyD' ? 'd' : event.key.toLowerCase();
    const action = shortcuts[(event.altKey ? 'alt+' : '') + (event.shiftKey ? 'shift+' : '') + key];
    if (action) {
      event.preventDefault();
      runMenu(action);
    }
  }

  const handlers = useRef({ runMenu, keyDown });
  useLayoutEffect(() => { handlers.current = { runMenu, keyDown }; });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handlers.current.keyDown(event);
    let active = true;
    const { reportError, handleDropIntake } = useRadarStore.getState();
    const stops: Array<() => void> = [];
    function subscribe<T>(name: string, handler: EventCallback<T>) {
      void listen<T>(name, event => { if (active) handler(event); })
        .then(stop => { if (active) stops.push(stop); else stop(); })
        .catch(reportError);
    }
    if (isTauriRuntime()) {
      subscribe<AppMenuAction>('app-menu-action', ({ payload }) => handlers.current.runMenu(payload));
      subscribe<{active: boolean}>('workspace-drag-state', ({ payload }) => setDragging(payload.active));
      subscribe<IntakeOutcome>('workspace-drop-intake', ({ payload }) => {
        setDragging(false);
        handleDropIntake(payload);
      });
      subscribe('workspace-intake-error', ({ payload }) => { setDragging(false); reportError(payload); });
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      active = false;
      for (const stop of stops) stop();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div className="app-shell" data-testid="wa-diff-shell" data-refresh-nonce={refreshNonce}
      data-mode={hasWorkspace ? (inbox ? 'all_dirty' : mode) : 'empty'} data-notes={notesOpen}>
      {!ready ? <div className="app-loading" role="status">正在读取工作区…</div>
        : !hasWorkspace ? <OnboardingEmptyState /> : (
          <>
            <aside className="app-sidebar">
              <RadarSidebar managed selectedWorktreeId={inbox ? null : worktree.id}
                onSelectWorktree={selectTree} onSelectAllDirty={showInbox}
                refreshNonce={refreshNonce} onOpenPreferences={() => setPreferences('repos')} />
            </aside>
            <main className="app-main">
              {inbox ? (
                <AllDirtyAggregator refreshNonce={refreshNonce} onSelectWorktree={selectTree}
                  onToggleNotes={toggleNotes} notesOpen={notesOpen} onRequestRefresh={refresh} />
              ) : (
                <>
                  {unavailable ? (
                    <div role="alert" className="wb-conflict wb-row" data-testid="draft-worktree-missing">
                      <strong>当前 Worktree 不可用，已保留未保存的草稿</strong>
                      <button className="btn" onClick={refresh}>重新检查</button>
                      <button className="btn" onClick={showInbox}>返回收件箱</button>
                    </div>
                  ) : <WorkbenchTopbar mode={mode} worktree={worktree} scope={scope}
                    onScopeChange={changeScope} onModeChange={changeMode} onRequestRefresh={refresh}
                    onSelectWorktree={id => selectTree(useRadarStore.getState().byWorktreeId[id])}
                    onToggleNotes={toggleNotes} notesOpen={notesOpen}
                    openNoteCount={worktree.openNoteCount + worktree.outdatedNoteCount} />}
                  {!unavailable && <ConflictBanner worktree={worktree} onComplete={showCommit} onMutated={refresh} />}
                  {mode === 'diff' && (
                    <DiffWorkbench unavailable={unavailable} hideInternalTopbar mode={mode} worktree={worktree} scope={scope}
                      onScopeChange={setScope} onModeChange={setMode} onRequestRefresh={refresh} />
                  )}
                  {mode === 'graph' && (
                    <CommitGraphView worktree={worktree} onSelectCommit={inspectCommit} />
                  )}
                  {mode === 'files' && (
                    <FilesBlameSlot key={worktree.path} worktree={worktree} mode="files_tab" onInspectCommit={inspectCommit} />
                  )}
                  {!unavailable && <GitOpsOverlays hideConflictBanner worktree={worktree} onMutated={refresh} onOpenCommitDrawer={showCommit} />}
                </>
              )}
            </main>
            {notesOpen && <NotesDrawer worktree={inbox ? null : worktree} onClose={closeNotes} onChanged={refresh} />}
          </>
        )}
      {preferences && <PreferencesModal key={preferences} initialTab={preferences} onClose={() => setPreferences(null)} />}
      <RadarOverlays onSelectWorktree={selectTree} onSelectAllDirty={showInbox} />
      {dragging && (
        <div className="app-drop" data-testid="workspace-drop-overlay" role="status">
          <FolderOpen size={42} strokeWidth={1.4} />松开以添加仓库或监控目录
        </div>
      )}
    </div>
  );
}
