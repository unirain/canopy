use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use tokio::task::JoinSet;

use crate::diff::classifier::{
    classify_diff_file, read_file_probe, ClassificationInput, BINARY_PROBE_BYTES,
    LARGE_CHANGED_LINES, LARGE_FILE_BYTES,
};
use crate::git::executor::{GitExecutor, EMPTY_TREE_SHA};
use crate::git::parser::{
    parse_diff_numstat_z, parse_status_porcelain_v2_z, StatusEntryKind, StatusFileEntry,
    SubmoduleFlags,
};
use crate::git::worktree::list_worktrees;
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, CommitDetailMeta, DiffBundle, DiffChangeStatus, DiffFileEntry,
    DiffFileKind, DiffHunk, DiffLine, DiffScope, ViewedRecord, ViewedStatus, WorktreeSummary,
};
use crate::store::{compute_sha256_hex, ReviewStore};

fn is_zero_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b == b'0')
}

#[derive(Debug, Clone)]
struct WorktreeContext {
    repo_id: String,
    repo_common_git_dir: String,
    repo_name: String,
    worktree_id: String,
    worktree_path: PathBuf,
    worktree_path_str: String,
    worktree_name: String,
    branch_or_sha: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawDiffRecord {
    pub old_mode: String,
    pub new_mode: String,
    pub old_oid: String,
    pub new_oid: String,
    pub status_code: String,
    pub path: String,
    pub old_path: Option<String>,
}

/// Validates a Git ref or commit SHA argument against flag injection and NUL/whitespace (`SEC-005`).
pub fn validate_git_ref(git_ref: &str) -> AppResult<()> {
    let trimmed = git_ref.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Git reference must not be empty",
        ));
    }
    if trimmed.starts_with('-') {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Git reference must not start with '-': '{trimmed}'"),
        ));
    }
    if git_ref
        .bytes()
        .any(|b| b == 0 || b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Git reference contains invalid control or whitespace characters: '{trimmed}'"),
        ));
    }
    Ok(())
}

/// Validates a repository-relative file path against NUL bytes, absolute paths, and `..` traversal (`SEC-002`).
pub fn validate_rel_file_path(file_path: &str) -> AppResult<()> {
    if file_path.is_empty() || file_path.as_bytes().contains(&0) {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "File path must be non-empty and contain no NUL bytes",
        ));
    }
    let p = Path::new(file_path);
    if p.is_absolute() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("File path must be relative to worktree root: '{file_path}'"),
        ));
    }
    for comp in p.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("File path contains forbidden traversal component: '{file_path}'"),
            ));
        }
    }
    Ok(())
}

/// Computes the deterministic SHA-256 fingerprint for an untracked file > 2 MB without reading it into RAM
/// (`spec.md` approval condition #4, `DR-002`).
pub fn compute_untracked_large_sha256(byte_size: u64, mtime_ns: i128) -> String {
    let payload = format!("untracked-large:{byte_size}:{mtime_ns}");
    compute_sha256_hex(payload.as_bytes())
}

fn metadata_mtime_ns(meta: &fs::Metadata) -> i128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

fn canonicalize_worktree_dir(path: &Path) -> AppResult<PathBuf> {
    if !path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", path.display()),
        ));
    }
    if !path.is_dir() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Worktree path is not a directory: {}", path.display()),
        ));
    }
    fs::canonicalize(path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to canonicalize worktree path {}: {e}", path.display()),
        )
    })
}

fn derive_repo_name_from_common_dir(common_git_dir: &Path, fallback_wt: &Path) -> String {
    let is_dot_git = common_git_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n == ".git")
        .unwrap_or(false);
    let candidate = if is_dot_git {
        common_git_dir.parent().unwrap_or(fallback_wt)
    } else {
        common_git_dir
    };
    candidate
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("repository")
        .to_string()
}

fn deterministic_id(prefix: &str, canonical_path: &str) -> String {
    let hash = compute_sha256_hex(canonical_path.as_bytes());
    format!("{prefix}-{}", &hash[..12])
}

async fn resolve_worktree_context(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    worktree_path: &Path,
    branch_override: Option<String>,
) -> AppResult<WorktreeContext> {
    let canon_wt = canonicalize_worktree_dir(worktree_path)?;
    let canon_wt_str = canon_wt.display().to_string();
    let common_git_dir = executor.resolve_common_git_dir(&canon_wt).await?;
    let common_git_dir_str = common_git_dir.display().to_string();

    let mut repo_id = deterministic_id("repo", &common_git_dir_str);
    let mut repo_name = derive_repo_name_from_common_dir(&common_git_dir, &canon_wt);
    let mut worktree_id = deterministic_id("wt", &canon_wt_str);
    let mut worktree_name = canon_wt
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string();

    if let Some(st) = store {
        if let Ok(Some(stored_repo)) = st.get_repo_by_common_git_dir(&common_git_dir_str) {
            repo_id = stored_repo.id;
            if !stored_repo.name.is_empty() {
                repo_name = stored_repo.name;
            }
            if let Some(ref snap_json) = stored_repo.snapshot_json {
                if let Ok(summaries) = serde_json::from_str::<Vec<WorktreeSummary>>(snap_json) {
                    if let Some(matched) = summaries.into_iter().find(|wt| {
                        let wt_canon = fs::canonicalize(&wt.path)
                            .unwrap_or_else(|_| PathBuf::from(&wt.path));
                        wt_canon == canon_wt
                    }) {
                        worktree_id = matched.id;
                        if !matched.name.is_empty() {
                            worktree_name = matched.name;
                        }
                    }
                }
            }
        }
    }

    let branch_or_sha = match branch_override {
        Some(b) if !b.is_empty() => b,
        _ => resolve_branch_or_short_sha(executor, &canon_wt).await,
    };

    Ok(WorktreeContext {
        repo_id,
        repo_common_git_dir: common_git_dir_str,
        repo_name,
        worktree_id,
        worktree_path: canon_wt,
        worktree_path_str: canon_wt_str,
        worktree_name,
        branch_or_sha,
    })
}

async fn resolve_branch_or_short_sha(executor: &GitExecutor, worktree_path: &Path) -> String {
    if let Ok(out) = executor
        .run_read_raw(worktree_path, &["symbolic-ref", "--short", "-q", "HEAD"])
        .await
    {
        if out.exit_code == 0 {
            let b = out.stdout_lossy().trim().to_string();
            if !b.is_empty() {
                return b;
            }
        }
    }
    if let Ok(out) = executor
        .run_read_raw(worktree_path, &["rev-parse", "--short", "HEAD"])
        .await
    {
        if out.exit_code == 0 {
            let sha = out.stdout_lossy().trim().to_string();
            if !sha.is_empty() {
                return sha;
            }
        }
    }
    "HEAD".to_string()
}

/// Parses raw NUL-delimited bytes from `git diff --raw -z -M --no-abbrev`.
pub fn parse_diff_raw_z(bytes: &[u8]) -> Vec<RawDiffRecord> {
    let tokens: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    let mut out = Vec::new();
    let mut idx = 0;

    while idx < tokens.len() {
        let token = tokens[idx];
        idx += 1;
        if token.is_empty() {
            continue;
        }
        let header = String::from_utf8_lossy(token);
        let Some(rest) = header.strip_prefix(':') else {
            continue;
        };
        let parts: Vec<&str> = rest.split_whitespace().collect();
        if parts.len() < 5 {
            continue;
        }
        let old_mode = parts[0].to_string();
        let new_mode = parts[1].to_string();
        let old_oid = parts[2].to_string();
        let new_oid = parts[3].to_string();
        let status_code = parts[4].to_string();

        let is_rename_or_copy = status_code.starts_with('R') || status_code.starts_with('C');
        if is_rename_or_copy {
            if idx + 1 >= tokens.len() {
                break;
            }
            let old_path = String::from_utf8_lossy(tokens[idx]).into_owned();
            let new_path = String::from_utf8_lossy(tokens[idx + 1]).into_owned();
            idx += 2;
            out.push(RawDiffRecord {
                old_mode,
                new_mode,
                old_oid,
                new_oid,
                status_code,
                path: new_path,
                old_path: Some(old_path),
            });
        } else {
            if idx >= tokens.len() {
                break;
            }
            let path = String::from_utf8_lossy(tokens[idx]).into_owned();
            idx += 1;
            out.push(RawDiffRecord {
                old_mode,
                new_mode,
                old_oid,
                new_oid,
                status_code,
                path,
                old_path: None,
            });
        }
    }

    out
}

/// Parses `git ls-tree -r -l -z <ref>` output into a map of blob OID -> byte size.
pub fn parse_ls_tree_sizes_z(bytes: &[u8]) -> HashMap<String, u64> {
    let mut sizes = HashMap::new();
    for token in bytes.split(|&b| b == 0) {
        if token.is_empty() {
            continue;
        }
        let record = String::from_utf8_lossy(token);
        let Some((meta_part, _path_part)) = record.split_once('\t') else {
            continue;
        };
        let parts: Vec<&str> = meta_part.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let oid = parts[2];
        if let Ok(sz) = parts[3].parse::<u64>() {
            sizes.insert(oid.to_string(), sz);
        }
    }
    sizes
}

/// Parses a single unified diff hunk header (`@@ -a[,b] +c[,d] @@...`).
fn parse_hunk_header(line: &str) -> Option<(usize, usize, usize, usize)> {
    let rest = line.strip_prefix("@@ -")?;
    let end_idx = rest.find(" @@")?;
    let range_spec = &rest[..end_idx];
    let (old_part, new_part) = range_spec.split_once(" +")?;

    let (old_start, old_lines) = match old_part.split_once(',') {
        Some((s, l)) => (s.parse::<usize>().ok()?, l.parse::<usize>().ok()?),
        None => (old_part.parse::<usize>().ok()?, 1),
    };
    let (new_start, new_lines) = match new_part.split_once(',') {
        Some((s, l)) => (s.parse::<usize>().ok()?, l.parse::<usize>().ok()?),
        None => (new_part.parse::<usize>().ok()?, 1),
    };

    Some((old_start, old_lines, new_start, new_lines))
}

/// Parses unified diff text into structured `DiffHunk` entries tagged with `staged`.
pub fn parse_unified_hunks(patch: &str, staged: bool) -> Vec<DiffHunk> {
    let mut hunks = Vec::new();
    let mut current: Option<DiffHunk> = None;
    let mut old_cur = 0usize;
    let mut new_cur = 0usize;
    let mut rem_old = 0usize;
    let mut rem_new = 0usize;

    for raw_line in patch.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.starts_with("diff --git ") {
            if let Some(h) = current.take() {
                hunks.push(h);
            }
            continue;
        }

        if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(line) {
            if let Some(h) = current.take() {
                hunks.push(h);
            }
            let index = hunks.len();
            old_cur = old_start;
            new_cur = new_start;
            rem_old = old_lines;
            rem_new = new_lines;
            current = Some(DiffHunk {
                index,
                header: line.to_string(),
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines: Vec::with_capacity(old_lines + new_lines),
                staged,
            });
            continue;
        }

        let Some(ref mut hunk) = current else {
            continue;
        };

        if line.starts_with('\\') {
            continue;
        }

        if rem_old == 0 && rem_new == 0 {
            // Reached trailing metadata outside hunk bounds.
            continue;
        }

        if let Some(content) = line.strip_prefix('+') {
            hunk.lines.push(DiffLine {
                kind: "add".to_string(),
                old_line: None,
                new_line: Some(new_cur),
                content: content.to_string(),
            });
            new_cur += 1;
            rem_new = rem_new.saturating_sub(1);
        } else if let Some(content) = line.strip_prefix('-') {
            hunk.lines.push(DiffLine {
                kind: "del".to_string(),
                old_line: Some(old_cur),
                new_line: None,
                content: content.to_string(),
            });
            old_cur += 1;
            rem_old = rem_old.saturating_sub(1);
        } else if let Some(content) = line.strip_prefix(' ') {
            hunk.lines.push(DiffLine {
                kind: "context".to_string(),
                old_line: Some(old_cur),
                new_line: Some(new_cur),
                content: content.to_string(),
            });
            old_cur += 1;
            new_cur += 1;
            rem_old = rem_old.saturating_sub(1);
            rem_new = rem_new.saturating_sub(1);
        } else if line.is_empty() && rem_old > 0 && rem_new > 0 {
            hunk.lines.push(DiffLine {
                kind: "context".to_string(),
                old_line: Some(old_cur),
                new_line: Some(new_cur),
                content: String::new(),
            });
            old_cur += 1;
            new_cur += 1;
            rem_old = rem_old.saturating_sub(1);
            rem_new = rem_new.saturating_sub(1);
        }
    }

    if let Some(h) = current.take() {
        hunks.push(h);
    }

    hunks
}

/// Splits a multi-file `git -c core.quotepath=false diff --no-color -M` output into per-file chunks
/// matched losslessly against the exact expected `(old_path, new_path)` records.
fn split_multi_file_patch<'a>(
    full_patch: &str,
    records: &'a [RawDiffRecord],
) -> HashMap<&'a str, String> {
    let mut sections: Vec<String> = Vec::new();
    let mut current = String::new();

    for line in full_patch.split_inclusive('\n') {
        if line.starts_with("diff --git ") && !current.is_empty() {
            sections.push(std::mem::take(&mut current));
        }
        current.push_str(line);
    }
    if !current.is_empty() {
        sections.push(current);
    }

    // Build exact header lookup map: `diff --git a/<old> b/<new>` -> record path.
    let mut header_to_path: HashMap<String, &'a str> = HashMap::with_capacity(records.len());
    for rec in records {
        let old = rec.old_path.as_deref().unwrap_or(&rec.path);
        header_to_path.insert(format!("diff --git a/{old} b/{}", rec.path), rec.path.as_str());
    }

    let mut by_path: HashMap<&'a str, String> = HashMap::with_capacity(sections.len());
    for section in sections {
        let first_line = section
            .lines()
            .next()
            .unwrap_or_default()
            .trim_end_matches('\r');
        if let Some(&path) = header_to_path.get(first_line) {
            by_path.insert(path, section);
            continue;
        }
        // Fallback: inspect `rename to ` / `+++ b/` / `--- a/` metadata lines.
        let mut matched: Option<&'a str> = None;
        for line in section.lines().take(12) {
            let trimmed = line.trim_end_matches('\r');
            if let Some(rest) = trimmed.strip_prefix("rename to ") {
                if let Some(r) = records.iter().find(|r| r.path == rest) {
                    matched = Some(r.path.as_str());
                    break;
                }
            }
            if let Some(rest) = trimmed.strip_prefix("+++ b/") {
                let candidate = rest.trim_end_matches('\t');
                if let Some(r) = records.iter().find(|r| r.path == candidate) {
                    matched = Some(r.path.as_str());
                    break;
                }
            }
            if let Some(rest) = trimmed.strip_prefix("--- a/") {
                let candidate = rest.trim_end_matches('\t');
                if let Some(r) = records
                    .iter()
                    .find(|r| r.path == candidate || r.old_path.as_deref() == Some(candidate))
                {
                    matched = Some(r.path.as_str());
                    break;
                }
            }
        }
        if let Some(path) = matched {
            by_path.insert(path, section);
        }
    }

    by_path
}

/// Synthesizes a valid unified diff patch and single `DiffHunk` for an untracked text file.
pub fn synthesize_untracked_patch(path: &str, text: &str) -> (String, Vec<DiffHunk>, usize) {
    if text.is_empty() {
        let patch = format!("diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n");
        return (patch, Vec::new(), 0);
    }

    let raw_lines: Vec<&str> = text.lines().collect();
    let line_count = raw_lines.len();
    let header = format!("@@ -0,0 +1,{line_count} @@");
    let mut patch = String::with_capacity(text.len() + path.len() * 3 + 96);
    patch.push_str(&format!(
        "diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n{header}\n"
    ));

    let mut diff_lines = Vec::with_capacity(line_count);
    for (idx, raw) in raw_lines.iter().enumerate() {
        let clean = raw.strip_suffix('\r').unwrap_or(raw);
        patch.push('+');
        patch.push_str(clean);
        patch.push('\n');
        diff_lines.push(DiffLine {
            kind: "add".to_string(),
            old_line: None,
            new_line: Some(idx + 1),
            content: clean.to_string(),
        });
    }
    if !text.ends_with('\n') {
        patch.push_str("\\ No newline at end of file\n");
    }

    let hunk = DiffHunk {
        index: 0,
        header,
        old_start: 0,
        old_lines: 0,
        new_start: 1,
        new_lines: line_count,
        lines: diff_lines,
        staged: false,
    };

    (patch, vec![hunk], line_count)
}

fn extract_submodule_pointer_summary(patch: &str) -> Option<String> {
    let mut old_sub: Option<&str> = None;
    let mut new_sub: Option<&str> = None;
    for line in patch.lines() {
        if let Some(rest) = line.strip_prefix("-Subproject commit ") {
            old_sub = Some(rest.trim());
        } else if let Some(rest) = line.strip_prefix("+Subproject commit ") {
            new_sub = Some(rest.trim());
        }
    }
    match (old_sub, new_sub) {
        (Some(o), Some(n)) => {
            let os: String = o.chars().take(7).collect();
            let ns: String = n.chars().take(7).collect();
            let dirty_suffix = if n.ends_with("-dirty") { " (dirty)" } else { "" };
            Some(format!("Pointer {os} → {ns}{dirty_suffix}"))
        }
        (None, Some(n)) => {
            let ns: String = n.chars().take(7).collect();
            Some(format!("Submodule added at {ns}"))
        }
        (Some(o), None) => {
            let os: String = o.chars().take(7).collect();
            Some(format!("Submodule removed from {os}"))
        }
        (None, None) => None,
    }
}

fn count_patch_changes(patch: &str) -> (usize, usize, usize) {
    let mut insertions = 0usize;
    let mut deletions = 0usize;
    let mut hunk_lines = 0usize;
    let mut in_hunk = false;

    for line in patch.lines() {
        if line.starts_with("@@ ") {
            in_hunk = true;
            continue;
        }
        if line.starts_with("diff --git ") {
            in_hunk = false;
            continue;
        }
        if !in_hunk || line.starts_with('\\') {
            continue;
        }
        hunk_lines += 1;
        if line.starts_with('+') {
            insertions += 1;
        } else if line.starts_with('-') {
            deletions += 1;
        }
    }
    (insertions, deletions, hunk_lines)
}

fn status_from_porcelain(entry: &StatusFileEntry) -> DiffChangeStatus {
    if entry.submodule.is_submodule {
        DiffChangeStatus::Submodule
    } else if entry.conflicted {
        DiffChangeStatus::Conflicted
    } else if entry.untracked {
        DiffChangeStatus::Untracked
    } else if entry.kind == StatusEntryKind::RenamedOrCopied {
        DiffChangeStatus::Renamed
    } else if entry.index_status == 'A' {
        DiffChangeStatus::Added
    } else if entry.index_status == 'D' || entry.worktree_status == 'D' {
        DiffChangeStatus::Deleted
    } else {
        DiffChangeStatus::Modified
    }
}

fn status_from_raw_code(rec: &RawDiffRecord) -> DiffChangeStatus {
    if rec.old_mode == "160000" || rec.new_mode == "160000" {
        return DiffChangeStatus::Submodule;
    }
    match rec.status_code.chars().next() {
        Some('A') => DiffChangeStatus::Added,
        Some('D') => DiffChangeStatus::Deleted,
        Some('R') | Some('C') => DiffChangeStatus::Renamed,
        Some('U') => DiffChangeStatus::Conflicted,
        _ => DiffChangeStatus::Modified,
    }
}

fn hydrate_viewed_statuses(
    store: Option<&ReviewStore>,
    ctx: &WorktreeContext,
    scope_key: &str,
    files: &mut [DiffFileEntry],
) {
    let Some(st) = store else {
        return;
    };
    let Ok(records) = st.list_viewed_states(
        Some(&ctx.repo_common_git_dir),
        Some(&ctx.worktree_path_str),
        Some(scope_key),
    ) else {
        return;
    };
    if records.is_empty() {
        return;
    }

    let by_path: HashMap<String, ViewedRecord> = records
        .into_iter()
        .map(|r| (r.file_path.clone(), r))
        .collect();

    for file in files.iter_mut() {
        let Some(rec) = by_path.get(&file.path) else {
            file.viewed_status = ViewedStatus::Unviewed;
            continue;
        };
        if rec.status == "viewed" && rec.diff_sha256 == file.diff_sha256 {
            file.viewed_status = ViewedStatus::Viewed;
        } else {
            file.viewed_status = ViewedStatus::Stale;
            if rec.status == "viewed" {
                let _ = st.mark_viewed_stale(
                    &ctx.repo_common_git_dir,
                    &ctx.worktree_path_str,
                    scope_key,
                    &file.path,
                );
            }
        }
    }
}

fn build_bundle(scope_key: String, files: Vec<DiffFileEntry>) -> DiffBundle {
    let total_insertions = files.iter().map(|f| f.insertions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();
    let viewed_count = files
        .iter()
        .filter(|f| f.viewed_status == ViewedStatus::Viewed)
        .count();
    let total_files = files.len();

    DiffBundle {
        old_ref: None,
        new_ref: None,
        commit_meta: None,
        untracked_dirs: Vec::new(),
        scope_key,
        files,
        total_insertions,
        total_deletions,
        viewed_count,
        total_files,
    }
}

/// Computes the diff for `worktree_path` under the specified `scope`, enforcing all `FR-005`,
/// `FR-007`, `BR-006`, and `DR-002` classification and fingerprinting rules.
pub async fn get_worktree_diff(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    worktree_path: &Path,
    scope: &DiffScope,
) -> AppResult<DiffBundle> {
    compute_worktree_diff_internal(executor, store, worktree_path, scope, None, false).await
}

/// Loads the full diff payload (`Load Anyway`) for a single oversized (`large` / `minified`)
/// or target file in the specified scope.
pub async fn load_oversized_file_diff(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    worktree_path: &Path,
    scope: &DiffScope,
    file_path: &str,
) -> AppResult<DiffFileEntry> {
    validate_rel_file_path(file_path)?;
    let bundle =
        compute_worktree_diff_internal(executor, store, worktree_path, scope, Some(file_path), true)
            .await?;

    bundle
        .files
        .into_iter()
        .find(|f| f.path == file_path)
        .ok_or_else(|| {
            AppError::new(
                AppErrorCode::InvalidPath,
                format!(
                    "File '{file_path}' not found in diff scope '{}'",
                    scope.canonical_key()
                ),
            )
        })
}

/// Aggregates uncommitted changes across all registered repositories and their worktrees
/// under canonical `scope_key = "uncommitted"` (`FR-004`, `DR-002`, `NFR-005`), without
/// depending on `crate::workspace::registry`.
pub async fn get_all_dirty_diff(
    executor: &GitExecutor,
    store: &ReviewStore,
    worktree_ids: Option<Vec<String>>,
) -> AppResult<DiffBundle> {
    let repos = store.list_repos()?;
    let filter_set: Option<HashSet<String>> = worktree_ids.map(|ids| {
        ids.into_iter()
            .flat_map(|id| {
                let mut variants = vec![id.clone()];
                if let Ok(canon) = fs::canonicalize(&id) {
                    variants.push(canon.display().to_string());
                }
                variants
            })
            .collect()
    });

    if let Some(ref set) = filter_set {
        if set.is_empty() {
            return Ok(build_bundle("uncommitted".to_string(), Vec::new()));
        }
    }

    // Collect distinct candidate worktree paths across all registered repos.
    let mut candidate_paths: Vec<PathBuf> = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    for repo in repos {
        if repo.missing_on_disk {
            continue;
        }
        let repo_root = PathBuf::from(&repo.root_path);
        if !repo_root.exists() {
            continue;
        }

        // Cross-reference cached snapshot worktree IDs (if written by workspace scanner).
        let mut cached_ids_by_path: HashMap<PathBuf, String> = HashMap::new();
        let mut fallback_cached_paths: Vec<PathBuf> = Vec::new();
        if let Some(ref snap_json) = repo.snapshot_json {
            if let Ok(summaries) = serde_json::from_str::<Vec<WorktreeSummary>>(snap_json) {
                for wt in summaries {
                    let wt_path = PathBuf::from(&wt.path);
                    let canon = fs::canonicalize(&wt_path).unwrap_or(wt_path);
                    cached_ids_by_path.insert(canon.clone(), wt.id);
                    if canon.exists() {
                        fallback_cached_paths.push(canon);
                    }
                }
            }
        }

        let discovered_paths: Vec<PathBuf> = match list_worktrees(executor, &repo_root).await {
            Ok(wts) => wts
                .into_iter()
                .filter(|wt| !wt.bare && !wt.prunable && wt.path.exists())
                .map(|wt| wt.path)
                .collect(),
            Err(_) => {
                if !fallback_cached_paths.is_empty() {
                    fallback_cached_paths
                } else {
                    vec![fs::canonicalize(&repo_root).unwrap_or(repo_root)]
                }
            }
        };

        for wt_path in discovered_paths {
            let canon = fs::canonicalize(&wt_path).unwrap_or(wt_path);
            let canon_str = canon.display().to_string();
            let wt_id = cached_ids_by_path
                .get(&canon)
                .cloned()
                .unwrap_or_else(|| deterministic_id("wt", &canon_str));

            if let Some(ref filter) = filter_set {
                if !filter.contains(&wt_id) && !filter.contains(&canon_str) {
                    continue;
                }
            }

            if seen_paths.insert(canon.clone()) {
                candidate_paths.push(canon);
            }
        }
    }

    let db_path = store.db_path().to_path_buf();
    let mut join_set: JoinSet<AppResult<Vec<DiffFileEntry>>> = JoinSet::new();

    for wt_path in candidate_paths {
        let exec_clone = executor.clone();
        let db_clone = db_path.clone();
        join_set.spawn(async move {
            let local_store = ReviewStore::open(&db_clone).ok();
            let bundle = compute_worktree_diff_internal(
                &exec_clone,
                local_store.as_ref(),
                &wt_path,
                &DiffScope::Uncommitted,
                None,
                false,
            )
            .await?;
            Ok(bundle.files)
        });
    }

    let mut all_files: Vec<DiffFileEntry> = Vec::new();
    while let Some(res) = join_set.join_next().await {
        // Fault isolation (`NFR-005`): a single broken repo/worktree never aborts All Dirty Overview.
        if let Ok(Ok(files)) = res {
            all_files.extend(files);
        }
    }

    all_files.sort_by(|a, b| {
        a.repo_name
            .cmp(&b.repo_name)
            .then_with(|| a.worktree_name.cmp(&b.worktree_name))
            .then_with(|| a.worktree_path.cmp(&b.worktree_path))
            .then_with(|| a.path.cmp(&b.path))
    });

    Ok(build_bundle("uncommitted".to_string(), all_files))
}

/// Peel tags once, then use the immutable commit for both the diff and the blame cache key.
pub(crate) async fn resolve_commit_sha(
    executor: &GitExecutor,
    root: &Path,
    rev: &str,
) -> AppResult<String> {
    validate_git_ref(rev)?;
    // A rev:path expression would interpret the peel suffix as part of a filename.
    if rev.contains(':') {
        return Err(AppError::new(AppErrorCode::GitError, "Expected a commit reference"));
    }
    let spec = format!("{rev}^{{commit}}");
    let out = executor
        .run_read(root, &["rev-parse", "--verify", "--end-of-options", &spec])
        .await?;
    let sha = out.stdout_lossy().trim().to_string();
    if !is_full_oid(&sha) {
        return Err(AppError::new(AppErrorCode::GitError, "Invalid commit ID"));
    }
    Ok(sha)
}

fn is_full_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
}

// The SHA-1 EMPTY_TREE_SHA constant doesn't apply to SHA-256 repositories. GitExecutor
// supplies empty stdin and hash-object without -w leaves the object store untouched.
async fn empty_tree_oid(executor: &GitExecutor, root: &Path) -> AppResult<String> {
    let out = executor
        .run_read(root, &["hash-object", "-t", "tree", "--stdin"])
        .await?;
    Ok(out.stdout_lossy().trim().to_string())
}

async fn commit_detail(
    executor: &GitExecutor,
    root: &Path,
    resolved_sha: &str,
) -> AppResult<CommitDetailMeta> {
    let out = executor
        .run_read(
            root,
            &[
                "show",
                "-s",
                "--no-show-signature",
                "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%b",
                resolved_sha,
                "--",
            ],
        )
        .await?;
    let invalid = || AppError::new(AppErrorCode::GitError, "Invalid commit metadata");
    let raw = out.stdout_lossy();
    let record = raw.strip_prefix('\x1e').ok_or_else(invalid)?;
    let fields: Vec<_> = record.splitn(9, '\x1f').collect();
    let [sha, short_sha, parents, author_name, author_email, timestamp, committed_at, subject, body] =
        fields.as_slice()
    else {
        return Err(invalid());
    };
    if *sha != resolved_sha || !parents.split_whitespace().all(is_full_oid) {
        return Err(invalid());
    }
    Ok(CommitDetailMeta {
        committed_at: committed_at.parse().ok(),
        sha: sha.to_string(),
        short_sha: short_sha.to_string(),
        parents: parents.split_whitespace().map(str::to_owned).collect(),
        author_name: author_name.to_string(),
        author_email: author_email.to_string(),
        timestamp: timestamp.parse().map_err(|_| invalid())?,
        subject: subject.to_string(),
        body: body.trim_end_matches(['\r', '\n']).to_owned(),
    })
}

async fn compute_worktree_diff_internal(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    worktree_path: &Path,
    scope: &DiffScope,
    target_file: Option<&str>,
    include_oversized: bool,
) -> AppResult<DiffBundle> {
    let scope_key = scope.canonical_key();
    if matches!(scope, DiffScope::Uncommitted) {
        return compute_uncommitted_diff(
            executor,
            store,
            worktree_path,
            &scope_key,
            target_file,
            include_oversized,
        )
        .await;
    }

    let ctx = resolve_worktree_context(executor, store, worktree_path, None).await?;
    let root = &ctx.worktree_path;
    let (old_ref, new_ref, commit_meta) = match scope {
        DiffScope::Uncommitted => unreachable!(),
        DiffScope::BranchBase { base_ref } => {
            validate_git_ref(base_ref)?;
            if executor.is_unborn_head(root).await? {
                return Ok(build_bundle(scope_key, Vec::new()));
            }
            let head = resolve_commit_sha(executor, root, "HEAD").await?;
            let Some(base) = resolve_branch_merge_base(executor, root, base_ref, &head).await? else {
                let mut bundle = build_bundle(scope_key, Vec::new());
                bundle.new_ref = Some(head);
                return Ok(bundle);
            };
            (Some(base), head, None)
        }
        DiffScope::Commit { sha } => {
            let resolved_sha = resolve_commit_sha(executor, root, sha).await?;
            let meta = commit_detail(executor, root, &resolved_sha).await?;
            (meta.parents.first().cloned(), resolved_sha, Some(meta))
        }
        DiffScope::Range { from_sha, to_sha }
        | DiffScope::Refs {
            ref_a: from_sha,
            ref_b: to_sha,
        } => (
            Some(resolve_commit_sha(executor, root, from_sha).await?),
            resolve_commit_sha(executor, root, to_sha).await?,
            None,
        ),
    };

    let empty_tree;
    let left = if let Some(base) = &old_ref {
        base
    } else {
        empty_tree = empty_tree_oid(executor, root).await?;
        &empty_tree
    };
    let mut bundle = compute_tree_diff(
        executor,
        store,
        &ctx,
        &scope_key,
        left,
        &new_ref,
        target_file,
        include_oversized,
    )
    .await?;
    bundle.old_ref = old_ref;
    bundle.new_ref = Some(new_ref);
    bundle.commit_meta = commit_meta;
    Ok(bundle)
}

async fn resolve_branch_merge_base(
    executor: &GitExecutor,
    worktree_path: &Path,
    base_ref: &str,
    head: &str,
) -> AppResult<Option<String>> {
    let mut candidates: Vec<String> = vec![base_ref.to_string()];
    if !base_ref.starts_with("origin/") {
        candidates.push(format!("origin/{base_ref}"));
    }
    for fallback in ["main", "origin/main", "master", "origin/master"] {
        if !candidates.iter().any(|c| c == fallback) {
            candidates.push(fallback.to_string());
        }
    }

    for candidate in candidates {
        let spec = format!("{candidate}^{{commit}}");
        let verify = executor
            .run_read_raw(
                worktree_path,
                &["rev-parse", "--verify", "--quiet", "--end-of-options", &spec],
            )
            .await?;
        if verify.exit_code != 0 {
            continue;
        }
        let base = verify.stdout_lossy().trim().to_string();
        let mb = executor
            .run_read_raw(worktree_path, &["merge-base", &base, head])
            .await?;
        if mb.exit_code == 0 {
            return Ok(Some(mb.stdout_lossy().trim().to_owned()));
        }
        if mb.exit_code == 1 {
            // Unrelated history: diff directly against the peeled candidate.
            return Ok(Some(base));
        }
        return Err(AppError::new(AppErrorCode::GitError, mb.stderr_lossy()));
    }

    Ok(None)
}

async fn compute_uncommitted_diff(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    worktree_path: &Path,
    scope_key: &str,
    target_file: Option<&str>,
    include_oversized: bool,
) -> AppResult<DiffBundle> {
    let canon_wt = canonicalize_worktree_dir(worktree_path)?;
    let status_out = executor
        .run_read(
            &canon_wt,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await?;
    let parsed_status = parse_status_porcelain_v2_z(&status_out.stdout);

    let branch_or_sha = parsed_status
        .branch
        .clone()
        .or_else(|| parsed_status.head_short_sha.clone())
        .unwrap_or_else(|| "HEAD".to_string());

    let ctx = resolve_worktree_context(executor, store, &canon_wt, Some(branch_or_sha)).await?;

    let entries: Vec<&StatusFileEntry> = parsed_status
        .file_entries
        .iter()
        .filter(|e| e.kind != StatusEntryKind::Ignored)
        .filter(|e| target_file.map(|tf| e.path == tf).unwrap_or(true))
        .collect();

    // Pin the same HEAD that produced the status entries, even for a clean worktree.
    let old_ref = parsed_status.head_oid;
    if entries.is_empty() {
        let mut bundle = build_bundle(scope_key.to_string(), Vec::new());
        bundle.old_ref = old_ref;
        return Ok(bundle);
    }

    let empty_tree;
    let base_ref = if let Some(head) = &old_ref {
        head.as_str()
    } else {
        empty_tree = empty_tree_oid(executor, &canon_wt).await?;
        &empty_tree
    };

    // Single numstat call against HEAD (or EMPTY_TREE_SHA on unborn HEAD) for combined working-tree stats.
    let numstat_out = executor
        .run_read(&ctx.worktree_path, &["diff", "--numstat", "-z", "-M", base_ref])
        .await?;
    let numstat = parse_diff_numstat_z(&numstat_out.stdout);
    let numstat_map: HashMap<&str, (usize, usize, bool)> = numstat
        .entries
        .iter()
        .map(|e| (e.path.as_str(), (e.insertions, e.deletions, e.is_binary)))
        .collect();

    let mut files = Vec::with_capacity(entries.len());

    for entry in entries {
        let diff_entry = if entry.untracked {
            build_untracked_file_entry(&ctx, entry, include_oversized)?
        } else {
            build_tracked_uncommitted_entry(
                executor,
                &ctx,
                entry,
                base_ref,
                numstat_map.get(entry.path.as_str()).copied(),
                include_oversized,
            )
            .await?
        };
        files.push(diff_entry);
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    hydrate_viewed_statuses(store, &ctx, scope_key, &mut files);
    let mut bundle = build_bundle(scope_key.to_string(), files);
    bundle.old_ref = old_ref;
    if target_file.is_none() && bundle.files.iter().any(|f| f.status == DiffChangeStatus::Untracked && f.path.contains('/')) {
        // Work on the index as well as status: unchanged tracked files never appear in status.
        let tracked = executor.run_read(&canon_wt, &["ls-files", "-z"]).await?;
        let mut candidates = std::collections::BTreeSet::new();
        for file in bundle.files.iter().filter(|f| f.status == DiffChangeStatus::Untracked) {
            for (i, _) in file.path.match_indices('/') {
                candidates.insert(&file.path[..i]);
            }
        }
        for path in tracked.stdout.split(|b| *b == 0).map(String::from_utf8_lossy)
            .chain(bundle.files.iter().filter(|f| f.status != DiffChangeStatus::Untracked).map(|f| f.path.as_str().into())) {
            for (i, _) in path.match_indices('/') {
                candidates.remove(&path[..i]);
            }
        }
        bundle.untracked_dirs = candidates.into_iter().map(str::to_owned).collect();
    }
    Ok(bundle)
}

fn build_untracked_file_entry(
    ctx: &WorktreeContext,
    entry: &StatusFileEntry,
    include_oversized: bool,
) -> AppResult<DiffFileEntry> {
    let abs_path = ctx.worktree_path.join(&entry.path);
    let sym_meta = fs::symlink_metadata(&abs_path).ok();

    let is_symlink = sym_meta
        .as_ref()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);

    if is_symlink {
        let target = fs::read_link(&abs_path)
            .ok()
            .map(|p| p.to_string_lossy().into_owned());
        let byte_size = sym_meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let diff_sha256 = compute_sha256_hex(
            format!("symlink:{}:{}", entry.path, target.as_deref().unwrap_or("")).as_bytes(),
        );
        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: None,
            status: DiffChangeStatus::Untracked,
            kind: DiffFileKind::Symlink,
            staged: false,
            unstaged: false,
            insertions: 0,
            deletions: 0,
            byte_size,
            line_count: 0,
            diff_sha256,
            patch_text: None,
            old_content: None,
            new_content: None,
            hunks: Vec::new(),
            symlink_target: target,
            submodule_status: None,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: Some("Symlink is read-only".to_string()),
        });
    }

    let byte_size = sym_meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime_ns = sym_meta.as_ref().map(metadata_mtime_ns).unwrap_or(0);

    // Untracked file > 2 MB: NEVER read the full file into RAM unless `include_oversized == true`!
    if byte_size > LARGE_FILE_BYTES {
        let probe = read_file_probe(&abs_path, BINARY_PROBE_BYTES);
        let diff_sha256 = compute_untracked_large_sha256(byte_size, mtime_ns);

        let classification = classify_diff_file(&ClassificationInput {
            path: &entry.path,
            status: Some(DiffChangeStatus::Untracked),
            modes: &[],
            submodule: SubmoduleFlags::default(),
            is_uncommitted_scope: true,
            disk_path: Some(&abs_path),
            byte_size,
            changed_lines: 0,
            git_reported_binary: false,
            sample_bytes: probe.as_deref(),
            patch_text: None,
            symlink_target_hint: None,
            submodule_status_hint: None,
        });

        let (patch_text, hunks, insertions, line_count) =
            if include_oversized && matches!(classification.kind, DiffFileKind::Large | DiffFileKind::Minified) {
                let raw = fs::read(&abs_path).map_err(|e| {
                    AppError::new(
                        AppErrorCode::IoError,
                        format!("Failed reading oversized file {}: {e}", abs_path.display()),
                    )
                })?;
                let text = String::from_utf8_lossy(&raw);
                let (patch, parsed_hunks, lines) = synthesize_untracked_patch(&entry.path, &text);
                (Some(patch), parsed_hunks, lines, lines)
            } else {
                (None, Vec::new(), 0, 0)
            };

        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: None,
            status: DiffChangeStatus::Untracked,
            kind: classification.kind,
            staged: false,
            unstaged: false,
            insertions,
            deletions: 0,
            byte_size,
            line_count,
            diff_sha256,
            patch_text,
            old_content: None,
            new_content: None,
            hunks,
            symlink_target: classification.symlink_target,
            submodule_status: classification.submodule_status,
            viewed_status: ViewedStatus::Unviewed,
            editable: classification.editable,
            read_only_reason: classification.read_only_reason,
        });
    }

    // Untracked file <= 2 MB: read bytes and hash full content (`DR-002`).
    let bytes = fs::read(&abs_path).unwrap_or_default();
    let diff_sha256 = compute_sha256_hex(&bytes);
    let raw_line_count = if bytes.is_empty() {
        0
    } else {
        bytes.iter().filter(|&&b| b == b'\n').count()
            + usize::from(!bytes.ends_with(b"\n"))
    };

    let classification = classify_diff_file(&ClassificationInput {
        path: &entry.path,
        status: Some(DiffChangeStatus::Untracked),
        modes: &[],
        submodule: SubmoduleFlags::default(),
        is_uncommitted_scope: true,
        disk_path: Some(&abs_path),
        byte_size: bytes.len() as u64,
        changed_lines: raw_line_count,
        git_reported_binary: false,
        sample_bytes: Some(&bytes),
        patch_text: None,
        symlink_target_hint: None,
        submodule_status_hint: None,
    });

    let should_render_patch = match classification.kind {
        DiffFileKind::Text => true,
        DiffFileKind::Large | DiffFileKind::Minified => include_oversized,
        DiffFileKind::Binary | DiffFileKind::Image | DiffFileKind::Symlink | DiffFileKind::Lfs | DiffFileKind::Submodule => false,
    };

    let (patch_text, hunks, insertions, line_count) = if should_render_patch {
        let text = String::from_utf8_lossy(&bytes);
        let (patch, parsed_hunks, lines) = synthesize_untracked_patch(&entry.path, &text);
        (Some(patch), parsed_hunks, lines, lines)
    } else if matches!(classification.kind, DiffFileKind::Large | DiffFileKind::Minified) {
        (None, Vec::new(), raw_line_count, raw_line_count)
    } else {
        (None, Vec::new(), 0, 0)
    };

    Ok(DiffFileEntry {
        repo_id: ctx.repo_id.clone(),
        repo_common_git_dir: ctx.repo_common_git_dir.clone(),
        repo_name: ctx.repo_name.clone(),
        worktree_id: ctx.worktree_id.clone(),
        worktree_path: ctx.worktree_path_str.clone(),
        worktree_name: ctx.worktree_name.clone(),
        branch_or_sha: ctx.branch_or_sha.clone(),
        path: entry.path.clone(),
        old_path: None,
        status: DiffChangeStatus::Untracked,
        kind: classification.kind,
        staged: false,
        unstaged: false,
        insertions,
        deletions: 0,
        byte_size: bytes.len() as u64,
        line_count,
        diff_sha256,
        patch_text,
        old_content: None,
        new_content: None,
        hunks,
        symlink_target: classification.symlink_target,
        submodule_status: classification.submodule_status,
        viewed_status: ViewedStatus::Unviewed,
        editable: classification.editable,
        read_only_reason: classification.read_only_reason,
    })
}

// Only an explicit single-file load needs complete sides for expanding context.
// Resolve to an immutable blob before checking its size, even when HEAD moves.
async fn text_blob(executor: &GitExecutor, root: &Path, spec: &str) -> Option<String> {
    let resolved = executor
        .run_read(root, &["rev-parse", "--verify", "--end-of-options", spec])
        .await
        .ok()?;
    let id = resolved.stdout_lossy();
    let oid = id.trim();
    let size = executor.run_read(root, &["cat-file", "-s", oid]).await.ok()?;
    if size.stdout_lossy().trim().parse::<u64>().ok()? > LARGE_FILE_BYTES {
        return None;
    }
    let blob = executor.run_read(root, &["cat-file", "blob", oid]).await.ok()?;
    if blob.stdout.contains(&0) {
        return None;
    }
    String::from_utf8(blob.stdout).ok()
}

async fn build_tracked_uncommitted_entry(
    executor: &GitExecutor,
    ctx: &WorktreeContext,
    entry: &StatusFileEntry,
    base_ref: &str,
    numstat: Option<(usize, usize, bool)>,
    include_oversized: bool,
) -> AppResult<DiffFileEntry> {
    let status = status_from_porcelain(entry);
    let abs_path = ctx.worktree_path.join(&entry.path);
    let sym_meta = fs::symlink_metadata(&abs_path).ok();

    let mut modes: Vec<&str> = Vec::new();
    if let Some(ref m) = entry.head_mode {
        modes.push(m.as_str());
    }
    if let Some(ref m) = entry.index_mode {
        modes.push(m.as_str());
    }
    if let Some(ref m) = entry.worktree_mode {
        modes.push(m.as_str());
    }

    // Fast path for Submodules (`BR-006`): read pointer diff only, NEVER mutate.
    if entry.submodule.is_submodule || modes.contains(&"160000") {
        let sub_diff = executor
            .run_read_raw(
                &ctx.worktree_path,
                &[
                    "-c",
                    "core.quotepath=false",
                    "diff",
                    "--no-color",
                    base_ref,
                    "--",
                    &entry.path,
                ],
            )
            .await
            .ok()
            .map(|o| o.stdout_lossy())
            .unwrap_or_default();
        let pointer_summary = extract_submodule_pointer_summary(&sub_diff);
        let classification = classify_diff_file(&ClassificationInput {
            path: &entry.path,
            status: Some(DiffChangeStatus::Submodule),
            modes: &modes,
            submodule: entry.submodule,
            is_uncommitted_scope: true,
            disk_path: Some(&abs_path),
            byte_size: 0,
            changed_lines: 0,
            git_reported_binary: false,
            sample_bytes: None,
            patch_text: None,
            symlink_target_hint: None,
            submodule_status_hint: pointer_summary,
        });
        let sha_input = if sub_diff.is_empty() {
            format!(
                "submodule:{}:{}:{}:{}",
                entry.path,
                entry.submodule.commit_changed,
                entry.submodule.tracked_dirty,
                entry.submodule.untracked_dirty
            )
        } else {
            sub_diff
        };
        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: entry.orig_path.clone(),
            status: DiffChangeStatus::Submodule,
            kind: DiffFileKind::Submodule,
            staged: entry.staged,
            unstaged: entry.unstaged,
            insertions: 0,
            deletions: 0,
            byte_size: 0,
            line_count: 0,
            diff_sha256: compute_sha256_hex(sha_input.as_bytes()),
            patch_text: None,
            old_content: None,
            new_content: None,
            hunks: Vec::new(),
            symlink_target: None,
            submodule_status: classification.submodule_status,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: classification.read_only_reason,
        });
    }

    // Fast path for Symlinks (`FR-007`, `FR-026`).
    let is_disk_symlink = sym_meta
        .as_ref()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    if is_disk_symlink || modes.contains(&"120000") {
        let target_hint = if is_disk_symlink {
            fs::read_link(&abs_path)
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        } else {
            let spec = format!("{base_ref}:{}", entry.orig_path.as_deref().unwrap_or(&entry.path));
            executor
                .run_read_raw(&ctx.worktree_path, &["cat-file", "-p", &spec])
                .await
                .ok()
                .filter(|o| o.exit_code == 0)
                .map(|o| o.stdout_lossy().trim_end_matches('\n').to_string())
        };
        let classification = classify_diff_file(&ClassificationInput {
            path: &entry.path,
            status: Some(status.clone()),
            modes: &modes,
            submodule: entry.submodule,
            is_uncommitted_scope: true,
            disk_path: Some(&abs_path),
            byte_size: sym_meta.as_ref().map(|m| m.len()).unwrap_or(0),
            changed_lines: 0,
            git_reported_binary: false,
            sample_bytes: None,
            patch_text: None,
            symlink_target_hint: target_hint,
            submodule_status_hint: None,
        });
        let diff_sha256 = compute_sha256_hex(
            format!(
                "symlink:{}:{:?}:{}",
                entry.path,
                status,
                classification.symlink_target.as_deref().unwrap_or("")
            )
            .as_bytes(),
        );
        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: entry.orig_path.clone(),
            status,
            kind: DiffFileKind::Symlink,
            staged: entry.staged,
            unstaged: entry.unstaged,
            insertions: 0,
            deletions: 0,
            byte_size: sym_meta.as_ref().map(|m| m.len()).unwrap_or(0),
            line_count: 0,
            diff_sha256,
            patch_text: None,
            old_content: None,
            new_content: None,
            hunks: Vec::new(),
            symlink_target: classification.symlink_target,
            submodule_status: None,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: classification.read_only_reason,
        });
    }

    let (num_ins, num_del, git_binary) = numstat.unwrap_or((0, 0, false));
    let changed_lines = num_ins + num_del;

    // Determine byte size without reading entire > 2 MB files into RAM.
    let byte_size = if let Some(ref meta) = sym_meta {
        meta.len()
    } else {
        let lookup_path = entry.orig_path.as_deref().unwrap_or(&entry.path);
        let spec = format!("{base_ref}:{lookup_path}");
        executor
            .run_read_raw(&ctx.worktree_path, &["cat-file", "-s", &spec])
            .await
            .ok()
            .filter(|o| o.exit_code == 0)
            .and_then(|o| o.stdout_lossy().trim().parse::<u64>().ok())
            .unwrap_or(0)
    };
    let mtime_ns = sym_meta.as_ref().map(metadata_mtime_ns).unwrap_or(0);

    let disk_probe = if sym_meta.as_ref().map(|m| m.is_file()).unwrap_or(false) {
        if byte_size <= LARGE_FILE_BYTES {
            fs::read(&abs_path).ok()
        } else {
            read_file_probe(&abs_path, BINARY_PROBE_BYTES)
        }
    } else {
        None
    };

    // Pre-classify before fetching full patch so > 2 MB or > 10,000-line diffs are never loaded into RAM
    // unless `include_oversized == true`.
    let pre_class = classify_diff_file(&ClassificationInput {
        path: &entry.path,
        status: Some(status.clone()),
        modes: &modes,
        submodule: entry.submodule,
        is_uncommitted_scope: true,
        disk_path: Some(&abs_path),
        byte_size,
        changed_lines,
        git_reported_binary: git_binary,
        sample_bytes: disk_probe.as_deref(),
        patch_text: None,
        symlink_target_hint: None,
        submodule_status_hint: None,
    });

    let pre_is_large_withheld =
        !include_oversized && (byte_size > LARGE_FILE_BYTES || changed_lines > LARGE_CHANGED_LINES);

    if matches!(pre_class.kind, DiffFileKind::Lfs | DiffFileKind::Image | DiffFileKind::Binary)
        || pre_is_large_withheld
    {
        let diff_sha256 = compute_sha256_hex(
            format!(
                "tracked-meta:{}:{}:{}:{}:{}",
                entry.path, byte_size, mtime_ns, num_ins, num_del
            )
            .as_bytes(),
        );
        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: entry.orig_path.clone(),
            status,
            kind: pre_class.kind,
            staged: entry.staged,
            unstaged: entry.unstaged,
            insertions: num_ins,
            deletions: num_del,
            byte_size,
            line_count: changed_lines,
            diff_sha256,
            patch_text: None,
            old_content: None,
            new_content: None,
            hunks: Vec::new(),
            symlink_target: pre_class.symlink_target,
            submodule_status: pre_class.submodule_status,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: pre_class.read_only_reason,
        });
    }

    // Fetch combined working-tree vs HEAD (or EMPTY_TREE_SHA) diff for `diff_sha256` stability (`DR-002`)
    // and combined display patch.
    let combined_patch = run_file_diff(
        executor,
        &ctx.worktree_path,
        &["-c", "core.quotepath=false", "diff", "--no-color", "-M", base_ref],
        &entry.path,
        entry.orig_path.as_deref(),
    )
    .await?;

    // For oversized files requested via `load_oversized_file_diff`, preserve the exact same deterministic
    // `diff_sha256` used before `Load Anyway` so `Viewed` state stays consistent.
    let diff_sha256 = if byte_size > LARGE_FILE_BYTES || changed_lines > LARGE_CHANGED_LINES {
        compute_sha256_hex(
            format!(
                "tracked-meta:{}:{}:{}:{}:{}",
                entry.path, byte_size, mtime_ns, num_ins, num_del
            )
            .as_bytes(),
        )
    } else if !combined_patch.is_empty() {
        compute_sha256_hex(combined_patch.as_bytes())
    } else {
        compute_sha256_hex(format!("empty-diff:{}:{:?}", entry.path, status).as_bytes())
    };

    let (patch_ins, patch_del, patch_hunk_lines) = count_patch_changes(&combined_patch);
    let insertions = if numstat.is_some() { num_ins } else { patch_ins };
    let deletions = if numstat.is_some() { num_del } else { patch_del };
    let effective_changed = insertions + deletions;

    // Re-classify with the actual patch text (catches deleted LFS pointers, deleted binary files,
    // and minified lines inside diffs).
    let classification = classify_diff_file(&ClassificationInput {
        path: &entry.path,
        status: Some(status.clone()),
        modes: &modes,
        submodule: entry.submodule,
        is_uncommitted_scope: true,
        disk_path: Some(&abs_path),
        byte_size,
        changed_lines: effective_changed,
        git_reported_binary: git_binary,
        sample_bytes: disk_probe.as_deref(),
        patch_text: Some(&combined_patch),
        symlink_target_hint: None,
        submodule_status_hint: None,
    });

    let should_withhold = !include_oversized
        && (classification.is_oversized
            || !matches!(classification.kind, DiffFileKind::Text));

    if should_withhold {
        return Ok(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: entry.path.clone(),
            old_path: entry.orig_path.clone(),
            status,
            kind: classification.kind,
            staged: entry.staged,
            unstaged: entry.unstaged,
            insertions,
            deletions,
            byte_size,
            line_count: patch_hunk_lines.max(effective_changed),
            diff_sha256,
            patch_text: None,
            old_content: None,
            new_content: None,
            hunks: Vec::new(),
            symlink_target: classification.symlink_target,
            submodule_status: classification.submodule_status,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: classification.read_only_reason,
        });
    }

    // Build structured hunks with accurate per-hunk `staged` status.
    let (display_patch, hunks) = if entry.staged && !entry.unstaged {
        let effective_patch = if combined_patch.is_empty() {
            run_file_diff(
                executor,
                &ctx.worktree_path,
                &[
                    "-c",
                    "core.quotepath=false",
                    "diff",
                    "--no-color",
                    "--cached",
                    "-M",
                    base_ref,
                ],
                &entry.path,
                entry.orig_path.as_deref(),
            )
            .await?
        } else {
            combined_patch
        };
        let parsed = parse_unified_hunks(&effective_patch, true);
        (effective_patch, parsed)
    } else if !entry.staged && entry.unstaged {
        let parsed = parse_unified_hunks(&combined_patch, false);
        (combined_patch, parsed)
    } else if entry.staged && entry.unstaged {
        // Partially staged file (`MM`, `AM`, `RM`, `AD`): fetch staged & unstaged hunks separately
        // so per-hunk `staged` status is exact while keeping `display_patch` & `diff_sha256` combined.
        let staged_patch = run_file_diff(
            executor,
            &ctx.worktree_path,
            &[
                "-c",
                "core.quotepath=false",
                "diff",
                "--no-color",
                "--cached",
                "-M",
                base_ref,
            ],
            &entry.path,
            entry.orig_path.as_deref(),
        )
        .await?;
        let unstaged_patch = run_file_diff(
            executor,
            &ctx.worktree_path,
            &["-c", "core.quotepath=false", "diff", "--no-color", "-M"],
            &entry.path,
            None,
        )
        .await?;

        let mut merged_hunks = parse_unified_hunks(&staged_patch, true);
        merged_hunks.extend(parse_unified_hunks(&unstaged_patch, false));
        merged_hunks.sort_by_key(|h| (h.new_start, h.old_start, !h.staged));
        for (idx, h) in merged_hunks.iter_mut().enumerate() {
            h.index = idx;
        }

        let effective_patch = if combined_patch.is_empty() {
            staged_patch
        } else {
            combined_patch
        };
        (effective_patch, merged_hunks)
    } else {
        // Conflicted / unmerged entry: show combined conflict diff if available.
        let conflict_patch = if combined_patch.is_empty() {
            run_file_diff(
                executor,
                &ctx.worktree_path,
                &["-c", "core.quotepath=false", "diff", "--no-color"],
                &entry.path,
                None,
            )
            .await?
        } else {
            combined_patch
        };
        let parsed = parse_unified_hunks(&conflict_patch, false);
        (conflict_patch, parsed)
    };

    let line_count = hunks.iter().map(|h| h.lines.len()).sum::<usize>().max(patch_hunk_lines);

    let mut context = None;
    if include_oversized && classification.kind == DiffFileKind::Text
        && matches!(status, DiffChangeStatus::Modified | DiffChangeStatus::Renamed)
    {
        let original = entry.orig_path.as_deref().unwrap_or(&entry.path);
        let before = text_blob(executor, &ctx.worktree_path, &format!("{base_ref}:{original}")).await;
        let after = crate::git::files::read_repo_file(&ctx.worktree_path, &entry.path).ok();
        context = before.zip(after);
    }
    let (old_content, new_content) = context.unzip();

    Ok(DiffFileEntry {
        repo_id: ctx.repo_id.clone(),
        repo_common_git_dir: ctx.repo_common_git_dir.clone(),
        repo_name: ctx.repo_name.clone(),
        worktree_id: ctx.worktree_id.clone(),
        worktree_path: ctx.worktree_path_str.clone(),
        worktree_name: ctx.worktree_name.clone(),
        branch_or_sha: ctx.branch_or_sha.clone(),
        path: entry.path.clone(),
        old_path: entry.orig_path.clone(),
        status,
        kind: classification.kind,
        staged: entry.staged,
        unstaged: entry.unstaged,
        insertions,
        deletions,
        byte_size,
        line_count,
        diff_sha256,
        patch_text: if display_patch.is_empty() {
            None
        } else {
            Some(display_patch)
        },
        old_content,
        new_content,
        hunks,
        symlink_target: classification.symlink_target,
        submodule_status: classification.submodule_status,
        viewed_status: ViewedStatus::Unviewed,
        editable: classification.editable,
        read_only_reason: classification.read_only_reason,
    })
}

async fn run_file_diff(
    executor: &GitExecutor,
    worktree_path: &Path,
    base_args: &[&str],
    path: &str,
    old_path: Option<&str>,
) -> AppResult<String> {
    let mut args: Vec<&str> = base_args.to_vec();
    args.push("--");
    if let Some(old) = old_path {
        args.push(old);
    }
    args.push(path);
    let out = executor.run_read(worktree_path, &args).await?;
    Ok(out.stdout_lossy())
}

#[allow(clippy::too_many_arguments)]
async fn compute_tree_diff(
    executor: &GitExecutor,
    store: Option<&ReviewStore>,
    ctx: &WorktreeContext,
    scope_key: &str,
    left_ref: &str,
    right_ref: &str,
    target_file: Option<&str>,
    include_oversized: bool,
) -> AppResult<DiffBundle> {
    let raw_out = executor
        .run_read(
            &ctx.worktree_path,
            &[
                "diff",
                "--raw",
                "-z",
                "-M",
                "--no-abbrev",
                left_ref,
                right_ref,
            ],
        )
        .await?;
    let mut records = parse_diff_raw_z(&raw_out.stdout);
    if let Some(tf) = target_file {
        records.retain(|r| r.path == tf);
    }

    if records.is_empty() {
        return Ok(build_bundle(scope_key.to_string(), Vec::new()));
    }

    let numstat_out = executor
        .run_read(
            &ctx.worktree_path,
            &["diff", "--numstat", "-z", "-M", left_ref, right_ref],
        )
        .await?;
    let numstat = parse_diff_numstat_z(&numstat_out.stdout);
    let numstat_map: HashMap<&str, (usize, usize, bool)> = numstat
        .entries
        .iter()
        .map(|e| (e.path.as_str(), (e.insertions, e.deletions, e.is_binary)))
        .collect();

    // Collect blob sizes in O(1) Git calls via `ls-tree -r -l -z`.
    let mut oid_sizes: HashMap<String, u64> = HashMap::new();
    if right_ref != EMPTY_TREE_SHA {
        if let Ok(ls_out) = executor
            .run_read_raw(&ctx.worktree_path, &["ls-tree", "-r", "-l", "-z", right_ref])
            .await
        {
            if ls_out.exit_code == 0 {
                oid_sizes.extend(parse_ls_tree_sizes_z(&ls_out.stdout));
            }
        }
    }
    if left_ref != EMPTY_TREE_SHA {
        if let Ok(ls_out) = executor
            .run_read_raw(&ctx.worktree_path, &["ls-tree", "-r", "-l", "-z", left_ref])
            .await
        {
            if ls_out.exit_code == 0 {
                for (oid, sz) in parse_ls_tree_sizes_z(&ls_out.stdout) {
                    oid_sizes.entry(oid).or_insert(sz);
                }
            }
        }
    }

    // Check if any entry is oversized so we know whether we can batch-fetch the whole patch in 1 call.
    let mut record_sizes: Vec<u64> = Vec::with_capacity(records.len());
    let mut any_oversized = false;

    for rec in &records {
        let target_oid = if !is_zero_oid(&rec.new_oid) {
            &rec.new_oid
        } else {
            &rec.old_oid
        };
        let is_gitlink = rec.old_mode == "160000" || rec.new_mode == "160000";
        let sz = if is_gitlink || is_zero_oid(target_oid) {
            0
        } else if let Some(&cached) = oid_sizes.get(target_oid) {
            cached
        } else {
            executor
                .run_read_raw(&ctx.worktree_path, &["cat-file", "-s", target_oid])
                .await
                .ok()
                .filter(|o| o.exit_code == 0)
                .and_then(|o| o.stdout_lossy().trim().parse::<u64>().ok())
                .unwrap_or(0)
        };
        record_sizes.push(sz);

        let (ins, del, _) = numstat_map.get(rec.path.as_str()).copied().unwrap_or((0, 0, false));
        if sz > LARGE_FILE_BYTES || (ins + del) > LARGE_CHANGED_LINES {
            any_oversized = true;
        }
    }

    // Fast path: when no file is oversized and not targeting a single file, fetch all patches in 1 Git call.
    let batched_patches: HashMap<&str, String> = if !any_oversized && target_file.is_none() {
        let diff_out = executor
            .run_read(
                &ctx.worktree_path,
                &[
                    "-c",
                    "core.quotepath=false",
                    "diff",
                    "--no-color",
                    "-M",
                    left_ref,
                    right_ref,
                ],
            )
            .await?;
        let full = diff_out.stdout_lossy();
        split_multi_file_patch(&full, &records)
    } else {
        HashMap::new()
    };

    let mut files = Vec::with_capacity(records.len());

    for (rec, byte_size) in records.iter().zip(record_sizes) {
        let status = status_from_raw_code(rec);
        let modes = [rec.old_mode.as_str(), rec.new_mode.as_str()];
        let (ins, del, git_binary) = numstat_map
            .get(rec.path.as_str())
            .copied()
            .unwrap_or((0, 0, false));
        let changed_lines = ins + del;

        // 1. Submodule (`BR-006`)
        if rec.old_mode == "160000" || rec.new_mode == "160000" {
            let sub_patch = batched_patches
                .get(rec.path.as_str())
                .cloned()
                .unwrap_or_default();
            let sub_patch = if sub_patch.is_empty() {
                run_file_diff(
                    executor,
                    &ctx.worktree_path,
                    &[
                        "-c",
                        "core.quotepath=false",
                        "diff",
                        "--no-color",
                        left_ref,
                        right_ref,
                    ],
                    &rec.path,
                    rec.old_path.as_deref(),
                )
                .await
                .unwrap_or_default()
            } else {
                sub_patch
            };
            let pointer_summary = extract_submodule_pointer_summary(&sub_patch);
            let classification = classify_diff_file(&ClassificationInput {
                path: &rec.path,
                status: Some(DiffChangeStatus::Submodule),
                modes: &modes,
                submodule: SubmoduleFlags {
                    is_submodule: true,
                    commit_changed: true,
                    tracked_dirty: false,
                    untracked_dirty: false,
                },
                is_uncommitted_scope: false,
                disk_path: None,
                byte_size: 0,
                changed_lines: 0,
                git_reported_binary: false,
                sample_bytes: None,
                patch_text: None,
                symlink_target_hint: None,
                submodule_status_hint: pointer_summary,
            });
            let sha_input = format!("submodule:{}:{}:{}", rec.path, rec.old_oid, rec.new_oid);
            files.push(DiffFileEntry {
                repo_id: ctx.repo_id.clone(),
                repo_common_git_dir: ctx.repo_common_git_dir.clone(),
                repo_name: ctx.repo_name.clone(),
                worktree_id: ctx.worktree_id.clone(),
                worktree_path: ctx.worktree_path_str.clone(),
                worktree_name: ctx.worktree_name.clone(),
                branch_or_sha: ctx.branch_or_sha.clone(),
                path: rec.path.clone(),
                old_path: rec.old_path.clone(),
                status: DiffChangeStatus::Submodule,
                kind: DiffFileKind::Submodule,
                staged: false,
                unstaged: false,
                insertions: 0,
                deletions: 0,
                byte_size: 0,
                line_count: 0,
                diff_sha256: compute_sha256_hex(sha_input.as_bytes()),
                patch_text: None,
                old_content: None,
                new_content: None,
                hunks: Vec::new(),
                symlink_target: None,
                submodule_status: classification.submodule_status,
                viewed_status: ViewedStatus::Unviewed,
                editable: false,
                read_only_reason: classification.read_only_reason,
            });
            continue;
        }

        // 2. Symlink (`120000`)
        if rec.old_mode == "120000" || rec.new_mode == "120000" {
            let link_oid = if rec.new_mode == "120000" && !is_zero_oid(&rec.new_oid) {
                &rec.new_oid
            } else {
                &rec.old_oid
            };
            let symlink_target = if !is_zero_oid(link_oid) {
                executor
                    .run_read_raw(&ctx.worktree_path, &["cat-file", "-p", link_oid])
                    .await
                    .ok()
                    .filter(|o| o.exit_code == 0)
                    .map(|o| o.stdout_lossy().trim_end_matches('\n').to_string())
            } else {
                None
            };
            let classification = classify_diff_file(&ClassificationInput {
                path: &rec.path,
                status: Some(status.clone()),
                modes: &modes,
                submodule: SubmoduleFlags::default(),
                is_uncommitted_scope: false,
                disk_path: None,
                byte_size,
                changed_lines: 0,
                git_reported_binary: false,
                sample_bytes: None,
                patch_text: None,
                symlink_target_hint: symlink_target,
                submodule_status_hint: None,
            });
            let sha_input = format!("symlink:{}:{}:{}", rec.path, rec.old_oid, rec.new_oid);
            files.push(DiffFileEntry {
                repo_id: ctx.repo_id.clone(),
                repo_common_git_dir: ctx.repo_common_git_dir.clone(),
                repo_name: ctx.repo_name.clone(),
                worktree_id: ctx.worktree_id.clone(),
                worktree_path: ctx.worktree_path_str.clone(),
                worktree_name: ctx.worktree_name.clone(),
                branch_or_sha: ctx.branch_or_sha.clone(),
                path: rec.path.clone(),
                old_path: rec.old_path.clone(),
                status,
                kind: DiffFileKind::Symlink,
                staged: false,
                unstaged: false,
                insertions: 0,
                deletions: 0,
                byte_size,
                line_count: 0,
                diff_sha256: compute_sha256_hex(sha_input.as_bytes()),
                patch_text: None,
                old_content: None,
                new_content: None,
                hunks: Vec::new(),
                symlink_target: classification.symlink_target,
                submodule_status: None,
                viewed_status: ViewedStatus::Unviewed,
                editable: false,
                read_only_reason: classification.read_only_reason,
            });
            continue;
        }

        // 3. Oversized (> 2 MB or > 10,000 changed lines) when `!include_oversized`.
        let is_oversized_size_or_lines =
            byte_size > LARGE_FILE_BYTES || changed_lines > LARGE_CHANGED_LINES;
        if is_oversized_size_or_lines && !include_oversized {
            let classification = classify_diff_file(&ClassificationInput {
                path: &rec.path,
                status: Some(status.clone()),
                modes: &modes,
                submodule: SubmoduleFlags::default(),
                is_uncommitted_scope: false,
                disk_path: None,
                byte_size,
                changed_lines,
                git_reported_binary: git_binary,
                sample_bytes: None,
                patch_text: None,
                symlink_target_hint: None,
                submodule_status_hint: None,
            });
            let diff_sha256 = compute_sha256_hex(
                format!("tree-blob:{}:{}:{}", rec.old_oid, rec.new_oid, rec.path).as_bytes(),
            );
            files.push(DiffFileEntry {
                repo_id: ctx.repo_id.clone(),
                repo_common_git_dir: ctx.repo_common_git_dir.clone(),
                repo_name: ctx.repo_name.clone(),
                worktree_id: ctx.worktree_id.clone(),
                worktree_path: ctx.worktree_path_str.clone(),
                worktree_name: ctx.worktree_name.clone(),
                branch_or_sha: ctx.branch_or_sha.clone(),
                path: rec.path.clone(),
                old_path: rec.old_path.clone(),
                status,
                kind: classification.kind,
                staged: false,
                unstaged: false,
                insertions: ins,
                deletions: del,
                byte_size,
                line_count: changed_lines,
                diff_sha256,
                patch_text: None,
                old_content: None,
                new_content: None,
                hunks: Vec::new(),
                symlink_target: None,
                submodule_status: None,
                viewed_status: ViewedStatus::Unviewed,
                editable: false,
                read_only_reason: classification.read_only_reason,
            });
            continue;
        }

        // Fetch patch text (from batched map or per-file when oversized files exist in this diff).
        let patch = if let Some(p) = batched_patches.get(rec.path.as_str()) {
            p.clone()
        } else {
            run_file_diff(
                executor,
                &ctx.worktree_path,
                &[
                    "-c",
                    "core.quotepath=false",
                    "diff",
                    "--no-color",
                    "-M",
                    left_ref,
                    right_ref,
                ],
                &rec.path,
                rec.old_path.as_deref(),
            )
            .await?
        };

        // For small blobs (<= 1024 bytes), also peek blob bytes to detect LFS pointers on images/binary paths.
        let small_blob_bytes = if byte_size <= 1024 {
            let oid = if !is_zero_oid(&rec.new_oid) {
                &rec.new_oid
            } else {
                &rec.old_oid
            };
            if !is_zero_oid(oid) {
                executor
                    .run_read_raw(&ctx.worktree_path, &["cat-file", "-p", oid])
                    .await
                    .ok()
                    .filter(|o| o.exit_code == 0)
                    .map(|o| o.stdout)
            } else {
                None
            }
        } else {
            None
        };

        let classification = classify_diff_file(&ClassificationInput {
            path: &rec.path,
            status: Some(status.clone()),
            modes: &modes,
            submodule: SubmoduleFlags::default(),
            is_uncommitted_scope: false,
            disk_path: None,
            byte_size,
            changed_lines,
            git_reported_binary: git_binary,
            sample_bytes: small_blob_bytes.as_deref(),
            patch_text: Some(&patch),
            symlink_target_hint: None,
            submodule_status_hint: None,
        });

        let diff_sha256 = if is_oversized_size_or_lines {
            compute_sha256_hex(
                format!("tree-blob:{}:{}:{}", rec.old_oid, rec.new_oid, rec.path).as_bytes(),
            )
        } else if !patch.is_empty() {
            compute_sha256_hex(patch.as_bytes())
        } else {
            compute_sha256_hex(
                format!("tree-blob:{}:{}:{}", rec.old_oid, rec.new_oid, rec.path).as_bytes(),
            )
        };

        let should_withhold = !include_oversized
            && (classification.is_oversized || !matches!(classification.kind, DiffFileKind::Text));

        let (patch_text, hunks, line_count) = if should_withhold {
            (None, Vec::new(), changed_lines)
        } else {
            let parsed_hunks = parse_unified_hunks(&patch, false);
            let lines = parsed_hunks.iter().map(|h| h.lines.len()).sum::<usize>();
            (
                if patch.is_empty() { None } else { Some(patch) },
                parsed_hunks,
                lines,
            )
        };

        let context = if include_oversized && classification.kind == DiffFileKind::Text
            && matches!(status, DiffChangeStatus::Modified | DiffChangeStatus::Renamed)
        {
            let (before, after) = tokio::join!(
                text_blob(executor, &ctx.worktree_path, &rec.old_oid),
                text_blob(executor, &ctx.worktree_path, &rec.new_oid),
            );
            before.zip(after)
        } else {
            None
        };
        let (old_content, new_content) = context.unzip();

        files.push(DiffFileEntry {
            repo_id: ctx.repo_id.clone(),
            repo_common_git_dir: ctx.repo_common_git_dir.clone(),
            repo_name: ctx.repo_name.clone(),
            worktree_id: ctx.worktree_id.clone(),
            worktree_path: ctx.worktree_path_str.clone(),
            worktree_name: ctx.worktree_name.clone(),
            branch_or_sha: ctx.branch_or_sha.clone(),
            path: rec.path.clone(),
            old_path: rec.old_path.clone(),
            status,
            kind: classification.kind,
            staged: false,
            unstaged: false,
            insertions: ins,
            deletions: del,
            byte_size,
            line_count,
            diff_sha256,
            patch_text,
            old_content,
            new_content,
            hunks,
            symlink_target: classification.symlink_target,
            submodule_status: classification.submodule_status,
            viewed_status: ViewedStatus::Unviewed,
            editable: false,
            read_only_reason: classification.read_only_reason,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    hydrate_viewed_statuses(store, ctx, scope_key, &mut files);
    Ok(build_bundle(scope_key.to_string(), files))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_raw_diff_z_including_renames_and_special_paths() {
        let mut raw = Vec::new();
        for tok in [
            ":100644 100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb M",
            "src/spaces & quotes.ts",
            ":100644 100644 cccccccccccccccccccccccccccccccccccccccc cccccccccccccccccccccccccccccccccccccccc R100",
            "old name.rs",
            "new name.rs",
            ":160000 160000 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 M",
            "deps/submod",
        ] {
            raw.extend_from_slice(tok.as_bytes());
            raw.push(0);
        }

        let records = parse_diff_raw_z(&raw);
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].path, "src/spaces & quotes.ts");
        assert_eq!(records[0].old_path, None);
        assert_eq!(records[1].path, "new name.rs");
        assert_eq!(records[1].old_path.as_deref(), Some("old name.rs"));
        assert_eq!(records[2].old_mode, "160000");
        assert_eq!(records[2].path, "deps/submod");
    }

    #[test]
    fn parses_unified_hunks_with_line_numbers_and_staged_flag() {
        let patch = "\
diff --git a/src/lib.rs b/src/lib.rs
index 1111111..2222222 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -1,3 +1,4 @@
 fn a() {
-    old();
+    new_one();
+    new_two();
 }
@@ -10 +11 @@ fn b() {
-    x();
+    y();
";
        let hunks = parse_unified_hunks(patch, true);
        assert_eq!(hunks.len(), 2);
        assert!(hunks[0].staged);
        assert_eq!(hunks[0].old_start, 1);
        assert_eq!(hunks[0].old_lines, 3);
        assert_eq!(hunks[0].new_start, 1);
        assert_eq!(hunks[0].new_lines, 4);
        assert_eq!(hunks[0].lines.len(), 5);
        assert_eq!(hunks[0].lines[1].kind, "del");
        assert_eq!(hunks[0].lines[1].old_line, Some(2));
        assert_eq!(hunks[0].lines[2].kind, "add");
        assert_eq!(hunks[0].lines[2].new_line, Some(2));

        assert_eq!(hunks[1].old_start, 10);
        assert_eq!(hunks[1].old_lines, 1);
        assert_eq!(hunks[1].new_start, 11);
        assert_eq!(hunks[1].new_lines, 1);
    }

    #[test]
    fn rejects_invalid_refs_and_traversal_paths() {
        assert!(validate_git_ref("--exec=evil").is_err());
        assert!(validate_git_ref("").is_err());
        assert!(validate_git_ref("main branch").is_err());
        assert!(validate_git_ref("origin/main").is_ok());
        assert!(validate_git_ref("v1.0.0").is_ok());

        assert!(validate_rel_file_path("../secret").is_err());
        assert!(validate_rel_file_path("/etc/passwd").is_err());
        assert!(validate_rel_file_path("src/main.rs").is_ok());
    }
}
