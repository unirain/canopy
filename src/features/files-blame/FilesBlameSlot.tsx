import type { FilesBlameSlotProps } from '../../types/slots';

export function FilesBlameSlot({ worktree, mode }: FilesBlameSlotProps) {
  return (
    <div data-testid="files-blame-stub" style={{ padding: 16 }}>
      Files &amp; Blame ({worktree.name} / {mode})
    </div>
  );
}
