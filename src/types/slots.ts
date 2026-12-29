import type {
  Annotation,
  IntakePreview,
  IntakeParentChoice,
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
  hideConflictBanner?: boolean;
  worktree: WorktreeSummary | null;
  activeFile?: DiffFileEntry | null;
  onMutated: () => void;
  onOpenCommitDrawer: () => void;
}

export interface DiffWorkbenchProps {
  hideInternalTopbar?: boolean;
  mode: ActiveWorkbenchMode;
  worktree: WorktreeSummary | null;
  allDirtyFiles?: DiffFileEntry[];
  scope: DiffScope;
  onScopeChange: (scope: DiffScope) => void;
  onModeChange: (mode: ActiveWorkbenchMode) => void;
  onRequestRefresh: () => void;
}

export const WA_DIFF_CREATE_ANNOTATION_EVENT = 'wa-diff:create-annotation';

export interface WorkbenchTopbarProps extends Pick<DiffWorkbenchProps,
  'mode' | 'worktree' | 'scope' | 'onScopeChange' | 'onModeChange' | 'onRequestRefresh'> {
  onToggleNotes: () => void;
  openNoteCount: number;
  notesOpen?: boolean;
  onSelectWorktree: (id: string) => void;
}

export type PreferencesTab = 'repos' | 'editor' | 'diagnostics';

export interface PreferencesModalProps {
  initialTab: PreferencesTab;
  onClose: () => void;
}

export interface IntakeConfirmSheetProps {
  preview: IntakePreview;
  onConfirm: (choices: IntakeParentChoice[]) => void;
  onCancel: () => void;
  busy?: boolean;
}

export interface EmbeddedCommitBoxProps {
  worktree: WorktreeSummary;
  onMutated: () => void;
}
