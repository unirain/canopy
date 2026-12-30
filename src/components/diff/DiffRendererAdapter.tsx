import { useAppearance } from '../../utils/appearance';
import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CSSProperties, ReactNode } from 'react';
import { parsePatchFiles } from '@pierre/diffs';
import type {
  FileContents,
  FileDiffMetadata,
  SelectedLineRange,
} from '@pierre/diffs';
import {
  FileDiff,
  MultiFileDiff,
  WorkerPoolContextProvider,
  useVirtualizer,
  useWorkerPool,
} from '@pierre/diffs/react';
import type {
  FileDiffOptions,
  WorkerInitializationRenderOptions,
  WorkerPoolOptions,
} from '@pierre/diffs/react';
import { DiffVirtualizer } from './DiffVirtualizer';
import { BlameDiffRenderer } from './BlameDiffRenderer';
import type { BlameLine, DiffFileEntry, DiffHunk, DiffScope } from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';

export interface DiffRendererAdapterProps {
  file: DiffFileEntry;
  scope?: DiffScope;
  blameEnabled?: boolean;
  oldRef?: string | null;
  newRef?: string | null;
  prefetchedBlame?: { old: BlameLine[]; new: BlameLine[] };
  onInspectCommit?: (sha: string) => void;
  renderHunkControls?: (hunk: DiffHunk) => ReactNode;
  compactBlame?: boolean;
  continuous?: boolean;
  layout: DiffViewLayout;
  showWhitespace?: boolean;
  wordWrap?: boolean;
  collapseUnchanged?: boolean;
  onSelectLineRange?: (
    side: 'old' | 'new',
    startLine: number,
    endLine: number,
    snippet: string
  ) => void;
  onRenderReady?: () => void;
  virtualized?: boolean;
  hideFileHeader?: boolean;
  className?: string;
  style?: CSSProperties;
}

export interface DiffWorkerPoolProviderProps {
  children: ReactNode;
  onWorkerError?: (message: string) => void;
}

// The highlighting worker is shared by visible files. Switch its token
// colors in place so changing appearance doesn't remount the workbench.
function WorkerAppearance({ onError }: { onError?: (message: string) => void }) {
  const worker = useWorkerPool();
  const theme = useAppearance(s => s.syntax);
  useEffect(() => {
    void worker?.setRenderOptions({ theme }).catch(() => {
      onError?.('无法更新 Diff 语法高亮主题');
    });
  }, [theme, worker, onError]);
  return null;
}

export const COMPACT_VIRTUALIZER_CONFIG = {
  overscrollSize: 72,
  intersectionObserverMargin: 280,
} as const;

const COMPACT_VIRTUAL_METRICS = {
  // The renderer rounds up in chunks and adds a spare chunk on both sides.
  // Use small chunks so scrolling a split diff does not repaint two extra screens.
  hunkLineCount: 8,
  lineHeight: 19,
  diffHeaderHeight: 44,
  spacing: 8,
} as const;

let lastWorkerErrorMessage: string | null = null;

export function getLastDiffWorkerError(): string | null {
  return lastWorkerErrorMessage;
}

/**
 * Detects whether the current JS runtime supports real browser Web Workers,
 * Constructable Stylesheets, Custom Elements, and IntersectionObserver
 * (always true inside macOS WKWebView; false in lightweight happy-dom unit tests).
 */
export function supportsPierreWorkerRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const winRecord = window as unknown as Record<string, unknown>;
  return (
    typeof winRecord.Worker === 'function' &&
    typeof customElements !== 'undefined' &&
    typeof CSSStyleSheet === 'function' &&
    typeof requestAnimationFrame === 'function' &&
    typeof IntersectionObserver === 'function'
  );
}

function createShikiDiffWorker(): Worker {
  return new Worker(
    new URL('@pierre/diffs/worker/worker-portable.js', import.meta.url),
    { type: 'module' }
  );
}

/**
 * Shared singleton @pierre/diffs Shiki Web Worker provider configured for macOS WKWebView:
 * - `preferredHighlighter: 'shiki-js'` (pure JS RegExp engine; zero WASM needed under strict CSP)
 * - `langs: []` (lazy per-language grammar loading on demand to keep phys_footprint minimal)
 * - `poolSize: 1` and `totalASTLRUCacheSize: 4` (strict memory discipline for NFR-003)
 */
export function DiffWorkerPoolProvider({
  children,
  onWorkerError,
}: DiffWorkerPoolProviderProps) {
  const onWorkerErrorRef = useRef(onWorkerError);
  useEffect(() => {
    onWorkerErrorRef.current = onWorkerError;
  }, [onWorkerError]);

  const poolOptions = useMemo<WorkerPoolOptions>(
    () => ({
      workerFactory: createShikiDiffWorker,
      poolSize: 1,
      totalASTLRUCacheSize: 4,
      onWorkerError: (event) => {
        if ('preventDefault' in event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        const message =
          'message' in event && typeof event.message === 'string' && event.message.length > 0
            ? event.message
            : 'Diff 语法高亮初始化失败';
        lastWorkerErrorMessage = message;
        onWorkerErrorRef.current?.(message);
      },
    }),
    []
  );

  const highlighterOptions = useMemo<WorkerInitializationRenderOptions>(
    () => ({
      preferredHighlighter: 'shiki-js',
      langs: [],
      theme: useAppearance.getState().syntax,
      lineDiffType: 'word-alt',
      maxLineDiffLength: 1000,
      tokenizeMaxLineLength: 1000,
    }),
    []
  );

  if (!supportsPierreWorkerRuntime()) {
    return <>{children}</>;
  }

  return (
    <WorkerPoolContextProvider
      poolOptions={poolOptions}
      highlighterOptions={highlighterOptions}
    >
      <WorkerAppearance onError={onWorkerError} />
      {children}
    </WorkerPoolContextProvider>
  );
}

export { DiffVirtualizer, useWorkerPool as useDiffWorkerPool };

/**
 * Synthesizes a standard unified diff string from structured DiffFileEntry hunks
 * when raw patchText / full file contents are absent.
 */
export function synthesizeUnifiedPatch(file: DiffFileEntry): string {
  if (file.patchText && file.patchText.trim().length > 0) {
    return file.patchText;
  }
  if (file.hunks.length === 0) {
    return '';
  }
  const oldPath = file.oldPath ?? file.path;
  const header = [
    `diff --git a/${oldPath} b/${file.path}`,
    `--- a/${oldPath}`,
    `+++ b/${file.path}`,
  ];
  for (const hunk of file.hunks) {
    header.push(
      hunk.header ||
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
    );
    for (const line of hunk.lines) {
      const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
      header.push(`${prefix}${line.content}`);
    }
  }
  return `${header.join('\n')}\n`;
}

/**
 * Extracts a 1-based inclusive line snippet from a DiffFileEntry for annotation anchoring.
 */
export function extractLineSnippet(
  file: DiffFileEntry,
  side: 'old' | 'new',
  startLine: number,
  endLine: number
): string {
  const minLine = Math.max(1, Math.min(startLine, endLine));
  const maxLine = Math.max(minLine, Math.max(startLine, endLine));

  const sourceText = side === 'old' ? file.oldContent : file.newContent;
  if (typeof sourceText === 'string') {
    const lines = sourceText.split(/\r?\n/);
    return lines.slice(minLine - 1, maxLine).join('\n');
  }

  if (file.hunks.length > 0) {
    const collected: string[] = [];
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        const lineNum = side === 'old' ? line.oldLine : line.newLine;
        if (lineNum !== undefined && lineNum >= minLine && lineNum <= maxLine) {
          collected.push(line.content);
        }
      }
    }
    if (collected.length > 0) {
      return collected.join('\n');
    }
  }

  if (file.patchText) {
    const collected: string[] = [];
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    for (const rawLine of file.patchText.split(/\r?\n/)) {
      const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      if (hunkMatch) {
        oldLine = Number.parseInt(hunkMatch[1], 10);
        newLine = Number.parseInt(hunkMatch[2], 10);
        inHunk = true;
        continue;
      }
      if (!inHunk || rawLine.startsWith('\\')) {
        continue;
      }
      if (rawLine.startsWith('+')) {
        if (side === 'new' && newLine >= minLine && newLine <= maxLine) {
          collected.push(rawLine.slice(1));
        }
        newLine += 1;
      } else if (rawLine.startsWith('-')) {
        if (side === 'old' && oldLine >= minLine && oldLine <= maxLine) {
          collected.push(rawLine.slice(1));
        }
        oldLine += 1;
      } else if (rawLine.startsWith(' ')) {
        const cur = side === 'old' ? oldLine : newLine;
        if (cur >= minLine && cur <= maxLine) {
          collected.push(rawLine.slice(1));
        }
        oldLine += 1;
        newLine += 1;
      }
    }
    if (collected.length > 0) {
      return collected.join('\n');
    }
  }

  return '';
}

function buildAdapterCss(showWhitespace: boolean): string {
  // Flatten unnecessary stacking/containment layers inside @pierre/diffs Shadow DOM so macOS
  // WKWebView does not allocate oversized tiled IOSurface/GPU backing stores (NFR-003),
  // and tune code typography to match native macOS code-review density.
  const webkitMemoryCss = `
    :host {
      --diffs-font-size: 12px;
      --diffs-line-height: 19px;
      --diffs-font-family: var(--font-mono);
      --diffs-header-font-family: var(--font-ui);
      --diffs-bg: var(--bg-surface);
      --diffs-fg: var(--text-primary);
      --diffs-bg-buffer-override: var(--bg-surface-elevated);
      --diffs-bg-context-override: var(--bg-surface);
      --diffs-fg-number-override: var(--text-muted);
      --diffs-addition-color-override: var(--add-fg);
      --diffs-deletion-color-override: var(--del-fg);
      --diffs-bg-addition-override: color-mix(in srgb, var(--add-fg) 13%, var(--bg-surface));
      --diffs-bg-deletion-override: color-mix(in srgb, var(--del-fg) 13%, var(--bg-surface));
      color-scheme: var(--surface-scheme);
    }
    pre, code {
      isolation: auto !important;
      contain: none !important;
    }
    [data-overflow=scroll] [data-gutter],
    [data-gutter] {
      position: static !important;
      z-index: auto !important;
    }
    [data-diffs-header][data-sticky],
    [data-diffs-header=default] {
      position: static !important;
      z-index: auto !important;
    }
    [data-line-number-content] {
      position: static !important;
      z-index: auto !important;
    }
    [data-column-number]::before {
      contain: none !important;
    }
  `;
  if (!showWhitespace) {
    return webkitMemoryCss;
  }
  return `${webkitMemoryCss}
    [data-line] [data-column-content] {
      tab-size: 4;
      background-image: radial-gradient(circle, rgba(148, 163, 184, 0.25) 0.75px, transparent 0.75px);
      background-size: 1ch 1.45em;
      background-position: 0.45ch 0.75em;
    }
  `;
}

function visualizeWhitespace(text: string): string {
  return text.replace(/ /g, '·').replace(/\t/g, '→   ');
}

interface FallbackLineRow {
  key: string;
  kind: 'context' | 'add' | 'del' | 'hunk';
  oldLine?: number;
  newLine?: number;
  content: string;
}

function buildFallbackRows(file: DiffFileEntry): FallbackLineRow[] {
  const rows: FallbackLineRow[] = [];
  if (file.hunks.length > 0) {
    file.hunks.forEach((hunk, hIdx) => {
      rows.push({
        key: `h-${hIdx}`,
        kind: 'hunk',
        content:
          hunk.header ||
          `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      });
      hunk.lines.forEach((line, lIdx) => {
        rows.push({
          key: `l-${hIdx}-${lIdx}`,
          kind: line.kind,
          oldLine: line.oldLine,
          newLine: line.newLine,
          content: line.content,
        });
      });
    });
    return rows;
  }

  if (file.patchText) {
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    file.patchText.split(/\r?\n/).forEach((rawLine, idx) => {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      if (m) {
        oldLine = Number.parseInt(m[1], 10);
        newLine = Number.parseInt(m[2], 10);
        inHunk = true;
        rows.push({ key: `ph-${idx}`, kind: 'hunk', content: rawLine });
        return;
      }
      if (!inHunk) return;
      if (rawLine.startsWith('+')) {
        rows.push({
          key: `pa-${idx}`,
          kind: 'add',
          newLine: newLine++,
          content: rawLine.slice(1),
        });
      } else if (rawLine.startsWith('-')) {
        rows.push({
          key: `pd-${idx}`,
          kind: 'del',
          oldLine: oldLine++,
          content: rawLine.slice(1),
        });
      } else if (rawLine.startsWith(' ')) {
        rows.push({
          key: `pc-${idx}`,
          kind: 'context',
          oldLine: oldLine++,
          newLine: newLine++,
          content: rawLine.slice(1),
        });
      }
    });
    return rows;
  }

  const content = file.newContent ?? file.oldContent ?? '';
  if (content.length > 0) {
    content.split(/\r?\n/).forEach((line, idx) => {
      rows.push({
        key: `c-${idx}`,
        kind: file.oldContent === undefined ? 'add' : 'context',
        oldLine: file.oldContent !== undefined ? idx + 1 : undefined,
        newLine: file.newContent !== undefined ? idx + 1 : undefined,
        content: line,
      });
    });
  }
  return rows;
}

function FallbackDiffRenderer({
  file,
  layout,
  showWhitespace = false,
  wordWrap = false,
  collapseUnchanged = true,
  onSelectLineRange,
  onRenderReady,
  className,
  style,
}: DiffRendererAdapterProps) {
  const rows = useMemo(() => buildFallbackRows(file), [file]);

  useEffect(() => {
    onRenderReady?.();
  }, [file.diffSha256, file.path, layout, onRenderReady]);

  return (
    <div
      data-testid="diff-renderer-fallback"
      data-layout={layout}
      data-show-whitespace={showWhitespace ? 'true' : 'false'}
      data-word-wrap={wordWrap ? 'true' : 'false'}
      data-collapse-unchanged={collapseUnchanged ? 'true' : 'false'}
      className={className ? `mono ${className}` : 'mono'}
      style={{
        fontSize: 12,
        lineHeight: 1.5,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 6,
        overflow: 'auto',
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated)',
          fontWeight: 600,
        }}
      >
        <span>{file.path}</span>
        <span>
          +{file.insertions} / -{file.deletions}
        </span>
      </div>
      <div role="list" aria-label={`Diff 行 · ${file.path}`}>
        {rows.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--text-muted)' }}>
            暂无文本差异。
          </div>
        ) : (
          rows.map((row) => {
            const isSelectable = row.kind !== 'hunk' && Boolean(onSelectLineRange);
            const side: 'old' | 'new' = row.kind === 'del' ? 'old' : 'new';
            const lineNum = side === 'old' ? row.oldLine : row.newLine;
            const displayed = showWhitespace
              ? visualizeWhitespace(row.content)
              : row.content;
            return (
              <div
                key={row.key}
                role="listitem"
                data-line-kind={row.kind}
                data-line-number={lineNum}
                onClick={() => {
                  if (isSelectable && lineNum !== undefined) {
                    const snippet =
                      extractLineSnippet(file, side, lineNum, lineNum) || row.content;
                    onSelectLineRange?.(side, lineNum, lineNum, snippet);
                  }
                }}
                style={{
                  display: 'flex',
                  gap: 8,
                  padding: '0 10px',
                  whiteSpace: wordWrap ? 'pre-wrap' : 'pre',
                  wordBreak: wordWrap ? 'break-word' : 'normal',
                  cursor: isSelectable ? 'pointer' : 'default',
                  background:
                    row.kind === 'add'
                      ? 'var(--add-bg)'
                      : row.kind === 'del'
                        ? 'var(--del-bg)'
                        : row.kind === 'hunk'
                          ? 'var(--bg-surface-elevated)'
                          : 'transparent',
                  color:
                    row.kind === 'hunk' ? 'var(--text-muted)' : 'var(--text-primary)',
                }}
              >
                <span style={{ minWidth: 36, color: 'var(--text-muted)', textAlign: 'right' }}>
                  {row.oldLine ?? ''}
                </span>
                <span style={{ minWidth: 36, color: 'var(--text-muted)', textAlign: 'right' }}>
                  {row.newLine ?? ''}
                </span>
                <span>{displayed}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function PierreDiffRendererInner({
  file,
  layout,
  showWhitespace = false,
  wordWrap = false,
  collapseUnchanged = true,
  onSelectLineRange,
  onRenderReady,
  hideFileHeader = false,
  className,
  style,
}: DiffRendererAdapterProps) {
  const onSelectRef = useRef(onSelectLineRange);
  const onReadyRef = useRef(onRenderReady);
  const fileRef = useRef(file);

  useEffect(() => {
    onSelectRef.current = onSelectLineRange;
    onReadyRef.current = onRenderReady;
    fileRef.current = file;
  }, [file, onRenderReady, onSelectLineRange]);

  const hasFullContents =
    file.oldContent !== undefined || file.newContent !== undefined;

  const parsedPatchMetadata = useMemo<FileDiffMetadata | null>(() => {
    if (hasFullContents) {
      return null;
    }
    const patchStr = synthesizeUnifiedPatch(file);
    if (!patchStr) {
      return null;
    }
    const patches = parsePatchFiles(patchStr, {
      cacheKeyPrefix: file.diffSha256 || file.path,
    });
    const firstFile = patches[0]?.files[0];
    if (!firstFile) {
      return null;
    }
    return {
      ...firstFile,
      name: file.path,
      prevName: file.oldPath ?? firstFile.prevName,
      cacheKey: `${file.diffSha256 || file.path}:${file.path}`,
    };
  }, [file, hasFullContents]);

  const oldFile = useMemo<FileContents | null>(() => {
    if (!hasFullContents || file.oldContent === undefined) {
      return null;
    }
    return {
      name: file.oldPath ?? file.path,
      contents: file.oldContent,
      cacheKey: `${file.diffSha256}:old`,
    };
  }, [file.diffSha256, file.oldContent, file.oldPath, file.path, hasFullContents]);

  const newFile = useMemo<FileContents | null>(() => {
    if (!hasFullContents || file.newContent === undefined) {
      return null;
    }
    return {
      name: file.path,
      contents: file.newContent,
      cacheKey: `${file.diffSha256}:new`,
    };
  }, [file.diffSha256, file.newContent, file.path, hasFullContents]);

  const enableSelection = Boolean(onSelectLineRange);
  const unsafeCSS = useMemo(() => buildAdapterCss(showWhitespace), [showWhitespace]);
  const { syntax, dark } = useAppearance();

  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      theme: syntax,
      themeType: dark ? 'dark' : 'light',
      diffStyle: layout,
      diffIndicators: 'bars',
      overflow: wordWrap ? 'wrap' : 'scroll',
      // FileDiff must never expand a partial patch without its original sides.
      expandUnchanged: !collapseUnchanged && hasFullContents,
      stickyHeader: false,
      disableFileHeader: hideFileHeader,
      hunkSeparators: hasFullContents ? 'line-info' : 'simple',
      lineDiffType: 'word-alt',
      preferredHighlighter: 'shiki-js',
      enableLineSelection: enableSelection,
      onLineSelectionEnd: enableSelection
        ? (range: SelectedLineRange | null) => {
            if (!range || !onSelectRef.current) return;
            const side: 'old' | 'new' = range.side === 'deletions' ? 'old' : 'new';
            const startLine = Math.min(range.start, range.end);
            const endLine = Math.max(range.start, range.end);
            const snippet = extractLineSnippet(
              fileRef.current,
              side,
              startLine,
              endLine
            );
            onSelectRef.current(side, startLine, endLine, snippet);
          }
        : undefined,
      onPostRender: (_node, _instance, phase) => {
        if (phase !== 'unmount') {
          onReadyRef.current?.();
        }
      },
      unsafeCSS,
    }),
    [syntax, dark, collapseUnchanged, enableSelection, hasFullContents, hideFileHeader, layout, unsafeCSS, wordWrap]
  );

  const hasRenderableDiff = hasFullContents
    ? oldFile !== null || newFile !== null
    : parsedPatchMetadata !== null;

  useEffect(() => {
    if (!hasRenderableDiff) {
      onReadyRef.current?.();
    }
  }, [hasRenderableDiff, file.diffSha256, file.path]);

  if (!hasRenderableDiff) {
    return (
      <div
        data-testid="diff-renderer-empty"
        data-layout={layout}
        className={className ? `mono ${className}` : 'mono'}
        style={{ padding: 14, color: 'var(--text-muted)', ...style }}
      >
        {file.path} (+{file.insertions}/-{file.deletions}) — 暂无文本 Hunk
      </div>
    );
  }

  return (
    <div
      data-testid="diff-renderer-pierre"
      data-layout={layout}
      data-show-whitespace={showWhitespace ? 'true' : 'false'}
      data-word-wrap={wordWrap ? 'true' : 'false'}
      data-collapse-unchanged={collapseUnchanged ? 'true' : 'false'}
      className={className}
      style={style}
    >
      {hasFullContents ? (
        oldFile !== null && newFile !== null ? (
          <MultiFileDiff
            oldFile={oldFile}
            newFile={newFile}
            options={options}
            metrics={COMPACT_VIRTUAL_METRICS}
          />
        ) : newFile !== null ? (
          <MultiFileDiff
            oldFile={null}
            newFile={newFile}
            options={options}
            metrics={COMPACT_VIRTUAL_METRICS}
          />
        ) : (
          <MultiFileDiff
            oldFile={oldFile!}
            newFile={null}
            options={options}
            metrics={COMPACT_VIRTUAL_METRICS}
          />
        )
      ) : (
        <FileDiff
          fileDiff={parsedPatchMetadata!}
          options={options}
          metrics={COMPACT_VIRTUAL_METRICS}
        />
      )}
    </div>
  );
}

function ExpandedFile(props: DiffRendererAdapterProps & { scope: DiffScope }) {
  const { file, scope } = props;
  const blame = props.blameEnabled || props.prefetchedBlame;
  const host = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState<DiffFileEntry | null>();
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const loaded = await invoke<DiffFileEntry>('load_oversized_file_diff', {
          worktreePath: file.worktreePath, filePath: file.path, scope,
        });
        if (!active) return;
        const complete = loaded?.diffSha256 === file.diffSha256 &&
          loaded.path === file.path && loaded.worktreePath === file.worktreePath &&
          typeof loaded.oldContent === 'string' && typeof loaded.newContent === 'string';
        setFull(complete ? loaded : null);
      } catch {
        if (active) setFull(null);
      }
    };
    // Only the active file can be in Blame mode. Other cards defer full context.
    if (blame || typeof IntersectionObserver === 'undefined') {
      void load();
      return () => { active = false; };
    }
    const observer = new IntersectionObserver(entries => {
      if (active && entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    }, { rootMargin: '280px' });
    if (host.current) observer.observe(host.current);
    return () => { active = false; observer.disconnect(); };
  }, [file.diffSha256, file.path, file.worktreePath, scope, blame]);

  return (
    <div ref={host} style={blame && !props.continuous
      ? { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } : undefined}>
      {full === null && <div role="status" style={{ padding: 8, color: 'var(--text-muted)' }}>
        无法载入完整上下文，仍可查看改动。请刷新后重试。
      </div>}
      {blame
        ? <BlameDiffRenderer {...props} file={full ? { ...file, oldContent: full.oldContent, newContent: full.newContent } : file} />
        : <PierreDiffRendererInner {...props} file={full ?? file} />}
    </div>
  );
}

export function DiffRendererAdapter(props: DiffRendererAdapterProps) {
  const existingPool = useWorkerPool();
  const existingVirtualizer = useVirtualizer();

  const { file, scope } = props;
  const expand = props.collapseUnchanged === false && scope && file.kind === 'text' &&
    (file.status === 'modified' || file.status === 'renamed') &&
    file.oldContent === undefined && file.newContent === undefined;
  if (props.blameEnabled || props.prefetchedBlame) {
    const key = JSON.stringify([file.worktreePath, file.path, file.diffSha256, props.oldRef, props.newRef]);
    return expand && scope
      ? <ExpandedFile key={key} {...props} scope={scope} />
      : <BlameDiffRenderer key={key} {...props} />;
  }

  if (!supportsPierreWorkerRuntime()) {
    return <FallbackDiffRenderer {...props} />;
  }

  let content: ReactNode = expand && scope
    ? <ExpandedFile key={file.diffSha256} {...props} scope={scope} />
    : <PierreDiffRendererInner {...props} />;

  if (props.virtualized && existingVirtualizer == null) {
    content = (
      <DiffVirtualizer
        config={COMPACT_VIRTUALIZER_CONFIG}
        style={{ height: '100%', overflow: 'auto' }}
      >
        {content}
      </DiffVirtualizer>
    );
  }

  if (existingPool == null) {
    content = <DiffWorkerPoolProvider>{content}</DiffWorkerPoolProvider>;
  }

  return <>{content}</>;
}
