use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::diff::service::{validate_git_ref, validate_rel_file_path};
use crate::git::conflicts::detect_conflict_state;
use crate::git::executor::{validate_no_nul, GitExecutor};
use crate::git::patch::validate_patch_text;
use crate::ipc::types::{
    AppError, AppErrorCode, AppErrorExtra, AppResult, ConflictKind, StashEntry,
};
use crate::os::trash::{move_to_trash_with, MacOsTrashBackend, TrashBackend};

/// Discards unstaged working-tree changes for a single tracked file via
/// `git restore --worktree -- <file_path>` (`FR-016`, `BR-001`, `SEC-005`).
///
/// Restoring `--worktree` without `--source` restores from the index, preserving any
/// already-staged index hunks 100% intact.
pub async fn discard_tracked_file(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
) -> AppResult<()> {
    validate_rel_file_path(file_path)?;
    executor
        .run_write(worktree_path, &["restore", "--worktree", "--", file_path])
        .await?;
    Ok(())
}

/// Discards an unstaged tracked hunk/line patch from the working tree via
/// `git apply --reverse --unidiff-zero` (`FR-016`, `BR-001`, `SEC-005`).
///
/// Operates exclusively on the working tree (without `--cached`), preserving already-staged
/// index hunks 100% intact.
pub async fn discard_tracked_hunk(
    executor: &GitExecutor,
    worktree_path: &Path,
    patch: &str,
) -> AppResult<()> {
    validate_patch_text(patch)?;
    let normalized = ensure_trailing_newline(patch);
    executor
        .run_write_with_stdin(
            worktree_path,
            &["apply", "--reverse", "--unidiff-zero"],
            normalized.as_bytes(),
        )
        .await?;
    Ok(())
}

/// Moves an untracked file, untracked directory, or untracked symlink inside `worktree_path`
/// to the macOS Trash (`FR-016`, `BR-003`, `IR-005`, `SEC-002`, `spec.md` condition #4).
///
/// - Serializes under the repository's per-common-git-dir write mutex.
/// - Rejects path traversal (`..`), `.git` metadata targets, and tracked paths.
/// - Validates target via `lstat` + parent `realpath` (`validate_trash_target`) so broken or
///   out-of-root symlinks are trashed safely without dereferencing their target.
/// - If Trash move fails, aborts with `AppErrorCode::TrashFailed` and NEVER unlinks permanently.
pub async fn discard_untracked_path(
    executor: &GitExecutor,
    worktree_path: &Path,
    rel_path: &str,
) -> AppResult<PathBuf> {
    discard_untracked_path_with(executor, worktree_path, rel_path, &MacOsTrashBackend).await
}

/// Testable entry point for [`discard_untracked_path`] accepting a custom [`TrashBackend`].
pub async fn discard_untracked_path_with<B: TrashBackend>(
    executor: &GitExecutor,
    worktree_path: &Path,
    rel_path: &str,
    trash_backend: &B,
) -> AppResult<PathBuf> {
    let trimmed = rel_path.trim_end_matches('/');
    validate_rel_file_path(trimmed)?;

    let rel_p = Path::new(trimmed);
    for comp in rel_p.components() {
        if let Component::Normal(seg) = comp {
            if seg == ".git" {
                return Err(AppError::new(
                    AppErrorCode::InvalidPath,
                    "Refusing to move .git metadata to Trash",
                ));
            }
        } else {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("Invalid relative untracked path: '{rel_path}'"),
            ));
        }
    }

    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", worktree_path.display()),
        ));
    }

    let canon_worktree = fs::canonicalize(worktree_path).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Failed to canonicalize worktree {}: {e}",
                worktree_path.display()
            ),
        )
    })?;

    // Acquire the repository write mutex to serialize against concurrent staging/commit ops.
    let _write_guard = executor.acquire_write_guard(&canon_worktree).await?;

    // Defense-in-depth: refuse trashing any path (or directory) that contains tracked files.
    let tracked_check = executor
        .run_read(&canon_worktree, &["ls-files", "-z", "--", trimmed])
        .await?;
    if !tracked_check.stdout.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Refusing to trash tracked path '{trimmed}' via untracked discard; use tracked file discard instead"
            ),
        ));
    }

    let target = canon_worktree.join(rel_p);
    move_to_trash_with(&target, &[canon_worktree], trash_backend)
}

/// Reverts commit `sha` via `git revert --no-edit <sha>` (`FR-016`, `FR-019`).
///
/// On merge conflict, returns structured `AppErrorCode::MergeConflict` with the exact list of
/// conflicted files while leaving `REVERT_HEAD` active for conflict resolution/completion/abort.
pub async fn revert_commit(
    executor: &GitExecutor,
    worktree_path: &Path,
    sha: &str,
) -> AppResult<()> {
    let trimmed = sha.trim();
    validate_git_ref(trimmed)?;

    match executor
        .run_write(worktree_path, &["revert", "--no-edit", trimmed])
        .await
    {
        Ok(_) => Ok(()),
        Err(mut err) => {
            if let Ok(conflict) = detect_conflict_state(executor, worktree_path).await {
                if conflict.kind == ConflictKind::Revert || !conflict.conflicted_files.is_empty() {
                    err.code = AppErrorCode::MergeConflict;
                    err.message = format!(
                        "Reverting '{trimmed}' produced conflicts in {} file(s); resolve externally then complete or abort revert",
                        conflict.conflicted_files.len()
                    );
                    err.extra_mut().conflicted_files = Some(conflict.conflicted_files);
                }
            }
            Err(err)
        }
    }
}

/// Lists stash entries for `worktree_path` using NUL-delimited `git stash list` (`FR-016`).
pub async fn list_stashes(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<Vec<StashEntry>> {
    let out = executor
        .run_read(
            worktree_path,
            &["stash", "list", "-z", "--format=%gd%x1f%gs%x1f%aI"],
        )
        .await?;
    Ok(parse_stash_list_z(&out.stdout))
}

/// Parses NUL-delimited `git stash list -z --format=%gd%x1f%gs%x1f%aI` output.
pub fn parse_stash_list_z(bytes: &[u8]) -> Vec<StashEntry> {
    let mut entries = Vec::new();

    for (pos, raw_rec) in bytes.split(|&b| b == 0).enumerate() {
        if raw_rec.is_empty() {
            continue;
        }
        let rec = String::from_utf8_lossy(raw_rec);
        let mut parts = rec.splitn(3, '\x1f');
        let ref_name = parts.next().unwrap_or("").trim().to_string();
        if ref_name.is_empty() {
            continue;
        }
        let raw_subject = parts.next().unwrap_or("").trim();
        let created_at = parts.next().unwrap_or("").trim().to_string();

        let index = parse_stash_index(&ref_name).unwrap_or(pos);
        let (branch, message) = parse_stash_subject(raw_subject);

        entries.push(StashEntry {
            index,
            ref_name,
            message,
            branch,
            created_at,
        });
    }

    entries
}

fn parse_stash_index(ref_name: &str) -> Option<usize> {
    let start = ref_name.find('{')?;
    let end = ref_name[start + 1..].find('}')?;
    ref_name[start + 1..start + 1 + end].parse::<usize>().ok()
}

fn parse_stash_subject(subject: &str) -> (Option<String>, String) {
    for prefix in ["WIP on ", "On "] {
        if let Some(rest) = subject.strip_prefix(prefix) {
            if let Some((branch, msg)) = rest.split_once(':') {
                let branch_clean = branch.trim();
                let msg_clean = msg.trim();
                let branch_opt = if branch_clean.is_empty() {
                    None
                } else {
                    Some(branch_clean.to_string())
                };
                let final_msg = if msg_clean.is_empty() {
                    subject.to_string()
                } else {
                    msg_clean.to_string()
                };
                return (branch_opt, final_msg);
            }
        }
    }
    (None, subject.to_string())
}

/// Creates a new stash entry via `git stash push [-u] [-m <message>]` (`FR-016`).
pub async fn stash_save(
    executor: &GitExecutor,
    worktree_path: &Path,
    message: Option<&str>,
    include_untracked: bool,
) -> AppResult<()> {
    let mut args: Vec<&str> = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    let clean_msg = message.map(str::trim).filter(|m| !m.is_empty());
    if let Some(msg) = clean_msg {
        validate_no_nul(msg)?;
        args.push("-m");
        args.push(msg);
    }

    executor.run_write(worktree_path, &args).await?;
    Ok(())
}

/// Applies `stash@{index}` without dropping it (`FR-016`, `FR-019`).
pub async fn stash_apply(
    executor: &GitExecutor,
    worktree_path: &Path,
    index: usize,
) -> AppResult<()> {
    let stash_ref = format!("stash@{{{index}}}");
    match executor
        .run_write(worktree_path, &["stash", "apply", &stash_ref])
        .await
    {
        Ok(_) => Ok(()),
        Err(mut err) => {
            if let Ok(conflict) = detect_conflict_state(executor, worktree_path).await {
                if !conflict.conflicted_files.is_empty() {
                    err.code = AppErrorCode::MergeConflict;
                    err.message = format!(
                        "Applying {stash_ref} produced conflicts in {} file(s); resolve externally and stage files (destructive Abort is disabled for Stash conflicts)",
                        conflict.conflicted_files.len()
                    );
                    err.extra_mut().conflicted_files = Some(conflict.conflicted_files);
                }
            }
            Err(err)
        }
    }
}

/// Pops `stash@{index}` (`FR-016`, `FR-019`, `spec.md` approval condition #3).
///
/// When `git stash pop` produces conflicts, Git preserves `stash@{index}` intact without dropping
/// it, and this function surfaces `AppErrorCode::MergeConflict` with exact conflicted files.
pub async fn stash_pop(
    executor: &GitExecutor,
    worktree_path: &Path,
    index: usize,
) -> AppResult<()> {
    let stash_ref = format!("stash@{{{index}}}");
    match executor
        .run_write(worktree_path, &["stash", "pop", &stash_ref])
        .await
    {
        Ok(_) => Ok(()),
        Err(mut err) => {
            if let Ok(conflict) = detect_conflict_state(executor, worktree_path).await {
                if !conflict.conflicted_files.is_empty() {
                    err.code = AppErrorCode::MergeConflict;
                    err.message = format!(
                        "Popping {stash_ref} produced conflicts in {} file(s); {stash_ref} was preserved intact. Resolve conflicts externally and stage files to return to normal dirty state.",
                        conflict.conflicted_files.len()
                    );
                    let extra = err.extra_mut();
                    extra.conflicted_files = Some(conflict.conflicted_files);
                    if extra.details.is_none() {
                        extra.details = Some(format!(
                            "{stash_ref} was preserved because conflicts occurred during pop."
                        ));
                    }
                }
            }
            Err(err)
        }
    }
}

/// Drops `stash@{index}` (`FR-016`, called only after UI confirmation modal).
pub async fn stash_drop(
    executor: &GitExecutor,
    worktree_path: &Path,
    index: usize,
) -> AppResult<()> {
    let stash_ref = format!("stash@{{{index}}}");
    executor
        .run_write(worktree_path, &["stash", "drop", &stash_ref])
        .await
        .map_err(|mut err| {
            if err.extra.is_none() {
                err = err.with_extra(AppErrorExtra::default());
            }
            err
        })?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stash_list_z_entries_and_branches() {
        let raw = b"stash@{0}\x1fOn feat/ops: save WIP edits\x1f2026-12-26T08:10:00+00:00\0stash@{1}\x1fWIP on main: a1b2c3d initial commit\x1f2026-12-25T12:00:00+00:00\0";
        let entries = parse_stash_list_z(raw);
        assert_eq!(entries.len(), 2);

        assert_eq!(entries[0].index, 0);
        assert_eq!(entries[0].ref_name, "stash@{0}");
        assert_eq!(entries[0].branch.as_deref(), Some("feat/ops"));
        assert_eq!(entries[0].message, "save WIP edits");
        assert_eq!(entries[0].created_at, "2026-12-26T08:10:00+00:00");

        assert_eq!(entries[1].index, 1);
        assert_eq!(entries[1].ref_name, "stash@{1}");
        assert_eq!(entries[1].branch.as_deref(), Some("main"));
        assert_eq!(entries[1].message, "a1b2c3d initial commit");
    }
}
