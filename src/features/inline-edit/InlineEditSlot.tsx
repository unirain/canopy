import type { InlineEditSlotProps } from '../../types/slots';

export function InlineEditSlot({ file, onCancel }: InlineEditSlotProps) {
  return (
    <div data-testid="inline-edit-stub" style={{ padding: 12 }}>
      Inline Edit ({file.path})
      <button type="button" className="btn" onClick={onCancel} style={{ marginLeft: 8 }}>
        Cancel
      </button>
    </div>
  );
}
