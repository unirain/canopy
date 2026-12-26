import type { WorktreeSummary } from '../../types/ipc';

export interface NotesDrawerProps {
  worktree: WorktreeSummary | null;
  onClose: () => void;
  onChanged: () => void;
}

export function NotesDrawer({ onClose }: NotesDrawerProps) {
  return (
    <div data-testid="notes-drawer-stub" style={{ padding: 12 }}>
      <span>Review Notes Drawer</span>
      <button type="button" className="btn" onClick={onClose} style={{ marginLeft: 8 }}>
        Close
      </button>
    </div>
  );
}
