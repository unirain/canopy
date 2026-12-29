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
    ? '需重审'
    : isViewed
      ? '已审阅'
      : '未审阅';

  const title = errorMessage
    ? `无法更新审阅状态 · ${errorMessage}`
    : isStale
      ? '上次审阅后 Diff 有变化，点按可重新标为已审阅'
      : isViewed
        ? '已审阅，点按可取消'
        : '标为已审阅';

  return (
    <button
      type="button"
      data-testid={`viewed-badge-${file.path}`}
      data-viewed-status={effectiveStatus}
      aria-pressed={isViewed}
      aria-label={`${label} · ${file.path}`}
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
        {isStale ? '需重审' : isViewed ? '已审阅 ✓' : '已审阅'}
      </span>
    </button>
  );
}
