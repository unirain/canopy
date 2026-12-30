import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { zhCN } from '../../i18n/zhCN';
import type { BlameLine, DiffLine } from '../../types/ipc';
import { tokenizeCodeLine, tokenColor } from '../../utils/codeTokenizer';
import type { DiffRendererAdapterProps } from './DiffRendererAdapter';
import { DiffScrollFrame } from './DiffVirtualizer';
import { blameRows } from './blameRows';
import { blameKey, useBlameStore } from './blameStore';
import type { Result } from './blameStore';
import { CommitBlamePopover } from './CommitBlamePopover';
import './BlameDiffRenderer.css';

type Side = 'old' | 'new';
type Selection = { side: Side; anchor: number; end: number };
type Inspect = (line: BlameLine, anchor: HTMLElement) => void;

function useSide(worktreePath: string, filePath: string, rev: string | null, enabled: boolean, prefetched?: BlameLine[]) {
  const source = useMemo(() => ({ worktreePath, filePath, rev }), [worktreePath, filePath, rev]);
  const key = blameKey(source);
  const entry = useBlameStore(state => enabled ? state.cache.get(key) : undefined);
  const revision = useBlameStore(state => state.revision);
  const [attempt, setAttempt] = useState({ id: 0, revision, allowLarge: false });
  useEffect(() => {
    if (enabled) return useBlameStore.getState().acquire(source, attempt.allowLarge && attempt.revision === revision);
  }, [enabled, source, revision, attempt]);
  const result = entry?.result;
  const lines = prefetched ?? (result?.kind === 'loaded' ? result.lines : undefined);
  const byLine = useMemo(() => new Map(lines?.map(line => [line.lineNumber, line])), [lines]);
  return {
    byLine, result,
    retry: (allowLarge: boolean) => setAttempt(prev => ({ id: prev.id + 1, revision, allowLarge })),
  };
}

function Notice({ result, retry, side }: {
  result?: Result;
  retry: (large: boolean) => void;
  side: string;
}) {
  if (!result || result.kind === 'loaded' || result.kind === 'empty') return null;
  return <div className="blame-notice" role="status">
    <span>{side} · </span>
    {result.kind === 'needs_manual_load'
      ? <button type="button" className="wb-button" onClick={() => retry(true)}>
          文件共 {result.lineCount} 行（超过 5,000 行），点击按需加载 Blame
        </button>
      : result.kind === 'blocked_too_large'
        ? <span>超大文件（{result.lineCount == null ? '超过 2 MiB' : result.lineCount + ' 行'}）已跳过 Blame 以保护内存</span>
        : <>{result.message}<button className="wb-button" onClick={() => retry(false)}>{zhCN.retry}</button></>}
  </div>;
}

function age(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - timestamp) / 60));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + '分';
  if (minutes < 1440) return Math.floor(minutes / 60) + '时';
  const days = Math.floor(minutes / 1440);
  return days < 30 ? days + '天' : days < 365 ? Math.floor(days / 30) + '月' : Math.floor(days / 365) + '年';
}

// A viewport often contains many lines from a single commit. Reuse its
// formatted metadata across sides and virtual remounts without retaining files.
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const titles = new WeakMap<BlameLine, string>();
function describeLine(line: BlameLine) {
  const cached = titles.get(line);
  if (cached) return cached;
  const date = new Date(line.timestamp * 1000);
  const value = [line.summary, line.author, Number.isFinite(date.getTime()) ? dateFormat.format(date) : '',
    line.shortSha, line.shortSha.startsWith('^') ? '浅克隆边界' : ''].filter(Boolean).join(' · ');
  titles.set(line, value);
  return value;
}

const BlameCell = memo(function BlameCell({ line, label, inspect }: {
  line?: BlameLine;
  label?: string;
  inspect: Inspect;
}) {
  if (label || !line || line.isUncommitted) {
    const text = label ?? (line?.isUncommitted ? zhCN.uncommittedLine : '');
    return <span className="blame-cell" title={text}
      style={{ borderInlineStartColor: text ? 'var(--warn-fg)' : undefined }}><span>{text}</span></span>;
  }
  const days = (Date.now() / 1000 - line.timestamp) / 86400;
  return <button type="button" className="blame-cell" title={describeLine(line)} data-sha={line.sha}
    style={{ borderInlineStartColor: days < 7 ? 'var(--accent)' : days < 90 ? 'var(--text-muted)' : 'var(--border-strong)' }}
    onClick={e => { e.stopPropagation(); inspect(line, e.currentTarget); }}>
    <span>{line.author}</span><time>{age(line.timestamp)}</time>
  </button>;
});

function displayText(text: string, spaces?: boolean) {
  return spaces ? text.replace(/ /g, '·').replace(/\t/g, '→   ') : text;
}

const Source = memo(function Source({ path, text, spaces }: { path: string; text: string; spaces?: boolean }) {
  return <>{tokenizeCodeLine(text, path).map((token, index) => {
    const value = displayText(token.text, spaces);
    return token.kind === 'plain' ? value : <span key={index} style={{ color: tokenColor(token.kind) }}>{value}</span>;
  })}</>;
});

export function BlameDiffRenderer({
  file, oldRef, newRef, scope, layout, wordWrap, collapseUnchanged, showWhitespace, onSelectLineRange,
  onRenderReady, onInspectCommit, prefetchedBlame, renderHunkControls, continuous, compactBlame, className, style,
}: DiffRendererAdapterProps) {
  const { path, worktreePath, status } = file;
  const working = !newRef && (!scope || scope.kind === 'uncommitted');
  const mixed = file.staged && file.unstaged;
  const text = file.kind === 'text' || file.kind === 'large' || file.kind === 'minified';
  const skip = !text || !!prefetchedBlame || status === 'untracked' || status === 'conflicted' || status === 'submodule';
  const old = useSide(worktreePath, file.oldPath ?? path, oldRef ?? null,
    !skip && !!oldRef && status !== 'added', prefetchedBlame?.old);
  const next = useSide(worktreePath, path, newRef ?? null,
    !skip && status !== 'deleted' && (!!newRef || (working && status !== 'added')), prefetchedBlame?.new);
  const [selection, select] = useState<Selection>();
  const [popover, setPopover] = useState<{ line: BlameLine; anchor: HTMLElement }>();
  const inspect = useCallback<Inspect>((line, anchor) => setPopover({ line, anchor }), []);
  const close = useCallback(() => setPopover(undefined), []);
  const rows = useMemo(() => blameRows(file, layout, collapseUnchanged === false), [file, layout, collapseUnchanged]);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const flow = continuous && rows.length <= 300;
  const virtual = !flow && typeof ResizeObserver !== 'undefined' && typeof window.ResizeObserver === 'function';
  const [offset, setOffset] = useState(0);
  // On a jump larger than the viewport, all visible rows are new. Present
  // their text and authors immediately, then color tokens when motion stops.
  const lastTop = useRef(0);
  const [jumping, setJumping] = useState(false);
  const list = useVirtualizer({
    onChange(instance, sync) {
      const top = instance.scrollOffset ?? 0;
      if (!instance.isScrolling) {
        if (jumping) setJumping(false);
      } else if (sync && !jumping && Math.abs(top - lastTop.current) >= (instance.scrollRect?.height || 480)) {
        setJumping(true);
      }
      lastTop.current = top;
    },
    count: rows.length, initialRect: { width: 640, height: 480 }, getScrollElement: () => viewport.current,
    useAnimationFrameWithResizeObserver: true,
    estimateSize: () => wordWrap ? 34 : 19, overscan: jumping ? 4 : 8, enabled: virtual, scrollMargin: offset,
  });
  useLayoutEffect(() => {
    if (!virtual || !viewport.current || !content.current) return;
    const host = viewport.current;
    const body = content.current;
    let width = host.clientWidth;
    const sync = () => {
      setOffset(Math.round(body.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop));
      if (host.clientWidth !== width) {
        width = host.clientWidth;
        list.measure();
        body.querySelectorAll<HTMLDivElement>('[data-index]').forEach(el => list.measureElement(el));
      }
    };
    sync();
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        sync();
      });
    });
    observer.observe(host);
    if (body.previousElementSibling) observer.observe(body.previousElementSibling);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [list, virtual, layout, wordWrap, rows]);
  useEffect(() => {
    const host = viewport.current;
    if (!host || !virtual) return;
    function jump(e: Event) {
      const target = (e as CustomEvent<number>).detail;
      let hunk = -1;
      const index = rows.findIndex(row => 'header' in row && ++hunk === target);
      if (index >= 0) list.scrollToIndex(index, { align: 'center' });
    }
    host.addEventListener('wa-diff:scroll-hunk', jump);
    return () => host.removeEventListener('wa-diff:scroll-hunk', jump);
  }, [rows, list, virtual]);
  useEffect(() => { onRenderReady?.(); }, [onRenderReady, file.diffSha256, layout]);

  function cell(side: Side, line?: DiffLine) {
    if (!line) return <div className="blame-side" />;
    const number = side === 'old' ? line.oldLine : line.newLine;
    const source = side === 'old' ? old : next;
    const info = number != null ? source.byLine.get(number) : undefined;
    const label = status === 'untracked' ? '未跟踪文件'
      : working && side === 'new' && (status === 'added' || line.kind === 'add') ? zhCN.uncommittedLine
      : undefined;
    const selected = selection?.side === side && number != null &&
      number >= Math.min(selection.anchor, selection.end) && number <= Math.max(selection.anchor, selection.end);
    function choose(shift: boolean) {
      if (!onSelectLineRange || number == null) return;
      const start = shift && selection?.side === side ? selection.anchor : number;
      const lo = Math.min(number, start);
      const hi = Math.max(number, start);
      const snippet: string[] = [];
      for (const row of rows) {
        if ('header' in row) continue;
        const item = side === 'old' ? row.old : row.next;
        const n = side === 'old' ? item?.oldLine : item?.newLine;
        if (item && n != null && n >= lo && n <= hi) snippet.push(item.content);
      }
      select({ side, anchor: start, end: number });
      onSelectLineRange(side, lo, hi, snippet.join('\n'));
    }
    return <div className="blame-side" data-kind={line.kind} data-side={side} data-line-number={number}
      data-selected={selected} onClick={e => choose(e.shiftKey)}>
      <BlameCell line={info} label={label} inspect={inspect} />
      {(layout === 'unified' || side === 'old') && <span className="blame-number">{line.oldLine}</span>}
      {(layout === 'unified' || side === 'new') && <span className="blame-number">{line.newLine}</span>}
      <code><span className="blame-source">{jumping && list.isScrolling
        ? displayText(line.content, showWhitespace)
        : <Source path={path} text={line.content} spaces={showWhitespace} />}</span></code>
    </div>;
  }

  function renderRow(index: number) {
    const row = rows[index];
    if ('header' in row) return <div className="blame-header" data-line-kind="hunk" data-hunk-index={row.hunk?.index}>
      {row.hunk && renderHunkControls?.(row.hunk)}
      <span title={row.header}>{row.header}</span>
    </div>;
    return <div className="blame-line" data-layout={layout}>
      {layout === 'split' ? <>{cell('old', row.old)}{cell('new', row.next)}</>
        : row.next ? cell('new', row.next) : cell('old', row.old)}
    </div>;
  }

  const width = useMemo(() => {
    if (wordWrap) return undefined;
    // Measure in the actual code font. Counting Chinese characters as two
    // monospace columns can scroll the final character completely out of view.
    const ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (ctx) {
      const family = window.getComputedStyle(document.documentElement).getPropertyValue('--font-mono');
      ctx.font = '12px ' + (family || 'monospace');
    }
    const measure = (text: string) => ctx?.measureText(text).width ?? text.length * 8;
    const tab = measure('    ') || 32;
    let longest = 0;
    for (const row of rows) {
      if ('header' in row) continue;
      for (const line of row.old === row.next ? [row.old] : [row.old, row.next]) {
        if (!line) continue;
        let length = 0;
        const parts = line.content.split('\t');
        for (const [index, part] of parts.entries()) {
          if (index) length = showWhitespace ? length + tab : (Math.floor(length / tab) + 1) * tab;
          length += measure(part);
        }
        longest = Math.max(longest, length);
      }
    }
    // The shared scrollbar only needs to pan one side's code. The other
    // side moves the same distance without pushing either gutter off screen.
    const otherSide = layout === 'split' ? '50cqi' : '0px';
    const numberColumns = layout === 'split' ? 1 : 2;
    return `calc(${otherSide} + var(--gutter) + ${numberColumns} * var(--numbers) + ${Math.ceil(longest) + 16}px)`;
  }, [rows, wordWrap, layout, showWhitespace]);

  useLayoutEffect(() => {
    const host = viewport.current;
    if (host && wordWrap) {
      host.scrollLeft = 0;
      host.style.removeProperty('--blame-x');
    }
  }, [wordWrap]);

  // Virtualize only the window, keeping adjacent rows in normal flow.
  // Wrapped code and controls can grow between ResizeObserver deliveries.
  const items = virtual ? list.getVirtualItems() : [];
  const paddingTop = items.length ? Math.max(0, items[0].start - offset) : 0;
  const useRail = virtual && wordWrap;
  const body = <div ref={viewport} data-testid="blame-diff-renderer" data-layout={layout}
    data-scroll={flow ? 'flow' : continuous ? 'bounded' : 'single'} data-wrap={!!wordWrap}
    data-compact={!!compactBlame} className={['blame-viewport', className].filter(Boolean).join(' ')}
    style={useRail ? { flex: 1, scrollbarWidth: 'none' } : style}
    onScroll={wordWrap ? undefined : event => {
      const host = event.currentTarget;
      host.style.setProperty('--blame-x', -host.scrollLeft + 'px');
    }}>
    <div className="blame-track" style={{ width }}>
      <div className="blame-sheet">
        <div>
          {status === 'conflicted' && <div className="blame-notice">冲突文件暂不显示 Blame</div>}
          <Notice {...old} side="旧版" />
          <Notice {...next} side="新版" />
          {mixed && renderHunkControls && file.hunks.map(hunk =>
            <div key={hunk.index + ':' + hunk.staged}>{renderHunkControls(hunk)}</div>)}
          {!rows.length && <div className="blame-notice">暂无文本差异。</div>}
        </div>
        <div className="blame-rows" ref={content} style={{ height: virtual ? list.getTotalSize() : undefined }}>
          {virtual ? (
            <div style={{ position: 'absolute', top: paddingTop, width: '100%' }}>
              {items.map(item => (
                <div key={item.key} data-index={item.index} ref={list.measureElement}>
                  {renderRow(item.index)}
                </div>
              ))}
            </div>
          ) : rows.map((_, i) => <div key={i}>{renderRow(i)}</div>)}
        </div>
      </div>
    </div>
    {popover && <CommitBlamePopover {...popover} onInspectCommit={onInspectCommit} close={close} />}
  </div>;
  return useRail
    ? <DiffScrollFrame style={{ height: continuous ? '75vh' : '100%', ...style }}
        onEdge={edge => {
          // Scroll by logical edge so a late measurement cannot leave the
          // viewport at the old estimate. New commands supersede old ones.
          if (edge === 'end') list.scrollToEnd();
          else list.scrollToOffset(0);
        }}>{body}</DiffScrollFrame>
    : body;
}
