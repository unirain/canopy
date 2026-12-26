import { useEffect } from 'react';
import { AlertTriangle, Save, Trash2, X } from 'lucide-react';

export interface UnsavedDraftGuardProps {
  open: boolean;
  filePath: string;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

/**
 * Unsaved Inline-Edit Draft Prompt (`FR-026`, `BR-001`).
 *
 * Prompts explicitly with `Save`, `Discard Draft`, and `Cancel` whenever the user
 * attempts to exit inline editing with unsaved buffer modifications.
 */
export function UnsavedDraftGuard({
  open,
  filePath,
  saving = false,
  onSave,
  onDiscard,
  onCancel,
}: UnsavedDraftGuardProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onCancel]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      data-testid="unsaved-guard-backdrop"
      onClick={() => {
        if (!saving) onCancel();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1150,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.5)',
        backdropFilter: 'blur(3px)',
        padding: 16,
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-draft-guard-title"
        data-testid="inline-unsaved-draft-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 440,
          borderRadius: 10,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-strong)',
          boxShadow: '0 20px 44px rgba(0, 0, 0, 0.3)',
          overflow: 'hidden',
          color: 'var(--text-primary)',
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '11px 16px',
            background: 'var(--warn-bg)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
            <h3
              id="unsaved-draft-guard-title"
              style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}
            >
              Unsaved Inline Edits
            </h3>
          </div>
          <button
            type="button"
            aria-label="Keep editing"
            disabled={saving}
            onClick={onCancel}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--text-secondary)',
              cursor: saving ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              padding: 2,
            }}
          >
            <X size={15} />
          </button>
        </header>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
            You have unsaved changes in{' '}
            <code className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
              {filePath}
            </code>
            . Would you like to save before leaving edit mode?
          </p>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <button
              type="button"
              className="btn"
              data-testid="unsaved-guard-cancel"
              disabled={saving}
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-testid="unsaved-guard-discard"
              disabled={saving}
              onClick={onDiscard}
            >
              <Trash2 size={13} />
              Discard Draft
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="unsaved-guard-save"
              disabled={saving}
              onClick={onSave}
            >
              <Save size={13} />
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
