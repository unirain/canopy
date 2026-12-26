import type { WorktreeSummary } from '../../types/ipc';

export interface CommitGraphViewProps {
  worktree: WorktreeSummary;
  onSelectCommit: (sha: string) => void;
}

export function CommitGraphView({ worktree }: CommitGraphViewProps) {
  return (
    <div data-testid="commit-graph-stub" style={{ padding: 16 }}>
      Commit Graph ({worktree.name})
    </div>
  );
}
