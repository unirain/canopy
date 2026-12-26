import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ChevronDown,
  ExternalLink,
  FolderOpen,
  Star,
  Terminal,
} from 'lucide-react';
import type { DiffFileEntry, ExternalEditor, WorktreeSummary } from '../../types/ipc';
import { useRadarStore } from '../radar/radarStore';
import { normalizeAppError } from '../commit-drawer/commitStore';

export interface ExternalOpenMenuProps {
  worktree: WorktreeSummary;
  activeFile?: DiffFileEntry | null;
  line?: number;
  onNotice?: (message: string, isError?: boolean) => void;
}

export function ExternalOpenMenu({
  worktree,
  activeFile,
  line,
  onNotice,
}: ExternalOpenMenuProps) {
  const editors = useRadarStore((s) => s.editors);
  const defaultEditorId = useRadarStore((s) => s.defaultEditorId);
  const loadEditors = useRadarStore((s) => s.loadEditors);
  const saveDefaultEditor = useRadarStore((s) => s.saveDefaultEditor);

  const [menuOpen, setMenuOpen] = useState(false);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    if (editors.length === 0) {
      void loadEditors();
    }
  }, [editors.length, loadEditors]);

  const availableEditors = useMemo(
    () => editors.filter((e) => e.available),
    [editors]
  );

  const primaryEditor: ExternalEditor | undefined = useMemo(() => {
    if (defaultEditorId) {
      const configured = availableEditors.find((e) => e.id === defaultEditorId);
      if (configured) return configured;
    }
    return (
      availableEditors.find((e) => e.kind === 'editor') ?? availableEditors[0]
    );
  }, [availableEditors, defaultEditorId]);

  const targetPath = useMemo(() => {
    if (!activeFile) return worktree.path;
    const base = worktree.path.replace(/\/+$/, '');
    const rel = activeFile.path.replace(/^\/+/, '');
    return `${base}/${rel}`;
  }, [activeFile, worktree.path]);

  const handleOpenIn = async (editor: ExternalEditor | undefined) => {
    if (!editor) {
      onNotice?.(
        defaultEditorId
          ? `Configured default editor '${defaultEditorId}' is unavailable on this Mac. Choose another installed tool.`
          : 'No installed external editors detected on this Mac.',
        true
      );
      return;
    }

    setLaunching(true);
    setMenuOpen(false);
    try {
      const target = editor.kind === 'terminal' ? worktree.path : targetPath;
      await invoke('open_in_external_tool', {
        editorId: editor.id,
        targetPath: target,
        line: editor.kind === 'editor' && line ? line : null,
      });
      onNotice?.(`Opened in ${editor.name}`);
    } catch (err) {
      const parsed = normalizeAppError(err);
      onNotice?.(`Unable to open ${editor.name}: ${parsed.message}`, true);
    } finally {
      setLaunching(false);
    }
  };

  const handleSetDefault = async (editor: ExternalEditor) => {
    try {
      await saveDefaultEditor(editor.id);
      onNotice?.(`Set ${editor.name} as default external editor`);
    } catch (err) {
      onNotice?.(normalizeAppError(err).message, true);
    }
  };

  return (
    <div
      data-testid="external-open-menu"
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
    >
      <div style={{ display: 'inline-flex' }}>
        <button
          type="button"
          className="btn"
          data-testid="external-open-primary"
          disabled={launching}
          onClick={() => void handleOpenIn(primaryEditor)}
          title={
            primaryEditor
              ? `Open ${activeFile ? activeFile.path : worktree.name} in ${primaryEditor.name}`
              : 'Open in external editor'
          }
          style={{
            borderTopRightRadius: 0,
            borderBottomRightRadius: 0,
            padding: '3px 7px',
            fontSize: 11,
            gap: 4,
          }}
        >
          <ExternalLink size={11} />
          <span>{primaryEditor ? primaryEditor.name : 'Open In…'}</span>
        </button>
        <button
          type="button"
          className="btn"
          data-testid="external-open-menu-toggle"
          aria-label="Choose external editor or terminal"
          aria-expanded={menuOpen}
          disabled={launching}
          onClick={() => setMenuOpen((o) => !o)}
          style={{
            borderTopLeftRadius: 0,
            borderBottomLeftRadius: 0,
            borderLeft: 'none',
            padding: '3px 5px',
          }}
        >
          <ChevronDown size={11} />
        </button>
      </div>

      {menuOpen && (
        <div
          data-testid="external-open-dropdown"
          style={{
            position: 'absolute',
            right: 0,
            bottom: 'calc(100% + 6px)',
            zIndex: 60,
            minWidth: 250,
            borderRadius: 9,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-strong)',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.24)',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
          }}
        >
          <div
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              color: 'var(--text-muted)',
              padding: '3px 6px',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            External Handoff (FR-021)
          </div>

          {availableEditors.length === 0 ? (
            <div style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--text-muted)' }}>
              No editors or terminals detected.
            </div>
          ) : (
            availableEditors.map((ed) => {
              const isDefault = defaultEditorId === ed.id;
              return (
                <div
                  key={ed.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '4px 6px',
                    borderRadius: 6,
                    background: isDefault ? 'var(--bg-selected)' : 'transparent',
                  }}
                >
                  <button
                    type="button"
                    data-testid={`external-open-item-${ed.id}`}
                    onClick={() => void handleOpenIn(ed)}
                    style={{
                      flex: 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontSize: 12,
                      padding: '2px 0',
                    }}
                  >
                    {ed.kind === 'terminal' ? (
                      <Terminal size={12} style={{ color: 'var(--text-muted)' }} />
                    ) : ed.kind === 'finder' ? (
                      <FolderOpen size={12} style={{ color: 'var(--text-muted)' }} />
                    ) : (
                      <ExternalLink size={12} style={{ color: 'var(--accent)' }} />
                    )}
                    <span>{ed.name}</span>
                    {isDefault && (
                      <span className="badge badge-add" style={{ fontSize: 9.5 }}>
                        Default
                      </span>
                    )}
                  </button>

                  {ed.kind === 'editor' && !isDefault && (
                    <button
                      type="button"
                      className="btn"
                      data-testid={`external-set-default-${ed.id}`}
                      title={`Set ${ed.name} as default editor`}
                      onClick={() => void handleSetDefault(ed)}
                      style={{ padding: '1px 5px', fontSize: 10 }}
                    >
                      <Star size={10} />
                      Default
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
