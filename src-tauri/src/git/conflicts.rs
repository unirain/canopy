use std::fs;
use std::path::Path;

use crate::git::executor::GitExecutor;
use crate::git::parser::parse_status_porcelain_v2_z;
use crate::ipc::types::{
    AppError, AppErrorCode, AppErrorExtra, AppResult, ConflictKind, ConflictState,
};

/// Detects the authoritative conflict state of `worktree_path` (`FR-019`, `spec.md` condition #3).
///
/// Uses `git rev-parse --path-format=absolute --git-path` for `MERGE_HEAD`, `REVERT_HEAD`, and
/// `MERGE_MSG` so main repositories and linked worktrees (where `.git` is a file) behave identically.
///
/// Semantics:
/// - `MERGE_HEAD` present -> `ConflictKind::Merge`, `can_abort = true`,
///   `ready_to_complete = conflicted_files.is_empty()`.
/// - `REVERT_HEAD` present -> `ConflictKind::Revert`, `can_abort = true`,
///   `ready_to_complete = conflicted_files.is_empty()`.
/// - Neither `MERGE_HEAD` nor `REVERT_HEAD` present, but unmerged `u` entries exist ->
///   `ConflictKind::Stash`, `can_abort = false` (destructive Abort strictly disabled per
///   `spec.md` approval condition #3), `ready_to_complete = false`. Once all unmerged entries
///   are resolved (`git add`), `detect_conflict_state` returns `ConflictKind::None` (normal dirty state).
pub async fn detect_conflict_state(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<ConflictState> {
    let status_out = executor
        .run_read(
            worktree_path,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await?;
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);
    detect_conflict_state_with_files(executor, worktree_path, &parsed.conflicted_files).await
}

/// Same as [`detect_conflict_state`] when unmerged paths from `status --porcelain=v2 -z` are
/// already known.
pub async fn detect_conflict_state_with_files(
    executor: &GitExecutor,
    worktree_path: &Path,
    conflicted_files: &[String],
) -> AppResult<ConflictState> {
    let merge_head_exists = executor
        .resolve_git_path(worktree_path, "MERGE_HEAD")
        .await
        .map(|p| p.exists())
        .unwrap_or(false);

    let revert_head_exists = executor
        .resolve_git_path(worktree_path, "REVERT_HEAD")
        .await
        .map(|p| p.exists())
        .unwrap_or(false);

    let kind = if merge_head_exists {
        ConflictKind::Merge
    } else if revert_head_exists {
        ConflictKind::Revert
    } else if !conflicted_files.is_empty() {
        ConflictKind::Stash
    } else {
        ConflictKind::None
    };

    if kind == ConflictKind::None {
        return Ok(ConflictState::default());
    }

    let has_pending_head = merge_head_exists || revert_head_exists;
    let ready_to_complete = conflicted_files.is_empty() && has_pending_head;
    let can_abort = has_pending_head;

    let prepared_message = if has_pending_head {
        read_prepared_merge_message(executor, worktree_path).await
    } else {
        None
    };

    Ok(ConflictState {
        kind,
        conflicted_files: conflicted_files.to_vec(),
        ready_to_complete,
        prepared_message,
        can_abort,
    })
}

/// Reads and cleans Git's prepared `MERGE_MSG` (stripping `#` comment lines added by Git for
/// conflicted paths) via `git rev-parse --path-format=absolute --git-path MERGE_MSG`.
pub async fn read_prepared_merge_message(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> Option<String> {
    let msg_path = executor
        .resolve_git_path(worktree_path, "MERGE_MSG")
        .await
        .ok()?;
    if !msg_path.is_file() {
        return None;
    }
    let raw = fs::read_to_string(&msg_path).ok()?;
    clean_prepared_message(&raw)
}

/// Strips Git `#` comment lines and trims leading/trailing whitespace from a `MERGE_MSG` file.
pub fn clean_prepared_message(raw: &str) -> Option<String> {
    let cleaned_lines: Vec<&str> = raw
        .lines()
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .filter(|line| !line.trim_start().starts_with('#'))
        .collect();
    let joined = cleaned_lines.join("\n").trim().to_string();
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

/// Aborts an active `Merge` or `Revert` conflict (`FR-019`).
///
/// Strictly refuses destructive abort for `ConflictKind::Stash` (`spec.md` approval condition #3)
/// so `git reset --merge` is never invoked against uncommitted worktree state.
pub async fn abort_conflict(executor: &GitExecutor, worktree_path: &Path) -> AppResult<()> {
    let state = detect_conflict_state(executor, worktree_path).await?;
    match state.kind {
        ConflictKind::Merge => {
            executor
                .run_write(worktree_path, &["merge", "--abort"])
                .await?;
            Ok(())
        }
        ConflictKind::Revert => {
            executor
                .run_write(worktree_path, &["revert", "--abort"])
                .await?;
            Ok(())
        }
        ConflictKind::Stash => Err(AppError::new(
            AppErrorCode::MergeConflict,
            "Destructive Abort is disabled for Stash apply/pop conflicts (spec.md condition #3) to avoid losing local changes. Resolve conflicts manually and stage them; your popped stash entry remains preserved.",
        )
        .with_extra(AppErrorExtra {
            conflicted_files: Some(state.conflicted_files),
            ..Default::default()
        })),
        ConflictKind::None => Err(AppError::new(
            AppErrorCode::GitError,
            "No active merge or revert conflict to abort",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_git_merge_msg_comment_lines() {
        let raw = "Merge branch 'main' of /tmp/origin.git\n\n# Conflicts:\n#\tconflict.txt\n";
        assert_eq!(
            clean_prepared_message(raw).as_deref(),
            Some("Merge branch 'main' of /tmp/origin.git")
        );

        let revert_raw = "Revert \"feat: update foo\"\n\nThis reverts commit 1234567.\n\n# Conflicts:\n#\tsrc/foo.rs\n";
        assert_eq!(
            clean_prepared_message(revert_raw).as_deref(),
            Some("Revert \"feat: update foo\"\n\nThis reverts commit 1234567.")
        );

        assert_eq!(clean_prepared_message("# only comments\n  # more\n"), None);
    }
}
