import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  FolderGit2,
  FolderPlus,
  FolderSearch,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { extractAppError, useRadarStore } from './radarStore';

export interface WorkspaceSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function WorkspaceSettingsModal({
  open,
  onClose,
}: WorkspaceSettingsModalProps) {
  const roots = useRadarStore((s) => s.roots);
  const repoIds = useRadarStore((s) => s.repoIds);
  const reposById = useRadarStore((s) => s.reposById);
  const editors = useRadarStore((s) => s.editors);
  const editorsLoading = useRadarStore((s) => s.editorsLoading);
  const defaultEditorId = useRadarStore((s) => s.defaultEditorId);
  const refreshing = useRadarStore((s) => s.refreshing);
  const addWorkspaceRoot = useRadarStore((s) => s.addWorkspaceRoot);
  const removeWorkspaceRoot = useRadarStore((s) => s.removeWorkspaceRoot);
  const addRepoPath = useRadarStore((s) => s.addRepoPath);
  const removeRepo = useRadarStore((s) => s.removeRepo);
  const loadEditors = useRadarStore((s) => s.loadEditors);
  const saveDefaultEditor = useRadarStore((s) => s.saveDefaultEditor);

  const [rootPath, setRootPath] = useState('');
  const [rootLabel, setRootLabel] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [editorSavedNotice, setEditorSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setEditorSavedNotice(null);
    void loadEditors();
  }, [open, loadEditors]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const codeEditors = useMemo(
    () => editors.filter((ed) => ed.kind === 'editor' && ed.available),
    [editors]
  );

  const helperTools = useMemo(
    () => editors.filter((ed) => ed.kind !== 'editor' && ed.available),
    [editors]
  );

  const trackedRepos = useMemo(
    () =>
      repoIds
        .map((id) => reposById[id])
        .filter((repo): repo is NonNullable<typeof repo> => Boolean(repo)),
    [repoIds, reposById]
  );

  if (!open) {
    return null;
  }

  const handleAddRoot = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = rootPath.trim();
    if (!trimmed) {
      setLocalError('Enter a local directory path to scan for Git repositories.');
      return;
    }
    setLocalError(null);
    try {
      await addWorkspaceRoot(trimmed, rootLabel.trim() || undefined);
      setRootPath('');
      setRootLabel('');
    } catch (err) {
      setLocalError(extractAppError(err).message);
    }
  };

  const handleAddRepo = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = repoPath.trim();
    if (!trimmed) {
      setLocalError('Enter a local Git repository or worktree path.');
      return;
    }
    setLocalError(null);
    try {
      await addRepoPath(trimmed);
      setRepoPath('');
    } catch (err) {
      setLocalError(extractAppError(err).message);
    }
  };

  const handleSelectEditor = async (editorId: string) => {
    setLocalError(null);
    setEditorSavedNotice(null);
    try {
      await saveDefaultEditor(editorId);
      const chosen = codeEditors.find((ed) => ed.id === editorId);
      setEditorSavedNotice(
        chosen ? `Saved: ${chosen.name}` : 'Cleared default editor preference'
      );
    } catch (err) {
      setLocalError(extractAppError(err).message);
    }
  };

  return (
    <div
      data-testid="workspace-settings-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(15, 23, 42, 0.48)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-settings-title"
        data-testid="workspace-settings-modal"
        style={{
          width: '100%',
          maxWidth: 640,
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.34)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-sidebar)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderSearch size={16} style={{ color: 'var(--accent)' }} />
            <h2
              id="workspace-settings-title"
              style={{ margin: 0, fontSize: 14, fontWeight: 600 }}
            >
              Workspace &amp; Editor Settings
            </h2>
          </div>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            aria-label="Close workspace settings"
            style={{ padding: '4px 6px' }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {localError && (
            <div
              role="alert"
              data-testid="settings-error-banner"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--danger-bg)',
                color: 'var(--danger-fg)',
                fontSize: 12,
              }}
            >
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>{localError}</span>
            </div>
          )}

          {/* Section 1: Workspace Roots */}
          <section
            aria-label="Workspace Scan Roots"
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
                  Workspace Scan Roots
                </h3>
                <p
                  style={{
                    margin: '2px 0 0',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  Automatically discovers Git repositories and linked worktrees while
                  skipping <code className="mono">node_modules</code>,{' '}
                  <code className="mono">target</code>, <code className="mono">dist</code>,
                  and <code className="mono">.venv</code>.
                </p>
              </div>
              <span
                className="badge mono"
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {roots.length} {roots.length === 1 ? 'root' : 'roots'}
              </span>
            </div>

            <form
              onSubmit={(e) => void handleAddRoot(e)}
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
            >
              <input
                type="text"
                data-testid="settings-root-path-input"
                aria-label="Workspace root path"
                placeholder="/Users/lim/workspace/code"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                onInput={(e) =>
                  setRootPath((e.target as HTMLInputElement).value)
                }
                className="mono"
                style={{
                  flex: '2 1 240px',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12,
                }}
              />
              <input
                type="text"
                data-testid="settings-root-label-input"
                aria-label="Workspace root label"
                placeholder="Label (optional)"
                value={rootLabel}
                onChange={(e) => setRootLabel(e.target.value)}
                onInput={(e) =>
                  setRootLabel((e.target as HTMLInputElement).value)
                }
                style={{
                  flex: '1 1 120px',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={refreshing}
                data-testid="settings-add-root-btn"
              >
                <FolderPlus size={13} />
                Add Root
              </button>
            </form>

            {roots.length === 0 ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px dashed var(--border-strong)',
                  color: 'var(--text-muted)',
                  fontSize: 12,
                }}
              >
                No workspace scan roots configured yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {roots.map((root) => (
                  <div
                    key={root.id}
                    data-testid={`settings-root-item-${root.id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--bg-surface-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                        {root.label}
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={root.path}
                      >
                        {root.path}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={refreshing}
                      aria-label={`Remove root ${root.label}`}
                      onClick={() => {
                        setLocalError(null);
                        void removeWorkspaceRoot(root.id).catch((err) =>
                          setLocalError(extractAppError(err).message)
                        );
                      }}
                      style={{ padding: '4px 8px', color: 'var(--danger-fg)' }}
                    >
                      <Trash2 size={12} />
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 2: Explicit Single Repositories */}
          <section
            aria-label="Tracked Repositories"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingTop: 12,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
                  Individual Repositories
                </h3>
                <p
                  style={{
                    margin: '2px 0 0',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  Add a single Git repository or linked worktree outside your scan roots.
                </p>
              </div>
              <span
                className="badge mono"
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {trackedRepos.length} tracked
              </span>
            </div>

            <form
              onSubmit={(e) => void handleAddRepo(e)}
              style={{ display: 'flex', gap: 6 }}
            >
              <input
                type="text"
                data-testid="settings-repo-path-input"
                aria-label="Repository path"
                placeholder="/Users/lim/projects/my-repo"
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                onInput={(e) =>
                  setRepoPath((e.target as HTMLInputElement).value)
                }
                className="mono"
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                className="btn"
                disabled={refreshing}
                data-testid="settings-add-repo-btn"
              >
                <FolderGit2 size={13} />
                Add Repo
              </button>
            </form>

            {trackedRepos.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  maxHeight: 132,
                  overflowY: 'auto',
                }}
              >
                {trackedRepos.map((repo) => (
                  <div
                    key={repo.id}
                    data-testid={`settings-repo-item-${repo.id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '6px 10px',
                      borderRadius: 7,
                      background: 'var(--bg-surface-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 500, fontSize: 12.5 }}>
                          {repo.name}
                        </span>
                        {repo.missingOnDisk && (
                          <span className="badge badge-danger">Missing on Disk</span>
                        )}
                        <span className="badge mono">
                          {repo.worktreeIds.length} wt
                        </span>
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={repo.rootPath}
                      >
                        {repo.rootPath}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={refreshing}
                      aria-label={`Remove repo ${repo.name}`}
                      onClick={() => {
                        setLocalError(null);
                        void removeRepo(repo.id).catch((err) =>
                          setLocalError(extractAppError(err).message)
                        );
                      }}
                      style={{ padding: '4px 8px', color: 'var(--danger-fg)' }}
                    >
                      <Trash2 size={12} />
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 3: Default External Editor (FR-021) */}
          <section
            aria-label="Default External Editor"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingTop: 12,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <h3
                  style={{
                    margin: 0,
                    fontSize: 13,
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Code2 size={14} style={{ color: 'var(--accent)' }} />
                  Default External Editor
                </h3>
                <p
                  style={{
                    margin: '2px 0 0',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  Used for one-click &ldquo;Open in External Editor&rdquo; file and line
                  handoff across Diff, Conflicts, and Files views.
                </p>
              </div>
              <button
                type="button"
                className="btn"
                disabled={editorsLoading}
                onClick={() => void loadEditors()}
                style={{ padding: '4px 9px', whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                <RefreshCw size={12} />
                Re-detect
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <select
                data-testid="default-editor-select"
                aria-label="Default External Editor"
                value={defaultEditorId ?? ''}
                onChange={(e) => void handleSelectEditor(e.target.value)}
                disabled={editorsLoading}
                style={{
                  flex: '1 1 240px',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-app)',
                  fontSize: 12.5,
                }}
              >
                <option value="">Auto (First detected editor)</option>
                {codeEditors.map((editor) => (
                  <option key={editor.id} value={editor.id}>
                    {editor.name}
                    {editor.cliPath ? ' (CLI line jump)' : ''}
                  </option>
                ))}
                {defaultEditorId &&
                  !codeEditors.some((ed) => ed.id === defaultEditorId) && (
                    <option value={defaultEditorId}>
                      {defaultEditorId} (not currently detected)
                    </option>
                  )}
              </select>

              {editorSavedNotice && (
                <span
                  className="badge badge-add"
                  data-testid="default-editor-saved"
                  style={{ fontSize: 11.5 }}
                >
                  <Check size={11} />
                  {editorSavedNotice}
                </span>
              )}
            </div>

            {codeEditors.length === 0 ? (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--bg-surface-elevated)',
                  color: 'var(--text-muted)',
                  fontSize: 12,
                }}
              >
                {editorsLoading
                  ? 'Scanning /Applications and PATH for installed editors...'
                  : 'No supported external editors detected (IntelliJ IDEA, OpenIDEA, Visual Studio Code, Antigravity IDE).'}
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                  gap: 6,
                }}
              >
                {codeEditors.map((editor) => {
                  const selected = defaultEditorId === editor.id;
                  return (
                    <button
                      key={editor.id}
                      type="button"
                      data-testid={`editor-card-${editor.id}`}
                      onClick={() => void handleSelectEditor(editor.id)}
                      style={{
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: selected
                          ? '1px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                        background: selected
                          ? 'var(--bg-selected)'
                          : 'var(--bg-surface-elevated)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>
                          {editor.name}
                        </span>
                        {selected && (
                          <span className="badge badge-add">
                            <Check size={10} /> Default
                          </span>
                        )}
                      </div>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10.5,
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={editor.cliPath || editor.appPath}
                      >
                        {editor.cliPath || editor.appPath}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {helperTools.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                }}
              >
                <Terminal size={12} />
                <span>Detected handoff tools:</span>
                {helperTools.map((tool) => (
                  <span key={tool.id} className="badge">
                    {tool.name}
                  </span>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '10px 16px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-sidebar)',
          }}
        >
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
