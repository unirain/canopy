import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type ComponentProps } from 'react';
import { Virtualizer } from '@pierre/diffs/react';
import './DiffVirtualizer.css';

// WebKit stalls on the first scroll when it creates an overlay scrollbar for a
// large virtual surface. Keep native scrolling and use a separate narrow rail.
// Scroll position is intentionally independent of React and the diff cache.
export function DiffScrollFrame({ style, children, onEdge }: {
  style?: CSSProperties;
  children: ReactNode;
  onEdge?: (edge: 'start' | 'end') => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const viewport = host.current?.firstElementChild;
    const slider = rail.current;
    if (!(viewport instanceof HTMLElement) || !slider) return;

    const position = () => {
      slider.value = String(viewport.scrollTop);
    };
    const sync = () => {
      const { clientHeight, scrollHeight } = viewport;
      const max = Math.max(0, scrollHeight - clientHeight);
      // Keep the column width constant: toggling display from a ResizeObserver
      // would resize the same wrapping code surface being observed.
      slider.style.visibility = max ? 'visible' : 'hidden';
      slider.max = String(max);
      position();
      const size = Math.max(24, clientHeight * clientHeight / (scrollHeight || 1));
      slider.style.setProperty('--thumb-size', Math.round(size) + 'px');
    };
    const move = () => { viewport.scrollTop = slider.valueAsNumber; };
    // Never change rail styles or geometry during ResizeObserver delivery.
    let frame: number | undefined;
    const resize = new ResizeObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        sync();
      });
    });
    resize.observe(viewport);
    if (viewport.firstElementChild) resize.observe(viewport.firstElementChild);
    viewport.addEventListener('scroll', position, { passive: true });
    slider.addEventListener('input', move);
    sync();
    return () => {
      resize.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      slider.removeEventListener('input', move);
      viewport.removeEventListener('scroll', position);
    };
  }, []);

  return (
    <div ref={host} className="diff-viewport" style={style}>
      {children}
      <input ref={rail} className="diff-scroll-rail" type="range" aria-label="滚动 Diff"
        aria-orientation="vertical" min={0} defaultValue={0}
        onKeyDown={event => {
          if (!onEdge || (event.key !== 'End' && event.key !== 'Home')) return;
          event.preventDefault();
          event.stopPropagation();
          onEdge(event.key === 'End' ? 'end' : 'start');
        }} />
    </div>
  );
}

export function DiffVirtualizer({ style = {}, ...props }: ComponentProps<typeof Virtualizer>) {
  const { height, width, flex, ...viewportStyle } = style;
  return (
    <DiffScrollFrame style={{ flex, height, width }}>
      <Virtualizer {...props} style={{ ...viewportStyle, minWidth: 0, flex: 1, height: '100%', scrollbarWidth: 'none' }} />
    </DiffScrollFrame>
  );
}
