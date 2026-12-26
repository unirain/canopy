import type {
  Annotation,
  DiffFileEntry,
  DiffHunk,
  DiffScope,
  WorktreeSummary,
} from './ipc';

export type ActiveWorkbenchMode =
  | 'all_dirty'
  | 'diff'
  | 'graph'
  | 'files'
  | 'prototype';

export type DiffViewLayout = 'split' | 'unified';

export interface ReviewOverlaySlotProps {
  file: DiffFileEntry;
  scopeKey: string;
  annotations: Annotation[];
  onRefreshRequested?: () => void;
}

export interface HunkStageControlsProps {
  file: DiffFileEntry;
  hunk: DiffHunk;
  onMutated?: () => void;
}

export interface FilesBlameSlotProps {
  worktree: WorktreeSummary;
  initialFilePath?: string;
  mode: 'files_tab' | 'blame_drawer' | 'history_drawer';
  lineRange?: { start: number; end: number };
  onInspectCommit: (sha: string) => void;
  onClose?: () => void;
}

export interface InlineEditSlotProps {
  file: DiffFileEntry;
  layout: DiffViewLayout;
  onSaved: () => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

export interface GitOpsOverlaysProps {
  worktree: WorktreeSummary | null;
  activeFile?: DiffFileEntry | null;
  onMutated: () => void;
  onOpenCommitDrawer: () => void;
}

export interface DiffWorkbenchProps {
  mode: ActiveWorkbenchMode;
  worktree: WorktreeSummary | null;
  allDirtyFiles?: DiffFileEntry[];
  scope: DiffScope;
  onScopeChange: (scope: DiffScope) => void;
  onModeChange: (mode: ActiveWorkbenchMode) => void;
  onRequestRefresh: () => void;
}
