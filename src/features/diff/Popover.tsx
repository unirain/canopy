import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// Menu anchors may be inside a scroller or clipped card. Place their menus in
// viewport space, and dismiss them when the anchor scrolls out of position.
export function Popover({ anchor, align = 'start', onClose, children, label, panel }: {
  anchor: HTMLElement;
  align?: 'start' | 'end';
  onClose: () => void;
  children: ReactNode;
  label: string;
  panel?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const element = ref.current!;
    const update = () => {
      const box = anchor.getBoundingClientRect();
      const left = align === 'start' ? box.left : box.right - element.offsetWidth;
      const top = box.bottom + 6 + element.offsetHeight <= window.innerHeight - 8
        ? box.bottom + 6 : box.top - 6 - element.offsetHeight;
      setPosition((prev) => {
        const x = Math.max(8, Math.min(left, window.innerWidth - 8 - element.offsetWidth));
        const y = Math.max(8, top);
        return prev.left === x && prev.top === y ? prev : { left: x, top: y };
      });
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [anchor, align]);

  useLayoutEffect(() => {
    const outside = (event: Event) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
      anchor.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [onClose, anchor]);

  return createPortal(
    <div ref={ref} className={panel ? 'wb-popover' : 'wb-popover wb-menu'} role="dialog"
      aria-label={label} style={position} onClick={(event) => event.stopPropagation()}>
      {children}
    </div>, document.body
  );
}
