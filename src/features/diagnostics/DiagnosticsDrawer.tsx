
export interface DiagnosticsDrawerProps {
  onClose: () => void;
}

export function DiagnosticsDrawer({ onClose }: DiagnosticsDrawerProps) {
  return (
    <div data-testid="diagnostics-drawer-stub" style={{ padding: 12 }}>
      <span>Diagnostics &amp; Git Command Log</span>
      <button type="button" className="btn" onClick={onClose} style={{ marginLeft: 8 }}>
        Close
      </button>
    </div>
  );
}
