import type { WorktreeSummary } from '../../types/ipc';

export interface RadarSidebarProps {
  selectedWorktreeId: string | null;
  onSelectWorktree: (wt: WorktreeSummary) => void;
  onSelectAllDirty: () => void;
  refreshNonce: number;
}

export function RadarSidebar(_props: RadarSidebarProps) {
  return (
    <div data-testid="radar-sidebar-stub" style={{ padding: 12, color: 'var(--text-secondary)' }}>
      Multi-Repo &amp; Worktree Radar (implemented in TASK-005)
    </div>
  );
}
