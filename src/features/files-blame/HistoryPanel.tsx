import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  ExternalLink,
  GitCommitHorizontal,
  History,
  Layers,
  RefreshCw,
  X,
} from 'lucide-react';
import type { AppError, FileHistoryEntry } from '../../types/ipc';
import type { LineRangeSelection } from './FileViewerWithBlame';

const PAGE_STEP = 50;
const MAX_HISTORY_LIMIT = 200;

export interface HistoryPanelProps {
  worktreePath: string;
  filePath: string | null;
  lineRange: LineRangeSelection | null;
  activeTab: 'file' | 'line';
  compact?: boolean;
  onTabChange: (tab: 'file' | 'line') => void;
  onLineRangeChange?: (range: LineRangeSelection | null) => void;
  onInspectCommit: (sha: string) => void;
  onClose?: () => void;
}

function formatError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const appErr = err as Partial<AppError>;
    if (appErr.message) {
      return appErr.code ? `[${appErr.code}] ${appErr.message}` : appErr.message;
    }
    if (err instanceof Error) return err.message;
  }
  return 'Failed to load Git history';
}

function formatRelativeDate(timestampSec: number): string {
  if (!timestampSec || timestampSec <= 0) return 'unknown date';
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, nowSec - timestampSec);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

function formatFullDate(timestampSec: number): string {
  if (!timestampSec || timestampSec <= 0) return '';
  try {
    return new Date(timestampSec * 1000).toLocaleString();
  } catch {
    return '';
  }
}

export function HistoryPanel({
  worktreePath,
  filePath,
  lineRange,
  activeTab,
  compact = false,
  onTabChange,
  onLineRangeChange,
  onInspectCommit,
  onClose,
}: HistoryPanelProps) {
  const [limit, setLimit] = useState(PAGE_STEP);
  const [entries, setEntries] = useState<FileHistoryEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [startInput, setStartInput] = useState(String(lineRange?.start ?? 1));
  const [endInput, setEndInput] = useState(String(lineRange?.end ?? 10));
  const [rangeValidationError, setRangeValidationError] = useState<string | null>(null);

  useEffect(() => {
    setLimit(PAGE_STEP);
  }, [worktreePath, filePath, activeTab, lineRange?.start, lineRange?.end]);

  useEffect(() => {
    if (lineRange) {
      setStartInput(String(lineRange.start));
      setEndInput(String(lineRange.end));
      setRangeValidationError(null);
    }
  }, [lineRange]);

  useEffect(() => {
    if (!filePath) {
      setEntries([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    if (activeTab === 'line' && !lineRange) {
      setEntries([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    const run = async () => {
      try {
        const result =
          activeTab === 'file'
            ? await invoke<FileHistoryEntry[]>('get_file_history', {
                worktreePath,
                filePath,
                limit,
              })
            : await invoke<FileHistoryEntry[]>('get_line_history', {
                worktreePath,
                filePath,
                startLine: lineRange!.start,
                endLine: lineRange!.end,
                limit,
              });
        if (!cancelled) {
          setEntries(Array.isArray(result) ? result : []);
        }
      } catch (err) {
        if (!cancelled) {
          setError(formatError(err));
          setEntries([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [worktreePath, filePath, activeTab, lineRange, limit, refreshTick]);

  // Compute the post-rename path at each history entry so rename chains show exact `old -> new`.
  const entriesWithRenameTargets = useMemo(() => {
    let activePath = filePath ?? '';
    return entries.map((entry) => {
      const targetPath = activePath;
      if (entry.oldPath) {
        activePath = entry.oldPath;
      }
      return { entry, targetPath };
    });
  }, [entries, filePath]);

  const hasShallowBoundary = useMemo(
    () => entries.some((e) => e.shortSha.startsWith('^')),
    [entries]
  );

  const canLoadMore = !isLoading && entries.length >= limit && limit < MAX_HISTORY_LIMIT;

  const handleApplyLineRange = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const parsedStart = Number.parseInt(startInput, 10);
      const parsedEnd = Number.parseInt(endInput, 10);
      if (
        !Number.isFinite(parsedStart) ||
        !Number.isFinite(parsedEnd) ||
        parsedStart < 1 ||
        parsedEnd < parsedStart
      ) {
        setRangeValidationError('Enter valid lines (1 ≤ start ≤ end)');
        return;
      }
      setRangeValidationError(null);
      onLineRangeChange?.({ start: parsedStart, end: parsedEnd });
    },
    [startInput, endInput, onLineRangeChange]
  );

  return (
    <section
      aria-label="File and line history"
      data-testid="history-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: compact ? '100%' : 296,
        minWidth: compact ? 0 : 264,
        maxWidth: compact ? '100%' : 340,
        height: '100%',
        minHeight: 0,
        borderLeft: compact ? 'none' : '1px solid var(--border-subtle)',
        background: 'var(--bg-surface)',
        flexShrink: 0,
        overflow: 'hidden',
      }}
    >
      {/* Tabs Header */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '7px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          flexShrink: 0,
        }}
      >
        <div
          role="tablist"
          aria-label="History mode"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: 2,
            borderRadius: 6,
            background: 'var(--bg-sidebar)',
            border: '1px solid var(--border-subtle)',
            gap: 2,
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'file'}
            data-testid="history-tab-file"
            onClick={() => onTabChange('file')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              height: 22,
              borderRadius: 4,
              border: 'none',
              cursor: 'pointer',
              fontSize: 11,
              fontWeight: activeTab === 'file' ? 600 : 500,
              background: activeTab === 'file' ? 'var(--accent-hover)' : 'transparent',
              color: activeTab === 'file' ? '#ffffff' : 'var(--text-secondary)',
            }}
          >
            <History size={11} />
            File (--follow)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'line'}
            data-testid="history-tab-line"
            onClick={() => onTabChange('line')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              height: 22,
              borderRadius: 4,
              border: 'none',
              cursor: 'pointer',
              fontSize: 11,
              fontWeight: activeTab === 'line' ? 600 : 500,
              background: activeTab === 'line' ? 'var(--accent-hover)' : 'transparent',
              color: activeTab === 'line' ? '#ffffff' : 'var(--text-secondary)',
            }}
          >
            <Layers size={11} />
            Line (-L)
          </button>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {entries.length > 0 && (
            <span
              className="badge mono"
              data-testid="history-count-badge"
              style={{ fontSize: 10, padding: '1px 5px' }}
              title={`${entries.length} ${entries.length === 1 ? 'commit' : 'commits'}`}
            >
              {entries.length}
            </span>
          )}
          <button
            type="button"
            className="btn"
            aria-label="Refresh history"
            data-testid="history-refresh-btn"
            style={{ padding: '2px 6px', height: 24 }}
            onClick={() => setRefreshTick((t) => t + 1)}
            disabled={isLoading || !filePath}
          >
            <RefreshCw size={11} />
          </button>
          {onClose && !compact && (
            <button
              type="button"
              className="btn"
              aria-label="Close history panel"
              data-testid="history-close-btn"
              style={{ padding: '2px 6px', height: 24 }}
              onClick={onClose}
            >
              <X size={11} />
            </button>
          )}
        </div>
      </header>

      {/* Line Range Form (shown on Line History tab) */}
      {activeTab === 'line' && (
        <form
          data-testid="line-history-range-form"
          onSubmit={handleApplyLineRange}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '7px 10px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-sidebar)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
              Lines:
            </span>
            <input
              type="number"
              min={1}
              aria-label="Start line"
              data-testid="line-history-start-input"
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
              style={{
                width: 56,
                height: 24,
                padding: '2px 6px',
                borderRadius: 5,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
              }}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>to</span>
            <input
              type="number"
              min={1}
              aria-label="End line"
              data-testid="line-history-end-input"
              value={endInput}
              onChange={(e) => setEndInput(e.target.value)}
              style={{
                width: 56,
                height: 24,
                padding: '2px 6px',
                borderRadius: 5,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11.5,
              }}
            />
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="line-history-apply-btn"
              style={{ padding: '2px 8px', height: 24, fontSize: 11 }}
              disabled={!filePath}
            >
              Trace
            </button>
          </div>
          {rangeValidationError && (
            <span style={{ fontSize: 11, color: 'var(--danger-fg)' }}>{rangeValidationError}</span>
          )}
        </form>
      )}

      {/* Shallow Clone Boundary Notice */}
      {hasShallowBoundary && (
        <div
          data-testid="history-shallow-notice"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            background: 'var(--bg-selected)',
            color: 'var(--accent)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11,
            flexShrink: 0,
          }}
        >
          <Clock size={12} style={{ flexShrink: 0 }} />
          <span>Shallow history boundary reached — older commits are truncated.</span>
        </div>
      )}

      {/* Commit Timeline List */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '8px 8px 54px',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {!filePath ? (
          <div
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            Select a file to inspect its commit history.
          </div>
        ) : activeTab === 'line' && !lineRange ? (
          <div
            data-testid="line-history-prompt"
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            Click a line number (or Shift-click a range) in the file viewer, or enter a line range
            above to run <code className="mono">git log -L</code>.
          </div>
        ) : isLoading && entries.length === 0 ? (
          <div
            data-testid="history-loading"
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            Loading {activeTab === 'file' ? 'file' : 'line'} history…
          </div>
        ) : error ? (
          <div
            data-testid="history-error"
            role="alert"
            style={{
              padding: 10,
              borderRadius: 6,
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              fontSize: 12,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 6,
            }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{error}</span>
          </div>
        ) : entries.length === 0 ? (
          <div
            data-testid="history-empty-state"
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            {activeTab === 'file'
              ? 'Untracked file or no Git commit history yet.'
              : `No committed history found for lines ${lineRange?.start}–${lineRange?.end}.`}
          </div>
        ) : (
          <>
            {entriesWithRenameTargets.map(({ entry, targetPath }) => {
              const isShallowEntry = entry.shortSha.startsWith('^');
              return (
                <button
                  key={`${entry.sha}-${entry.oldPath ?? ''}`}
                  type="button"
                  data-testid={`history-entry-${entry.sha}`}
                  onClick={() => onInspectCommit(entry.sha)}
                  title={`Inspect commit ${entry.sha}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-surface-elevated)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: 1.35,
                        wordBreak: 'break-word',
                        flex: 1,
                      }}
                    >
                      {entry.subject || '(no commit message)'}
                    </span>
                    <ExternalLink
                      size={11}
                      style={{ color: 'var(--text-muted)', flexShrink: 0, marginTop: 2 }}
                    />
                  </div>

                  {entry.oldPath && (
                    <div
                      data-testid={`history-rename-badge-${entry.sha}`}
                      className="badge badge-warn mono"
                      style={{
                        alignSelf: 'flex-start',
                        maxWidth: '100%',
                        fontSize: 10.5,
                        padding: '1px 6px',
                        gap: 4,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={`Renamed from ${entry.oldPath} to ${targetPath}`}
                    >
                      <span>{entry.oldPath}</span>
                      <ArrowRight size={10} style={{ flexShrink: 0 }} />
                      <span>{targetPath}</span>
                    </div>
                  )}

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11,
                      color: 'var(--text-secondary)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      className="badge mono"
                      style={{
                        fontSize: 10.5,
                        padding: '0 5px',
                        color: isShallowEntry ? 'var(--warn-fg)' : 'var(--accent)',
                        background: isShallowEntry ? 'var(--warn-bg)' : 'var(--bg-selected)',
                        borderColor: 'transparent',
                      }}
                    >
                      <GitCommitHorizontal size={10} />
                      {entry.shortSha}
                    </span>
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        maxWidth: 130,
                      }}
                    >
                      {entry.author}
                    </span>
                    <span
                      style={{ color: 'var(--text-muted)', marginLeft: 'auto', fontSize: 10.5 }}
                      title={formatFullDate(entry.timestamp)}
                    >
                      {formatRelativeDate(entry.timestamp)}
                    </span>
                  </div>
                </button>
              );
            })}

            {canLoadMore && (
              <button
                type="button"
                className="btn"
                data-testid="history-load-more-btn"
                onClick={() => setLimit((prev) => Math.min(prev + PAGE_STEP, MAX_HISTORY_LIMIT))}
                style={{
                  justifyContent: 'center',
                  width: '100%',
                  marginTop: 2,
                  fontSize: 11.5,
                }}
              >
                Load More (up to {Math.min(limit + PAGE_STEP, MAX_HISTORY_LIMIT)})
              </button>
            )}

            {limit >= MAX_HISTORY_LIMIT && entries.length >= MAX_HISTORY_LIMIT && (
              <div
                style={{
                  textAlign: 'center',
                  fontSize: 11,
                  color: 'var(--text-muted)',
                  padding: '4px 0',
                }}
              >
                Showing maximum {MAX_HISTORY_LIMIT} commits
              </div>
            )}
          </>
        )}
      </div>

    </section>
  );
}
