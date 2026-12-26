import type { DiffWorkbenchProps } from '../../types/slots';

export function DiffWorkbench({ worktree }: DiffWorkbenchProps) {
  return (
    <div data-testid="diff-workbench-stub" style={{ padding: 16, color: 'var(--text-secondary)' }}>
      Diff Workbench {worktree ? `(${worktree.name})` : '(No worktree selected)'}
    </div>
  );
}
