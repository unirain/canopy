import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Edit3,
  FolderGit2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Annotation, WorktreeSummary } from '../../types/ipc';
import {
  AnnotationStatusBadge,
  dedentSnippetForPreview,
  formatLineAnchor,
  SafeMarkdownBody,
} from './AnnotationThread';
import {
  useReviewStore,
  type AnnotationFilterTab,
} from './reviewStore';

export interface NotesDrawerProps {
  worktree: WorktreeSummary | null;
  onClose: () => void;
  onChanged: () => void;
}

interface AnnotationGroup {
  key: string;
  repoName: string;
  worktreeName: string;
  branchOrSha: string;
  notes: Annotation[];
}

function splitRelativePath(filePath: string): { dir: string; base: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: filePath };
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) };
}

function statusSortRank(status: Annotation['status']): number {
  if (status === 'outdated') return 0;
  if (status === 'open') return 1;
  return 2;
}
function normalizeBranchLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'HEAD';
  if (trimmed.startsWith('detached@')) {
    return trimmed.slice('detached@'.length) || 'HEAD';
  }
  return trimmed;
}

export function NotesDrawer({
  worktree,
  onClose,
  onChanged,
}: NotesDrawerProps) {
  const annotations = useReviewStore((s) => s.annotations);
  const annotationsLoading = useReviewStore((s) => s.annotationsLoading);
  const annotationsError = useReviewStore((s) => s.annotationsError);
  const activeFilter = useReviewStore((s) => s.activeFilter);
  const scopeFilter = useReviewStore((s) => s.scopeFilter);
  const exportResult = useReviewStore((s) => s.exportResult);
  const exportPreviewOpen = useReviewStore((s) => s.exportPreviewOpen);
  const exportLoading = useReviewStore((s) => s.exportLoading);
  const markExportedResolved = useReviewStore((s) => s.markExportedResolved);
  const housekeepingLoading = useReviewStore((s) => s.housekeepingLoading);
  const housekeepingStatus = useReviewStore((s) => s.housekeepingStatus);
  const toastMessage = useReviewStore((s) => s.toastMessage);

  const loadAnnotations = useReviewStore((s) => s.loadAnnotations);
  const updateAnnotation = useReviewStore((s) => s.updateAnnotation);
  const deleteAnnotation = useReviewStore((s) => s.deleteAnnotation);
  const exportAnnotations = useReviewStore((s) => s.exportAnnotations);
  const runHousekeeping = useReviewStore((s) => s.runHousekeeping);
  const setActiveFilter = useReviewStore((s) => s.setActiveFilter);
  const setScopeFilter = useReviewStore((s) => s.setScopeFilter);
  const setMarkExportedResolved = useReviewStore((s) => s.setMarkExportedResolved);
  const setExportPreviewOpen = useReviewStore((s) => s.setExportPreviewOpen);
  const setToastMessage = useReviewStore((s) => s.setToastMessage);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const effectiveWorktreePath =
    scopeFilter === 'current_worktree' && worktree ? worktree.path : null;

  useEffect(() => {
    void loadAnnotations(effectiveWorktreePath, null);
  }, [effectiveWorktreePath, loadAnnotations]);

  // Reset scopeFilter if selected worktree becomes null.
  useEffect(() => {
    if (!worktree && scopeFilter === 'current_worktree') {
      setScopeFilter('all');
    }
  }, [scopeFilter, setScopeFilter, worktree]);

  // Close drawer cleanly on Escape key.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const counts = useMemo(() => {
    let open = 0;
    let outdated = 0;
    let resolved = 0;
    for (const ann of annotations) {
      if (ann.status === 'open') open += 1;
      else if (ann.status === 'outdated') outdated += 1;
      else if (ann.status === 'resolved') resolved += 1;
    }
    return {
      all: annotations.length,
      open,
      outdated,
      resolved,
      active: open + outdated,
    };
  }, [annotations]);

  const filteredNotes = useMemo(() => {
    if (activeFilter === 'all') return annotations;
    return annotations.filter((ann) => ann.status === activeFilter);
  }, [activeFilter, annotations]);

  const groupedNotes = useMemo<AnnotationGroup[]>(() => {
    const map = new Map<string, AnnotationGroup>();
    for (const ann of filteredNotes) {
      const repoName = ann.repoName || 'repository';
      const worktreeName = ann.worktreeName || 'main';
      const branchOrSha = normalizeBranchLabel(ann.branchOrSha);
      const key = `${ann.repoCommonGitDir}::${ann.worktreePath}::${branchOrSha}`;
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          repoName,
          worktreeName,
          branchOrSha,
          notes: [],
        };
        map.set(key, group);
      }
      group.notes.push(ann);
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        notes: [...g.notes].sort(
          (a, b) =>
            statusSortRank(a.status) - statusSortRank(b.status) ||
            a.filePath.localeCompare(b.filePath) ||
            a.startLine - b.startLine ||
            a.createdAt.localeCompare(b.createdAt)
        ),
      }))
      .sort(
        (a, b) =>
          a.repoName.localeCompare(b.repoName) ||
          a.worktreeName.localeCompare(b.worktreeName)
      );
  }, [filteredNotes]);

  const handleSaveEdit = async (ann: Annotation) => {
    if (!editBody.trim() || busyId) return;
    setBusyId(ann.id);
    try {
      await updateAnnotation(ann.id, editBody.trim(), null, onChanged);
      setEditingId(null);
      setEditBody('');
    } catch {
      // Error surfaced via store.
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleResolve = async (ann: Annotation) => {
    if (busyId) return;
    setBusyId(ann.id);
    try {
      const nextStatus: Annotation['status'] =
        ann.status === 'resolved' ? 'open' : 'resolved';
      await updateAnnotation(ann.id, null, nextStatus, onChanged);
    } catch {
      // Error surfaced via store.
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (ann: Annotation) => {
    if (busyId) return;
    setBusyId(ann.id);
    try {
      await deleteAnnotation(ann.id, onChanged);
    } catch {
      // Error surfaced via store.
    } finally {
      setBusyId(null);
    }
  };

  const handleExport = () => {
    void exportAnnotations({
      annotationIds: null,
      worktreePath: effectiveWorktreePath,
      markResolved: markExportedResolved,
      onMutated: onChanged,
    }).catch(() => {
      // Error captured in store.
    });
  };

  const handleHousekeeping = () => {
    void runHousekeeping(() => {
      void loadAnnotations(effectiveWorktreePath, null);
      onChanged();
    }).catch(() => {
      // Error captured in store.
    });
  };

  const tabs: Array<{ id: AnnotationFilterTab; label: string; count: number }> = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'open', label: 'Open', count: counts.open },
    { id: 'outdated', label: 'Outdated', count: counts.outdated },
    { id: 'resolved', label: 'Resolved', count: counts.resolved },
  ];

  return (
    <aside
      role="dialog"
      aria-label="Review Notes Drawer"
      data-testid="notes-drawer"
      style={{
        position: 'fixed',
        top: 44,
        right: 0,
        bottom: 0,
        width: 460,
        maxWidth: 'min(480px, 94vw)',
        zIndex: 50,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-surface)',
        borderLeft: '1px solid var(--border-strong)',
        boxShadow: '-10px 0 32px rgba(15, 23, 42, 0.2)',
      }}
    >
      {/* Drawer Header */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <MessageSquareText size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <strong style={{ fontSize: 13.5 }}>Review Notes</strong>
          <span className="badge mono" data-testid="notes-active-count">
            {counts.active} active
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="btn"
            aria-label="Refresh review notes"
            disabled={annotationsLoading}
            onClick={() => void loadAnnotations(effectiveWorktreePath, null)}
            style={{ padding: '3px 7px', fontSize: 11 }}
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Close review notes drawer"
            data-testid="notes-drawer-close"
            onClick={onClose}
            style={{ padding: '3px 7px' }}
          >
            <X size={13} />
          </button>
        </div>
      </header>

      {/* Scope Selector + Status Filter Tabs */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '10px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface)',
          flexShrink: 0,
        }}
      >
        {worktree && (
          <div
            role="group"
            aria-label="Notes scope"
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <button
              type="button"
              data-testid="notes-scope-all"
              className={`btn ${scopeFilter === 'all' ? 'btn-primary' : ''}`}
              onClick={() => setScopeFilter('all')}
              style={{ padding: '3px 9px', fontSize: 11.5 }}
            >
              All Repos
            </button>
            <button
              type="button"
              data-testid="notes-scope-worktree"
              className={`btn ${scopeFilter === 'current_worktree' ? 'btn-primary' : ''}`}
              onClick={() => setScopeFilter('current_worktree')}
              style={{
                padding: '3px 9px',
                fontSize: 11.5,
                maxWidth: 260,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`${worktree.repoName} / ${worktree.name}`}
            >
              Current Worktree ({worktree.repoName})
            </button>
          </div>
        )}

        <div
          role="tablist"
          aria-label="Filter notes by status"
          style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}
        >
          {tabs.map((tab) => {
            const selected = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`notes-tab-${tab.id}`}
                onClick={() => setActiveFilter(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '3px 9px',
                  borderRadius: 999,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: selected
                    ? '1px solid var(--accent)'
                    : '1px solid var(--border-subtle)',
                  background: selected
                    ? 'var(--accent)'
                    : 'var(--bg-surface-elevated)',
                  color: selected ? '#ffffff' : 'var(--text-secondary)',
                }}
              >
                <span>{tab.label}</span>
                <span
                  className="mono"
                  data-testid={`notes-tab-count-${tab.id}`}
                  style={{ fontSize: 10.5, opacity: 0.88 }}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Toast / Housekeeping / Error Banners */}
      {toastMessage && (
        <div
          role="status"
          data-testid="notes-drawer-toast"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            margin: '10px 14px 0',
            padding: '7px 10px',
            borderRadius: 7,
            background: 'var(--add-bg)',
            color: 'var(--add-fg)',
            fontSize: 11.5,
            fontWeight: 500,
            flexShrink: 0,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ClipboardCheck size={13} style={{ flexShrink: 0 }} />
            <span>{toastMessage}</span>
          </span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToastMessage(null)}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              padding: 2,
              color: 'inherit',
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {annotationsError && (
        <div
          role="alert"
          data-testid="notes-drawer-error"
          style={{
            margin: '8px 14px 0',
            padding: '7px 10px',
            borderRadius: 7,
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          {annotationsError}
        </div>
      )}

      {housekeepingStatus && !toastMessage && (
        <div
          data-testid="notes-housekeeping-status"
          style={{
            margin: '8px 14px 0',
            padding: '6px 10px',
            borderRadius: 6,
            background: 'var(--bg-surface-elevated)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          {housekeepingStatus}
        </div>
      )}

      {/* Markdown Export Preview Card */}
      {exportPreviewOpen && exportResult && exportResult.noteCount > 0 && (
        <div
          data-testid="export-markdown-preview-container"
          style={{
            margin: '10px 14px 0',
            padding: 10,
            borderRadius: 8,
            background: 'var(--bg-surface-elevated)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flexShrink: 0,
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
            <strong style={{ fontSize: 11.5 }}>
              Exported Markdown ({exportResult.noteCount}{' '}
              {exportResult.noteCount === 1 ? 'note' : 'notes'} · {exportResult.repoCount}{' '}
              {exportResult.repoCount === 1 ? 'repo' : 'repos'} · {exportResult.fileCount}{' '}
              {exportResult.fileCount === 1 ? 'file' : 'files'})
            </strong>
            <button
              type="button"
              className="btn"
              aria-label="Hide export preview"
              onClick={() => setExportPreviewOpen(false)}
              style={{ padding: '2px 5px' }}
            >
              <X size={11} />
            </button>
          </div>
          <pre
            data-testid="export-markdown-preview"
            className="mono"
            style={{
              margin: 0,
              padding: 8,
              borderRadius: 6,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11,
              lineHeight: 1.45,
              maxHeight: 170,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {exportResult.markdown}
          </pre>
        </div>
      )}

      {/* Scrollable Notes List */}
      <div
        data-testid="notes-drawer-list"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {annotationsLoading && annotations.length === 0 ? (
          <div
            style={{
              padding: 24,
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12.5,
            }}
          >
            Loading review notes…
          </div>
        ) : groupedNotes.length === 0 ? (
          <div
            data-testid="notes-drawer-empty"
            style={{
              padding: '32px 16px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <MessageSquareText size={26} style={{ opacity: 0.5 }} />
            <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>
              No {activeFilter === 'all' ? '' : `${activeFilter} `}review notes
            </strong>
            <span style={{ fontSize: 12, maxWidth: 300 }}>
              Click <strong>+ Note</strong> on any diff file card or press{' '}
              <kbd className="mono">⌘⇧A</kbd> to record feedback for AI coding agents or teammates.
            </span>
          </div>
        ) : (
          groupedNotes.map((group) => (
            <section
              key={group.key}
              data-testid={`notes-group-${group.repoName}-${group.worktreeName}`}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                }}
              >
                <FolderGit2 size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span>{group.repoName}</span>
                <span className="badge mono" style={{ fontSize: 10.5 }}>
                  {group.branchOrSha} @ {group.worktreeName}
                </span>
              </div>

              {group.notes.map((ann) => {
                const isEditing = editingId === ann.id;
                const isBusy = busyId === ann.id;
                const { dir, base } = splitRelativePath(ann.filePath);
                return (
                  <article
                    key={ann.id}
                    data-testid={`drawer-note-${ann.id}`}
                    data-note-status={ann.status}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: 10,
                      borderRadius: 8,
                      background: 'var(--bg-surface-elevated)',
                      border:
                        ann.status === 'outdated'
                          ? '1px solid var(--warn-fg)'
                          : '1px solid var(--border-subtle)',
                      opacity: ann.status === 'resolved' ? 0.78 : 1,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <div
                          className="mono"
                          title={ann.filePath}
                          style={{
                            fontSize: 11.5,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {dir && (
                            <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                              {dir}
                            </span>
                          )}
                          <strong style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                            {base}
                          </strong>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span className="badge mono" style={{ fontSize: 10 }}>
                            {formatLineAnchor(ann.startLine, ann.endLine, ann.side)}
                          </span>
                          <AnnotationStatusBadge status={ann.status} />
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn"
                          data-testid={`drawer-note-edit-${ann.id}`}
                          disabled={isBusy}
                          onClick={() => {
                            setEditingId(ann.id);
                            setEditBody(ann.bodyMarkdown);
                          }}
                          style={{ padding: '2px 6px', fontSize: 11 }}
                          title="Edit note"
                        >
                          <Edit3 size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn"
                          data-testid={`drawer-note-resolve-${ann.id}`}
                          disabled={isBusy}
                          onClick={() => void handleToggleResolve(ann)}
                          style={{ padding: '2px 6px', fontSize: 11 }}
                          title={ann.status === 'resolved' ? 'Reopen note' : 'Resolve note'}
                        >
                          {ann.status === 'resolved' ? (
                            <RotateCcw size={11} />
                          ) : (
                            <CheckCircle2 size={11} />
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          data-testid={`drawer-note-delete-${ann.id}`}
                          aria-label={`Delete note ${ann.id}`}
                          disabled={isBusy}
                          onClick={() => void handleDelete(ann)}
                          style={{ padding: '2px 6px', fontSize: 11, color: 'var(--danger-fg)' }}
                          title="Delete note"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>

                    {ann.status === 'outdated' && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: 'var(--warn-fg)',
                          background: 'var(--warn-bg)',
                          padding: '3px 7px',
                          borderRadius: 5,
                        }}
                      >
                        Outdated — original anchored lines changed externally; comment preserved.
                      </div>
                    )}

                    {ann.snippetText && (
                      <pre
                        className="mono"
                        style={{
                          margin: 0,
                          padding: '5px 8px',
                          borderRadius: 5,
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 11,
                          lineHeight: 1.4,
                          overflowX: 'auto',
                          maxHeight: 80,
                        }}
                      >
                        {dedentSnippetForPreview(ann.snippetText)}
                      </pre>
                    )}

                    {isEditing ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <textarea
                          data-testid={`drawer-note-edit-textarea-${ann.id}`}
                          rows={3}
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          style={{
                            width: '100%',
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: '1px solid var(--border-strong)',
                            background: 'var(--bg-surface)',
                            fontSize: 12,
                          }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setEditingId(null);
                              setEditBody('');
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-testid={`drawer-note-edit-save-${ann.id}`}
                            disabled={isBusy || !editBody.trim()}
                            onClick={() => void handleSaveEdit(ann)}
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <SafeMarkdownBody
                        markdown={ann.bodyMarkdown}
                        testId={`drawer-note-body-${ann.id}`}
                      />
                    )}
                  </article>
                );
              })}
            </section>
          ))
        )}
      </div>

      {/* Drawer Footer: Housekeeping + Export Markdown */}
      <footer
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '10px 14px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          flexShrink: 0,
        }}
      >
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            data-testid="export-mark-resolved-checkbox"
            checked={markExportedResolved}
            onChange={(e) => setMarkExportedResolved(e.target.checked)}
          />
          <span>Mark exported notes as resolved</span>
        </label>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <button
            type="button"
            className="btn"
            data-testid="notes-housekeeping-btn"
            disabled={housekeepingLoading}
            title="Prune absent Viewed states and resolved notes older than 90 days (never deletes open or outdated notes)"
            onClick={handleHousekeeping}
            style={{ fontSize: 11.5 }}
          >
            <Sparkles size={12} />
            {housekeepingLoading ? 'Cleaning…' : 'Housekeeping'}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            data-testid="export-notes-btn"
            disabled={exportLoading || counts.active === 0}
            onClick={handleExport}
            style={{ fontSize: 12 }}
          >
            <Copy size={12} />
            {exportLoading ? 'Exporting…' : 'Export Notes (Markdown)'}
          </button>
        </div>
      </footer>
    </aside>
  );
}
