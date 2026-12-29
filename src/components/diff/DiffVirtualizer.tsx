import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import { Virtualizer } from '@pierre/diffs/react';
import './DiffVirtualizer.css';

// WebKit stalls on the first scroll when it creates an overlay scrollbar for a
// large virtual surface. Keep native scrolling and use a separate narrow rail.
// Scroll position is intentionally independent of React and the diff cache.
export function DiffVirtualizer({ style = {}, ...props }: ComponentProps<typeof Virtualizer>) {
  const host = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const viewport = host.current?.firstElementChild;
    const slider = rail.current;
    if (!(viewport instanceof HTMLElement) || !slider) return;

    const sync = () => {
      const { clientHeight, scrollHeight, scrollTop } = viewport;
      const max = Math.max(0, scrollHeight - clientHeight);
      slider.hidden = !max;
      slider.max = String(max);
      slider.value = String(scrollTop);
      slider.setAttribute('aria-valuetext', max ? Math.round(scrollTop * 100 / max) + '%' : '0%');
      const size = Math.max(24, clientHeight * clientHeight / (scrollHeight || 1));
      slider.style.setProperty('--thumb-size', Math.round(size) + 'px');
    };
    const move = () => { viewport.scrollTop = slider.valueAsNumber; };
    const resize = new ResizeObserver(sync);
    resize.observe(viewport);
    if (viewport.firstElementChild) resize.observe(viewport.firstElementChild);
    viewport.addEventListener('scroll', sync, { passive: true });
    slider.addEventListener('input', move);
    sync();
    return () => {
      resize.disconnect();
      slider.removeEventListener('input', move);
      viewport.removeEventListener('scroll', sync);
    };
  }, []);

  const { height, width, flex, ...viewportStyle } = style;
  return (
    <div ref={host} className="diff-viewport" style={{ flex, height, width }}>
      <Virtualizer {...props} style={{ ...viewportStyle, height: '100%', scrollbarWidth: 'none' }} />
      <input ref={rail} className="diff-scroll-rail" type="range" aria-label="滚动 Diff"
        aria-orientation="vertical" hidden min={0} defaultValue={0} />
    </div>
  );
}
