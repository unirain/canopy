import { useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  Download,
  ExternalLink,
  FileArchive,
  FileWarning,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Lock,
  Minimize2,
  Package,
  Terminal,
} from 'lucide-react';
import type { DiffFileEntry } from '../../types/ipc';

export type ExternalToolKind = 'editor' | 'terminal' | 'finder';

export interface FallbackCardsProps {
  file: DiffFileEntry;
  loadingOversized?: boolean;
  loadError?: string | null;
  onLoadAnyway?: (file: DiffFileEntry) => void;
  onOpenExternal?: (file: DiffFileEntry, kind: ExternalToolKind) => void;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveLocalImageSrc(file: DiffFileEntry): string | null {
  if (file.status === 'deleted') {
    return null;
  }
  if (file.newContent && file.newContent.startsWith('data:image/')) {
    return file.newContent;
  }
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const normalizedRoot = file.worktreePath.replace(/\/+$/, '');
      const absPath = `${normalizedRoot}/${file.path}`;
      return convertFileSrc(absPath);
    } catch {
      return null;
    }
  }
  return null;
}

function ImagePreviewPanel({ file }: { file: DiffFileEntry }) {
  const src = resolveLocalImageSrc(file);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {src && !loadFailed ? (
        <div
          data-testid="fallback-image-preview"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            borderRadius: 8,
            border: '1px solid var(--border-subtle)',
            background:
              'repeating-conic-gradient(var(--bg-surface-elevated) 0% 25%, var(--bg-app) 0% 50%) 50% / 16px 16px',
            maxHeight: 280,
            overflow: 'hidden',
          }}
        >
          <img
            src={src}
            alt={file.path}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setDimensions({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => setLoadFailed(true)}
            style={{
              maxWidth: '100%',
              maxHeight: 244,
              objectFit: 'contain',
              borderRadius: 4,
              boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
            }}
          />
        </div>
      ) : (
        <div
          data-testid="fallback-image-placeholder"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 6,
            background: 'var(--bg-surface-elevated)',
            color: 'var(--text-muted)',
            fontSize: 12,
          }}
        >
          <ImageIcon size={15} />
          <span>
            {file.status === 'deleted'
              ? 'Deleted image — preview unavailable on working tree.'
              : 'Local raster preview is available when running inside macOS WKWebView.'}
          </span>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="badge mono">Size: {formatByteSize(file.byteSize)}</span>
        {dimensions && (
          <span className="badge mono" data-testid="fallback-image-dimensions">
            {dimensions.w} × {dimensions.h} px
          </span>
        )}
        <span className="badge mono">{file.status}</span>
      </div>
    </div>
  );
}

export function FallbackCards({
  file,
  loadingOversized = false,
  loadError = null,
  onLoadAnyway,
  onOpenExternal,
}: FallbackCardsProps) {
  const renderCardBody = () => {
    switch (file.kind) {
      case 'large':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--warn-bg)',
                  color: 'var(--warn-fg)',
                  flexShrink: 0,
                }}
              >
                <FileWarning size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Large diff withheld for responsiveness</strong>
                  <span className="badge badge-warn mono">Large File</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  {(file.insertions > 0 || file.deletions > 0) && (
                    <span className="badge mono">
                      +{file.insertions} / -{file.deletions}
                    </span>
                  )}
                  {file.lineCount > 0 && (
                    <span className="badge mono">{file.lineCount.toLocaleString()} lines</span>
                  )}
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  This file exceeds 2 MB or 10,000 changed lines. Its diff payload was collapsed
                  automatically to keep scrolling smooth.
                </p>
              </div>
            </div>

            {loadError && (
              <div
                data-testid="fallback-load-error"
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'var(--danger-bg)',
                  color: 'var(--danger-fg)',
                  fontSize: 12,
                }}
              >
                {loadError}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {onLoadAnyway && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="fallback-load-anyway"
                  disabled={loadingOversized}
                  style={{ background: 'var(--accent-hover)' }}
                  onClick={() => onLoadAnyway(file)}
                >
                  <Download size={13} />
                  {loadingOversized ? 'Loading diff…' : 'Load Anyway'}
                </button>
              )}
              {onOpenExternal && (
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  Open in External Editor
                </button>
              )}
            </div>
          </>
        );

      case 'minified':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--warn-bg)',
                  color: 'var(--warn-fg)',
                  flexShrink: 0,
                }}
              >
                <Minimize2 size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Minified file detected</strong>
                  <span className="badge badge-warn mono">Minified</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">&gt; 2,000 chars/line</span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  Contains single lines longer than 2,000 characters. Diff rendering is paused by
                  default to avoid main-thread layout stalls.
                </p>
              </div>
            </div>

            {loadError && (
              <div
                data-testid="fallback-load-error"
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'var(--danger-bg)',
                  color: 'var(--danger-fg)',
                  fontSize: 12,
                }}
              >
                {loadError}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {onLoadAnyway && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="fallback-load-anyway"
                  disabled={loadingOversized}
                  style={{ background: 'var(--accent-hover)' }}
                  onClick={() => onLoadAnyway(file)}
                >
                  <Download size={13} />
                  {loadingOversized ? 'Loading diff…' : 'Load Anyway'}
                </button>
              )}
              {onOpenExternal && (
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  Open in External Editor
                </button>
              )}
            </div>
          </>
        );

      case 'binary':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--bg-surface-elevated)',
                  color: 'var(--text-secondary)',
                  flexShrink: 0,
                }}
              >
                <FileArchive size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Binary file changed</strong>
                  <span className="badge mono">Binary</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">
                    <Lock size={10} /> Read-only
                  </span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  Binary blobs cannot be displayed as a text diff or edited inline.
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {onOpenExternal && (
                <>
                  <button
                    type="button"
                    className="btn"
                    data-testid="fallback-open-editor"
                    onClick={() => onOpenExternal(file, 'editor')}
                  >
                    <ExternalLink size={13} />
                    Open in External Editor
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid="fallback-open-terminal"
                    onClick={() => onOpenExternal(file, 'terminal')}
                  >
                    <Terminal size={13} />
                    Open in Terminal
                  </button>
                </>
              )}
            </div>
          </>
        );

      case 'image':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 6,
                  borderRadius: 7,
                  background: 'var(--bg-selected)',
                  color: 'var(--accent)',
                }}
              >
                <ImageIcon size={16} />
              </span>
              <strong style={{ fontSize: 13 }}>Image asset</strong>
              <span className="badge mono">Image</span>
              <span className="badge mono">
                <Lock size={10} /> Read-only
              </span>
            </div>

            <ImagePreviewPanel file={file} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {onOpenExternal && (
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  Open in External Editor
                </button>
              )}
            </div>
          </>
        );

      case 'symlink':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--bg-selected)',
                  color: 'var(--accent)',
                  flexShrink: 0,
                }}
              >
                <Link2 size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Symbolic link</strong>
                  <span className="badge mono">Symlink</span>
                  <span className="badge badge-warn mono">
                    <Lock size={10} /> Read-only
                  </span>
                </div>
                <div
                  className="mono"
                  data-testid="fallback-symlink-target"
                  style={{
                    marginTop: 6,
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: 'var(--bg-surface-elevated)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 12,
                    wordBreak: 'break-all',
                  }}
                >
                  {file.path} → {file.symlinkTarget ?? '(unresolved target)'}
                </div>
                <p style={{ margin: '6px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  {file.readOnlyReason ?? 'Symlink is read-only'}. Inline editing is disabled for
                  symbolic links.
                </p>
              </div>
            </div>

            {onOpenExternal && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-terminal"
                  onClick={() => onOpenExternal(file, 'terminal')}
                >
                  <Terminal size={13} />
                  Open in Terminal
                </button>
              </div>
            )}
          </>
        );

      case 'lfs':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--bg-selected)',
                  color: 'var(--accent)',
                  flexShrink: 0,
                }}
              >
                <HardDrive size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Git LFS pointer object</strong>
                  <span className="badge mono">Git LFS</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">
                    <Lock size={10} /> Read-only
                  </span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  Managed by Git Large File Storage (<code className="mono">spec/v1</code> SHA-256
                  pointer). Inline editing is disabled; inspect or fetch LFS objects via Terminal or
                  an external editor.
                </p>
              </div>
            </div>

            {onOpenExternal && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-terminal"
                  onClick={() => onOpenExternal(file, 'terminal')}
                >
                  <Terminal size={13} />
                  Open in Terminal
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  Open in External Editor
                </button>
              </div>
            )}
          </>
        );

      case 'submodule':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--warn-bg)',
                  color: 'var(--warn-fg)',
                  flexShrink: 0,
                }}
              >
                <Package size={18} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Git Submodule (Read-Only)</strong>
                  <span className="badge badge-warn mono">Submodule</span>
                  <span className="badge mono">
                    <Lock size={10} /> BR-006 Read-only
                  </span>
                </div>
                {file.submoduleStatus && (
                  <div
                    className="mono"
                    data-testid="fallback-submodule-status"
                    style={{
                      marginTop: 6,
                      padding: '6px 10px',
                      borderRadius: 6,
                      background: 'var(--bg-surface-elevated)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 12,
                    }}
                  >
                    {file.submoduleStatus}
                  </div>
                )}
                <p style={{ margin: '6px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  {file.readOnlyReason ?? 'Submodule pointer is read-only'}. Recursive submodule
                  mutations are disabled in v1; open in Terminal or add the submodule directory as a
                  tracked repository.
                </p>
              </div>
            </div>

            {onOpenExternal && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-terminal"
                  onClick={() => onOpenExternal(file, 'terminal')}
                >
                  <Terminal size={13} />
                  Open in Terminal
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  Open in External Editor
                </button>
              </div>
            )}
          </>
        );

      default:
        return null;
    }
  };

  return (
    <div
      data-testid={`fallback-card-${file.kind}`}
      data-file-kind={file.kind}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        background: 'var(--bg-surface)',
      }}
    >
      {renderCardBody()}
    </div>
  );
}
