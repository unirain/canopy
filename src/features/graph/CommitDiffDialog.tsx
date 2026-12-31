import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft, ChevronRight, ChevronsDownUp, FileDiff, Maximize2, Minimize2, Pilcrow, WrapText, X,
} from 'lucide-react';
import { DiffRendererAdapter } from '../../components/diff/DiffRendererAdapter';
import { zhCN } from '../../i18n/zhCN';
import type { DiffBundle, DiffFileEntry, DiffScope } from '../../types/ipc';
import { patchUiPrefs, readUiPrefs } from '../../utils/uiPrefs';
import { FallbackCards } from '../diff/FallbackCards';
import { useDiffStore } from '../diff/diffStore';

interface CommitDiffDialogProps {
  bundle: DiffBundle;
  scope: DiffScope;
  files: DiffFileEntry[];
  active: number;
  onSelect: (index: number) => void;
  onClose: () => void;
  onInspect: (sha: string) => void;
}

export function CommitDiffDialog({ bundle, scope, files, active, onSelect, onClose, onInspect }: CommitDiffDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [maximized, setMaximized] = useState(false);
  const [blame, setBlame] = useState(() => readUiPrefs().commitDetailBlameEnabled);
  const layout = useDiffStore(state => state.layout);
  const wordWrap = useDiffStore(state => state.wordWrap);
  const showWhitespace = useDiffStore(state => state.showWhitespace);
  const collapseUnchanged = useDiffStore(state => state.collapseUnchanged);
  const { setLayout, toggleWordWrap, toggleShowWhitespace, toggleCollapseUnchanged } = useDiffStore.getState();
  const file = files[active];
  // Partially staged hunks use index coordinates. A read-only Diff shows the combined patch.
  const preview = useMemo(() => file.staged && file.unstaged && file.patchText
    ? { ...file, hunks: [] } : file, [file]);
  const path = file.oldPath ? file.oldPath + ' → ' + file.path : file.path;
  const resizeLabel = maximized ? '还原窗口' : '最大化';
  const revision = scope.kind === 'commit' ? scope.sha.slice(0, 8) : zhCN.uncommitted;

  useLayoutEffect(() => {
    const host = dialog.current!;
    host.showModal();
    return () => host.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} className="graph-diff-dialog" aria-label={'Diff · ' + path} aria-modal="true"
      data-testid="commit-diff-dialog" data-maximized={maximized}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right ||
            event.clientY < box.top || event.clientY > box.bottom) onClose();
      }}
      onKeyDown={event => {
        // Keep graph shortcuts from changing the underlying selection.
        event.stopPropagation();
        if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
        const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (step) {
          event.preventDefault();
          if (files[active + step]) onSelect(active + step);
        }
      }}>
      <header className="graph-diff-title">
        <FileDiff size={16} />
        <strong className="wb-truncate" title={path} aria-live="polite"><bdi>{path}</bdi></strong>
        <span className="graph-ins">+{file.insertions}</span><span className="graph-del">−{file.deletions}</span>
        <span className="mono">{revision}</span>
        <button className="wb-button" aria-label={zhCN.previousFile} title={zhCN.previousFile + ' (⌥←)'}
          data-testid="commit-diff-prev" disabled={active === 0} onClick={() => onSelect(active - 1)}>
          <ChevronLeft size={15} />
        </button>
        <span>{active + 1} / {files.length}</span>
        <button className="wb-button" aria-label={zhCN.nextFile} title={zhCN.nextFile + ' (⌥→)'}
          data-testid="commit-diff-next" disabled={active === files.length - 1} onClick={() => onSelect(active + 1)}>
          <ChevronRight size={15} />
        </button>
        <button className="wb-button" aria-label={resizeLabel} title={resizeLabel} onClick={() => setMaximized(!maximized)}>
          {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button className="wb-button" data-testid="commit-diff-close" title={zhCN.closeDiff + ' (Esc)'}
          aria-label={zhCN.closeDiff} onClick={onClose}><X size={16} /></button>
      </header>
      {preview.kind === 'text' && <div className="graph-diff-toolbar" role="group" aria-label="Diff 显示选项">
        <div className="wb-segment">
          <button type="button" data-testid="commit-detail-split"
            aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>Split</button>
          <button type="button" data-testid="commit-detail-unified"
            aria-pressed={layout === 'unified'} onClick={() => setLayout('unified')}>Unified</button>
        </div>
        <button type="button" className="wb-button" data-testid="commit-detail-wrap"
          title="自动换行" aria-label="自动换行" aria-pressed={wordWrap} onClick={toggleWordWrap}>
          <WrapText size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-whitespace"
          title="显示空白符" aria-label="显示空白符" aria-pressed={showWhitespace} onClick={toggleShowWhitespace}>
          <Pilcrow size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-collapse"
          title="折叠未改动上下文" aria-label="折叠未改动上下文"
          aria-pressed={collapseUnchanged} onClick={toggleCollapseUnchanged}>
          <ChevronsDownUp size={14} />
        </button>
        <button type="button" className="wb-button" data-testid="commit-detail-blame-toggle"
          title={zhCN.blame} aria-pressed={blame} onClick={() => {
            patchUiPrefs({ commitDetailBlameEnabled: !blame });
            setBlame(!blame);
          }}>Blame</button>
      </div>}
      <div className="graph-preview" data-testid="commit-detail-preview" key={preview.path}>
        {preview.kind === 'text'
          ? <DiffRendererAdapter file={preview} scope={scope} oldRef={bundle.oldRef} newRef={bundle.newRef}
              layout={layout} wordWrap={wordWrap} showWhitespace={showWhitespace} collapseUnchanged={collapseUnchanged}
              virtualized hideFileHeader blameEnabled={blame} compactBlame onInspectCommit={onInspect} />
          : <FallbackCards file={preview} />}
      </div>
    </dialog>, document.body
  );
}
