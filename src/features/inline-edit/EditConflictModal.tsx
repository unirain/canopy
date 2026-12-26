import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  Check,
  Copy,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';

export interface EditConflictModalProps {
  open: boolean;
  filePath: string;
  conflictMessage: string;
  conflictDetails?: string;
  draftLineCount: number;
  busy?: boolean;
  copiedToast?: boolean;
  onReloadDisk: () => void;
  onCopyDraft: () => void;
  onForceOverwrite: () => void;
  onClose: () => void;
}

/**
 * External Disk Conflict Resolution Modal (`FR-027`, `BR-001`).
 *
 * Displayed whenever `save_inline_edit` returns `EXTERNAL_EDIT_CONFLICT`,
 * offering all three spec-mandated recovery choices:
 *   1. Keep External / Reload Disk
 *   2. Copy My Draft to Clipboard
 *   3. Overwrite Disk (Strong Confirmation requiring explicit checkbox)
 */
export function EditConflictModal({
  open,
  filePath,
  conflictMessage,
  conflictDetails,
  draftLineCount,
  busy = false,
  copiedToast = false,
  onReloadDisk,
  onCopyDraft,
  onForceOverwrite,
  onClose,
}: EditConflictModalProps) {
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  useEffect(() => {
    setOverwriteConfirmed(false);
  }, [open, filePath, conflictMessage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      data-testid="edit-conflict-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.54)',
        backdropFilter: 'blur(3px)',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-conflict-modal-title"
        data-testid="edit-conflict-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 520,
          borderRadius: 10,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-strong)',
          boxShadow: '0 22px 48px rgba(0, 0, 0, 0.34)',
          overflow: 'hidden',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '12px 16px',
            background: 'var(--danger-bg)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <AlertOctagon size={17} style={{ color: 'var(--danger-fg)', flexShrink: 0 }} />
            <h3
              id="edit-conflict-modal-title"
              style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}
            >
              External Edit Conflict Detected
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close conflict dialog"
            data-testid="conflict-close-btn"
            disabled={busy}
            onClick={onClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--text-secondary)',
              cursor: busy ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              padding: 2,
            }}
          >
            <X size={15} />
          </button>
        </header>

        {/* Body */}
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
              {filePath}
            </code>{' '}
            changed on disk after you opened inline edit mode (for example, edited or replaced by an
            AI agent, IDE, or Git CLI). Your save was blocked so external edits were{' '}
            <strong>not</strong> overwritten.
          </p>

          <div
            data-testid="conflict-diagnostic-summary"
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{conflictMessage}</div>
            {conflictDetails && <div className="mono">{conflictDetails}</div>}
            <div style={{ color: 'var(--text-muted)' }}>
              Your unsaved draft ({draftLineCount} {draftLineCount === 1 ? 'line' : 'lines'}) is
              still preserved in memory.
            </div>
          </div>

          {copiedToast && (
            <div
              role="status"
              data-testid="conflict-copied-toast"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '7px 10px',
                borderRadius: 6,
                background: 'var(--add-bg)',
                color: 'var(--add-fg)',
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              <Check size={14} />
              <span>Draft copied to clipboard — you can safely reload disk now.</span>
            </div>
          )}

          {/* Safe Primary Actions */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="conflict-reload-disk"
              disabled={busy}
              onClick={onReloadDisk}
              style={{ background: 'var(--accent-hover)', color: '#ffffff' }}
            >
              <RefreshCw size={13} />
              Keep External / Reload Disk
            </button>

            <button
              type="button"
              className="btn"
              data-testid="conflict-copy-draft"
              disabled={busy}
              onClick={onCopyDraft}
            >
              <Copy size={13} />
              Copy My Draft to Clipboard
            </button>
          </div>

          {/* Strong Confirmation Overwrite Zone */}
          <div
            style={{
              marginTop: 2,
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--danger-fg)',
              background: 'var(--danger-bg)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--danger-fg)',
              }}
            >
              <ShieldAlert size={14} />
              <span>Overwrite Disk (Strong Confirmation)</span>
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 12,
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="conflict-overwrite-checkbox"
                checked={overwriteConfirmed}
                disabled={busy}
                onChange={(e) => setOverwriteConfirmed(e.target.checked)}
                style={{ marginTop: 2 }}
              />
              <span>
                I understand this will permanently overwrite external disk edits to{' '}
                <code className="mono">{filePath}</code>.
              </span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                className="btn"
                data-testid="conflict-return-editor"
                disabled={busy}
                onClick={onClose}
              >
                Return to Editor
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="conflict-overwrite-submit"
                disabled={busy || !overwriteConfirmed}
                onClick={onForceOverwrite}
              >
                {busy ? 'Overwriting…' : 'Overwrite Disk'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
