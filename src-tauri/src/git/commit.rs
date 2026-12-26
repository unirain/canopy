use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use crate::git::conflicts::detect_conflict_state;
use crate::git::executor::{validate_no_nul, GitExecutor};
use crate::ipc::types::{AppError, AppErrorCode, AppErrorExtra, AppResult, ConflictKind};

/// Commits staged changes (or amends `HEAD` when `amend == true`) via system `git` CLI (`FR-015`).
///
/// - NEVER passes `--no-verify` (`FR-020`, `BR-001`).
/// - Blocks committing while unresolved unmerged paths exist (`FR-019`).
/// - Supports completing resolved Merge / Revert states (`MERGE_HEAD` / `REVERT_HEAD` pending
///   with zero unmerged paths), falling back to Git's prepared `MERGE_MSG` if `message` is blank
///   and rejecting `--amend` during an active merge/revert.
/// - Passes `message` via stdin (`git commit [-amend] -F -`) so arbitrary multi-line or
///   special-character commit messages never touch shell quoting (`SEC-005`).
/// - On Git hook rejection (`pre-commit`, `prepare-commit-msg`, `commit-msg`, etc.), returns
///   `AppErrorCode::HookRejected` with complete `stderr` + `stdout` preserved and leaves the
///   staged index untouched (`FR-020`).
/// - Returns the resulting `HEAD` commit SHA on success.
pub async fn commit_changes(
    executor: &GitExecutor,
    worktree_path: &Path,
    message: &str,
    amend: bool,
) -> AppResult<String> {
    validate_no_nul(message)?;

    let conflict_state = detect_conflict_state(executor, worktree_path)
        .await
        .unwrap_or_default();

    if !conflict_state.conflicted_files.is_empty() {
        return Err(AppError::new(
            AppErrorCode::MergeConflict,
            format!(
                "Cannot commit while {} unresolved conflicted file(s) remain",
                conflict_state.conflicted_files.len()
            ),
        )
        .with_extra(AppErrorExtra {
            conflicted_files: Some(conflict_state.conflicted_files),
            ..Default::default()
        }));
    }

    let is_pending_conflict_completion =
        matches!(conflict_state.kind, ConflictKind::Merge | ConflictKind::Revert)
            && conflict_state.ready_to_complete;

    if amend && is_pending_conflict_completion {
        return Err(AppError::new(
            AppErrorCode::GitError,
            "Cannot amend while completing a pending merge or revert commit",
        ));
    }

    let effective_message: String = if message.trim().is_empty() {
        if is_pending_conflict_completion {
            if let Some(prepared) = conflict_state.prepared_message {
                prepared
            } else {
                return Err(AppError::new(
                    AppErrorCode::GitError,
                    "Commit message must not be empty",
                ));
            }
        } else {
            return Err(AppError::new(
                AppErrorCode::GitError,
                "Commit message must not be empty",
            ));
        }
    } else {
        message.to_string()
    };

    let args: &[&str] = if amend {
        &["commit", "--amend", "-F", "-"]
    } else {
        &["commit", "-F", "-"]
    };

    match executor
        .run_write_with_stdin(worktree_path, args, effective_message.as_bytes())
        .await
    {
        Ok(_) => {
            let rev = executor
                .run_read(worktree_path, &["rev-parse", "HEAD"])
                .await?;
            Ok(rev.stdout_lossy().trim().to_string())
        }
        Err(mut err) => {
            if err.code == AppErrorCode::GitError
                && is_likely_commit_hook_rejection(executor, worktree_path, &err).await
            {
                err.code = AppErrorCode::HookRejected;
                err.message =
                    "Git hook rejected `commit`; staged changes and draft message were preserved"
                        .to_string();
            }
            Err(err)
        }
    }
}

/// Checks whether current `HEAD` is already reachable from its configured upstream tracking branch
/// (`git merge-base --is-ancestor HEAD @{u}`) so UI can gate `Amend` behind an explicit rewrite
/// warning (`FR-015`, `BR-001`).
///
/// Returns `Ok(false)` cleanly when `HEAD` is unborn, detached, or has no upstream configured.
pub async fn check_head_pushed(executor: &GitExecutor, worktree_path: &Path) -> AppResult<bool> {
    if executor.is_unborn_head(worktree_path).await? {
        return Ok(false);
    }

    let upstream_probe = executor
        .run_read_raw(worktree_path, &["rev-parse", "--verify", "--quiet", "@{u}"])
        .await?;
    if upstream_probe.exit_code != 0 {
        return Ok(false);
    }

    let ancestor = executor
        .run_read_raw(
            worktree_path,
            &["merge-base", "--is-ancestor", "HEAD", "@{u}"],
        )
        .await?;
    Ok(ancestor.exit_code == 0)
}

/// Detects commit hook rejections even when a custom `.git/hooks/pre-commit` or `commit-msg`
/// script writes arbitrary domain text (e.g. linter output) without literally printing the word
/// `"hook"` or `"pre-commit"`.
async fn is_likely_commit_hook_rejection(
    executor: &GitExecutor,
    worktree_path: &Path,
    err: &AppError,
) -> bool {
    let stderr = err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("");
    let stdout = err
        .extra
        .as_ref()
        .and_then(|e| e.stdout.as_deref())
        .unwrap_or("");
    let combined = format!("{stderr}\n{stdout}").to_ascii_lowercase();

    // Exclude well-known native `git commit` failure reasons so they remain `GitError`.
    for native_reason in [
        "nothing to commit",
        "nothing added to commit",
        "no changes added to commit",
        "changes not staged for commit",
        "author identity unknown",
        "please tell me who you are",
        "unable to auto-detect email",
        "aborting commit due to empty commit message",
        "you have nothing to amend",
        "you are in the middle of a",
        "cannot do a partial commit",
        "gpg failed to sign",
        "failed to sign the data",
        "not a git repository",
        "unmerged files",
        "unresolved conflict",
        "committing is not possible because you have unmerged files",
    ] {
        if combined.contains(native_reason) {
            return false;
        }
    }

    has_executable_commit_hook(executor, worktree_path).await
}

async fn has_executable_commit_hook(executor: &GitExecutor, worktree_path: &Path) -> bool {
    let hooks_dir = resolve_hooks_dir(executor, worktree_path).await;
    let Some(dir) = hooks_dir else {
        return false;
    };
    for hook_name in ["pre-commit", "prepare-commit-msg", "commit-msg"] {
        let candidate = dir.join(hook_name);
        if let Ok(meta) = std::fs::metadata(&candidate) {
            if meta.is_file() && (meta.permissions().mode() & 0o111 != 0) {
                return true;
            }
        }
    }
    false
}

async fn resolve_hooks_dir(executor: &GitExecutor, worktree_path: &Path) -> Option<PathBuf> {
    if let Ok(out) = executor
        .run_read_raw(worktree_path, &["config", "--path", "--get", "core.hooksPath"])
        .await
    {
        if out.exit_code == 0 {
            let raw = out.stdout_lossy().trim().to_string();
            if !raw.is_empty() {
                let p = PathBuf::from(&raw);
                return Some(if p.is_absolute() {
                    p
                } else {
                    worktree_path.join(p)
                });
            }
        }
    }
    executor.resolve_git_path(worktree_path, "hooks").await.ok()
}
