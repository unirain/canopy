use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppError, AppErrorCode, AppResult};

/// Directory names strictly skipped during workspace repository discovery (`FR-001`).
/// Skipping `.git` also guarantees `.git/objects` and `.git/logs` are never walked.
pub const SKIPPED_DISCOVERY_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    ".hg",
    ".svn",
    ".DS_Store",
];

/// Single worktree entry parsed from `git worktree list --porcelain -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredWorktree {
    pub path: PathBuf,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub prunable: bool,
    pub prunable_reason: Option<String>,
    pub locked: bool,
    pub locked_reason: Option<String>,
    pub is_main: bool,
}

/// Parses raw NUL-delimited bytes from `git worktree list --porcelain -z`.
///
/// Each worktree stanza consists of NUL-terminated attribute lines terminated by
/// an empty NUL record (`\0\0`). Per `git-worktree(1)`, the first stanza is always
/// the main worktree.
pub fn parse_worktree_list_porcelain_z(bytes: &[u8]) -> Vec<DiscoveredWorktree> {
    let mut worktrees = Vec::new();
    let mut current: Option<DiscoveredWorktree> = None;

    for token in bytes.split(|&b| b == 0) {
        if token.is_empty() {
            if let Some(mut wt) = current.take() {
                wt.is_main = worktrees.is_empty();
                worktrees.push(wt);
            }
            continue;
        }

        let line = String::from_utf8_lossy(token);

        if let Some(path_str) = line.strip_prefix("worktree ") {
            if let Some(mut wt) = current.take() {
                wt.is_main = worktrees.is_empty();
                worktrees.push(wt);
            }
            current = Some(DiscoveredWorktree {
                path: PathBuf::from(path_str),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                prunable: false,
                prunable_reason: None,
                locked: false,
                locked_reason: None,
                is_main: false,
            });
            continue;
        }

        let Some(ref mut wt) = current else {
            continue;
        };

        if let Some(sha) = line.strip_prefix("HEAD ") {
            let trimmed = sha.trim();
            // Unborn worktrees emit the all-zero OID.
            if !trimmed.is_empty() && !trimmed.bytes().all(|b| b == b'0') {
                wt.head = Some(trimmed.to_string());
            } else {
                wt.head = None;
            }
        } else if let Some(branch_ref) = line.strip_prefix("branch ") {
            let clean = branch_ref
                .strip_prefix("refs/heads/")
                .unwrap_or(branch_ref)
                .to_string();
            wt.branch = Some(clean);
        } else if line == "detached" {
            wt.detached = true;
            wt.branch = None;
        } else if line == "bare" {
            wt.bare = true;
        } else if line == "prunable" {
            wt.prunable = true;
        } else if let Some(reason) = line.strip_prefix("prunable ") {
            wt.prunable = true;
            wt.prunable_reason = Some(reason.to_string());
        } else if line == "locked" {
            wt.locked = true;
        } else if let Some(reason) = line.strip_prefix("locked ") {
            wt.locked = true;
            wt.locked_reason = Some(reason.to_string());
        }
    }

    if let Some(mut wt) = current.take() {
        wt.is_main = worktrees.is_empty();
        worktrees.push(wt);
    }

    worktrees
}

/// Lists all worktrees belonging to the Git repository at `repo_path` via
/// `git worktree list --porcelain -z` (read-only, `GIT_OPTIONAL_LOCKS=0`).
pub async fn list_worktrees(
    executor: &GitExecutor,
    repo_path: &Path,
) -> AppResult<Vec<DiscoveredWorktree>> {
    let out = executor
        .run_read(repo_path, &["worktree", "list", "--porcelain", "-z"])
        .await?;
    let mut worktrees = parse_worktree_list_porcelain_z(&out.stdout);
    for wt in &mut worktrees {
        if let Ok(canon) = fs::canonicalize(&wt.path) {
            wt.path = canon;
        }
    }
    Ok(worktrees)
}

/// Returns `true` if a directory name must be skipped during repo root discovery.
pub fn should_skip_discovery_dir(name: &str) -> bool {
    SKIPPED_DISCOVERY_DIRS.contains(&name)
}

/// Checks whether `dir` is a Git repository root or linked worktree root
/// (containing either a `.git` directory or a `.git` file with a `gitdir:` pointer).
pub fn is_git_worktree_root(dir: &Path) -> bool {
    let dot_git = dir.join(".git");
    let Ok(meta) = fs::symlink_metadata(&dot_git) else {
        return false;
    };
    if meta.is_dir() {
        return true;
    }
    if !meta.is_file() || meta.len() > 8192 {
        return false;
    }
    let mut contents = String::new();
    if fs::File::open(dot_git)
        .and_then(|f| f.take(8192).read_to_string(&mut contents))
        .is_err()
    {
        return false;
    }
    contents
        .strip_prefix("gitdir:")
        .map(str::trim)
        .is_some_and(|target| !target.is_empty() && dir.join(target).is_dir())
}

#[derive(Debug, Default)]
pub struct DiscoveryResult {
    pub repos: Vec<PathBuf>,
    pub truncated: bool,
    pub invalid: Vec<PathBuf>,
}

pub fn discover_repos_under_root(root_path: &Path) -> AppResult<Vec<PathBuf>> {
    Ok(discover_repos_under_root_bounded(root_path)?.repos)
}

/// Preview and ongoing scans share the same stable breadth-first order and limits.
pub fn discover_repos_under_root_bounded(root_path: &Path) -> AppResult<DiscoveryResult> {
    if !root_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Workspace root does not exist: {}", root_path.display()),
        ));
    }
    if !root_path.is_dir() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Workspace root is not a directory: {}", root_path.display()),
        ));
    }

    let root = fs::canonicalize(root_path)
        .map_err(|_| AppError::new(AppErrorCode::InvalidPath, "无法读取目录"))?;
    let mut result = DiscoveryResult::default();
    let mut visited = HashSet::new();
    let mut queue = std::collections::VecDeque::from([(root, 0)]);
    while let Some((dir, depth)) = queue.pop_front() {
        if dir
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(should_skip_discovery_dir)
            || fs::canonicalize(&dir).as_ref().ok() != Some(&dir)
            || !visited.insert(dir.clone())
        {
            continue;
        }
        if is_git_worktree_root(&dir) {
            result.repos.push(dir);
            if result.repos.len() == 100 {
                result.truncated = true;
                break;
            }
            continue;
        }
        if fs::symlink_metadata(dir.join(".git")).is_ok() {
            result.invalid.push(dir);
            continue;
        }
        if depth == 4 {
            continue;
        }
        if let Ok(entries) = fs::read_dir(dir) {
            let mut children: Vec<_> = entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path())
                .collect();
            children.sort_unstable();
            queue.extend(children.into_iter().map(|p| (p, depth + 1)));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_worktree_list_porcelain_z_with_main_linked_detached_bare_and_prunable() {
        let mut raw = Vec::new();
        for tok in [
            "worktree /repos/main app",
            "HEAD 70706d42e0629dc1831167728ca7d85ec9ec8bfe",
            "branch refs/heads/main",
            "",
            "worktree /repos/wt-detached",
            "HEAD 1111111111111111111111111111111111111111",
            "detached",
            "locked working on feature",
            "",
            "worktree /repos/wt-gone",
            "HEAD 0000000000000000000000000000000000000000",
            "branch refs/heads/orphan",
            "prunable gitdir file points to non-existent location",
            "",
            "worktree /repos/bare.git",
            "bare",
            "",
        ] {
            raw.extend_from_slice(tok.as_bytes());
            raw.push(0);
        }

        let list = parse_worktree_list_porcelain_z(&raw);
        assert_eq!(list.len(), 4);

        assert!(list[0].is_main);
        assert_eq!(list[0].path, PathBuf::from("/repos/main app"));
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert!(!list[0].detached);

        assert!(!list[1].is_main);
        assert!(list[1].detached);
        assert_eq!(list[1].branch, None);
        assert!(list[1].locked);
        assert_eq!(list[1].locked_reason.as_deref(), Some("working on feature"));

        assert!(!list[2].is_main);
        assert_eq!(list[2].head, None);
        assert!(list[2].prunable);
        assert_eq!(
            list[2].prunable_reason.as_deref(),
            Some("gitdir file points to non-existent location")
        );

        assert!(!list[3].is_main);
        assert!(list[3].bare);
    }
}
