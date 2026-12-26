import type { WorktreeSummary } from '../../types/ipc';

export interface AllDirtyAggregatorProps {
  refreshNonce: number;
  onSelectWorktree: (wt: WorktreeSummary) => void;
}

export function AllDirtyAggregator(_props: AllDirtyAggregatorProps) {
  return (
    <div data-testid="all-dirty-stub" style={{ padding: 16, color: 'var(--text-secondary)' }}>
      All Dirty Overview (implemented in TASK-005)
    </div>
  );
}
