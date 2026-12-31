import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BlameLine } from '../../types/ipc';
import { zhCN } from '../../i18n/zhCN';

export function CommitBlamePopover({ line, anchor, onInspectCommit, close }: {
  line: BlameLine;
  anchor: HTMLElement;
  onInspectCommit?: (sha: string) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState('');
  const box = anchor.getBoundingClientRect();
  useEffect(() => {
    function outside(event: Event) {
      if (!ref.current?.contains(event.target as Node)) close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        anchor.focus({ preventScroll: true });
      }
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor, close]);
  return createPortal(
    <div className="blame-popover" role="dialog" aria-label="行提交详情" ref={ref}
      data-testid="commit-blame-popover"
      style={{ left: Math.max(8, Math.min(box.left, window.innerWidth - 360)),
        ...(box.bottom + 312 <= window.innerHeight ? { top: box.bottom + 4 }
          : { bottom: window.innerHeight - box.top + 4 }) }}>
      <strong>{line.summary}</strong>
      <span>{line.author} · {new Date(line.timestamp * 1000).toLocaleString('zh-CN')}</span>
      <code>{line.sha}</code>
      <footer>
        <button className="wb-button" onClick={async () => {
          try { await navigator.clipboard.writeText(line.sha); setCopied('已复制'); }
          catch { setCopied('复制失败，请手动复制'); }
        }}>{copied || '复制 SHA'}</button>
        {onInspectCommit && <button className="wb-button" onClick={() => {
          close();
          onInspectCommit(line.sha);
        }}>{zhCN.inspectCommit}</button>}
      </footer>
    </div>, anchor.closest('dialog') ?? document.body);
}
