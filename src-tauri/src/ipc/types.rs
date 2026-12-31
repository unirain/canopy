use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AppErrorCode {
    IndexLocked,
    HookRejected,
    MergeConflict,
    ExternalEditConflict,
    SymlinkReadOnly,
    AuthRequired,
    DirtyWorktreeBlocked,
    TrashFailed,
    RepoMissing,
    Timeout,
    NotImplemented,
    InvalidPath,
    GitError,
    IoError,
    StoreError,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvDiagnosticHints {
    pub shell: String,
    pub path_present: bool,
    pub ssh_auth_sock_present: bool,
    pub gnupg_home_present: bool,
    pub probe_duration_ms: u64,
    pub probe_timed_out: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirtyWorktreeSummary {
    pub worktree_path: String,
    pub uncommitted_count: usize,
    pub untracked_count: usize,
    pub unpushed_commits: usize,
    pub unmerged_commits: usize,
    pub is_main: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorExtra {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lock_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_hints: Option<EnvDiagnosticHints>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicted_files: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dirty_summary: Option<DirtyWorktreeSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: AppErrorCode,
    pub message: String,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub extra: Option<Box<AppErrorExtra>>,
}

impl AppError {
    pub fn new(code: AppErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            extra: None,
        }
    }

    pub fn with_extra(mut self, extra: AppErrorExtra) -> Self {
        self.extra = Some(Box::new(extra));
        self
    }

    pub fn extra_mut(&mut self) -> &mut AppErrorExtra {
        self.extra.get_or_insert_with(|| Box::new(AppErrorExtra::default()))
    }

    pub fn not_implemented(feature: &str) -> Self {
        Self::new(
            AppErrorCode::NotImplemented,
            format!("{feature} is not yet implemented"),
        )
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessRole {
    Main,
    WebkitWebcontent,
    WebkitNetworking,
    WebkitGpu,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessFootprintEntry {
    pub pid: i32,
    pub name: String,
    pub role: ProcessRole,
    pub phys_footprint_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttributionMethod {
    ResponsiblePid,
    FootprintCli,
    SelfOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryFootprintReport {
    pub total_phys_footprint_bytes: u64,
    pub total_mb: f64,
    pub attribution_method: AttributionMethod,
    pub processes: Vec<ProcessFootprintEntry>,
    pub captured_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommandLogEntry {
    pub id: String,
    pub timestamp: String,
    pub repo_path: String,
    pub args: Vec<String>,
    pub duration_ms: u64,
    pub exit_code: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stderr_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<AppErrorCode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSnapshot {
    pub recent_commands: Vec<GitCommandLogEntry>,
    pub watched_repo_count: usize,
    pub memory: MemoryFootprintReport,
    pub env_hints: EnvDiagnosticHints,
    pub log_dir: String,
    pub db_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRoot {
    pub id: String,
    pub path: String,
    pub label: String,
    pub added_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictKind {
    #[default]
    None,
    Merge,
    Revert,
    Stash,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictState {
    pub kind: ConflictKind,
    pub conflicted_files: Vec<String>,
    pub ready_to_complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prepared_message: Option<String>,
    pub can_abort: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSummary {
    pub id: String,
    pub repo_id: String,
    pub repo_common_git_dir: String,
    pub repo_name: String,
    pub name: String,
    pub path: String,
    pub is_main: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_short_sha: Option<String>,
    pub detached: bool,
    pub unborn: bool,
    pub dirty_file_count: usize,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub insertions: usize,
    pub deletions: usize,
    pub ahead: usize,
    pub behind: usize,
    pub open_note_count: usize,
    pub outdated_note_count: usize,
    pub conflict_state: ConflictState,
    pub missing_on_disk: bool,
    pub is_local_volume: bool,
    pub manual_refresh_only: bool,
    pub has_submodules: bool,
    pub last_refreshed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoGroup {
    pub id: String,
    pub common_git_dir: String,
    pub name: String,
    pub root_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_id: Option<String>,
    pub worktrees: Vec<WorktreeSummary>,
    pub missing_on_disk: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub roots: Vec<WorkspaceRoot>,
    pub repos: Vec<RepoGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_editor_id: Option<String>,
    pub scanned_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiffScope {
    Uncommitted,
    #[serde(rename_all = "camelCase")]
    BranchBase { base_ref: String },
    Commit { sha: String },
    #[serde(rename_all = "camelCase")]
    Range { from_sha: String, to_sha: String },
    #[serde(rename_all = "camelCase")]
    Refs { ref_a: String, ref_b: String },
}

impl DiffScope {
    pub fn canonical_key(&self) -> String {
        match self {
            DiffScope::Uncommitted => "uncommitted".to_string(),
            DiffScope::BranchBase { base_ref } => format!("branch_base:{base_ref}"),
            DiffScope::Commit { sha } => format!("commit:{sha}"),
            DiffScope::Range { from_sha, to_sha } => format!("range:{from_sha}..{to_sha}"),
            DiffScope::Refs { ref_a, ref_b } => format!("refs:{ref_a}..{ref_b}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffFileKind {
    Text,
    Large,
    Minified,
    Binary,
    Image,
    Symlink,
    Lfs,
    Submodule,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffChangeStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
    Submodule,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_line: Option<usize>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub index: usize,
    pub header: String,
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub lines: Vec<DiffLine>,
    pub staged: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewedStatus {
    Unviewed,
    Viewed,
    Stale,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffFileEntry {
    pub repo_id: String,
    pub repo_common_git_dir: String,
    pub repo_name: String,
    pub worktree_id: String,
    pub worktree_path: String,
    pub worktree_name: String,
    pub branch_or_sha: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: DiffChangeStatus,
    pub kind: DiffFileKind,
    pub staged: bool,
    pub unstaged: bool,
    pub insertions: usize,
    pub deletions: usize,
    pub byte_size: u64,
    pub line_count: usize,
    pub diff_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_content: Option<String>,
    pub hunks: Vec<DiffHunk>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symlink_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submodule_status: Option<String>,
    pub viewed_status: ViewedStatus,
    pub editable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetailMeta {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed_at: Option<i64>,
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffBundle {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_meta: Option<CommitDetailMeta>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub untracked_dirs: Vec<String>,
    pub scope_key: String,
    pub files: Vec<DiffFileEntry>,
    pub total_insertions: usize,
    pub total_deletions: usize,
    pub viewed_count: usize,
    pub total_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewedRecord {
    pub repo_common_git_dir: String,
    pub worktree_path: String,
    pub scope_key: String,
    pub file_path: String,
    pub diff_sha256: String,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub repo_common_git_dir: String,
    pub repo_name: String,
    pub worktree_path: String,
    pub worktree_name: String,
    pub branch_or_sha: String,
    pub scope_key: String,
    pub file_path: String,
    pub side: String,
    pub start_line: usize,
    pub end_line: usize,
    pub snippet_text: String,
    pub snippet_hash: String,
    pub body_markdown: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAnnotationInput {
    pub repo_common_git_dir: String,
    pub repo_name: String,
    pub worktree_path: String,
    pub worktree_name: String,
    pub branch_or_sha: String,
    pub scope_key: String,
    pub file_path: String,
    pub side: String,
    pub start_line: usize,
    pub end_line: usize,
    pub snippet_text: String,
    pub body_markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAnnotationsResult {
    pub markdown: String,
    pub repo_count: usize,
    pub file_count: usize,
    pub note_count: usize,
    pub copied_to_clipboard: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditor {
    pub id: String,
    pub name: String,
    pub app_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli_path: Option<String>,
    pub kind: String,
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub index: usize,
    pub ref_name: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub head_sha: String,
    pub merged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphChanges {
    pub insertions: usize,
    pub deletions: usize,
    pub files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitGraphNode {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<GraphChanges>,
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub subject: String,
    pub refs: Vec<String>,
    pub worktree_names: Vec<String>,
    pub is_head: bool,
    pub is_wip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitGraphPage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    pub nodes: Vec<CommitGraphNode>,
    pub has_more: bool,
    pub next_skip: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitGraphFilter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    pub skip: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line_number: usize,
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub timestamp: i64,
    pub summary: String,
    pub is_uncommitted: bool,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlameEmptyReason {
    Untracked,
    Missing,
    EmptyFile,
    UnbornHead,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum DiffBlameOutcome {
    Loaded {
        lines: Vec<BlameLine>,
        is_shallow: bool,
        has_shallow_boundary: bool,
    },
    NeedsManualLoad {
        line_count: usize,
        byte_size: u64,
    },
    BlockedTooLarge {
        line_count: Option<usize>,
        byte_size: u64,
    },
    Empty {
        reason: BlameEmptyReason,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryEntry {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub timestamp: i64,
    pub subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineEditSession {
    pub worktree_path: String,
    pub file_path: String,
    pub content: String,
    pub line_ending: String,
    pub dev: u64,
    pub ino: u64,
    pub mtime_ns: i128,
    pub byte_size: u64,
    pub content_sha256: String,
    pub has_staged_hunks: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineEditSaveRequest {
    pub worktree_path: String,
    pub file_path: String,
    pub content: String,
    pub line_ending: String,
    pub expected_dev: u64,
    pub expected_ino: u64,
    pub expected_mtime_ns: i128,
    pub expected_byte_size: u64,
    pub expected_content_sha256: String,
    pub force_overwrite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchResult {
    pub cold_start_ms: u64,
    pub refresh_ms: u64,
    pub memory: MemoryFootprintReport,
    pub repo_count: usize,
    pub worktree_count: usize,
    pub dirty_repo_count: usize,
}
