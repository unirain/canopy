import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  MessageSquare,
  MessageSquarePlus,
} from 'lucide-react';
import type { Annotation, CreateAnnotationInput } from '../../types/ipc';
import type { ReviewOverlaySlotProps } from '../../types/slots';
import { ViewedBadge } from './ViewedBadge';
import { AnnotationThread } from './AnnotationThread';
import {
  makeViewedKey,
  SELECT_LINE_RANGE_EVENT,
  useReviewStore,
  type LineRangeSelectionDetail,
} from './reviewStore';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return target.closest('.cm-editor') !== null;
}

export function ReviewOverlaySlot({
  file,
  scopeKey,
  annotations,
  onRefreshRequested,
}: ReviewOverlaySlotProps) {
  const fileKey = makeViewedKey(file.worktreePath, scopeKey, file.path);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeOverlayFileKey = useReviewStore((s) => s.activeOverlayFileKey);
  const composerDraft = useReviewStore((s) => s.composerDraft);
  const annotationsError = useReviewStore((s) => s.annotationsError);
  const openThreadForFile = useReviewStore((s) => s.openThreadForFile);
  const openComposerForFile = useReviewStore((s) => s.openComposerForFile);
  const updateComposerDraft = useReviewStore((s) => s.updateComposerDraft);
  const closeComposer = useReviewStore((s) => s.closeComposer);
  const closeOverlay = useReviewStore((s) => s.closeOverlay);
  const createAnnotation = useReviewStore((s) => s.createAnnotation);
  const updateAnnotation = useReviewStore((s) => s.updateAnnotation);
  const deleteAnnotation = useReviewStore((s) => s.deleteAnnotation);

  // Track immediate mutations locally so standalone views stay responsive even before parent refetch.
  const [localCreated, setLocalCreated] = useState<Annotation[]>([]);
  const [localUpdated, setLocalUpdated] = useState<Record<string, Annotation>>({});
  const [localDeleted, setLocalDeleted] = useState<Record<string, boolean>>({});

  // Reconcile local overlays whenever parent delivers a refreshed `annotations` prop.
  useEffect(() => {
    const incomingIds = new Set(annotations.map((a) => a.id));
    setLocalCreated((prev) => prev.filter((a) => !incomingIds.has(a.id)));
    setLocalUpdated({});
    setLocalDeleted((prev) => {
      const next: Record<string, boolean> = {};
      for (const id of Object.keys(prev)) {
        if (incomingIds.has(id)) {
          next[id] = true;
        }
      }
      return next;
    });
  }, [annotations]);

  const effectiveAnnotations = useMemo<Annotation[]>(() => {
    const byId = new Map<string, Annotation>();
    for (const ann of annotations) {
      if (!localDeleted[ann.id]) {
        byId.set(ann.id, localUpdated[ann.id] ?? ann);
      }
    }
    for (const ann of localCreated) {
      if (!localDeleted[ann.id]) {
        byId.set(ann.id, localUpdated[ann.id] ?? ann);
      }
    }
    return Array.from(byId.values());
  }, [annotations, localCreated, localDeleted, localUpdated]);

  const openCount = useMemo(
    () => effectiveAnnotations.filter((a) => a.status === 'open').length,
    [effectiveAnnotations]
  );
  const outdatedCount = useMemo(
    () => effectiveAnnotations.filter((a) => a.status === 'outdated').length,
    [effectiveAnnotations]
  );
  const totalCount = effectiveAnnotations.length;

  const isOverlayOpen = activeOverlayFileKey === fileKey;
  const activeDraftForFile =
    composerDraft && composerDraft.fileKey === fileKey ? composerDraft : null;

  // Listen for `Cmd+Shift+A` (or `Ctrl+Shift+A`) shortcut and `wa-diff:select-line-range` events.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOverlayOpen) {
        e.preventDefault();
        closeOverlay();
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === 'a'
      ) {
        if (isEditableTarget(e.target)) {
          return;
        }
        const hostCard = containerRef.current?.closest('[data-active-card]');
        const isActiveCard = hostCard
          ? hostCard.getAttribute('data-active-card') === 'true'
          : document.querySelector('[data-active-card="true"]') === null;
        if (!isActiveCard) {
          return;
        }
        e.preventDefault();
        openComposerForFile(file, scopeKey);
      }
    };

    const handleSelectRange = (event: Event) => {
      const detail = (event as CustomEvent<LineRangeSelectionDetail>).detail;
      if (!detail || detail.filePath !== file.path) {
        return;
      }
      if (detail.worktreePath && detail.worktreePath !== file.worktreePath) {
        return;
      }
      openComposerForFile(file, scopeKey, {
        side: detail.side,
        startLine: detail.startLine,
        endLine: detail.endLine,
        snippetText: detail.snippetText,
      });
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(SELECT_LINE_RANGE_EVENT, handleSelectRange);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(SELECT_LINE_RANGE_EVENT, handleSelectRange);
    };
  }, [closeOverlay, file, isOverlayOpen, openComposerForFile, scopeKey]);

  const handleSubmitNewNote = useCallback(
    async (input: CreateAnnotationInput) => {
      const created = await createAnnotation(input, onRefreshRequested);
      setLocalCreated((prev) => [...prev.filter((a) => a.id !== created.id), created]);
    },
    [createAnnotation, onRefreshRequested]
  );

  const handleUpdateAnnotation = useCallback(
    async (
      id: string,
      bodyMarkdown?: string | null,
      status?: Annotation['status'] | null
    ) => {
      const updated = await updateAnnotation(
        id,
        bodyMarkdown ?? null,
        status ?? null,
        onRefreshRequested
      );
      setLocalUpdated((prev) => ({ ...prev, [updated.id]: updated }));
    },
    [onRefreshRequested, updateAnnotation]
  );

  const handleDeleteAnnotation = useCallback(
    async (id: string) => {
      await deleteAnnotation(id, onRefreshRequested);
      setLocalDeleted((prev) => ({ ...prev, [id]: true }));
    },
    [deleteAnnotation, onRefreshRequested]
  );

  return (
    <div
      ref={containerRef}
      data-testid={`review-overlay-controls-${file.path}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        flexShrink: 0,
      }}
    >
      <ViewedBadge
        file={file}
        scopeKey={scopeKey}
        onRefreshRequested={onRefreshRequested}
      />

      {totalCount > 0 && (
        <button
          type="button"
          className={`btn ${isOverlayOpen && !activeDraftForFile ? 'btn-primary' : ''}`}
          data-testid={`review-notes-count-btn-${file.path}`}
          aria-expanded={isOverlayOpen}
          title={
            outdatedCount > 0
              ? `${totalCount} review notes (${outdatedCount} outdated)`
              : `${totalCount} review notes (${openCount} open)`
          }
          onClick={(e) => {
            e.stopPropagation();
            if (isOverlayOpen) {
              closeOverlay();
            } else {
              openThreadForFile(fileKey);
            }
          }}
          style={{
            padding: '2px 7px',
            fontSize: 11,
            gap: 4,
            whiteSpace: 'nowrap',
            borderColor:
              outdatedCount > 0 && !isOverlayOpen ? 'var(--warn-fg)' : undefined,
            color:
              outdatedCount > 0 && !isOverlayOpen ? 'var(--warn-fg)' : undefined,
          }}
        >
          {outdatedCount > 0 ? (
            <AlertTriangle size={11} aria-hidden="true" />
          ) : (
            <MessageSquare size={11} aria-hidden="true" />
          )}
          <span className="mono">{totalCount}</span>
        </button>
      )}

      <button
        type="button"
        className={`btn ${activeDraftForFile ? 'btn-primary' : ''}`}
        data-testid={`review-add-note-btn-${file.path}`}
        aria-label={`Add review note for ${file.path}`}
        title="Add review note (⌘⇧A)"
        onClick={(e) => {
          e.stopPropagation();
          openComposerForFile(file, scopeKey);
        }}
        style={{
          padding: totalCount > 0 ? '2px 5px' : '2px 7px',
          fontSize: 11,
          gap: 3,
          whiteSpace: 'nowrap',
        }}
      >
        <MessageSquarePlus size={11} aria-hidden="true" />
        {totalCount === 0 && <span>Note</span>}
      </button>

      {/* Collapsible Floating AnnotationThread Panel (escapes card overflow:hidden via position:fixed) */}
      {isOverlayOpen && (
        <div
          role="dialog"
          aria-label={`Annotations panel for ${file.path}`}
          data-testid={`review-overlay-panel-${file.path}`}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: 54,
            right: 16,
            width: 430,
            maxWidth: 'calc(100vw - 32px)',
            maxHeight: 'calc(100vh - 76px)',
            overflowY: 'auto',
            zIndex: 45,
            padding: 14,
            borderRadius: 10,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-strong)',
            boxShadow:
              '0 12px 32px rgba(15, 23, 42, 0.22), 0 2px 8px rgba(15, 23, 42, 0.1)',
          }}
        >
          <AnnotationThread
            file={file}
            scopeKey={scopeKey}
            annotations={effectiveAnnotations}
            composerDraft={activeDraftForFile}
            onUpdateDraft={updateComposerDraft}
            onCancelComposer={closeComposer}
            onStartNewNote={() => openComposerForFile(file, scopeKey)}
            onSubmitNewNote={handleSubmitNewNote}
            onUpdateAnnotation={handleUpdateAnnotation}
            onDeleteAnnotation={handleDeleteAnnotation}
            onClosePanel={closeOverlay}
            errorMessage={annotationsError}
          />
        </div>
      )}
    </div>
  );
}
