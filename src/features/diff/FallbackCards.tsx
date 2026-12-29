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
              ? '图片已删除，无法预览。'
              : '无法预览此图像，请在外部编辑器中打开。'}
          </span>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="badge mono">大小 {formatByteSize(file.byteSize)}</span>
        {dimensions && (
          <span className="badge mono" data-testid="fallback-image-dimensions">
            {dimensions.w} × {dimensions.h} px
          </span>
        )}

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
                  <strong style={{ fontSize: 13 }}>大文件 Diff 已折叠</strong>
                  <span className="badge badge-warn mono">大文件</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  {(file.insertions > 0 || file.deletions > 0) && (
                    <span className="badge mono">
                      +{file.insertions} / -{file.deletions}
                    </span>
                  )}
                  {file.lineCount > 0 && (
                    <span className="badge mono">{file.lineCount.toLocaleString()} 行</span>
                  )}
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  文件超过 2 MB 或改动超过 10,000 行，默认折叠 Diff 以保持滚动流畅。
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
                  {loadingOversized ? '正在加载 Diff…' : '仍然加载'}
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
                  在外部编辑器打开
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
                  <strong style={{ fontSize: 13 }}>检测到压缩文件</strong>
                  <span className="badge badge-warn mono" >已压缩</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">单行超过 2,000 个字符</span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  部分行超过 2,000 个字符，默认折叠 Diff 以避免卡顿。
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
                  {loadingOversized ? '正在加载 Diff…' : '仍然加载'}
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
                  在外部编辑器打开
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
                  <strong style={{ fontSize: 13 }}>二进制文件已改动</strong>
                  <span className="badge mono" >二进制</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">
                    <Lock size={10} /> 只读
                  </span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  二进制文件不支持文本 Diff 和内联编辑。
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
                    在外部编辑器打开
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid="fallback-open-terminal"
                    onClick={() => onOpenExternal(file, 'terminal')}
                  >
                    <Terminal size={13} />
                    在终端打开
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
              <strong style={{ fontSize: 13 }}>图片资源</strong>
              <span className="badge mono" >图片</span>
              <span className="badge mono">
                <Lock size={10} /> 只读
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
                  在外部编辑器打开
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
                  <strong style={{ fontSize: 13 }}>符号链接</strong>
                  <span className="badge mono">Symlink</span>
                  <span className="badge badge-warn mono">
                    <Lock size={10} /> 只读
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
                  {file.path} → {file.symlinkTarget ?? '(无法解析目标)'}
                </div>
                <p style={{ margin: '6px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  Symlink 仅支持查看，无法在此处编辑。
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
                  在终端打开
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
                  <strong style={{ fontSize: 13 }}>Git LFS 指针</strong>
                  <span className="badge mono">Git LFS</span>
                  <span className="badge mono">{formatByteSize(file.byteSize)}</span>
                  <span className="badge mono">
                    <Lock size={10} /> 只读
                  </span>
                </div>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>
                  文件由 Git LFS 管理，可通过终端或外部编辑器查看或获取完整内容。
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
                  在终端打开
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  在外部编辑器打开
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
                  <strong style={{ fontSize: 13 }}>Git Submodule</strong>
                  <span className="badge badge-warn mono">Submodule</span>
                  <span className="badge mono">
                    <Lock size={10} /> Submodule 只读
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
                  无法在此处修改 Submodule，请在终端打开，或将其目录单独添加为仓库。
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
                  在终端打开
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="fallback-open-editor"
                  onClick={() => onOpenExternal(file, 'editor')}
                >
                  <ExternalLink size={13} />
                  在外部编辑器打开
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
