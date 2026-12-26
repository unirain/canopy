use std::path::Path;

use crate::diff::service::validate_rel_file_path;
use crate::git::executor::GitExecutor;
use crate::git::patch::validate_patch_text;
use crate::ipc::types::AppResult;

/// Validates a list of repository-relative file paths (`SEC-002`, `SEC-005`).
/// Filenames starting with `-` (e.g. `-evil.txt`) are permitted because all commands
/// pass explicit `--` pathspec separators.
fn validate_paths(paths: &[String]) -> AppResult<()> {
    for path in paths {
        validate_rel_file_path(path)?;
    }
    Ok(())
}

/// Stages one or more files in `worktree_path` via `git add -- <paths>` under the
/// per-common-git-dir write mutex (`FR-015`, `SEC-005`).
pub async fn stage_files(
    executor: &GitExecutor,
    worktree_path: &Path,
    paths: &[String],
) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    validate_paths(paths)?;

    let mut args: Vec<&str> = Vec::with_capacity(paths.len() + 2);
    args.push("add");
    args.push("--");
    for path in paths {
        args.push(path.as_str());
    }

    executor.run_write(worktree_path, &args).await?;
    Ok(())
}

/// Unstages one or more files in `worktree_path` under the per-common-git-dir write mutex (`FR-015`).
///
/// Per `spec.md` approval condition #4, repositories with an unborn `HEAD` (zero commits)
/// execute `git rm --cached -- <paths>` instead of `git restore --staged -- <paths>`.
pub async fn unstage_files(
    executor: &GitExecutor,
    worktree_path: &Path,
    paths: &[String],
) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    validate_paths(paths)?;

    let unborn = executor.is_unborn_head(worktree_path).await?;
    let mut args: Vec<&str> = Vec::with_capacity(paths.len() + 3);
    if unborn {
        args.push("rm");
        args.push("--cached");
        args.push("--");
    } else {
        args.push("restore");
        args.push("--staged");
        args.push("--");
    }
    for path in paths {
        args.push(path.as_str());
    }

    executor.run_write(worktree_path, &args).await?;
    Ok(())
}

/// Stages a minimal unified diff hunk/line patch into the Git index via
/// `git apply --cached --unidiff-zero` (`FR-015`, `SEC-005`).
pub async fn stage_hunk(
    executor: &GitExecutor,
    worktree_path: &Path,
    patch: &str,
) -> AppResult<()> {
    validate_patch_text(patch)?;
    let normalized = ensure_trailing_newline(patch);
    executor
        .run_write_with_stdin(
            worktree_path,
            &["apply", "--cached", "--unidiff-zero"],
            normalized.as_bytes(),
        )
        .await?;
    Ok(())
}

/// Unstages a minimal unified diff hunk/line patch from the Git index via
/// `git apply --cached --reverse --unidiff-zero` (`FR-015`, `SEC-005`).
pub async fn unstage_hunk(
    executor: &GitExecutor,
    worktree_path: &Path,
    patch: &str,
) -> AppResult<()> {
    validate_patch_text(patch)?;
    let normalized = ensure_trailing_newline(patch);
    executor
        .run_write_with_stdin(
            worktree_path,
            &["apply", "--cached", "--reverse", "--unidiff-zero"],
            normalized.as_bytes(),
        )
        .await?;
    Ok(())
}

fn ensure_trailing_newline(patch: &str) -> String {
    if patch.ends_with('\n') {
        patch.to_string()
    } else {
        let mut s = String::with_capacity(patch.len() + 1);
        s.push_str(patch);
        s.push('\n');
        s
    }
}
