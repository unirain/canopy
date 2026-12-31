export type AppErrorCode =
  | 'INDEX_LOCKED'
  | 'HOOK_REJECTED'
  | 'MERGE_CONFLICT'
  | 'EXTERNAL_EDIT_CONFLICT'
  | 'SYMLINK_READ_ONLY'
  | 'AUTH_REQUIRED'
  | 'DIRTY_WORKTREE_BLOCKED'
  | 'TRASH_FAILED'
  | 'REPO_MISSING'
  | 'TIMEOUT'
  | 'NOT_IMPLEMENTED'
  | 'INVALID_PATH'
  | 'GIT_ERROR'
  | 'IO_ERROR'
  | 'STORE_ERROR';

export interface EnvDiagnosticHints {
  shell: string;
  pathPresent: boolean;
  sshAuthSockPresent: boolean;
  gnupgHomePresent: boolean;
  probeDurationMs: number;
  probeTimedOut: boolean;
}

export interface DirtyWorktreeSummary {
  worktreePath: string;
  uncommittedCount: number;
  untrackedCount: number;
  unpushedCommits: number;
  unmergedCommits: number;
  isMain: boolean;
}

export interface AppError {
  code: AppErrorCode;
  message: string;
  details?: string;
  lockPath?: string;
  envHints?: EnvDiagnosticHints;
  stderr?: string;
  stdout?: string;
  conflictedFiles?: string[];
  dirtySummary?: DirtyWorktreeSummary;
}

export interface ProcessFootprintEntry {
  pid: number;
  name: string;
  role: 'main' | 'webkit_webcontent' | 'webkit_networking' | 'webkit_gpu' | 'other';
  physFootprintBytes: number;
}

export interface MemoryFootprintReport {
  totalPhysFootprintBytes: number;
  totalMb: number;
  attributionMethod: 'responsible_pid' | 'footprint_cli' | 'self_only';
  processes: ProcessFootprintEntry[];
  capturedAt: string;
}

export interface GitCommandLogEntry {
  id: string;
  timestamp: string;
  repoPath: string;
  args: string[];
  durationMs: number;
  exitCode: number;
  stderrPreview?: string;
  errorCode?: AppErrorCode;
}

export interface DiagnosticsSnapshot {
  recentCommands: GitCommandLogEntry[];
  watchedRepoCount: number;
  memory: MemoryFootprintReport;
  envHints: EnvDiagnosticHints;
  logDir: string;
  dbPath: string;
}

export interface WorkspaceRoot {
  id: string;
  path: string;
  label: string;
  addedAt: string;
}

export type ConflictKind = 'none' | 'merge' | 'revert' | 'stash';

export interface ConflictState {
  kind: ConflictKind;
  conflictedFiles: string[];
  readyToComplete: boolean;
  preparedMessage?: string;
  canAbort: boolean;
}

export interface WorktreeSummary {
  id: string;
  repoId: string;
  repoCommonGitDir: string;
  repoName: string;
  name: string;
  path: string;
  isMain: boolean;
  branch?: string;
  headShortSha?: string;
  detached: boolean;
  unborn: boolean;
  dirtyFileCount: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  insertions: number;
  deletions: number;
  ahead: number;
  behind: number;
  openNoteCount: number;
  outdatedNoteCount: number;
  conflictState: ConflictState;
  missingOnDisk: boolean;
  isLocalVolume: boolean;
  manualRefreshOnly: boolean;
  hasSubmodules: boolean;
  lastRefreshedAt: string;
}

export interface RepoGroup {
  id: string;
  commonGitDir: string;
  name: string;
  rootPath: string;
  rootId?: string;
  worktrees: WorktreeSummary[];
  missingOnDisk: boolean;
}

export interface WorkspaceSnapshot {
  roots: WorkspaceRoot[];
  repos: RepoGroup[];
  defaultEditorId?: string;
  scannedAt: string;
}

export type DiffScope =
  | { kind: 'uncommitted' }
  | { kind: 'branch_base'; baseRef: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'range'; fromSha: string; toSha: string }
  | { kind: 'refs'; refA: string; refB: string };

export type DiffFileKind =
  | 'text'
  | 'large'
  | 'minified'
  | 'binary'
  | 'image'
  | 'symlink'
  | 'lfs'
  | 'submodule';

export type DiffChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'
  | 'submodule';

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface DiffHunk {
  index: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  staged: boolean;
}

export interface DiffFileEntry {
  repoId: string;
  repoCommonGitDir: string;
  repoName: string;
  worktreeId: string;
  worktreePath: string;
  worktreeName: string;
  branchOrSha: string;
  path: string;
  oldPath?: string;
  status: DiffChangeStatus;
  kind: DiffFileKind;
  staged: boolean;
  unstaged: boolean;
  insertions: number;
  deletions: number;
  byteSize: number;
  lineCount: number;
  diffSha256: string;
  patchText?: string;
  oldContent?: string;
  newContent?: string;
  hunks: DiffHunk[];
  symlinkTarget?: string;
  submoduleStatus?: string;
  viewedStatus: 'unviewed' | 'viewed' | 'stale';
  editable: boolean;
  readOnlyReason?: string;
}

export interface CommitDetailMeta {
  committedAt?: number;
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  timestamp: number;
  subject: string;
  body: string;
}

export type DiffBlameOutcome =
  | { kind: 'loaded'; lines: BlameLine[]; isShallow: boolean; hasShallowBoundary: boolean }
  | { kind: 'needs_manual_load'; lineCount: number; byteSize: number }
  | { kind: 'blocked_too_large'; lineCount?: number | null; byteSize: number }
  | { kind: 'empty'; reason: 'untracked' | 'missing' | 'empty_file' | 'unborn_head' };

export interface DiffBundle {
  oldRef?: string | null;
  newRef?: string | null;
  commitMeta?: CommitDetailMeta | null;
  untrackedDirs?: string[];
  scopeKey: string;
  files: DiffFileEntry[];
  totalInsertions: number;
  totalDeletions: number;
  viewedCount: number;
  totalFiles: number;
}

export interface ViewedRecord {
  repoCommonGitDir: string;
  worktreePath: string;
  scopeKey: string;
  filePath: string;
  diffSha256: string;
  status: 'viewed' | 'stale';
  updatedAt: string;
}

export interface Annotation {
  id: string;
  repoCommonGitDir: string;
  repoName: string;
  worktreePath: string;
  worktreeName: string;
  branchOrSha: string;
  scopeKey: string;
  filePath: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  snippetText: string;
  snippetHash: string;
  bodyMarkdown: string;
  status: 'open' | 'outdated' | 'resolved';
  createdAt: string;
  updatedAt: string;
}

export interface CreateAnnotationInput {
  repoCommonGitDir: string;
  repoName: string;
  worktreePath: string;
  worktreeName: string;
  branchOrSha: string;
  scopeKey: string;
  filePath: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  snippetText: string;
  bodyMarkdown: string;
}

export interface ExportAnnotationsResult {
  markdown: string;
  repoCount: number;
  fileCount: number;
  noteCount: number;
  copiedToClipboard: boolean;
}

export interface ExternalEditor {
  id: string;
  name: string;
  appPath: string;
  cliPath?: string;
  kind: 'editor' | 'terminal' | 'finder';
  available: boolean;
}

export interface StashEntry {
  index: number;
  refName: string;
  message: string;
  branch?: string;
  createdAt: string;
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  headSha: string;
  merged: boolean;
}

export interface CommitGraphNode {
  committedAt?: number;
  changes?: { insertions: number; deletions: number; files: number };
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  timestamp: number;
  subject: string;
  refs: string[];
  worktreeNames: string[];
  isHead: boolean;
  isWip: boolean;
}

export interface CommitGraphPage {
  tags?: string[];
  nodes: CommitGraphNode[];
  hasMore: boolean;
  nextSkip: number;
}

export interface CommitGraphFilter {
  since?: number;
  until?: number;
  branch?: string;
  author?: string;
  message?: string;
  path?: string;
  worktreePath?: string;
  skip: number;
  limit: number;
}

export interface BlameLine {
  lineNumber: number;
  sha: string;
  shortSha: string;
  author: string;
  timestamp: number;
  summary: string;
  isUncommitted: boolean;
  content: string;
}

export interface FileHistoryEntry {
  sha: string;
  shortSha: string;
  author: string;
  timestamp: number;
  subject: string;
  oldPath?: string;
}

export interface InlineEditSession {
  worktreePath: string;
  filePath: string;
  content: string;
  lineEnding: 'lf' | 'crlf';
  dev: number;
  ino: number;
  mtimeNs: number;
  byteSize: number;
  contentSha256: string;
  hasStagedHunks: boolean;
  baseContent?: string;
}

export interface InlineEditSaveRequest {
  worktreePath: string;
  filePath: string;
  content: string;
  lineEnding: 'lf' | 'crlf';
  expectedDev: number;
  expectedIno: number;
  expectedMtimeNs: number;
  expectedByteSize: number;
  expectedContentSha256: string;
  forceOverwrite: boolean;
}

export interface BenchResult {
  coldStartMs: number;
  refreshMs: number;
  memory: MemoryFootprintReport;
  repoCount: number;
  worktreeCount: number;
  dirtyRepoCount: number;
}

export function canonicalScopeKey(scope: DiffScope): string {
  switch (scope.kind) {
    case 'uncommitted':
      return 'uncommitted';
    case 'branch_base':
      return `branch_base:${scope.baseRef}`;
    case 'commit':
      return `commit:${scope.sha}`;
    case 'range':
      return `range:${scope.fromSha}..${scope.toSha}`;
    case 'refs':
      return `refs:${scope.refA}..${scope.refB}`;
  }
}

export interface IntakeParentChoice {
  parentIndex: number;
  addAsRoot: boolean;
  selectedRepoIndices?: number[];
}

export interface IntakeCommitResult {
  snapshot: WorkspaceSnapshot;
  addedRepoIds: string[];
  addedRootIds: string[];
  focusWorktreeId?: string;
}

export interface SkippedItem { path: string; reason: string }

export interface IntakePreview {
  kind: 'needs_confirmation';
  intakeToken: string;
  expiresAt: string;
  autoCommittedRepoIds: string[];
  autoCommittedSnapshot?: WorkspaceSnapshot;
  parentCandidates: {
    path: string;
    name: string;
    repos: string[];
    worktreeCount: number;
    truncated: boolean;
  }[];
  skippedItems: SkippedItem[];
}

export type IntakeOutcome =
  | ({ kind: 'committed'; skippedItems: SkippedItem[] } & IntakeCommitResult)
  | IntakePreview
  | { kind: 'empty'; skippedItems: SkippedItem[] };

export type AppMenuAction = 'open_intake' | 'open_preferences' | 'open_diagnostics'
  | 'refresh_workspace' | 'toggle_dirty_filter' | 'browse_repo_files' | 'toggle_notes' | 'create_annotation';
