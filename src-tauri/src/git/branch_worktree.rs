use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::diff::service::validate_git_ref;
use crate::git::conflicts::detect_conflict_state;
use crate::git::executor::{validate_no_nul, GitExecutor};
use crate::git::parser::parse_status_porcelain_v2_z;
use crate::git::worktree::{list_worktrees, DiscoveredWorktree};
use crate::ipc::types::{
    AppError, AppErrorCode, AppErrorExtra, AppResult, BranchInfo, ConflictKind,
    DirtyWorktreeSummary,
};

/// Validates a branch name against flag injection, NUL/whitespace, and forbidden Git ref patterns (`SEC-005`).
pub fn validate_branch_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    validate_git_ref(trimmed)?;
    if trimmed.contains("..")
        || trimmed.contains("@{")
        || trimmed.contains('\\')
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || trimmed == "@"
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Invalid Git branch name: '{trimmed}'"),
        ));
    }
    Ok(trimmed.to_string())
}

/// Lists all local and remote-tracking branches for `worktree_path` (`FR-018`).
pub async fn list_branches(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<Vec<BranchInfo>> {
    let unborn = executor.is_unborn_head(worktree_path).await?;
    let merged_refs: HashSet<String> = if unborn {
        HashSet::new()
    } else {
        match executor
            .run_read_raw(
                worktree_path,
                &[
                    "for-each-ref",
                    "--merged=HEAD",
                    "--format=%(refname)",
                    "refs/heads",
                    "refs/remotes",
                ],
            )
            .await
        {
            Ok(out) if out.exit_code == 0 => out
                .stdout_lossy()
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect(),
            _ => HashSet::new(),
        }
    };

    let out = executor
        .run_read(
            worktree_path,
            &[
                "for-each-ref",
                "--format=%(HEAD)%1f%(refname)%1f%(refname:short)%1f%(objectname)%1f%(upstream:short)%1f%(upstream:track)%1f%(symref)%00",
                "refs/heads",
                "refs/remotes",
            ],
        )
        .await?;

    let mut branches = parse_for_each_ref_branches_z(&out.stdout, &merged_refs);
    branches.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then_with(|| a.is_remote.cmp(&b.is_remote))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(branches)
}

/// Parses NUL-delimited `git for-each-ref` output into [`BranchInfo`] rows.
pub fn parse_for_each_ref_branches_z(
    bytes: &[u8],
    merged_refs: &HashSet<String>,
) -> Vec<BranchInfo> {
    let mut branches = Vec::new();
    for raw_rec in bytes.split(|&b| b == 0) {
        if raw_rec.is_empty() {
            continue;
        }
        // `for-each-ref` appends a newline after each record even with `%00`.
        let rec = String::from_utf8_lossy(raw_rec);
        let cleaned = rec.trim_matches(|c| c == '\n' || c == '\r');
        if cleaned.is_empty() {
            continue;
        }
        let fields: Vec<&str> = cleaned.split('\x1f').collect();
        if fields.len() < 7 {
            continue;
        }

        let head_marker = fields[0].trim();
        let full_ref = fields[1].trim();
        let short_name = fields[2].trim();
        let head_sha = fields[3].trim();
        let upstream_raw = fields[4].trim();
        let track_raw = fields[5].trim();
        let symref = fields[6].trim();

        let is_remote = full_ref.starts_with("refs/remotes/");
        if is_remote && !symref.is_empty() {
            // Skip symbolic remote HEAD pointers like `origin/HEAD -> origin/main`.
            continue;
        }
        if short_name.is_empty() {
            continue;
        }

        let (ahead, behind) = parse_upstream_track(track_raw);
        let upstream = if upstream_raw.is_empty() {
            None
        } else {
            Some(upstream_raw.to_string())
        };

        branches.push(BranchInfo {
            name: short_name.to_string(),
            is_current: head_marker == "*",
            is_remote,
            upstream,
            ahead,
            behind,
            head_sha: head_sha.to_string(),
            merged: merged_refs.contains(full_ref),
        });
    }
    branches
}

fn parse_upstream_track(track: &str) -> (usize, usize) {
    let trimmed = track.trim().trim_start_matches('[').trim_end_matches(']');
    if trimmed.is_empty() || trimmed == "gone" {
        return (0, 0);
    }
    let mut ahead = 0usize;
    let mut behind = 0usize;
    for part in trimmed.split(',') {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("ahead ") {
            ahead = rest.trim().parse::<usize>().unwrap_or(0);
        } else if let Some(rest) = p.strip_prefix("behind ") {
            behind = rest.trim().parse::<usize>().unwrap_or(0);
        }
    }
    (ahead, behind)
}

/// Creates a local branch `name` (optionally starting at `start_point`) (`FR-018`).
pub async fn create_branch(
    executor: &GitExecutor,
    worktree_path: &Path,
    name: &str,
    start_point: Option<&str>,
) -> AppResult<()> {
    let branch_name = validate_branch_name(name)?;
    let start_clean = match start_point.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sp) => {
            validate_git_ref(sp)?;
            Some(sp.to_string())
        }
        None => None,
    };

    let mut args: Vec<&str> = vec!["branch", &branch_name];
    if let Some(ref sp) = start_clean {
        args.push(sp.as_str());
    }
    executor.run_write(worktree_path, &args).await?;
    Ok(())
}

/// Switches `worktree_path` to `name` (`FR-018`, `FR-019`).
///
/// Refuses switching while active unresolved conflicts or pending Merge/Revert state exist (`FR-019`).
pub async fn switch_branch(
    executor: &GitExecutor,
    worktree_path: &Path,
    name: &str,
) -> AppResult<()> {
    let branch_name = validate_branch_name(name)?;

    let conflict = detect_conflict_state(executor, worktree_path).await?;
    if !conflict.conflicted_files.is_empty()
        || matches!(conflict.kind, ConflictKind::Merge | ConflictKind::Revert)
    {
        return Err(AppError::new(
            AppErrorCode::MergeConflict,
            "Cannot switch branches while unresolved conflicts or pending merge/revert exist",
        )
        .with_extra(AppErrorExtra {
            conflicted_files: Some(conflict.conflicted_files),
            ..Default::default()
        }));
    }

    let local_ref = format!("refs/heads/{branch_name}");
    let is_local = executor
        .run_read_raw(worktree_path, &["show-ref", "--verify", "--quiet", &local_ref])
        .await
        .map(|o| o.exit_code == 0)
        .unwrap_or(false);

    if is_local {
        executor
            .run_write(worktree_path, &["switch", &branch_name])
            .await?;
        return Ok(());
    }

    let remote_ref = format!("refs/remotes/{branch_name}");
    let is_remote = executor
        .run_read_raw(worktree_path, &["show-ref", "--verify", "--quiet", &remote_ref])
        .await
        .map(|o| o.exit_code == 0)
        .unwrap_or(false);

    if is_remote {
        if let Some((_, short_local)) = branch_name.split_once('/') {
            let candidate_local = format!("refs/heads/{short_local}");
            let local_exists = executor
                .run_read_raw(
                    worktree_path,
                    &["show-ref", "--verify", "--quiet", &candidate_local],
                )
                .await
                .map(|o| o.exit_code == 0)
                .unwrap_or(false);
            if local_exists {
                executor
                    .run_write(worktree_path, &["switch", short_local])
                    .await?;
            } else {
                executor
                    .run_write(worktree_path, &["switch", "--track", &branch_name])
                    .await?;
            }
            return Ok(());
        }
    }

    executor
        .run_write(worktree_path, &["switch", &branch_name])
        .await?;
    Ok(())
}

/// Deletes local branch `name` using `-d` (safe) or `-D` when `force == true` (`FR-018`).
pub async fn delete_branch(
    executor: &GitExecutor,
    worktree_path: &Path,
    name: &str,
    force: bool,
) -> AppResult<()> {
    let branch_name = validate_branch_name(name)?;
    let flag = if force { "-D" } else { "-d" };
    executor
        .run_write(worktree_path, &["branch", flag, &branch_name])
        .await?;
    Ok(())
}

/// Creates a linked Git worktree at `new_path` for `branch` (`FR-018`).
pub async fn create_worktree(
    executor: &GitExecutor,
    repo_path: &Path,
    new_path: &str,
    branch: &str,
    create_new_branch: bool,
) -> AppResult<()> {
    let clean_path = new_path.trim();
    validate_no_nul(clean_path)?;
    if clean_path.is_empty() || clean_path.starts_with('-') {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Invalid target worktree path: '{new_path}'"),
        ));
    }
    let branch_name = validate_branch_name(branch)?;

    let args: Vec<&str> = if create_new_branch {
        vec!["worktree", "add", "-b", &branch_name, clean_path]
    } else {
        vec!["worktree", "add", clean_path, &branch_name]
    };

    executor.run_write(repo_path, &args).await?;
    Ok(())
}

/// Classifies a worktree's dirtiness across uncommitted files, untracked files, unpushed commits,
/// and unmerged commits vs the repository's default/main branch (`BR-004`).
///
/// Branches with no configured upstream that have unmerged commits vs the default/main branch
/// are classified as both unmerged and unpushed dirty (`TASK-009` risk mitigation).
pub async fn classify_worktree_dirtiness(
    executor: &GitExecutor,
    repo_path: &Path,
    worktree_path: &Path,
) -> AppResult<DirtyWorktreeSummary> {
    let worktrees = list_worktrees(executor, repo_path).await?;
    let target = find_matching_worktree(&worktrees, worktree_path).ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Path '{}' is not a registered worktree of '{}'",
                worktree_path.display(),
                repo_path.display()
            ),
        )
    })?;

    classify_discovered_worktree(executor, &worktrees, target).await
}

async fn classify_discovered_worktree(
    executor: &GitExecutor,
    all_worktrees: &[DiscoveredWorktree],
    target: &DiscoveredWorktree,
) -> AppResult<DirtyWorktreeSummary> {
    let canon_str = canonicalize_best_effort(&target.path)
        .display()
        .to_string();

    if target.is_main {
        return Ok(DirtyWorktreeSummary {
            worktree_path: canon_str,
            uncommitted_count: 0,
            untracked_count: 0,
            unpushed_commits: 0,
            unmerged_commits: 0,
            is_main: true,
        });
    }

    if !target.path.exists() {
        return Ok(DirtyWorktreeSummary {
            worktree_path: canon_str,
            uncommitted_count: 0,
            untracked_count: 0,
            unpushed_commits: 0,
            unmerged_commits: 0,
            is_main: false,
        });
    }

    let status_out = executor
        .run_read(
            &target.path,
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

    let untracked_count = parsed.untracked_count;
    let uncommitted_count = parsed.dirty_file_count.saturating_sub(untracked_count);

    let unmerged_commits = if parsed.unborn {
        0
    } else if let Some(base_ref) = resolve_default_base_ref(executor, all_worktrees, &target.path).await {
        rev_list_count(executor, &target.path, &[&format!("{base_ref}..HEAD")]).await
    } else {
        0
    };

    let unpushed_commits = if parsed.unborn {
        0
    } else if parsed.upstream.is_some() {
        parsed.ahead
    } else {
        let has_remotes = executor
            .run_read_raw(
                &target.path,
                &["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"],
            )
            .await
            .map(|o| o.exit_code == 0 && !o.stdout_lossy().trim().is_empty())
            .unwrap_or(false);

        if has_remotes {
            let not_on_remotes =
                rev_list_count(executor, &target.path, &["HEAD", "--not", "--remotes"]).await;
            not_on_remotes.max(unmerged_commits)
        } else {
            unmerged_commits
        }
    };

    Ok(DirtyWorktreeSummary {
        worktree_path: canon_str,
        uncommitted_count,
        untracked_count,
        unpushed_commits,
        unmerged_commits,
        is_main: false,
    })
}

/// Removes a linked Git worktree strictly enforcing `BR-004`:
///
/// 1. Deleting the main repository worktree (`is_main == true`) is **ALWAYS DENIED** with
///    `AppErrorCode::DirtyWorktreeBlocked` regardless of `force_confirmed`.
/// 2. Any linked worktree with uncommitted changes, untracked files, unpushed commits, or
///    unmerged commits is **intercepted** with `AppErrorCode::DirtyWorktreeBlocked` carrying
///    `dirty_summary` unless `force_confirmed == true`.
/// 3. Clean linked worktrees run `git worktree remove <path>`; explicitly strong-confirmed dirty
///    linked worktrees run `git worktree remove --force <path>`.
pub async fn remove_worktree(
    executor: &GitExecutor,
    repo_path: &Path,
    worktree_path: &Path,
    force_confirmed: bool,
) -> AppResult<()> {
    let worktrees = list_worktrees(executor, repo_path).await?;
    let target = find_matching_worktree(&worktrees, worktree_path).ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Path '{}' is not a registered worktree of '{}'",
                worktree_path.display(),
                repo_path.display()
            ),
        )
    })?;

    let summary = classify_discovered_worktree(executor, &worktrees, target).await?;

    // BR-004: Deleting the main repository working tree is unconditionally prohibited.
    if summary.is_main {
        return Err(AppError::new(
            AppErrorCode::DirtyWorktreeBlocked,
            "Deleting the main repository working tree is prohibited (BR-004)",
        )
        .with_extra(AppErrorExtra {
            dirty_summary: Some(summary),
            ..Default::default()
        }));
    }

    let is_dirty = summary.uncommitted_count > 0
        || summary.untracked_count > 0
        || summary.unpushed_commits > 0
        || summary.unmerged_commits > 0;

    if is_dirty && !force_confirmed {
        return Err(AppError::new(
            AppErrorCode::DirtyWorktreeBlocked,
            format!(
                "Worktree '{}' has {} uncommitted, {} untracked, {} unpushed, {} unmerged item(s); explicit strong confirmation is required before force-removing (BR-004)",
                summary.worktree_path,
                summary.uncommitted_count,
                summary.untracked_count,
                summary.unpushed_commits,
                summary.unmerged_commits
            ),
        )
        .with_extra(AppErrorExtra {
            dirty_summary: Some(summary),
            ..Default::default()
        }));
    }

    let target_str = summary.worktree_path.clone();
    if force_confirmed {
        executor
            .run_write(repo_path, &["worktree", "remove", "--force", &target_str])
            .await?;
    } else {
        executor
            .run_write(repo_path, &["worktree", "remove", &target_str])
            .await?;
    }

    Ok(())
}

fn find_matching_worktree<'a>(
    worktrees: &'a [DiscoveredWorktree],
    candidate: &Path,
) -> Option<&'a DiscoveredWorktree> {
    let canon_candidate = canonicalize_best_effort(candidate);
    worktrees
        .iter()
        .find(|wt| canonicalize_best_effort(&wt.path) == canon_candidate || wt.path == candidate)
}

async fn resolve_default_base_ref(
    executor: &GitExecutor,
    worktrees: &[DiscoveredWorktree],
    worktree_path: &Path,
) -> Option<String> {
    // 1. Prefer conventional default local branches (`main`, `master`).
    for candidate in ["refs/heads/main", "refs/heads/master"] {
        if let Ok(out) = executor
            .run_read_raw(
                worktree_path,
                &["show-ref", "--verify", "--quiet", candidate],
            )
            .await
        {
            if out.exit_code == 0 {
                return Some(candidate.to_string());
            }
        }
    }

    // 2. Fallback to the main worktree's current branch or HEAD commit.
    if let Some(main_wt) = worktrees.iter().find(|w| w.is_main) {
        if let Some(ref b) = main_wt.branch {
            let full = format!("refs/heads/{b}");
            if executor
                .run_read_raw(worktree_path, &["show-ref", "--verify", "--quiet", &full])
                .await
                .map(|o| o.exit_code == 0)
                .unwrap_or(false)
            {
                return Some(full);
            }
        }
        if let Some(ref sha) = main_wt.head {
            return Some(sha.clone());
        }
    }

    // 3. Final fallback to origin/HEAD symbolic target if present.
    if let Ok(out) = executor
        .run_read_raw(
            worktree_path,
            &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
        )
        .await
    {
        if out.exit_code == 0 {
            let target = out.stdout_lossy().trim().to_string();
            if !target.is_empty() {
                return Some(target);
            }
        }
    }

    None
}

async fn rev_list_count(executor: &GitExecutor, worktree_path: &Path, args: &[&str]) -> usize {
    let mut full_args = vec!["rev-list", "--count"];
    full_args.extend_from_slice(args);
    match executor.run_read_raw(worktree_path, &full_args).await {
        Ok(out) if out.exit_code == 0 => out.stdout_lossy().trim().parse::<usize>().unwrap_or(0),
        _ => 0,
    }
}

fn canonicalize_best_effort(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_branch_names_safely() {
        assert!(validate_branch_name("feat/git-ops").is_ok());
        assert!(validate_branch_name("release-1.0").is_ok());
        assert!(validate_branch_name("-bad-flag").is_err());
        assert!(validate_branch_name("a..b").is_err());
        assert!(validate_branch_name("a@{0}").is_err());
        assert!(validate_branch_name("bad name").is_err());
        assert!(validate_branch_name("").is_err());
    }

    #[test]
    fn parses_for_each_ref_branches_and_upstream_track() {
        let mut merged = HashSet::new();
        merged.insert("refs/heads/main".to_string());
        merged.insert("refs/heads/done".to_string());

        let raw = concat!(
            "*\x1frefs/heads/main\x1fmain\x1faaaaaaa\x1forigin/main\x1f[ahead 2, behind 1]\x1f\0\n",
            " \x1frefs/heads/feat/wip\x1ffeat/wip\x1fbbbbbbb\x1f\x1f\x1f\0\n",
            " \x1frefs/remotes/origin/HEAD\x1forigin/HEAD\x1faaaaaaa\x1f\x1f\x1frefs/remotes/origin/main\0\n",
            " \x1frefs/remotes/origin/main\x1forigin/main\x1fccccccc\x1f\x1f\x1f\0\n",
        );

        let parsed = parse_for_each_ref_branches_z(raw.as_bytes(), &merged);
        assert_eq!(parsed.len(), 3); // origin/HEAD skipped!

        assert!(parsed[0].is_current);
        assert!(!parsed[0].is_remote);
        assert_eq!(parsed[0].name, "main");
        assert_eq!(parsed[0].upstream.as_deref(), Some("origin/main"));
        assert_eq!(parsed[0].ahead, 2);
        assert_eq!(parsed[0].behind, 1);
        assert!(parsed[0].merged);

        assert!(!parsed[1].is_current);
        assert_eq!(parsed[1].name, "feat/wip");
        assert!(!parsed[1].merged);

        assert!(parsed[2].is_remote);
        assert_eq!(parsed[2].name, "origin/main");
    }
}
