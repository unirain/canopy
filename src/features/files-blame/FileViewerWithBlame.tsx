import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  FileCode2,
  GitCommitHorizontal,
  History,
  Info,
  Layers,
  X,
} from 'lucide-react';
import type { BlameLine } from '../../types/ipc';

export interface LineRangeSelection {
  start: number;
  end: number;
}

export interface FileViewerWithBlameProps {
  filePath: string | null;
  content: string | null;
  isLoadingContent: boolean;
  contentError: string | null;
  blameEnabled: boolean;
  blameLines: BlameLine[];
  isLoadingBlame: boolean;
  blameError: string | null;
  selectedRange: LineRangeSelection | null;
  compact?: boolean;
  onToggleBlame: () => void;
  onSelectRange: (range: LineRangeSelection | null) => void;
  onOpenLineHistory: (range: LineRangeSelection) => void;
  onOpenFileHistory: () => void;
  onInspectCommit: (sha: string) => void;
}

interface SyntaxToken {
  text: string;
  kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number';
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'crate',
  'default', 'def', 'defer', 'do', 'elif', 'else', 'enum', 'export', 'extends',
  'extern', 'false', 'finally', 'fn', 'for', 'from', 'func', 'function', 'if',
  'impl', 'import', 'in', 'interface', 'let', 'loop', 'match', 'mod', 'mut', 'new',
  'null', 'package', 'private', 'protected', 'pub', 'public', 'ref', 'return',
  'self', 'Self', 'static', 'struct', 'super', 'switch', 'throw', 'trait', 'true',
  'try', 'type', 'typeof', 'unsafe', 'use', 'var', 'void', 'where', 'while', 'yield',
]);

function supportsCodeHighlighting(filePath: string | null): boolean {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.rs') ||
    lower.endsWith('.py') ||
    lower.endsWith('.go') ||
    lower.endsWith('.java') ||
    lower.endsWith('.kt') ||
    lower.endsWith('.swift') ||
    lower.endsWith('.c') ||
    lower.endsWith('.h') ||
    lower.endsWith('.cpp') ||
    lower.endsWith('.json') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.sh') ||
    lower.endsWith('.css')
  );
}

/**
 * Pure, XSS-safe line tokenizer returning typed React token runs without `dangerouslySetInnerHTML`
 * (`SEC-004`). Keeps WKWebView memory footprint minimal for large tracked files.
 */
function tokenizeCodeLine(line: string, filePath: string | null): SyntaxToken[] {
  if (!line || !supportsCodeHighlighting(filePath)) {
    return [{ text: line, kind: 'plain' }];
  }

  const isHashCommentLang =
    Boolean(filePath) &&
    (filePath!.endsWith('.py') ||
      filePath!.endsWith('.sh') ||
      filePath!.endsWith('.toml') ||
      filePath!.endsWith('.yml') ||
      filePath!.endsWith('.yaml'));

  const tokens: SyntaxToken[] = [];
  const len = line.length;
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      tokens.push({ text: line.slice(plainStart, end), kind: 'plain' });
    }
  };

  while (i < len) {
    const ch = line[i];

    // Line comments (`//` or `#`).
    if ((ch === '/' && line[i + 1] === '/') || (isHashCommentLang && ch === '#')) {
      flushPlain(i);
      tokens.push({ text: line.slice(i), kind: 'comment' });
      return tokens;
    }

    // String literals (`"`, `'`, `` ` ``).
    if (ch === '"' || ch === "'" || ch === '`') {
      flushPlain(i);
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (line[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ text: line.slice(i, j), kind: 'string' });
      i = j;
      plainStart = j;
      continue;
    }

    // Numeric literals.
    if (ch >= '0' && ch <= '9' && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      flushPlain(i);
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxXoObB._]/.test(line[j])) {
        j += 1;
      }
      tokens.push({ text: line.slice(i, j), kind: 'number' });
      i = j;
      plainStart = j;
      continue;
    }

    // Keywords.
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(line[j])) {
        j += 1;
      }
      const word = line.slice(i, j);
      if (CODE_KEYWORDS.has(word)) {
        flushPlain(i);
        tokens.push({ text: word, kind: 'keyword' });
        plainStart = j;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  flushPlain(len);
  return tokens;
}

function tokenColor(kind: SyntaxToken['kind']): string | undefined {
  switch (kind) {
    case 'keyword':
      return 'var(--accent)';
    case 'string':
      return 'var(--add-fg)';
    case 'comment':
      return 'var(--text-muted)';
    case 'number':
      return 'var(--warn-fg)';
    case 'plain':
      return undefined;
  }
}

export function formatCompactRelativeTime(timestampSec: number): string {
  if (!timestampSec || timestampSec <= 0) return '—';
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, nowSec - timestampSec);
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

function blameRecencyColor(line: BlameLine): string {
  if (line.isUncommitted) return 'var(--warn-fg)';
  if (!line.timestamp) return 'var(--border-strong)';
  const ageDays = Math.max(0, (Date.now() / 1000 - line.timestamp) / 86400);
  if (ageDays <= 7) return 'var(--accent)';
  if (ageDays <= 30) return 'rgba(59, 130, 246, 0.58)';
  if (ageDays <= 180) return 'rgba(100, 116, 139, 0.45)';
  return 'var(--border-subtle)';
}

function formatTooltipDate(timestampSec: number): string {
  if (!timestampSec || timestampSec <= 0) return '';
  try {
    return new Date(timestampSec * 1000).toLocaleString();
  } catch {
    return '';
  }
}

function splitContentLines(content: string): string[] {
  if (content.length === 0) return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  // Avoid displaying a phantom trailing empty line caused by a normal POSIX final newline.
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function FileViewerWithBlame({
  filePath,
  content,
  isLoadingContent,
  contentError,
  blameEnabled,
  blameLines,
  isLoadingBlame,
  blameError,
  selectedRange,
  compact = false,
  onToggleBlame,
  onSelectRange,
  onOpenLineHistory,
  onOpenFileHistory,
  onInspectCommit,
}: FileViewerWithBlameProps) {
  const [anchorLine, setAnchorLine] = useState<number | null>(null);

  useEffect(() => {
    setAnchorLine(selectedRange?.start ?? null);
  }, [filePath, selectedRange?.start]);

  const blameByLine = useMemo(() => {
    const map = new Map<number, BlameLine>();
    for (const item of blameLines) {
      map.set(item.lineNumber, item);
    }
    return map;
  }, [blameLines]);

  const sourceLines = useMemo(() => {
    if (content !== null) {
      return splitContentLines(content);
    }
    if (blameLines.length > 0) {
      return blameLines.map((b) => b.content);
    }
    return [];
  }, [content, blameLines]);

  const hasShallowBoundary = useMemo(
    () => blameLines.some((l) => l.shortSha.startsWith('^')),
    [blameLines]
  );

  const isUntrackedBlame =
    blameEnabled &&
    !isLoadingBlame &&
    !blameError &&
    !contentError &&
    sourceLines.length > 0 &&
    blameLines.length === 0;

  const handleLineNumberClick = useCallback(
    (lineNum: number, shiftKey: boolean) => {
      if (shiftKey && anchorLine !== null) {
        const start = Math.min(anchorLine, lineNum);
        const end = Math.max(anchorLine, lineNum);
        onSelectRange({ start, end });
      } else {
        setAnchorLine(lineNum);
        onSelectRange({ start: lineNum, end: lineNum });
      }
    },
    [anchorLine, onSelectRange]
  );

  if (!filePath) {
    return (
      <div
        data-testid="file-viewer-empty-selection"
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: 24,
          color: 'var(--text-muted)',
          background: 'var(--bg-app)',
          textAlign: 'center',
        }}
      >
        <FileCode2 size={24} />
        <strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
          Select a repository file
        </strong>
        <span style={{ fontSize: 12, maxWidth: 320 }}>
          Browse tracked files (including unchanged files) to inspect contents, on-demand Git Blame,
          and file or line-range history.
        </span>
      </div>
    );
  }

  return (
    <section
      aria-label={`File viewer for ${filePath}`}
      data-testid="file-viewer-with-blame"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-surface)',
        overflow: 'hidden',
      }}
    >
      {/* Viewer Toolbar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: compact ? '5px 10px' : '7px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
            flex: 1,
          }}
        >
          {!compact && (
            <>
              <FileCode2 size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span
                className="mono"
                data-testid="file-viewer-path"
                title={filePath}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {filePath}
              </span>
            </>
          )}
          {sourceLines.length > 0 && (
            <span className="badge mono" style={{ fontSize: 10.5, flexShrink: 0 }}>
              {sourceLines.length} lines
            </span>
          )}
          {!compact && !selectedRange && sourceLines.length > 0 && (
            <span
              style={{
                fontSize: 10.5,
                color: 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title="Click a line number (Shift-click for range) to trace Line History (-L)"
            >
              · Click line # for -L history
            </span>
          )}
          {blameEnabled && isLoadingBlame && (
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              Loading blame…
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          <button
            type="button"
            className={`btn ${blameEnabled ? 'btn-primary' : ''}`}
            data-testid="toggle-blame-btn"
            aria-pressed={blameEnabled}
            style={{ padding: '2px 8px', height: 24, fontSize: 11 }}
            onClick={onToggleBlame}
          >
            <GitCommitHorizontal size={11} />
            {blameEnabled ? 'Blame On' : 'Blame'}
          </button>

          {!compact && (
            <button
              type="button"
              className="btn"
              data-testid="open-file-history-btn"
              style={{ padding: '2px 8px', height: 24, fontSize: 11 }}
              onClick={onOpenFileHistory}
            >
              <History size={11} />
              History
            </button>
          )}
        </div>
      </header>

      {/* Dedicated Line-Range Selection Strip (triggers `git log -L` without crowding header) */}
      {selectedRange && (
        <div
          data-testid="line-selection-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '5px 12px',
            background: 'var(--bg-selected)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
            Selected L{selectedRange.start}
            {selectedRange.end > selectedRange.start ? `–L${selectedRange.end}` : ''}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="trigger-line-history-btn"
              style={{ padding: '2px 8px', height: 22, fontSize: 11 }}
              onClick={() => onOpenLineHistory(selectedRange)}
              title="Inspect git log -L evolution for selected lines"
            >
              <Layers size={11} />
              Line History (L{selectedRange.start}
              {selectedRange.end > selectedRange.start ? `-${selectedRange.end}` : ''})
            </button>
            <button
              type="button"
              className="btn"
              aria-label="Clear line selection"
              data-testid="clear-line-selection-btn"
              style={{ padding: '2px 5px', height: 22 }}
              onClick={() => {
                setAnchorLine(null);
                onSelectRange(null);
              }}
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Selection Hint & Contextual Notices */}
      {isUntrackedBlame && (
        <div
          data-testid="blame-untracked-notice"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            background: 'var(--warn-bg)',
            color: 'var(--warn-fg)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <Info size={13} style={{ flexShrink: 0 }} />
          <span>Untracked file — no Git blame history yet.</span>
        </div>
      )}

      {blameEnabled && hasShallowBoundary && (
        <div
          data-testid="blame-shallow-notice"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            background: 'var(--bg-selected)',
            color: 'var(--accent)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <Clock size={13} style={{ flexShrink: 0 }} />
          <span>
            Shallow history boundary reached — commits prefixed with <code className="mono">^</code>{' '}
            represent the shallow clone boundary.
          </span>
        </div>
      )}

      {blameEnabled && blameError && (
        <div
          data-testid="blame-error-notice"
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <AlertTriangle size={13} style={{ flexShrink: 0 }} />
          <span>Blame unavailable: {blameError}</span>
        </div>
      )}

      {/* Main Code + Blame Surface */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          background: 'var(--bg-surface)',
          paddingBottom: 52,
        }}
      >
        {isLoadingContent && content === null ? (
          <div
            data-testid="file-viewer-loading"
            style={{
              padding: 24,
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            Loading {filePath}…
          </div>
        ) : contentError ? (
          <div
            data-testid="file-viewer-error"
            role="alert"
            style={{
              margin: 16,
              padding: 14,
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-surface-elevated)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
            }}
          >
            <AlertTriangle size={16} style={{ color: 'var(--warn-fg)', flexShrink: 0, marginTop: 1 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 4 }}>
                Unable to render file in viewer
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                {contentError}
              </div>
            </div>
          </div>
        ) : sourceLines.length === 0 ? (
          <div
            data-testid="file-viewer-empty-content"
            style={{
              padding: 24,
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            Empty file (0 lines)
          </div>
        ) : (
          <div
            role="table"
            aria-label="Source code lines"
            className="mono"
            style={{
              display: 'table',
              width: '100%',
              fontSize: compact ? 11.5 : 12,
              lineHeight: 1.55,
              borderCollapse: 'collapse',
            }}
          >
            {sourceLines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const blame = blameEnabled ? blameByLine.get(lineNum) : undefined;
              const prevBlame = blameEnabled && idx > 0 ? blameByLine.get(idx) : undefined;
              const isContinuation = Boolean(blame && prevBlame && blame.sha === prevBlame.sha);
              const isSelected =
                selectedRange !== null &&
                lineNum >= selectedRange.start &&
                lineNum <= selectedRange.end;

              const tokens = tokenizeCodeLine(lineText, filePath);

              const blameTooltip = blame
                ? blame.isUncommitted
                  ? 'Uncommitted working-tree changes'
                  : `${blame.shortSha} · ${blame.author}${blame.timestamp ? ` (${formatTooltipDate(blame.timestamp)})` : ''}\n${blame.summary}`
                : undefined;

              return (
                <div
                  key={lineNum}
                  role="row"
                  data-testid={`file-line-${lineNum}`}
                  data-line-number={lineNum}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-blame-sha={blame?.sha}
                  data-blame-uncommitted={blame?.isUncommitted ? 'true' : undefined}
                  style={{
                    display: 'table-row',
                    background: isSelected ? 'var(--bg-selected)' : 'transparent',
                  }}
                >
                  {/* On-Demand Git Blame Gutter */}
                  {blameEnabled && blameLines.length > 0 && (
                    <div
                      role="cell"
                      data-testid={`blame-gutter-${lineNum}`}
                      title={blameTooltip}
                      style={{
                        display: 'table-cell',
                        width: compact ? 148 : 196,
                        minWidth: compact ? 148 : 196,
                        maxWidth: compact ? 148 : 196,
                        verticalAlign: 'top',
                        borderRight: '1px solid var(--border-subtle)',
                        borderTop:
                          !isContinuation && idx > 0
                            ? '1px solid var(--border-subtle)'
                            : 'none',
                        background: blame?.isUncommitted
                          ? 'var(--warn-bg)'
                          : 'var(--bg-sidebar)',
                        padding: '0 6px 0 0',
                        whiteSpace: 'nowrap',
                        userSelect: 'none',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          height: '100%',
                          paddingLeft: 0,
                        }}
                      >
                        {/* Recency Accent Bar */}
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: 3,
                            alignSelf: 'stretch',
                            minHeight: 19,
                            background: blame ? blameRecencyColor(blame) : 'transparent',
                            flexShrink: 0,
                          }}
                        />

                        {!blame ? (
                          <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                            {isLoadingBlame ? '…' : ''}
                          </span>
                        ) : isContinuation ? (
                          <span aria-hidden="true" style={{ fontSize: 10.5 }} />
                        ) : blame.isUncommitted ? (
                          <span
                            data-testid={`blame-uncommitted-label-${lineNum}`}
                            style={{
                              fontSize: 10.5,
                              fontWeight: 600,
                              color: 'var(--warn-fg)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            Uncommitted
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              data-testid={`blame-commit-btn-${lineNum}`}
                              onClick={() => onInspectCommit(blame.sha)}
                              title={`Inspect commit ${blame.shortSha}: ${blame.summary}`}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: '0 2px',
                                cursor: 'pointer',
                                color: 'var(--accent)',
                                fontFamily: 'var(--font-mono)',
                                fontSize: 10.5,
                                fontWeight: 600,
                                textDecoration: 'underline',
                                textUnderlineOffset: 2,
                                flexShrink: 0,
                              }}
                            >
                              {blame.shortSha}
                            </button>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                fontSize: 10.5,
                                fontFamily: 'var(--font-ui)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {blame.author}
                            </span>
                            <span
                              style={{
                                fontSize: 10,
                                color: 'var(--text-muted)',
                                flexShrink: 0,
                              }}
                            >
                              {formatCompactRelativeTime(blame.timestamp)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Clickable Line Number Gutter (Click / Shift-Click for Line History `-L`) */}
                  <div
                    role="cell"
                    style={{
                      display: 'table-cell',
                      width: compact ? 36 : 44,
                      minWidth: compact ? 36 : 44,
                      textAlign: 'right',
                      verticalAlign: 'top',
                      padding: '0 8px 0 4px',
                      borderRight: '1px solid var(--border-subtle)',
                      background: isSelected ? 'var(--bg-selected)' : 'var(--bg-surface-elevated)',
                      userSelect: 'none',
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`line-num-${lineNum}`}
                      title="Click to select line, Shift-click to select range for Line History"
                      onClick={(e) => handleLineNumberClick(lineNum, e.shiftKey)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        width: '100%',
                        textAlign: 'right',
                        cursor: 'pointer',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        color: isSelected ? 'var(--accent)' : 'var(--text-muted)',
                        fontWeight: isSelected ? 700 : 400,
                      }}
                    >
                      {lineNum}
                    </button>
                  </div>

                  {/* Highlighted Source Line */}
                  <div
                    role="cell"
                    style={{
                      display: 'table-cell',
                      padding: '0 12px',
                      whiteSpace: 'pre',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {lineText.length === 0
                      ? '\u00A0'
                      : tokens.map((tok, tokIdx) => (
                          <span key={tokIdx} style={{ color: tokenColor(tok.kind) }}>
                            {tok.text}
                          </span>
                        ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom space reserved via scroll container paddingBottom so floating GitOps dock never overlaps */}
    </section>
  );
}
