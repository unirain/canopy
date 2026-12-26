import { useEffect, useRef } from 'react';
import { AlertTriangle, Circle } from 'lucide-react';
import type { DiffFileEntry } from '../../types/ipc';
import { makeViewedKey, useReviewStore } from './reviewStore';

export interface ViewedBadgeProps {
  file: DiffFileEntry;
  scopeKey: string;
  onRefreshRequested?: () => void;
}

export function ViewedBadge({
  file,
  scopeKey,
  onRefreshRequested,
}: ViewedBadgeProps) {
  const viewedKey = makeViewedKey(file.worktreePath, scopeKey, file.path);
  const optimisticStatus = useReviewStore(
    (s) => s.optimisticViewedByKey[viewedKey]
  );
  const isPending = useReviewStore((s) => Boolean(s.viewedPendingByKey[viewedKey]));
  const errorMessage = useReviewStore((s) => s.viewedErrorByKey[viewedKey]);
  const toggleFileViewed = useReviewStore((s) => s.toggleFileViewed);
  const clearOptimisticViewed = useReviewStore((s) => s.clearOptimisticViewed);

  const prevPropSnapshotRef = useRef({
    diffSha256: file.diffSha256,
    viewedStatus: file.viewedStatus,
  });

  // Whenever backend delivers a fresh diff fingerprint or viewedStatus transition,
  // yield to the authoritative backend status (e.g. external edit flipping Viewed -> Stale).
  useEffect(() => {
    const prev = prevPropSnapshotRef.current;
    if (
      prev.diffSha256 !== file.diffSha256 ||
      prev.viewedStatus !== file.viewedStatus
    ) {
      prevPropSnapshotRef.current = {
        diffSha256: file.diffSha256,
        viewedStatus: file.viewedStatus,
      };
      clearOptimisticViewed(viewedKey);
    }
  }, [clearOptimisticViewed, file.diffSha256, file.viewedStatus, viewedKey]);

  const effectiveStatus = optimisticStatus ?? file.viewedStatus;
  const isViewed = effectiveStatus === 'viewed';
  const isStale = effectiveStatus === 'stale';

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const nextViewed = !isViewed;
    void toggleFileViewed(file, scopeKey, nextViewed, onRefreshRequested).catch(
      () => {
        // Error captured in store (`viewedErrorByKey`) for inline title feedback.
      }
    );
  };

  const label = isStale
    ? 'Needs Re-review (Stale)'
    : isViewed
      ? 'Viewed'
      : 'Unviewed';

  const title = errorMessage
    ? `Failed to update viewed state: ${errorMessage}`
    : isStale
      ? 'Diff changed since last review — click to re-mark as Viewed'
      : isViewed
        ? 'Marked Viewed — click to mark Unviewed'
        : 'Mark this file as Viewed';

  return (
    <button
      type="button"
      data-testid={`viewed-badge-${file.path}`}
      data-viewed-status={effectiveStatus}
      aria-pressed={isViewed}
      aria-label={`${label} for ${file.path}`}
      disabled={isPending}
      title={title}
      onClick={handleClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '2px 7px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1.35,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        cursor: isPending ? 'wait' : 'pointer',
        transition: 'background-color 120ms ease, border-color 120ms ease',
        border: isStale
          ? '1px solid var(--warn-fg)'
          : isViewed
            ? '1px solid var(--add-fg)'
            : '1px solid var(--border-strong)',
        background: isStale
          ? 'var(--warn-bg)'
          : isViewed
            ? 'var(--add-bg)'
            : 'var(--bg-surface)',
        color: isStale
          ? 'var(--warn-fg)'
          : isViewed
            ? 'var(--add-fg)'
            : 'var(--text-secondary)',
      }}
    >
      {isStale ? (
        <AlertTriangle size={11} aria-hidden="true" />
      ) : !isViewed ? (
        <Circle size={10} aria-hidden="true" />
      ) : null}
      <span>
        {isStale ? 'Re-review' : isViewed ? 'Viewed ✓' : 'Viewed'}
      </span>
    </button>
  );
}
