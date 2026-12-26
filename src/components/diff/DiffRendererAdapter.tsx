import type { DiffFileEntry } from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';

export interface DiffRendererAdapterProps {
  file: DiffFileEntry;
  layout: DiffViewLayout;
  showWhitespace?: boolean;
  wordWrap?: boolean;
  collapseUnchanged?: boolean;
  onSelectLineRange?: (side: 'old' | 'new', startLine: number, endLine: number, snippet: string) => void;
}

export function DiffRendererAdapter({ file, layout }: DiffRendererAdapterProps) {
  return (
    <div data-testid="diff-renderer-stub" data-layout={layout} className="mono" style={{ padding: 12 }}>
      {file.path} (+{file.insertions}/-{file.deletions})
    </div>
  );
}
