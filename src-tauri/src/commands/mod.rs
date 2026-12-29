pub mod bench;
pub mod blame_history;
pub mod commit;
pub mod diagnostics;
pub mod diff;
pub mod edit;
pub mod git_ops;
pub mod graph;
pub mod os;
pub mod review;
pub mod workspace;

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::ipc::types::{AppError, AppErrorCode, AppResult, BranchInfo, WorktreeSummary};
use crate::os::trash::canonicalize_inside_roots;
use crate::store::ReviewStore;
use crate::AppState;

/// Collects all registered workspace roots, registered repository roots, and known linked
/// worktree paths from `ReviewStore`, together with canonical registered `common_git_dir` paths.
///
/// Intentionally excludes `state.log_dir` and `state.db_path.parent()` (`Application Support`)
/// so Git/File/Edit IPC commands can never read `wa-diff.db` or log files (`SEC-002`).
pub(crate) fn collect_registered_repo_roots(state: &AppState) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut roots = Vec::new();
    let mut common_git_dirs = Vec::new();

    if state.db_path.exists() {
        if let Ok(store) = ReviewStore::open(&state.db_path) {
            if let Ok(workspaces) = store.list_workspaces() {
                for ws in workspaces {
                    roots.push(PathBuf::from(ws.path));
                }
            }
            if let Ok(repos) = store.list_repos() {
                for repo in repos {
                    roots.push(PathBuf::from(&repo.root_path));
                    let common = PathBuf::from(&repo.common_git_dir);
                    common_git_dirs.push(fs::canonicalize(&common).unwrap_or(common));
                    if let Some(ref snapshot_json) = repo.snapshot_json {
                        if let Ok(worktrees) =
                            serde_json::from_str::<Vec<WorktreeSummary>>(snapshot_json)
                        {
                            for wt in worktrees {
                                roots.push(PathBuf::from(wt.path));
                            }
                        }
                    }
                }
            }
        }
    }

    (roots, common_git_dirs)
}

/// Checks whether `candidate` is a newly created linked Git worktree whose `.git` pointer file
/// targets `<registered_common_git_dir>/worktrees/<name>` (without spawning external processes).
fn is_linked_worktree_of_registered_repo(candidate: &Path, common_git_dirs: &[PathBuf]) -> bool {
    if common_git_dirs.is_empty() {
        return false;
    }
    let dot_git = candidate.join(".git");
    let meta = match fs::symlink_metadata(&dot_git) {
        Ok(m) if m.is_file() => m,
        _ => return false,
    };
    if meta.len() > 8192 {
        return false;
    }
    let raw = match fs::read_to_string(&dot_git) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let Some(gitdir_str) = raw.trim().strip_prefix("gitdir:").map(str::trim) else {
        return false;
    };
    if gitdir_str.is_empty() {
        return false;
    }
    let gitdir_path = Path::new(gitdir_str);
    let resolved_gitdir = if gitdir_path.is_absolute() {
        gitdir_path.to_path_buf()
    } else {
        candidate.join(gitdir_path)
    };
    let canonical_gitdir = match fs::canonicalize(&resolved_gitdir) {
        Ok(p) => p,
        Err(_) => return false,
    };
    common_git_dirs
        .iter()
        .any(|common| canonical_gitdir == *common || canonical_gitdir.starts_with(common))
}

/// Enforces `SEC-002` at the Tauri IPC boundary: validates that a caller-supplied `worktree_path`
/// or `repo_path` resolves canonically inside a registered workspace root, registered repository,
/// cached linked worktree, or a linked worktree belonging to a registered `common_git_dir`.
///
/// Rejects arbitrary host paths (e.g., `~/.ssh`, `/etc`, unregistered repos, or `wa-diff.db`'s
/// `Application Support` directory) with `AppErrorCode::InvalidPath`.
pub(crate) fn validate_registered_worktree_path(
    state: &AppState,
    raw_path: &str,
) -> AppResult<PathBuf> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Worktree or repository path must not be empty",
        ));
    }

    let candidate = Path::new(trimmed);
    let (allowed_roots, common_git_dirs) = collect_registered_repo_roots(state);
    if allowed_roots.is_empty() && common_git_dirs.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Path '{}' is outside registered workspaces/repositories (none registered)",
                trimmed
            ),
        ));
    }

    if let Ok(canonical) = canonicalize_inside_roots(candidate, &allowed_roots) {
        return Ok(canonical);
    }

    // Allow a linked worktree created outside a workspace scan root (e.g. sibling `../repo-wt-x`)
    // ONLY when its `.git` file resolves directly into an already-registered repo's `common_git_dir`.
    if let Ok(canonical) = fs::canonicalize(candidate) {
        if is_linked_worktree_of_registered_repo(&canonical, &common_git_dirs) {
            return Ok(canonical);
        }
    }

    Err(AppError::new(
        AppErrorCode::InvalidPath,
        format!(
            "Path '{}' is outside all registered workspaces and repositories",
            trimmed
        ),
    ))
}

/// Validates the target path for `create_worktree(repo_path, new_path, ...)`:
/// `repo_path` must already be validated via [`validate_registered_worktree_path`], and `new_path`'s
/// parent directory must resolve canonically inside a registered workspace root OR equal the
/// registered repository's immediate parent directory (standard sibling worktree layout).
pub(crate) fn validate_new_worktree_target(
    state: &AppState,
    canonical_repo_path: &Path,
    raw_new_path: &str,
) -> AppResult<PathBuf> {
    let trimmed = raw_new_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "New worktree path must not be empty",
        ));
    }
    let target = Path::new(trimmed);
    let resolved = if target.is_absolute() {
        target.to_path_buf()
    } else {
        canonical_repo_path.join(target)
    };

    let leaf = resolved.file_name().ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("New worktree path '{}' must include a directory name", trimmed),
        )
    })?;
    if matches!(
        resolved.components().next_back(),
        Some(Component::ParentDir | Component::CurDir | Component::RootDir)
    ) {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Invalid new worktree target '{}'", trimmed),
        ));
    }

    let parent = resolved.parent().ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("New worktree path '{}' has no parent directory", trimmed),
        )
    })?;

    let invalid = || AppError::new(AppErrorCode::InvalidPath, "请选择仓库的同级目录或监控目录内的路径");
    let canonical_parent = fs::canonicalize(parent).map_err(|_| invalid())?;
    if Some(canonical_parent.as_path()) != canonical_repo_path.parent()
        && !registered_workspace_roots(state)?.iter().any(|root| canonical_parent.starts_with(root))
    {
        return Err(invalid());
    }
    Ok(canonical_parent.join(leaf))
}

fn registered_workspace_roots(state: &AppState) -> AppResult<Vec<PathBuf>> {
    if !state.db_path.exists() {
        return Ok(Vec::new());
    }
    Ok(ReviewStore::open(&state.db_path)?.list_workspaces()?.into_iter()
        .filter_map(|root| fs::canonicalize(root.path).ok()).collect())
}

// A force-push must use the same registered Worktree, commits and upstream
// that were displayed. Only one local confirmation can be active at a time.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct PushLease {
    root: PathBuf,
    branch: String,
    head: String,
    upstream: String,
    expected: String,
    ahead: usize,
    behind: usize,
}

impl PushLease {
    fn from_branches(root: PathBuf, list: &[BranchInfo]) -> Option<Self> {
        let local = list
            .iter()
            .find(|item| item.is_current && !item.is_remote)?;
        let upstream = local.upstream.as_ref()?;
        let remote = list
            .iter()
            .find(|item| item.is_remote && item.name == *upstream)?;
        Some(Self {
            root,
            branch: local.name.clone(),
            head: local.head_sha.clone(),
            upstream: upstream.clone(),
            expected: remote.head_sha.clone(),
            ahead: local.ahead,
            behind: local.behind,
        })
    }
}

fn unknown_target() -> AppError {
    AppError::new(
        AppErrorCode::GitError,
        "推送目标或提交已变化，请先 Fetch 并重新确认",
    )
}

async fn push_confirmed(
    executor: &crate::git::executor::GitExecutor,
    lease: &PushLease,
) -> AppResult<()> {
    // Ask Git for the configured remote and remote ref separately. Both names
    // can contain slashes, and the upstream branch need not match the local one.
    let local_ref = format!("refs/heads/{}", lease.branch);
    let result = executor.run_read(&lease.root, &[
        "for-each-ref",
        "--format=%(HEAD)%00%(objectname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(push:remoteref)",
        &local_ref,
    ]).await?;
    let raw = result.stdout_lossy();
    let fields: Vec<_> = raw.trim_end().split('\0').collect();
    let [marker, head, upstream, remote, destination, push_remote, push_ref] = fields.as_slice()
    else {
        return Err(unknown_target());
    };
    let Some(name) = destination.strip_prefix("refs/heads/") else {
        return Err(unknown_target());
    };
    if *marker != "*"
        || *head != lease.head
        || *upstream != lease.upstream
        || remote.is_empty()
        || *remote == "."
        || remote.starts_with('-')
        || lease.upstream != format!("{remote}/{name}")
        || (!push_remote.is_empty() && push_remote != remote)
        || (!push_ref.is_empty() && push_ref != destination)
    {
        return Err(unknown_target());
    }
    let urls = executor
        .run_read(
            &lease.root,
            &["remote", "get-url", "--push", "--all", remote],
        )
        .await?;
    if urls.stdout_lossy().lines().count() != 1 {
        return Err(unknown_target());
    }
    // Never let push.default, multiple configured refspecs, or a concurrent
    // fetch silently widen the update or relax the confirmed remote tip.
    let guard = format!("--force-with-lease={destination}:{}", lease.expected);
    let refspec = format!("{}:{destination}", lease.head);
    executor
        .run_remote(
            &lease.root,
            &["push", "--no-follow-tags", &guard, "--", remote, &refspec],
        )
        .await
        .map(|_| ())
        .map_err(crate::git::remote::enrich_remote_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wa-diff-cmd-scope-{}-{}-{}",
            label,
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::canonicalize(&dir).expect("canonicalize temp dir")
    }

    fn init_git_repo(dir: &Path) {
        fs::create_dir_all(dir).expect("mkdir repo");
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.name", "Tester"],
            vec!["config", "user.email", "tester@example.local"],
        ] {
            let out = Command::new("git")
                .args(&args)
                .current_dir(dir)
                .output()
                .expect("run git");
            assert!(out.status.success(), "git {:?} failed", args);
        }
        fs::write(dir.join("README.md"), "hello\n").expect("write readme");
        for args in [vec!["add", "."], vec!["commit", "-m", "init"]] {
            let out = Command::new("git")
                .args(&args)
                .current_dir(dir)
                .output()
                .expect("run git");
            assert!(out.status.success(), "git {:?} failed", args);
        }
    }

    fn make_state_with_db(base: &Path) -> AppState {
        let app_support = base.join("app-support");
        let log_dir = base.join("logs");
        fs::create_dir_all(&app_support).expect("mkdir app_support");
        fs::create_dir_all(&log_dir).expect("mkdir logs");
        let db_path = app_support.join("wa-diff.db");
        let mut state = AppState::new_default();
        state.db_path = db_path;
        state.log_dir = log_dir;
        state
    }

    #[test]
    fn rejects_unregistered_host_paths_and_app_support_db_dir_sec002() {
        let base = temp_dir("sec002");
        let state = make_state_with_db(&base);

        let registered_root = base.join("workspace");
        let registered_repo = registered_root.join("repo-a");
        init_git_repo(&registered_repo);

        let unregistered_secret_dir = base.join("fake-ssh");
        fs::create_dir_all(&unregistered_secret_dir).expect("mkdir fake ssh");
        fs::write(unregistered_secret_dir.join("id_ed25519"), "SECRET_KEY\n").expect("write key");

        let unregistered_repo = base.join("unregistered-repo");
        init_git_repo(&unregistered_repo);

        // Before registering any root, even valid directories are rejected.
        let err_empty = validate_registered_worktree_path(&state, registered_repo.to_str().unwrap())
            .expect_err("empty registry must reject");
        assert_eq!(err_empty.code, AppErrorCode::InvalidPath);

        // Register workspace root + repo in ReviewStore.
        let store = ReviewStore::open(&state.db_path).expect("open store");
        store
            .upsert_workspace(&crate::ipc::types::WorkspaceRoot {
                id: "ws-1".to_string(),
                path: registered_root.to_string_lossy().to_string(),
                label: "Workspace".to_string(),
                added_at: "2026-12-26T00:00:00Z".to_string(),
            })
            .expect("add workspace");
        let common_git = fs::canonicalize(registered_repo.join(".git")).expect("common git");
        store
            .upsert_repo(&crate::store::StoredRepo {
                id: "repo-1".to_string(),
                common_git_dir: common_git.to_string_lossy().to_string(),
                name: "repo-a".to_string(),
                root_path: registered_repo.to_string_lossy().to_string(),
                root_id: Some("ws-1".to_string()),
                missing_on_disk: false,
                last_scanned_at: "2026-12-26T00:00:00Z".to_string(),
                snapshot_json: None,
            })
            .expect("upsert repo");

        // Registered repo passes.
        let ok_repo = validate_registered_worktree_path(&state, registered_repo.to_str().unwrap())
            .expect("registered repo allowed");
        assert_eq!(ok_repo, registered_repo);

        // Unregistered secret dir (e.g. ~/.ssh equivalent) is rejected with InvalidPath.
        let err_secret =
            validate_registered_worktree_path(&state, unregistered_secret_dir.to_str().unwrap())
                .expect_err("unregistered ~/.ssh dir must be rejected");
        assert_eq!(err_secret.code, AppErrorCode::InvalidPath);

        // Unregistered Git repo outside workspace root is rejected.
        let err_unreg_repo =
            validate_registered_worktree_path(&state, unregistered_repo.to_str().unwrap())
                .expect_err("unregistered repo must be rejected");
        assert_eq!(err_unreg_repo.code, AppErrorCode::InvalidPath);

        // Application Support DB directory and log directory are NOT allowed as Git/File roots.
        let err_db_dir = validate_registered_worktree_path(
            &state,
            state.db_path.parent().unwrap().to_str().unwrap(),
        )
        .expect_err("app_support DB dir must be rejected");
        assert_eq!(err_db_dir.code, AppErrorCode::InvalidPath);

        let err_log_dir = validate_registered_worktree_path(&state, state.log_dir.to_str().unwrap())
            .expect_err("log_dir must be rejected");
        assert_eq!(err_log_dir.code, AppErrorCode::InvalidPath);

        // Sibling linked worktree pointing to registered common_git_dir IS allowed even before snapshot refresh.
        let sibling_wt = base.join("repo-a-wt-linked");
        let out = Command::new("git")
            .args([
                "worktree",
                "add",
                "-b",
                "feat/linked",
                sibling_wt.to_str().unwrap(),
            ])
            .current_dir(&registered_repo)
            .output()
            .expect("git worktree add");
        assert!(out.status.success(), "git worktree add failed");
        let ok_linked = validate_registered_worktree_path(&state, sibling_wt.to_str().unwrap())
            .expect("linked worktree of registered repo allowed");
        assert_eq!(ok_linked, fs::canonicalize(&sibling_wt).unwrap());

        // create_worktree target validation allows sibling or workspace-root child, rejects outside.
        let ok_new_wt = validate_new_worktree_target(
            &state,
            &registered_repo,
            registered_root.join("repo-a-wt-new").to_str().unwrap(),
        )
        .expect("workspace-root new worktree target allowed");
        assert_eq!(ok_new_wt, registered_root.join("repo-a-wt-new"));

        let err_escape_wt = validate_new_worktree_target(
            &state,
            &registered_repo,
            unregistered_secret_dir.join("evil-wt").to_str().unwrap(),
        )
        .expect_err("create_worktree outside registered roots must be rejected");
        assert_eq!(err_escape_wt.code, AppErrorCode::InvalidPath);

        let nested = registered_root.join("nested");
        fs::create_dir(&nested).unwrap();
        assert!(validate_new_worktree_target(&state, &registered_repo, nested.join("ok").to_str().unwrap()).is_ok());
        assert!(bench::validate_bench_root(&state, &registered_root, None).is_ok());
        assert!(bench::validate_bench_root(&state, &nested, None).is_err());
        assert!(bench::validate_bench_root(&state, &nested, Some(&nested)).is_ok());
        store.delete_workspace("ws-1").unwrap();
        assert!(validate_new_worktree_target(&state, &registered_repo, "../sibling").is_ok());
        for target in ["../nested/child", "./child"] {
            assert_eq!(validate_new_worktree_target(&state, &registered_repo, target).unwrap_err().code, AppErrorCode::InvalidPath);
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn lease_pins_a_custom_remote_and_rejects_changed_tip_or_routing() {
        use crate::git::{branch_worktree::list_branches, executor::GitExecutor};
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("client");
        init_git_repo(&path);
        let repo = path.canonicalize().unwrap();
        let bare = temp.path().join("fork.git");
        let git = |args: &[&str]| {
            let out = Command::new("git")
                .current_dir(&repo)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        git(&["init", "--bare", bare.to_str().unwrap()]);
        git(&["remote", "add", "fork", bare.to_str().unwrap()]);
        git(&["push", "--set-upstream", "fork", "main"]);
        let executor = GitExecutor::new();
        let original = git(&["rev-parse", "HEAD"]);
        git(&["commit", "--allow-empty", "-m", "new"]);
        let rows = list_branches(&executor, &repo).await.unwrap();
        let approved = PushLease::from_branches(repo.clone(), &rows).unwrap();
        assert_eq!(approved.upstream, "fork/main");
        assert_eq!(approved.expected, original);
        assert_eq!(approved.ahead, 1);
        assert_eq!(approved.behind, 0);

        git(&["remote", "add", "alternate", bare.to_str().unwrap()]);
        git(&["config", "branch.main.pushRemote", "alternate"]);
        assert!(push_confirmed(&executor, &approved).await.is_err());
        git(&["config", "--unset", "branch.main.pushRemote"]);
        push_confirmed(&executor, &approved).await.unwrap();

        // Move the remote behind the client's back. A new local tracking value
        // must not relax the lease attached to an already approved update.
        git(&["commit", "--allow-empty", "-m", "another"]);
        let rows = list_branches(&executor, &repo).await.unwrap();
        let stale = PushLease::from_branches(repo.clone(), &rows).unwrap();
        git(&[
            "--git-dir",
            bare.to_str().unwrap(),
            "update-ref",
            "refs/heads/main",
            &original,
        ]);
        git(&["fetch", "fork"]);
        assert!(push_confirmed(&executor, &stale).await.is_err());
        assert_eq!(
            git(&["--git-dir", bare.to_str().unwrap(), "rev-parse", "main"]),
            original
        );
        git(&["branch", "--unset-upstream"]);
        let rows = list_branches(&executor, &repo).await.unwrap();
        assert!(PushLease::from_branches(repo, &rows).is_none());
    }
}
