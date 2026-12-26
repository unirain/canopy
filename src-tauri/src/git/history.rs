use std::collections::HashSet;
use std::fs;
use std::path::Path;

use crate::diff::service::validate_rel_file_path;
use crate::git::blame::is_shallow_repository;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, FileHistoryEntry};

/// Default per-page commit limit for file & line history queries (`TASK-011` bounded pagination).
pub const DEFAULT_HISTORY_LIMIT: usize = 50;

/// Maximum commit count allowed per request for file & line history queries (`TASK-011`).
pub const MAX_HISTORY_LIMIT: usize = 200;

const RECORD_SEP: u8 = 0x1e;
const FIELD_SEP: u8 = 0x1f;

/// Structured report returned by [`get_file_history_report`] and [`get_line_history_report`].
#[derive(Debug, Clone)]
pub struct HistoryReport {
    pub entries: Vec<FileHistoryEntry>,
    pub is_shallow: bool,
    pub has_shallow_boundary: bool,
}

pub fn clamp_history_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_HISTORY_LIMIT).clamp(1, MAX_HISTORY_LIMIT)
}

fn decorations_has_grafted(decorations: &str) -> bool {
    decorations
        .split(',')
        .map(str::trim)
        .any(|tok| tok == "grafted")
}

async fn read_shallow_boundary_shas(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<(bool, HashSet<String>)> {
    let is_shallow = is_shallow_repository(executor, worktree_path).await?;
    if !is_shallow {
        return Ok((false, HashSet::new()));
    }

    let mut set = HashSet::new();
    if let Ok(shallow_path) = executor.resolve_git_path(worktree_path, "shallow").await {
        if let Ok(content) = fs::read_to_string(&shallow_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    set.insert(trimmed.to_string());
                }
            }
        }
    }

    Ok((true, set))
}

fn format_history_short_sha(sha: &str, is_shallow_boundary: bool) -> String {
    let prefix = &sha[..7.min(sha.len())];
    if is_shallow_boundary {
        format!("^{prefix}")
    } else {
        prefix.to_string()
    }
}

/// Parses `git log --follow -z --name-status --format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f%D%x1f` output.
///
/// Captures `old_path` accurately on rename (`R100` / `R0xx`) and copy (`C100`) entries while
/// handling filenames with spaces, quotes, Unicode, or leading `-` safely via `-z` NUL delimiters.
pub fn parse_follow_history_z(
    raw: &[u8],
    is_shallow: bool,
    shallow_shas: &HashSet<String>,
) -> AppResult<(Vec<FileHistoryEntry>, bool)> {
    let mut entries = Vec::new();
    let mut has_shallow_boundary = false;

    for record in raw.split(|&b| b == RECORD_SEP) {
        if record.is_empty() {
            continue;
        }

        let mut fields = record.splitn(6, |&b| b == FIELD_SEP);
        let sha_bytes = fields.next().unwrap_or_default();
        let author_bytes = fields.next().unwrap_or_default();
        let ts_bytes = fields.next().unwrap_or_default();
        let subject_bytes = fields.next().unwrap_or_default();
        let deco_bytes = fields.next().unwrap_or_default();
        let tail_bytes = fields.next().unwrap_or_default();

        let sha = String::from_utf8_lossy(sha_bytes).trim().to_string();
        if sha.is_empty() {
            continue;
        }
        let author = String::from_utf8_lossy(author_bytes).into_owned();
        let timestamp = String::from_utf8_lossy(ts_bytes)
            .trim()
            .parse::<i64>()
            .unwrap_or(0);
        let subject = String::from_utf8_lossy(subject_bytes).into_owned();
        let decorations = String::from_utf8_lossy(deco_bytes);

        let is_boundary =
            is_shallow && (shallow_shas.contains(&sha) || decorations_has_grafted(&decorations));
        if is_boundary {
            has_shallow_boundary = true;
        }

        // Parse trailing `-z --name-status` tokens.
        // Git emits `\0\nR100\0<old_path>\0<new_path>\0` or `\0\nM\0<path>\0`.
        let mut old_path: Option<String> = None;
        let nul_tokens: Vec<&[u8]> = tail_bytes.split(|&b| b == 0).collect();
        let mut idx = 0;
        while idx < nul_tokens.len() {
            let tok = String::from_utf8_lossy(nul_tokens[idx]);
            let status = tok.trim();
            if status.is_empty() {
                idx += 1;
                continue;
            }
            if status.starts_with('R') || status.starts_with('C') {
                if let Some(old_bytes) = nul_tokens.get(idx + 1) {
                    let old_str = String::from_utf8_lossy(old_bytes).into_owned();
                    if !old_str.is_empty() {
                        old_path = Some(old_str);
                    }
                }
                idx += 3;
            } else {
                idx += 2;
            }
        }

        entries.push(FileHistoryEntry {
            short_sha: format_history_short_sha(&sha, is_boundary),
            sha,
            author,
            timestamp,
            subject,
            old_path,
        });
    }

    Ok((entries, has_shallow_boundary))
}

/// Parses `git log -L <start>,<end>:<file> --no-patch --format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f%D`
/// output into [`FileHistoryEntry`] items.
pub fn parse_line_history(
    raw: &[u8],
    is_shallow: bool,
    shallow_shas: &HashSet<String>,
) -> AppResult<(Vec<FileHistoryEntry>, bool)> {
    let mut entries = Vec::new();
    let mut has_shallow_boundary = false;

    for record in raw.split(|&b| b == RECORD_SEP) {
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(5, |&b| b == FIELD_SEP);
        let sha_bytes = fields.next().unwrap_or_default();
        let author_bytes = fields.next().unwrap_or_default();
        let ts_bytes = fields.next().unwrap_or_default();
        let subject_bytes = fields.next().unwrap_or_default();
        let deco_bytes = fields.next().unwrap_or_default();

        let sha = String::from_utf8_lossy(sha_bytes).trim().to_string();
        if sha.is_empty() {
            continue;
        }
        let author = String::from_utf8_lossy(author_bytes).into_owned();
        let timestamp = String::from_utf8_lossy(ts_bytes)
            .trim()
            .parse::<i64>()
            .unwrap_or(0);
        let subject = String::from_utf8_lossy(subject_bytes).into_owned();
        let decorations = String::from_utf8_lossy(deco_bytes);
        let decorations_trimmed = decorations.trim();

        let is_boundary = is_shallow
            && (shallow_shas.contains(&sha) || decorations_has_grafted(decorations_trimmed));
        if is_boundary {
            has_shallow_boundary = true;
        }

        entries.push(FileHistoryEntry {
            short_sha: format_history_short_sha(&sha, is_boundary),
            sha,
            author,
            timestamp,
            subject,
            old_path: None,
        });
    }

    Ok((entries, has_shallow_boundary))
}

/// Returns single-file commit history across renames (`git log --follow --name-status -z`) along
/// with shallow-clone boundary diagnostics (`FR-025`, `SEC-005`).
pub async fn get_file_history_report(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    limit: Option<usize>,
) -> AppResult<HistoryReport> {
    validate_rel_file_path(file_path)?;

    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", worktree_path.display()),
        ));
    }

    let (is_shallow, shallow_shas) = read_shallow_boundary_shas(executor, worktree_path).await?;
    if executor.is_unborn_head(worktree_path).await? {
        return Ok(HistoryReport {
            entries: Vec::new(),
            is_shallow,
            has_shallow_boundary: false,
        });
    }

    let bounded_limit = clamp_history_limit(limit);
    let limit_str = bounded_limit.to_string();

    let out = executor
        .run_read(
            worktree_path,
            &[
                "log",
                "--follow",
                "-n",
                &limit_str,
                "-z",
                "--name-status",
                "--format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f%D%x1f",
                "--",
                file_path,
            ],
        )
        .await?;

    let (entries, has_shallow_boundary) =
        parse_follow_history_z(&out.stdout, is_shallow, &shallow_shas)?;

    Ok(HistoryReport {
        entries,
        is_shallow,
        has_shallow_boundary,
    })
}

/// Returns bounded single-file commit history (`git log --follow`, default 50, max 200) (`FR-025`).
pub async fn get_file_history(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let report = get_file_history_report(executor, worktree_path, file_path, limit).await?;
    Ok(report.entries)
}

fn stderr_indicates_missing_or_out_of_bounds_line_history(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("there is no path")
        || lower.contains("no such path")
        || (lower.contains("has only ") && lower.contains(" lines"))
}

/// Returns commit evolution touching `[start_line, end_line]` (`git log -L start,end:file
/// --no-patch`) along with shallow-clone boundary diagnostics (`FR-025`, `SEC-005`).
pub async fn get_line_history_report(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    start_line: usize,
    end_line: usize,
    limit: Option<usize>,
) -> AppResult<HistoryReport> {
    validate_rel_file_path(file_path)?;

    if start_line == 0 || end_line < start_line {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Invalid line range {start_line}..={end_line}: require 1 <= start_line <= end_line"
            ),
        ));
    }

    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", worktree_path.display()),
        ));
    }

    let (is_shallow, shallow_shas) = read_shallow_boundary_shas(executor, worktree_path).await?;
    if executor.is_unborn_head(worktree_path).await? {
        return Ok(HistoryReport {
            entries: Vec::new(),
            is_shallow,
            has_shallow_boundary: false,
        });
    }

    let bounded_limit = clamp_history_limit(limit);
    let limit_str = bounded_limit.to_string();
    let range_spec = format!("{start_line},{end_line}:{file_path}");

    let out = executor
        .run_read_raw(
            worktree_path,
            &[
                "log",
                "-n",
                &limit_str,
                "-L",
                &range_spec,
                "--no-patch",
                "--format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f%D",
            ],
        )
        .await?;

    if out.exit_code != 0 {
        let stderr = out.stderr_lossy();
        if stderr_indicates_missing_or_out_of_bounds_line_history(&stderr) {
            return Ok(HistoryReport {
                entries: Vec::new(),
                is_shallow,
                has_shallow_boundary: false,
            });
        }
        return Err(AppError::new(
            AppErrorCode::GitError,
            format!(
                "git log -L failed for '{}' ({start_line}..={end_line}): {}",
                file_path,
                stderr.trim()
            ),
        ));
    }

    let (entries, has_shallow_boundary) =
        parse_line_history(&out.stdout, is_shallow, &shallow_shas)?;

    Ok(HistoryReport {
        entries,
        is_shallow,
        has_shallow_boundary,
    })
}

/// Returns bounded selected-line commit evolution (`git log -L start,end:file`, default 50, max 200)
/// (`FR-025`).
pub async fn get_line_history(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    start_line: usize,
    end_line: usize,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let report =
        get_line_history_report(executor, worktree_path, file_path, start_line, end_line, limit)
            .await?;
    Ok(report.entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_history_limits_between_1_and_200_default_50() {
        assert_eq!(clamp_history_limit(None), 50);
        assert_eq!(clamp_history_limit(Some(0)), 1);
        assert_eq!(clamp_history_limit(Some(25)), 25);
        assert_eq!(clamp_history_limit(Some(999)), 200);
    }

    #[test]
    fn parses_follow_history_with_rename_and_shallow_graft() {
        let raw = b"\x1e1111111111111111111111111111111111111111\x1fAlice\x1f1700000200\x1fRename file\x1fHEAD -> main\x1f\0\nR100\0old dir/-file.rs\0new dir/file.rs\0\x1e2222222222222222222222222222222222222222\x1fBob\x1f1700000100\x1fInitial\x1fgrafted\x1f\0\nA\0old dir/-file.rs\0";
        let shallow_shas = HashSet::new();
        let (entries, has_boundary) =
            parse_follow_history_z(raw, true, &shallow_shas).expect("parse follow");
        assert!(has_boundary);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].short_sha, "1111111");
        assert_eq!(entries[0].old_path.as_deref(), Some("old dir/-file.rs"));
        assert_eq!(entries[1].short_sha, "^2222222");
        assert_eq!(entries[1].sha, "2222222222222222222222222222222222222222");
        assert_eq!(entries[1].old_path, None);
    }
}
