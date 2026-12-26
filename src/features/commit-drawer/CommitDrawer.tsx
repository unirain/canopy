import type { WorktreeSummary } from '../../types/ipc';

export interface CommitDrawerProps {
  worktree: WorktreeSummary | null;
  onClose: () => void;
  onMutated: () => void;
}

export function CommitDrawer({ onClose }: CommitDrawerProps) {
  return (
    <div data-testid="commit-drawer-stub" style={{ padding: 12 }}>
      <span>Commit &amp; Staging Drawer</span>
      <button type="button" className="btn" onClick={onClose} style={{ marginLeft: 8 }}>
        Close
      </button>
    </div>
  );
}
