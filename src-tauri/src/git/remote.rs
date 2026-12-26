use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::Notify;

use crate::env::EnvResolver;
use crate::git::conflicts::detect_conflict_state;
use crate::git::executor::{validate_not_bare_force_push, GitExecutor};
use crate::ipc::types::{AppError, AppErrorCode, AppResult, ConflictKind};

/// Builds the strictly safe argument list for `git push` (`BR-002`, `FR-017`).
///
/// Bare `--force` / `-f` is NEVER constructed under any code path; only `--force-with-lease`
/// is permitted when `force_with_lease == true`.
pub fn build_push_args<'a>(
    force_with_lease: bool,
    upstream_setup: Option<(&'a str, &'a str)>,
) -> Vec<&'a str> {
    let mut args = vec!["push"];
    if force_with_lease {
        args.push("--force-with-lease");
    }
    if let Some((remote, branch)) = upstream_setup {
        args.push("--set-upstream");
        args.push(remote);
        args.push(branch);
    }

    debug_assert!(
        !args.iter().any(|a| *a == "--force" || *a == "-f"),
        "BR-002 invariant violated: bare force push is strictly prohibited"
    );
    args
}

/// Runs `git fetch --prune` via `GitExecutor` (`FR-017`, `IR-001`, `OBS-003`).
pub async fn git_fetch(executor: &GitExecutor, worktree_path: &Path) -> AppResult<()> {
    git_fetch_cancellable(executor, worktree_path, None).await
}

/// Cancellable variant of [`git_fetch`].
pub async fn git_fetch_cancellable(
    executor: &GitExecutor,
    worktree_path: &Path,
    cancel: Option<Arc<Notify>>,
) -> AppResult<()> {
    executor
        .run_remote_cancellable(worktree_path, &["fetch", "--prune"], cancel)
        .await
        .map(|_| ())
        .map_err(enrich_remote_error)
}

/// Runs `git pull` via `GitExecutor` (`FR-017`, `FR-019`, `OBS-003`).
///
/// Respects explicit user `pull.rebase` / `pull.ff` config if configured; when neither is set
/// (Git 2.50 default), passes `--no-rebase` so divergent branches perform a standard merge pull
/// rather than failing with `Need to specify how to reconcile divergent branches`.
pub async fn git_pull(executor: &GitExecutor, worktree_path: &Path) -> AppResult<()> {
    git_pull_cancellable(executor, worktree_path, None).await
}

/// Cancellable variant of [`git_pull`].
pub async fn git_pull_cancellable(
    executor: &GitExecutor,
    worktree_path: &Path,
    cancel: Option<Arc<Notify>>,
) -> AppResult<()> {
    let has_pull_strategy = has_git_config_key(executor, worktree_path, "pull.rebase").await
        || has_git_config_key(executor, worktree_path, "pull.ff").await;
    let args: &[&str] = if has_pull_strategy {
        &["pull"]
    } else {
        &["pull", "--no-rebase"]
    };

    match executor
        .run_remote_cancellable(worktree_path, args, cancel)
        .await
    {
        Ok(_) => Ok(()),
        Err(mut err) => {
            if let Ok(conflict) = detect_conflict_state(executor, worktree_path).await {
                if conflict.kind == ConflictKind::Merge || !conflict.conflicted_files.is_empty() {
                    err.code = AppErrorCode::MergeConflict;
                    err.message = format!(
                        "Pull produced merge conflicts in {} file(s); resolve externally then complete or abort merge",
                        conflict.conflicted_files.len()
                    );
                    err.extra_mut().conflicted_files = Some(conflict.conflicted_files);
                    return Err(err);
                }
            }
            Err(enrich_remote_error(err))
        }
    }
}

/// Runs `git push` or `git push --force-with-lease` (`FR-017`, `FR-020`, `BR-002`, `OBS-003`).
///
/// - NEVER constructs or executes bare `--force` or `-f` (`BR-002`).
/// - Preserves full `pre-push` hook stderr/stdout as `AppErrorCode::HookRejected` while leaving
///   local commits untouched (`FR-020`).
/// - Enriches `AUTH_REQUIRED` and `INDEX_LOCKED` errors with `EnvResolver` diagnostic hints (`OBS-003`).
pub async fn git_push(
    executor: &GitExecutor,
    worktree_path: &Path,
    force_with_lease: bool,
) -> AppResult<()> {
    git_push_cancellable(executor, worktree_path, force_with_lease, None).await
}

/// Cancellable variant of [`git_push`].
pub async fn git_push_cancellable(
    executor: &GitExecutor,
    worktree_path: &Path,
    force_with_lease: bool,
    cancel: Option<Arc<Notify>>,
) -> AppResult<()> {
    let upstream_setup = resolve_missing_upstream_target(executor, worktree_path).await;
    let args = build_push_args(
        force_with_lease,
        upstream_setup
            .as_ref()
            .map(|(remote, branch)| (remote.as_str(), branch.as_str())),
    );
    // Runtime BR-002 defense-in-depth assertion.
    validate_not_bare_force_push(&args)?;

    match executor
        .run_remote_cancellable(worktree_path, &args, cancel)
        .await
    {
        Ok(_) => Ok(()),
        Err(mut err) => {
            if err.code == AppErrorCode::HookRejected {
                err.message =
                    "Git pre-push hook rejected push; local commits remain untouched".to_string();
                return Err(err);
            }
            if err.code == AppErrorCode::GitError
                && is_likely_pre_push_hook_rejection(executor, worktree_path, &err).await
            {
                err.code = AppErrorCode::HookRejected;
                err.message =
                    "Git pre-push hook rejected push; local commits remain untouched".to_string();
                return Err(err);
            }
            Err(enrich_remote_error(err))
        }
    }
}

/// Enriches remote/lock errors with `EnvResolver` diagnostic hints (`OBS-003`) and promotes
/// SSH/Keychain failure signatures to `AppErrorCode::AuthRequired`.
pub fn enrich_remote_error(mut err: AppError) -> AppError {
    if err.code == AppErrorCode::GitError {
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
        let lower = format!("{stderr}\n{stdout}\n{}", err.message).to_ascii_lowercase();

        if lower.contains("permission denied (publickey")
            || lower.contains("could not read from remote repository")
            || lower.contains("could not read username")
            || lower.contains("could not read password")
            || lower.contains("terminal prompts disabled")
            || lower.contains("authentication failed")
            || lower.contains("ssh_askpass")
            || lower.contains("no such identity")
            || lower.contains("host key verification failed")
        {
            err.code = AppErrorCode::AuthRequired;
            err.message = "Git remote authentication failed; verify SSH agent (SSH_AUTH_SOCK) or macOS Keychain credentials".to_string();
        }
    }

    if matches!(
        err.code,
        AppErrorCode::AuthRequired | AppErrorCode::IndexLocked
    ) {
        let hints = EnvResolver::global().hints().clone();
        if err
            .extra
            .as_ref()
            .and_then(|e| e.env_hints.as_ref())
            .is_none()
        {
            err.extra_mut().env_hints = Some(hints.clone());
        }
        if err.code == AppErrorCode::AuthRequired
            && err
                .extra
                .as_ref()
                .and_then(|e| e.details.as_ref())
                .is_none()
        {
            let ssh_status = if hints.ssh_auth_sock_present {
                "SSH_AUTH_SOCK detected"
            } else {
                "SSH_AUTH_SOCK missing (run `ssh-add --apple-use-keychain` in terminal)"
            };
            let path_status = if hints.path_present {
                "PATH resolved"
            } else {
                "PATH fallback active"
            };
            err.extra_mut().details = Some(format!(
                "EnvResolver ({}) status: {path_status}; {ssh_status}.",
                hints.shell
            ));
        }
    }

    err
}

async fn has_git_config_key(executor: &GitExecutor, worktree_path: &Path, key: &str) -> bool {
    executor
        .run_read_raw(worktree_path, &["config", "--get", key])
        .await
        .map(|out| out.exit_code == 0 && !out.stdout_lossy().trim().is_empty())
        .unwrap_or(false)
}

/// If the current checked-out branch has no configured upstream (`@{u}`) and a remote exists
/// (`origin` or the sole configured remote), returns `Some((remote, branch))` so `git push`
/// can set upstream cleanly without requiring manual CLI setup.
async fn resolve_missing_upstream_target(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> Option<(String, String)> {
    let upstream_probe = executor
        .run_read_raw(worktree_path, &["rev-parse", "--verify", "--quiet", "@{u}"])
        .await
        .ok()?;
    if upstream_probe.exit_code == 0 {
        return None;
    }

    let branch_out = executor
        .run_read_raw(worktree_path, &["symbolic-ref", "--short", "-q", "HEAD"])
        .await
        .ok()?;
    if branch_out.exit_code != 0 {
        return None;
    }
    let branch = branch_out.stdout_lossy().trim().to_string();
    if branch.is_empty() || branch.starts_with('-') {
        return None;
    }

    let remotes_out = executor.run_read_raw(worktree_path, &["remote"]).await.ok()?;
    if remotes_out.exit_code != 0 {
        return None;
    }
    let remotes: Vec<String> = remotes_out
        .stdout_lossy()
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
        .map(ToString::to_string)
        .collect();
    if remotes.is_empty() {
        return None;
    }
    let remote = if remotes.iter().any(|r| r == "origin") {
        "origin".to_string()
    } else if remotes.len() == 1 {
        remotes[0].clone()
    } else {
        return None;
    };

    Some((remote, branch))
}

async fn is_likely_pre_push_hook_rejection(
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

    for native_reason in [
        "non-fast-forward",
        "stale info",
        "fetch first",
        "[rejected]",
        "no configured push destination",
        "has no upstream branch",
        "does not appear to be a git repository",
        "could not resolve host",
        "could not read from remote",
        "permission denied",
        "authentication failed",
        "unable to access",
        "could not read username",
        "terminal prompts disabled",
        "src refspec",
        "everything up-to-date",
    ] {
        if combined.contains(native_reason) {
            return false;
        }
    }

    has_executable_pre_push_hook(executor, worktree_path).await
}

async fn has_executable_pre_push_hook(executor: &GitExecutor, worktree_path: &Path) -> bool {
    let Some(dir) = resolve_hooks_dir(executor, worktree_path).await else {
        return false;
    };
    let candidate = dir.join("pre-push");
    if let Ok(meta) = std::fs::metadata(&candidate) {
        return meta.is_file() && (meta.permissions().mode() & 0o111 != 0);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_push_args_never_emits_bare_force_flag() {
        let cases = [
            build_push_args(false, None),
            build_push_args(true, None),
            build_push_args(false, Some(("origin", "feat/x"))),
            build_push_args(true, Some(("origin", "feat/x"))),
        ];

        for args in cases {
            assert!(!args.contains(&"--force"));
            assert!(!args.contains(&"-f"));
            assert!(validate_not_bare_force_push(&args).is_ok());
        }

        let lease_args = build_push_args(true, None);
        assert_eq!(lease_args, vec!["push", "--force-with-lease"]);
    }

    #[test]
    fn enrich_remote_error_attaches_env_hints_for_auth_and_lock() {
        let raw_auth = AppError::new(
            AppErrorCode::GitError,
            "fatal: Could not read from remote repository.",
        );
        let enriched = enrich_remote_error(raw_auth);
        assert_eq!(enriched.code, AppErrorCode::AuthRequired);
        let extra = enriched.extra.expect("extra hints");
        assert!(extra.env_hints.is_some());
        assert!(extra.details.is_some());

        let raw_lock = AppError::new(AppErrorCode::IndexLocked, "locked");
        let enriched_lock = enrich_remote_error(raw_lock);
        assert_eq!(enriched_lock.code, AppErrorCode::IndexLocked);
        assert!(enriched_lock
            .extra
            .as_ref()
            .and_then(|e| e.env_hints.as_ref())
            .is_some());
    }
}
