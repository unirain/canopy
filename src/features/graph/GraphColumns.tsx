import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';

const columns = [
  { key: 'refs', label: '分支 / Tag', at: 0, min: 72, max: 520 },
  { key: 'lanes', label: '图', at: 0, min: 36, max: 480 },
  { key: 'message', label: '提交信息', at: 0, min: 96, max: 2400 },
  { key: 'author', label: '作者', at: 390, min: 56, max: 400 },
  { key: 'changes', label: '改动', at: 468, min: 64, max: 240 },
  { key: 'date', label: '提交时间', at: 620, min: 80, max: 320 },
  { key: 'sha', label: 'SHA', at: 740, min: 52, max: 540 },
] as const;
type Column = typeof columns[number];
type Widths = Partial<Record<Column['key'], number>>;
type Drag = { column: Column; pointer: number; x: number; start: number; value: number };

const storageKey = 'wa-diff:graph-column-widths:v1';
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

function savedWidths(): Widths {
  const result: Widths = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const { key, min, max } of columns) {
      if (Number.isFinite(saved?.[key])) result[key] = clamp(saved[key], min, max);
    }
  } catch { /* Settings are optional in a restricted WebView. */ }
  return result;
}

// The header and every virtualized row share one set of pixel tracks. Fit the
// default layout to the pane; explicit widths may extend past its right edge.
export function useGraphColumns(pane: number, naturalLanes: number) {
  const [saved, setSaved] = useState(savedWidths);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Widths>({});
  const custom = { ...saved, ...preview };
  const visible = columns.filter(c => c.at <= pane);
  const padding = pane < 390 ? 12 : 20;
  const defaults = {
    refs: clamp(pane * .13, 72, 144),
    lanes: Math.min(naturalLanes, clamp((pane - padding) * .075, 36, 168)),
    author: clamp(pane * .1, 64, 120),
    changes: clamp(pane * .08, 64, 84),
    date: 116,
    sha: 65,
    message: 0,
  };
  // Resizing a column after the message must not move its own left edge.
  const occupied = visible.reduce((sum, { key }) => sum + defaults[key], padding);
  // Dense merge histories should still fit without scrolling until a user
  // explicitly widens a column.
  const space = pane - occupied;
  defaults.lanes -= Math.max(0, 96 - space);
  defaults.message = Math.max(96, space);
  const widths = { ...defaults, ...custom };
  const style = {
    '--graph-tracks': visible.map(c => widths[c.key] + 'px').join(' '),
    '--graph-sheet': visible.reduce((sum, c) => sum + widths[c.key], padding) + 'px',
  } as CSSProperties;

  function commit(key: Column['key'], width?: number) {
    const next = { ...saved };
    if (width == null) delete next[key];
    else next[key] = width;
    setSaved(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep in-memory widths. */ }
  }

  function finish(event: PointerEvent, save: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    setPreview({});
    if (save && current.value !== current.start) commit(current.column.key, current.value);
  }

  const header = (
    <div className="graph-columns" role="row">
      {columns.map(column => {
        const { key, label, min, max } = column;
        const width = widths[key];
        return (
          <div key={key} className={'graph-' + key} role="columnheader" data-column={key}>
            <span className="wb-truncate">{label}</span>
            <span role="slider" tabIndex={0} className="graph-grip" data-testid={'graph-resize-' + key}
              aria-label={label + '列宽'} aria-valuemin={min} aria-valuemax={Math.max(width, max)}
              aria-valuenow={width} aria-valuetext={width + ' 像素'}
              title={'拖动调整「' + label + '」列宽，双击恢复默认宽度'}
              onDoubleClick={() => commit(key)}
              onKeyDown={event => {
                event.stopPropagation();
                if (event.key === 'Home') commit(key);
                else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  const step = event.shiftKey ? 32 : 8;
                  commit(key, clamp(width + (event.key === 'ArrowLeft' ? -step : step), min, max));
                } else return;
                event.preventDefault();
              }}
              onPointerDown={event => {
                if (event.button !== 0 || drag.current || !event.isPrimary) return;
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { column, pointer: event.pointerId, x: event.clientX, start: width, value: width };
              }}
              onPointerMove={event => {
                const current = drag.current;
                if (!current || current.pointer !== event.pointerId) return;
                const value = clamp(current.start + event.clientX - current.x, min, max);
                if (value === current.value) return;
                current.value = value;
                setPreview({ [key]: value });
              }}
              onPointerUp={event => finish(event, true)}
              onPointerCancel={event => finish(event, false)}
              onLostPointerCapture={event => finish(event, false)}
            />
          </div>
        );
      })}
    </div>
  );

  return { header, style, count: visible.length, shaWidth: widths.sha };
}
