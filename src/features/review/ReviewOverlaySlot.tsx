import { WA_DIFF_CREATE_ANNOTATION_EVENT } from '../../types/slots';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { createPortal } from 'react-dom';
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
  isTauriRuntime,
  SELECT_LINE_RANGE_EVENT,
  useReviewStore,
  type LineRangeSelectionDetail,
} from './reviewStore';

// Each card owns its thread. Keep its controls in the compact header while the
// full-width composer participates in the normal layout above the patch.
const ThreadHost = createContext<HTMLDivElement | null>(null);

export function ReviewCardHeader(props: ComponentProps<'header'>) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <ThreadHost.Provider value={host}>
      <header {...props} />
      <div ref={setHost} />
    </ThreadHost.Provider>
  );
}

function InlineThread({ children, path }: { children: ReactNode; path: string }) {
  const host = useContext(ThreadHost);
  useLayoutEffect(() => {
    host?.scrollIntoView?.({ block: 'nearest' });
  }, [host]);

  const panel = (
    <div
      role="region"
      className="review-inline-thread"
      aria-label={`批注 · ${path}`}
      data-testid={`review-overlay-panel-${path}`}
      onClick={event => event.stopPropagation()}
      style={{
        minWidth: 0,
        maxHeight: 'min(540px, 70vh)',
        overflow: 'auto',
        overflowWrap: 'anywhere',
        padding: 12,
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-subtle)',
      }}
    >
      {children}
    </div>
  );
  return host ? createPortal(panel, host) : panel;
}

export function isEditableTarget(target: EventTarget | null): boolean {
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
  return target.closest('.cm-editor, [contenteditable=true], [contenteditable=""]') !== null;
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
    const createAnnotation = (event: Event) => {
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return;
      const host = containerRef.current?.closest('[data-active-card]');
      if (host ? host.getAttribute('data-active-card') !== 'true'
        : document.querySelector('[data-active-card="true"]')) return;
      event.preventDefault();
      openComposerForFile(file, scopeKey);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && isOverlayOpen) {
        e.preventDefault();
        closeOverlay();
      } else if (!isTauriRuntime() && !e.repeat && (e.metaKey || e.ctrlKey) &&
        e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        createAnnotation(e);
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

    window.addEventListener(WA_DIFF_CREATE_ANNOTATION_EVENT, createAnnotation);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(SELECT_LINE_RANGE_EVENT, handleSelectRange);
    return () => {
      window.removeEventListener(WA_DIFF_CREATE_ANNOTATION_EVENT, createAnnotation);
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
              ? `${totalCount} 条批注 (${outdatedCount} 条已过期)`
              : `${totalCount} 条批注 (${openCount} 条待处理)`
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
        aria-label={`添加批注 · ${file.path}`}
        title="添加批注 (⌘⇧A)"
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
        {totalCount === 0 && <span>批注</span>}
      </button>

      {isOverlayOpen && (
        <InlineThread path={file.path}>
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
        </InlineThread>
      )}
    </div>
  );
}
