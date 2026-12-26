import { useCallback, useState } from 'react';
import type { DiffScope, WorktreeSummary } from './types/ipc';
import type { ActiveWorkbenchMode } from './types/slots';
import { RadarSidebar } from './features/radar/RadarSidebar';
import { AllDirtyAggregator } from './features/radar/AllDirtyAggregator';
import { DiffWorkbench } from './features/diff/DiffWorkbench';
import { NotesDrawer } from './features/review/NotesDrawer';
import { CommitDrawer } from './features/commit-drawer/CommitDrawer';
import { DiagnosticsDrawer } from './features/diagnostics/DiagnosticsDrawer';
import { GitOpsOverlays } from './features/git-ops/GitOpsOverlays';
import { CommitGraphView } from './features/graph/CommitGraphView';
import { FilesBlameSlot } from './features/files-blame/FilesBlameSlot';
import { BenchHarness } from './features/prototype/BenchHarness';

export function App() {
  const [mode, setMode] = useState<ActiveWorkbenchMode>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'prototype') {
        return 'prototype';
      }
    }
    return 'all_dirty';
  });
  const [selectedWorktree, setSelectedWorktree] = useState<WorktreeSummary | null>(null);
  const [scope, setScope] = useState<DiffScope>({ kind: 'uncommitted' });
  const [commitDrawerOpen, setCommitDrawerOpen] = useState(false);
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const requestRefresh = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  const handleSelectWorktree = useCallback((wt: WorktreeSummary) => {
    setSelectedWorktree(wt);
    setMode((prev) => (prev === 'all_dirty' || prev === 'prototype' ? 'diff' : prev));
  }, []);

  const handleInspectCommit = useCallback((sha: string) => {
    setScope({ kind: 'commit', sha });
    setMode('diff');
  }, []);

  return (
    <div className="app-shell" data-testid="wa-diff-shell" data-refresh-nonce={refreshNonce}>
      <header className="app-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ letterSpacing: '-0.02em' }}>wa-diff</strong>
          <button
            type="button"
            className={`btn ${mode === 'all_dirty' ? 'btn-primary' : ''}`}
            onClick={() => setMode('all_dirty')}
          >
            All Dirty Overview
          </button>
          {selectedWorktree && (
            <span className="badge mono">
              {selectedWorktree.repoName} / {selectedWorktree.branch || selectedWorktree.headShortSha || 'HEAD'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => setNotesDrawerOpen((v) => !v)}
          >
            Notes
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setCommitDrawerOpen((v) => !v)}
          >
            Commit Drawer
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setDiagnosticsOpen((v) => !v)}
          >
            Diagnostics
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setMode((m) => (m === 'prototype' ? 'all_dirty' : 'prototype'))}
          >
            Bench
          </button>
        </div>
      </header>

      <aside className="app-sidebar">
        <RadarSidebar
          selectedWorktreeId={selectedWorktree?.id ?? null}
          onSelectWorktree={handleSelectWorktree}
          onSelectAllDirty={() => setMode('all_dirty')}
          refreshNonce={refreshNonce}
        />
      </aside>

      <main className="app-main">
        {mode === 'prototype' && <BenchHarness />}
        {mode === 'all_dirty' && (
          <AllDirtyAggregator
            refreshNonce={refreshNonce}
            onSelectWorktree={handleSelectWorktree}
          />
        )}
        {mode === 'diff' && (
          <DiffWorkbench
            mode={mode}
            worktree={selectedWorktree}
            scope={scope}
            onScopeChange={setScope}
            onModeChange={setMode}
            onRequestRefresh={requestRefresh}
          />
        )}
        {mode === 'graph' && selectedWorktree && (
          <CommitGraphView
            worktree={selectedWorktree}
            onSelectCommit={handleInspectCommit}
          />
        )}
        {mode === 'files' && selectedWorktree && (
          <FilesBlameSlot
            worktree={selectedWorktree}
            mode="files_tab"
            onInspectCommit={handleInspectCommit}
          />
        )}
      </main>

      <section className="app-bottom-dock">
        {commitDrawerOpen && (
          <CommitDrawer
            worktree={selectedWorktree}
            onClose={() => setCommitDrawerOpen(false)}
            onMutated={requestRefresh}
          />
        )}
        {diagnosticsOpen && (
          <DiagnosticsDrawer
            onClose={() => setDiagnosticsOpen(false)}
          />
        )}
      </section>

      {notesDrawerOpen && (
        <NotesDrawer
          worktree={selectedWorktree}
          onClose={() => setNotesDrawerOpen(false)}
          onChanged={requestRefresh}
        />
      )}

      <GitOpsOverlays
        worktree={selectedWorktree}
        onMutated={requestRefresh}
        onOpenCommitDrawer={() => setCommitDrawerOpen(true)}
      />
    </div>
  );
}
