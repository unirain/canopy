use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use tempfile::tempdir;
use wa_diff_lib::git::branch_worktree::{
    classify_worktree_dirtiness, create_branch, create_worktree, delete_branch, list_branches,
    remove_worktree, switch_branch,
};
use wa_diff_lib::git::commit::commit_changes;
use wa_diff_lib::git::conflicts::{abort_conflict, detect_conflict_state};
use wa_diff_lib::git::executor::{validate_not_bare_force_push, GitExecutor};
use wa_diff_lib::git::ops::{
    discard_tracked_file, discard_tracked_hunk, discard_untracked_path,
    discard_untracked_path_with, list_stashes, revert_commit, stash_apply, stash_drop, stash_pop,
    stash_save,
};
use wa_diff_lib::git::patch::{build_parsed_hunk_patch, parse_unified_patch_hunks};
use wa_diff_lib::git::remote::{build_push_args, enrich_remote_error, git_fetch, git_pull, git_push};
use wa_diff_lib::git::staging::stage_hunk;
use wa_diff_lib::ipc::types::{AppError, AppErrorCode, AppResult, ConflictKind};
use wa_diff_lib::os::trash::TrashBackend;

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} failed in {}:\nstdout: {}\nstderr: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).expect("mkdir repo");
    run_git(dir, &["init", "-b", "main"]);
    run_git(dir, &["config", "user.name", "wa-diff Safety Tester"]);
    run_git(dir, &["config", "user.email", "safety@wa-diff.local"]);
    run_git(dir, &["config", "commit.gpgsign", "false"]);
}

fn init_bare_remote(dir: &Path) {
    fs::create_dir_all(dir).expect("mkdir bare remote");
    run_git(dir, &["init", "--bare", "-b", "main"]);
}

fn assert_git_fsck_clean(dir: &Path) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["fsck", "--no-progress"])
        .output()
        .expect("git fsck");
    assert!(
        out.status.success(),
        "git fsck failed in {}: {}",
        dir.display(),
        String::from_utf8_lossy(&out.stderr)
    );
}

fn index_blob(dir: &Path, rel_path: &str) -> String {
    run_git(dir, &["show", &format!(":{rel_path}")])
}

struct FailingTrashBackend;

impl TrashBackend for FailingTrashBackend {
    fn trash_path(&self, validated_path: &Path) -> AppResult<()> {
        Err(AppError::new(
            AppErrorCode::TrashFailed,
            format!(
                "Simulated Trash failure for {} (must abort without unlink)",
                validated_path.display()
            ),
        ))
    }
}

fn cleanup_macos_trash_entry_best_effort(unique_prefix: &str) {
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let trash_dir = home.join(".Trash");
        if let Ok(entries) = fs::read_dir(&trash_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if let Some(name_str) = name.to_str() {
                    if name_str.starts_with(unique_prefix) {
                        let path = entry.path();
                        let _ = if path.is_dir() && !path.is_symlink() {
                            fs::remove_dir_all(&path)
                        } else {
                            fs::remove_file(&path)
                        };
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn tracked_hunk_and_file_discard_preserves_staged_hunks_and_handles_special_names() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("tracked-discard-repo");
    init_repo(&repo);

    let initial_lines: String = (1..=20).map(|i| format!("line-{i:02}\n")).collect();
    fs::write(repo.join("multi.rs"), &initial_lines).unwrap();
    fs::write(repo.join("-evil.txt"), "alpha\nbeta\ngamma\n").unwrap();
    run_git(&repo, &["add", "--", "multi.rs", "-evil.txt"]);
    run_git(&repo, &["commit", "-m", "initial commit"]);

    let executor = GitExecutor::new();

    // Modify two separated regions in `multi.rs` so Git emits 2 distinct hunks.
    let mut modified: Vec<String> = (1..=20).map(|i| format!("line-{i:02}")).collect();
    modified[1] = "line-02-STAGED".to_string();
    modified[18] = "line-19-UNSTAGED-DISCARD".to_string();
    fs::write(repo.join("multi.rs"), format!("{}\n", modified.join("\n"))).unwrap();

    // Stage ONLY hunk 0 (line-02-STAGED), leaving hunk 1 (line-19-UNSTAGED-DISCARD) unstaged.
    let full_diff = run_git(&repo, &["diff", "--no-color", "--", "multi.rs"]);
    let parsed = parse_unified_patch_hunks(&full_diff);
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].hunks.len(), 2);

    let hunk0_patch = build_parsed_hunk_patch(&parsed[0], 0, false).expect("hunk 0 patch");
    stage_hunk(&executor, &repo, &hunk0_patch)
        .await
        .expect("stage hunk 0");

    // Now discard ONLY the unstaged hunk in working tree via `discard_tracked_hunk`.
    let unstaged_diff = run_git(&repo, &["diff", "--no-color", "--", "multi.rs"]);
    let parsed_unstaged = parse_unified_patch_hunks(&unstaged_diff);
    assert_eq!(parsed_unstaged[0].hunks.len(), 1);
    let hunk1_discard_patch =
        build_parsed_hunk_patch(&parsed_unstaged[0], 0, false).expect("hunk 1 patch");

    discard_tracked_hunk(&executor, &repo, &hunk1_discard_patch)
        .await
        .expect("discard unstaged hunk");

    let worktree_multi = fs::read_to_string(repo.join("multi.rs")).unwrap();
    let index_multi = index_blob(&repo, "multi.rs");
    assert!(worktree_multi.contains("line-02-STAGED"));
    assert!(!worktree_multi.contains("line-19-UNSTAGED-DISCARD"));
    assert!(worktree_multi.contains("line-19\n"));
    assert!(index_multi.contains("line-02-STAGED"));
    assert!(index_multi.contains("line-19\n"));

    // Leading `-` filename with BOTH staged and unstaged edits: `discard_tracked_file` must
    // discard ONLY unstaged worktree edit and preserve staged index edit intact!
    fs::write(repo.join("-evil.txt"), "alpha-STAGED\nbeta\ngamma\n").unwrap();
    run_git(&repo, &["add", "--", "-evil.txt"]);
    fs::write(
        repo.join("-evil.txt"),
        "alpha-STAGED\nbeta-UNSTAGED-DISCARD\ngamma\n",
    )
    .unwrap();

    discard_tracked_file(&executor, &repo, "-evil.txt")
        .await
        .expect("discard -evil.txt unstaged worktree changes");

    assert_eq!(
        fs::read_to_string(repo.join("-evil.txt")).unwrap(),
        "alpha-STAGED\nbeta\ngamma\n"
    );
    assert_eq!(
        index_blob(&repo, "-evil.txt"),
        "alpha-STAGED\nbeta\ngamma\n"
    );

    // Path traversal must be rejected (`SEC-002`).
    let traversal_err = discard_tracked_file(&executor, &repo, "../escape.txt")
        .await
        .expect_err("traversal rejected");
    assert_eq!(traversal_err.code, AppErrorCode::InvalidPath);

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn untracked_discard_uses_macos_trash_aborts_on_failure_and_guards_symlinks_and_tracked() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("trash-repo");
    let outside = tmp.path().join("outside-target");
    init_repo(&repo);
    fs::create_dir_all(&outside).unwrap();

    fs::write(repo.join("tracked.txt"), "committed\n").unwrap();
    run_git(&repo, &["add", "--", "tracked.txt"]);
    run_git(&repo, &["commit", "-m", "initial"]);

    let executor = GitExecutor::new();
    let unique_prefix = format!("wadiff-t009-{}", std::process::id());
    let untracked_file_name = format!("{unique_prefix}-scratch.txt");
    let untracked_dir_name = format!("{unique_prefix}-dir");
    let untracked_link_name = format!("{unique_prefix}-extlink");

    fs::write(repo.join(&untracked_file_name), "keep on failure").unwrap();
    fs::create_dir_all(repo.join(&untracked_dir_name).join("nested")).unwrap();
    fs::write(
        repo.join(&untracked_dir_name).join("nested").join("item.txt"),
        "nested content",
    )
    .unwrap();

    let outside_precious = outside.join("precious.txt");
    fs::write(&outside_precious, "DO NOT DELETE").unwrap();
    symlink(&outside_precious, repo.join(&untracked_link_name)).unwrap();

    // 1. Failing Trash backend MUST return TrashFailed and NEVER unlink permanently (`BR-003`).
    let fail_err = discard_untracked_path_with(
        &executor,
        &repo,
        &untracked_file_name,
        &FailingTrashBackend,
    )
    .await
    .expect_err("must abort on trash failure");
    assert_eq!(fail_err.code, AppErrorCode::TrashFailed);
    assert!(repo.join(&untracked_file_name).is_file());
    assert_eq!(
        fs::read_to_string(repo.join(&untracked_file_name)).unwrap(),
        "keep on failure"
    );

    // 2. Tracked file, `.git`, and traversal paths are rejected (`SEC-002`).
    assert_eq!(
        discard_untracked_path(&executor, &repo, "tracked.txt")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        discard_untracked_path(&executor, &repo, ".git/config")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        discard_untracked_path(&executor, &repo, "../outside-target/precious.txt")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );

    // 3. Real macOS Trash move for untracked file, directory, and out-of-root symlink (`BR-003`).
    discard_untracked_path(&executor, &repo, &untracked_file_name)
        .await
        .expect("trash untracked file");
    assert!(!repo.join(&untracked_file_name).exists());

    discard_untracked_path(&executor, &repo, &untracked_dir_name)
        .await
        .expect("trash untracked directory");
    assert!(!repo.join(&untracked_dir_name).exists());

    discard_untracked_path(&executor, &repo, &untracked_link_name)
        .await
        .expect("trash untracked symlink via lstat+parent realpath");
    assert!(fs::symlink_metadata(repo.join(&untracked_link_name)).is_err());
    // Target outside repo MUST remain untouched!
    assert_eq!(
        fs::read_to_string(&outside_precious).unwrap(),
        "DO NOT DELETE"
    );

    cleanup_macos_trash_entry_best_effort(&unique_prefix);
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn revert_commit_and_stash_save_apply_pop_drop_succeed() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("revert-stash-repo");
    init_repo(&repo);

    fs::write(repo.join("app.txt"), "v1\n").unwrap();
    run_git(&repo, &["add", "app.txt"]);
    run_git(&repo, &["commit", "-m", "v1"]);

    fs::write(repo.join("app.txt"), "v2\n").unwrap();
    run_git(&repo, &["add", "app.txt"]);
    run_git(&repo, &["commit", "-m", "v2"]);
    let v2_sha = run_git(&repo, &["rev-parse", "HEAD"]).trim().to_string();

    let executor = GitExecutor::new();

    // Confirmed `git revert`
    revert_commit(&executor, &repo, &v2_sha)
        .await
        .expect("revert v2");
    assert_eq!(fs::read_to_string(repo.join("app.txt")).unwrap(), "v1\n");
    let head_subject = run_git(&repo, &["log", "-1", "--pretty=%s"]);
    assert!(head_subject.contains("Revert \"v2\""));

    // Stash save with message + untracked file
    fs::write(repo.join("app.txt"), "v1-wip\n").unwrap();
    fs::write(repo.join("new_wip.txt"), "untracked-wip\n").unwrap();
    stash_save(&executor, &repo, Some("save wip edits"), true)
        .await
        .expect("stash save");

    assert_eq!(fs::read_to_string(repo.join("app.txt")).unwrap(), "v1\n");
    assert!(!repo.join("new_wip.txt").exists());

    let stashes = list_stashes(&executor, &repo).await.expect("list stashes");
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].index, 0);
    assert_eq!(stashes[0].ref_name, "stash@{0}");
    assert_eq!(stashes[0].branch.as_deref(), Some("main"));
    assert_eq!(stashes[0].message, "save wip edits");

    // Stash apply keeps stash entry intact
    stash_apply(&executor, &repo, 0).await.expect("stash apply");
    assert_eq!(
        fs::read_to_string(repo.join("app.txt")).unwrap(),
        "v1-wip\n"
    );
    assert!(repo.join("new_wip.txt").exists());
    assert_eq!(list_stashes(&executor, &repo).await.unwrap().len(), 1);

    // Clean worktree and stash pop removes stash entry
    run_git(&repo, &["restore", "--worktree", "--", "app.txt"]);
    fs::remove_file(repo.join("new_wip.txt")).unwrap();
    stash_pop(&executor, &repo, 0).await.expect("stash pop");
    assert_eq!(
        fs::read_to_string(repo.join("app.txt")).unwrap(),
        "v1-wip\n"
    );
    assert_eq!(list_stashes(&executor, &repo).await.unwrap().len(), 0);

    // Stash save + confirmed stash drop
    stash_save(&executor, &repo, Some("drop me"), true)
        .await
        .expect("stash save 2");
    assert_eq!(list_stashes(&executor, &repo).await.unwrap().len(), 1);
    stash_drop(&executor, &repo, 0).await.expect("stash drop");
    assert_eq!(list_stashes(&executor, &repo).await.unwrap().len(), 0);

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn remote_fetch_pull_push_force_with_lease_and_bare_force_prohibition() {
    let tmp = tempdir().expect("tempdir");
    let bare = tmp.path().join("origin.git");
    let clone_a = tmp.path().join("clone-a");
    let clone_b = tmp.path().join("clone-b");
    init_bare_remote(&bare);
    init_repo(&clone_a);

    fs::write(clone_a.join("README.md"), "base\n").unwrap();
    run_git(&clone_a, &["add", "README.md"]);
    run_git(&clone_a, &["commit", "-m", "base commit"]);
    run_git(
        &clone_a,
        &["remote", "add", "origin", bare.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main"]);

    run_git(
        tmp.path(),
        &["clone", bare.to_str().unwrap(), clone_b.to_str().unwrap()],
    );
    run_git(&clone_b, &["config", "user.name", "Clone B"]);
    run_git(&clone_b, &["config", "user.email", "b@wa-diff.local"]);
    run_git(&clone_b, &["config", "commit.gpgsign", "false"]);

    let executor = GitExecutor::new();

    // Verify BR-002 code & executor guard against bare --force
    assert!(!build_push_args(true, None).contains(&"--force"));
    assert!(!build_push_args(true, None).contains(&"-f"));
    assert!(validate_not_bare_force_push(&["push", "--force"]).is_err());
    let bare_err = executor
        .run_remote(&clone_a, &["push", "--force", "origin", "main"])
        .await
        .expect_err("bare force push MUST be blocked");
    assert_eq!(bare_err.code, AppErrorCode::GitError);

    // Normal push from A -> fetch & pull into B
    fs::write(clone_a.join("README.md"), "base\nfrom-a\n").unwrap();
    run_git(&clone_a, &["add", "README.md"]);
    run_git(&clone_a, &["commit", "-m", "commit from A"]);
    git_push(&executor, &clone_a, false)
        .await
        .expect("normal push A");

    git_fetch(&executor, &clone_b).await.expect("fetch B");
    git_pull(&executor, &clone_b).await.expect("pull B");
    assert_eq!(
        fs::read_to_string(clone_b.join("README.md")).unwrap(),
        "base\nfrom-a\n"
    );

    // Amend in A -> normal push fails, `--force-with-lease` succeeds!
    fs::write(clone_a.join("README.md"), "base\nfrom-a-amended\n").unwrap();
    run_git(&clone_a, &["add", "README.md"]);
    run_git(&clone_a, &["commit", "--amend", "-m", "commit from A amended"]);
    assert!(git_push(&executor, &clone_a, false).await.is_err());

    git_push(&executor, &clone_a, true)
        .await
        .expect("--force-with-lease succeeds when lease matches");

    let remote_head = run_git(&bare, &["rev-parse", "refs/heads/main"])
        .trim()
        .to_string();
    let local_a_head = run_git(&clone_a, &["rev-parse", "HEAD"]).trim().to_string();
    assert_eq!(remote_head, local_a_head);

    // Stale lease check: B advances remote without A fetching -> A's `--force-with-lease` MUST fail!
    run_git(&clone_b, &["fetch", "origin"]);
    run_git(&clone_b, &["reset", "--hard", "origin/main"]);
    fs::write(clone_b.join("from_b.txt"), "b moved tip\n").unwrap();
    run_git(&clone_b, &["add", "from_b.txt"]);
    run_git(&clone_b, &["commit", "-m", "B advances remote"]);
    git_push(&executor, &clone_b, false)
        .await
        .expect("B pushes ahead");

    fs::write(clone_a.join("README.md"), "stale rewrite\n").unwrap();
    run_git(&clone_a, &["add", "README.md"]);
    run_git(&clone_a, &["commit", "--amend", "-m", "stale amend"]);
    let stale_err = git_push(&executor, &clone_a, true)
        .await
        .expect_err("stale --force-with-lease must be rejected");
    assert_eq!(stale_err.code, AppErrorCode::GitError);

    assert_git_fsck_clean(&bare);
    assert_git_fsck_clean(&clone_a);
    assert_git_fsck_clean(&clone_b);
}

#[tokio::test]
async fn pre_push_hook_rejection_preserves_stderr_and_commits_plus_auth_and_lock_obs003_hints() {
    let tmp = tempdir().expect("tempdir");
    let bare = tmp.path().join("origin.git");
    let repo = tmp.path().join("hook-repo");
    init_bare_remote(&bare);
    init_repo(&repo);

    fs::write(repo.join("main.rs"), "fn main() {}\n").unwrap();
    run_git(&repo, &["add", "main.rs"]);
    run_git(&repo, &["commit", "-m", "init"]);
    run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run_git(&repo, &["push", "-u", "origin", "main"]);

    // Install rejecting `pre-push` hook whose stderr does NOT even contain the literal word "hook".
    let hook_path = repo.join(".git/hooks/pre-push");
    fs::write(
        &hook_path,
        "#!/bin/sh\necho \"QUALITY_GATE_FAILED: unit coverage 72% < 90%\" >&2\nexit 1\n",
    )
    .unwrap();
    let mut perms = fs::metadata(&hook_path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&hook_path, perms).unwrap();

    fs::write(repo.join("main.rs"), "fn main() { println!(\"hi\"); }\n").unwrap();
    run_git(&repo, &["add", "main.rs"]);
    run_git(&repo, &["commit", "-m", "local commit kept safe"]);
    let local_sha = run_git(&repo, &["rev-parse", "HEAD"]).trim().to_string();
    let remote_sha_before = run_git(&bare, &["rev-parse", "refs/heads/main"])
        .trim()
        .to_string();
    assert_ne!(local_sha, remote_sha_before);

    let executor = GitExecutor::new();
    let push_err = git_push(&executor, &repo, false)
        .await
        .expect_err("pre-push hook must reject");
    assert_eq!(push_err.code, AppErrorCode::HookRejected);
    let stderr = push_err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("");
    assert!(
        stderr.contains("QUALITY_GATE_FAILED: unit coverage 72% < 90%"),
        "expected full pre-push stderr, got: {stderr}"
    );
    // Local commit MUST remain untouched and remote MUST remain unchanged (`FR-020`).
    assert_eq!(
        run_git(&repo, &["rev-parse", "HEAD"]).trim(),
        local_sha.as_str()
    );
    assert_eq!(
        run_git(&bare, &["rev-parse", "refs/heads/main"]).trim(),
        remote_sha_before.as_str()
    );

    // OBS-003: `AUTH_REQUIRED` returns actionable `env_hints` via simulated failing SSH command.
    let auth_repo = tmp.path().join("auth-repo");
    init_repo(&auth_repo);
    fs::write(auth_repo.join("a.txt"), "hi\n").unwrap();
    run_git(&auth_repo, &["add", "a.txt"]);
    run_git(&auth_repo, &["commit", "-m", "init"]);
    run_git(
        &auth_repo,
        &["remote", "add", "origin", "git@example.invalid:org/repo.git"],
    );

    let mut auth_env = std::collections::HashMap::new();
    auth_env.insert(
        "GIT_SSH_COMMAND".to_string(),
        "sh -c 'echo \"Permission denied (publickey).\" >&2; exit 255'".to_string(),
    );
    let auth_executor = GitExecutor::new().with_env(auth_env);
    let auth_err = git_fetch(&auth_executor, &auth_repo)
        .await
        .expect_err("ssh auth failure");
    assert_eq!(auth_err.code, AppErrorCode::AuthRequired);
    let auth_extra = auth_err.extra.as_ref().expect("auth extra");
    assert!(auth_extra.env_hints.is_some());
    assert!(
        auth_extra
            .details
            .as_deref()
            .unwrap_or("")
            .contains("SSH_AUTH_SOCK"),
        "expected SSH_AUTH_SOCK hint in details: {:?}",
        auth_extra.details
    );

    // OBS-003: `INDEX_LOCKED` resolves exact lock_path without auto-deleting `.git/index.lock`.
    let lock_path = repo.join(".git/index.lock");
    fs::write(&lock_path, "locked by external process").unwrap();
    let fast_retry_exec =
        GitExecutor::new().with_index_lock_retry_delays(vec![Duration::from_millis(10)]);
    fs::write(repo.join("main.rs"), "fn main() { /* lock test */ }\n").unwrap();
    let lock_err = fast_retry_exec
        .run_write(&repo, &["add", "--", "main.rs"])
        .await
        .map_err(enrich_remote_error)
        .expect_err("index.lock must fail");
    assert_eq!(lock_err.code, AppErrorCode::IndexLocked);
    assert!(lock_path.exists(), "wa-diff must NEVER auto-delete index.lock");
    let lock_extra = lock_err.extra.as_ref().expect("lock extra");
    assert!(lock_extra
        .lock_path
        .as_deref()
        .unwrap_or("")
        .ends_with("index.lock"));
    assert!(lock_extra.env_hints.is_some());

    fs::remove_file(&lock_path).unwrap();
    assert_git_fsck_clean(&repo);
    assert_git_fsck_clean(&bare);
}

#[tokio::test]
async fn branch_crud_and_dirty_and_main_worktree_br004_guards() {
    let tmp = tempdir().expect("tempdir");
    let bare = tmp.path().join("origin.git");
    let repo = tmp.path().join("wt-main");
    init_bare_remote(&bare);
    init_repo(&repo);

    fs::write(repo.join("core.rs"), "pub fn core() {}\n").unwrap();
    run_git(&repo, &["add", "core.rs"]);
    run_git(&repo, &["commit", "-m", "initial"]);
    run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run_git(&repo, &["push", "-u", "origin", "main"]);

    let executor = GitExecutor::new();

    // Branch CRUD: create, list, switch, delete
    create_branch(&executor, &repo, "feat/demo", None)
        .await
        .expect("create branch");
    switch_branch(&executor, &repo, "feat/demo")
        .await
        .expect("switch branch");

    let branches = list_branches(&executor, &repo).await.expect("list branches");
    assert!(branches.iter().any(|b| b.name == "feat/demo" && b.is_current));
    assert!(branches.iter().any(|b| b.name == "main" && !b.is_current));

    // Create an unmerged commit on feat/demo, switch back to main
    fs::write(repo.join("demo.rs"), "pub fn demo() {}\n").unwrap();
    run_git(&repo, &["add", "demo.rs"]);
    run_git(&repo, &["commit", "-m", "unmerged branch commit"]);
    switch_branch(&executor, &repo, "main")
        .await
        .expect("switch back to main");

    // Safe delete `-d` fails on unmerged branch; force `-D` succeeds
    assert!(delete_branch(&executor, &repo, "feat/demo", false)
        .await
        .is_err());
    delete_branch(&executor, &repo, "feat/demo", true)
        .await
        .expect("force delete unmerged branch");

    // 1. Clean linked worktree deletes without force
    let wt_clean = tmp.path().join("wt-clean");
    create_worktree(
        &executor,
        &repo,
        wt_clean.to_str().unwrap(),
        "feat/clean-wt",
        true,
    )
    .await
    .expect("create clean worktree");
    assert!(wt_clean.is_dir());

    let clean_summary = classify_worktree_dirtiness(&executor, &repo, &wt_clean)
        .await
        .expect("classify clean wt");
    assert!(!clean_summary.is_main);
    assert_eq!(clean_summary.uncommitted_count, 0);
    assert_eq!(clean_summary.untracked_count, 0);
    assert_eq!(clean_summary.unpushed_commits, 0);
    assert_eq!(clean_summary.unmerged_commits, 0);

    remove_worktree(&executor, &repo, &wt_clean, false)
        .await
        .expect("remove clean worktree without force");
    assert!(!wt_clean.exists());

    // 2. Dirty linked worktree (uncommitted + untracked) intercepted by BR-004
    let wt_dirty = tmp.path().join("wt-dirty");
    create_worktree(
        &executor,
        &repo,
        wt_dirty.to_str().unwrap(),
        "feat/dirty-wt",
        true,
    )
    .await
    .expect("create dirty worktree");
    fs::write(wt_dirty.join("core.rs"), "pub fn core() { /* dirty */ }\n").unwrap();
    fs::write(wt_dirty.join("untracked.tmp"), "scratch\n").unwrap();

    let blocked = remove_worktree(&executor, &repo, &wt_dirty, false)
        .await
        .expect_err("dirty worktree must be intercepted");
    assert_eq!(blocked.code, AppErrorCode::DirtyWorktreeBlocked);
    let summary = blocked
        .extra
        .as_ref()
        .and_then(|e| e.dirty_summary.as_ref())
        .expect("dirty_summary");
    assert!(!summary.is_main);
    assert_eq!(summary.uncommitted_count, 1);
    assert_eq!(summary.untracked_count, 1);
    assert!(wt_dirty.exists(), "intercepted worktree must NOT be deleted");

    // Strong-confirmed force remove succeeds
    remove_worktree(&executor, &repo, &wt_dirty, true)
        .await
        .expect("strong-confirmed force remove");
    assert!(!wt_dirty.exists());

    // 3. Linked worktree with clean disk but NO upstream and 1 unmerged commit (`TASK-009` risk)
    let wt_unmerged = tmp.path().join("wt-unmerged");
    create_worktree(
        &executor,
        &repo,
        wt_unmerged.to_str().unwrap(),
        "feat/unmerged-no-upstream",
        true,
    )
    .await
    .expect("create unmerged worktree");
    fs::write(wt_unmerged.join("local_only.rs"), "pub fn local() {}\n").unwrap();
    run_git(&wt_unmerged, &["add", "local_only.rs"]);
    run_git(&wt_unmerged, &["commit", "-m", "local unmerged commit"]);

    let unmerged_blocked = remove_worktree(&executor, &repo, &wt_unmerged, false)
        .await
        .expect_err("unmerged worktree with no upstream must be intercepted");
    assert_eq!(unmerged_blocked.code, AppErrorCode::DirtyWorktreeBlocked);
    let unmerged_summary = unmerged_blocked
        .extra
        .as_ref()
        .and_then(|e| e.dirty_summary.as_ref())
        .expect("unmerged summary");
    assert_eq!(unmerged_summary.uncommitted_count, 0);
    assert_eq!(unmerged_summary.untracked_count, 0);
    assert_eq!(unmerged_summary.unmerged_commits, 1);
    assert!(unmerged_summary.unpushed_commits >= 1);
    assert!(wt_unmerged.exists());

    remove_worktree(&executor, &repo, &wt_unmerged, true)
        .await
        .expect("force remove unmerged worktree");
    assert!(!wt_unmerged.exists());

    // 4. Main worktree deletion is ALWAYS denied even with `force_confirmed == true` (`BR-004`).
    for force_flag in [false, true] {
        let main_denied = remove_worktree(&executor, &repo, &repo, force_flag)
            .await
            .expect_err("main worktree delete must always be denied");
        assert_eq!(main_denied.code, AppErrorCode::DirtyWorktreeBlocked);
        let main_summary = main_denied
            .extra
            .as_ref()
            .and_then(|e| e.dirty_summary.as_ref())
            .expect("main summary");
        assert!(main_summary.is_main);
        assert!(repo.is_dir());
    }

    assert_git_fsck_clean(&repo);
    assert_git_fsck_clean(&bare);
}

#[tokio::test]
async fn linked_worktree_pull_and_revert_conflicts_transition_to_ready_and_complete_or_abort() {
    let tmp = tempdir().expect("tempdir");
    let bare = tmp.path().join("origin.git");
    let repo_main = tmp.path().join("repo-main");
    let wt_linked = tmp.path().join("wt-linked");
    init_bare_remote(&bare);
    init_repo(&repo_main);

    fs::write(repo_main.join("shared.txt"), "line 1\nbase value\nline 3\n").unwrap();
    run_git(&repo_main, &["add", "shared.txt"]);
    run_git(&repo_main, &["commit", "-m", "initial shared"]);
    run_git(
        &repo_main,
        &["remote", "add", "origin", bare.to_str().unwrap()],
    );
    run_git(&repo_main, &["push", "-u", "origin", "main"]);

    let executor = GitExecutor::new();

    // Create linked worktree on branch `feat/conflict` and push it to origin
    create_worktree(
        &executor,
        &repo_main,
        wt_linked.to_str().unwrap(),
        "feat/conflict",
        true,
    )
    .await
    .expect("create linked worktree");
    run_git(&wt_linked, &["push", "-u", "origin", "feat/conflict"]);

    // Advance origin/feat/conflict from a separate temporary clone
    let peer = tmp.path().join("peer");
    run_git(
        tmp.path(),
        &[
            "clone",
            "-b",
            "feat/conflict",
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    run_git(&peer, &["config", "user.name", "Peer"]);
    run_git(&peer, &["config", "user.email", "peer@wa-diff.local"]);
    run_git(&peer, &["config", "commit.gpgsign", "false"]);
    fs::write(peer.join("shared.txt"), "line 1\nremote change\nline 3\n").unwrap();
    run_git(&peer, &["add", "shared.txt"]);
    run_git(&peer, &["commit", "-m", "remote conflicting change"]);
    run_git(&peer, &["push", "origin", "feat/conflict"]);

    // Make conflicting local commit inside the linked worktree
    fs::write(
        wt_linked.join("shared.txt"),
        "line 1\nlocal linked change\nline 3\n",
    )
    .unwrap();
    run_git(&wt_linked, &["add", "shared.txt"]);
    run_git(&wt_linked, &["commit", "-m", "local linked change"]);

    // --- Part A: `git_pull` merge conflict in linked worktree ---
    let pull_err = git_pull(&executor, &wt_linked)
        .await
        .expect_err("pull must conflict");
    assert_eq!(pull_err.code, AppErrorCode::MergeConflict);
    assert_eq!(
        pull_err
            .extra
            .as_ref()
            .and_then(|e| e.conflicted_files.as_ref()),
        Some(&vec!["shared.txt".to_string()])
    );

    let conflict = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("detect merge conflict");
    assert_eq!(conflict.kind, ConflictKind::Merge);
    assert!(conflict.can_abort);
    assert!(!conflict.ready_to_complete);
    assert_eq!(conflict.conflicted_files, vec!["shared.txt"]);
    assert!(conflict.prepared_message.is_some());

    // Unsafe operations (`switch_branch`, `commit_changes`) are paused while conflicted (`FR-019`).
    assert_eq!(
        switch_branch(&executor, &wt_linked, "main")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::MergeConflict
    );
    assert_eq!(
        commit_changes(&executor, &wt_linked, "blocked", false)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::MergeConflict
    );

    // Resolve externally & stage -> transitions to `Ready to Complete Merge`!
    fs::write(
        wt_linked.join("shared.txt"),
        "line 1\nresolved merge value\nline 3\n",
    )
    .unwrap();
    run_git(&wt_linked, &["add", "shared.txt"]);

    let ready = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("detect ready to complete merge");
    assert_eq!(ready.kind, ConflictKind::Merge);
    assert!(ready.conflicted_files.is_empty());
    assert!(ready.ready_to_complete);
    assert!(ready.can_abort);
    assert!(ready.prepared_message.is_some());

    // Complete merge commit using prepared MERGE_MSG
    let merge_msg = ready.prepared_message.clone().unwrap();
    let merge_sha = commit_changes(&executor, &wt_linked, &merge_msg, false)
        .await
        .expect("complete merge commit");
    assert!(!merge_sha.is_empty());

    let after_merge = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("clean after merge");
    assert_eq!(after_merge.kind, ConflictKind::None);
    assert!(!after_merge.ready_to_complete);

    // --- Part B: `revert_commit` conflict in linked worktree -> Abort, then Resolve + Complete ---
    fs::write(wt_linked.join("rev.txt"), "step 1\n").unwrap();
    run_git(&wt_linked, &["add", "rev.txt"]);
    run_git(&wt_linked, &["commit", "-m", "step 1"]);
    let step1_sha = run_git(&wt_linked, &["rev-parse", "HEAD"]).trim().to_string();

    fs::write(wt_linked.join("rev.txt"), "step 2 conflicting\n").unwrap();
    run_git(&wt_linked, &["add", "rev.txt"]);
    run_git(&wt_linked, &["commit", "-m", "step 2"]);

    let rev_err = revert_commit(&executor, &wt_linked, &step1_sha)
        .await
        .expect_err("revert step 1 must conflict");
    assert_eq!(rev_err.code, AppErrorCode::MergeConflict);

    let rev_state = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("detect revert conflict");
    assert_eq!(rev_state.kind, ConflictKind::Revert);
    assert!(rev_state.can_abort);
    assert!(!rev_state.ready_to_complete);
    assert_eq!(rev_state.conflicted_files, vec!["rev.txt"]);

    // Abort revert restores clean state
    abort_conflict(&executor, &wt_linked)
        .await
        .expect("abort revert");
    assert_eq!(
        detect_conflict_state(&executor, &wt_linked)
            .await
            .unwrap()
            .kind,
        ConflictKind::None
    );

    // Trigger revert conflict again -> resolve -> Ready to Complete Revert -> commit!
    assert_eq!(
        revert_commit(&executor, &wt_linked, &step1_sha)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::MergeConflict
    );
    fs::write(wt_linked.join("rev.txt"), "resolved revert\n").unwrap();
    run_git(&wt_linked, &["add", "rev.txt"]);

    let rev_ready = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("ready to complete revert");
    assert_eq!(rev_ready.kind, ConflictKind::Revert);
    assert!(rev_ready.ready_to_complete);
    assert!(rev_ready.conflicted_files.is_empty());
    assert!(rev_ready
        .prepared_message
        .as_deref()
        .unwrap_or("")
        .contains("Revert"));

    commit_changes(&executor, &wt_linked, "", false)
        .await
        .expect("complete revert commit using prepared MERGE_MSG");
    assert_eq!(
        detect_conflict_state(&executor, &wt_linked)
            .await
            .unwrap()
            .kind,
        ConflictKind::None
    );

    assert_git_fsck_clean(&repo_main);
    assert_git_fsck_clean(&bare);
}

#[tokio::test]
async fn stash_pop_conflict_disables_abort_preserves_stash_and_returns_to_normal_dirty_state() {
    let tmp = tempdir().expect("tempdir");
    let repo_main = tmp.path().join("stash-main");
    let wt_linked = tmp.path().join("stash-linked");
    init_repo(&repo_main);

    fs::write(repo_main.join("notes.txt"), "line 1\noriginal\nline 3\n").unwrap();
    run_git(&repo_main, &["add", "notes.txt"]);
    run_git(&repo_main, &["commit", "-m", "initial notes"]);

    let executor = GitExecutor::new();
    create_worktree(
        &executor,
        &repo_main,
        wt_linked.to_str().unwrap(),
        "feat/stash-conflict",
        true,
    )
    .await
    .expect("create linked worktree");

    // Edit `notes.txt` and stash it
    fs::write(
        wt_linked.join("notes.txt"),
        "line 1\nstashed edit\nline 3\n",
    )
    .unwrap();
    stash_save(&executor, &wt_linked, Some("precious stash"), false)
        .await
        .expect("stash save");

    // Commit a conflicting edit to the same line
    fs::write(
        wt_linked.join("notes.txt"),
        "line 1\ncommitted edit\nline 3\n",
    )
    .unwrap();
    run_git(&wt_linked, &["add", "notes.txt"]);
    run_git(&wt_linked, &["commit", "-m", "conflicting commit"]);

    // `stash_pop` conflicts -> returns MergeConflict AND preserves `stash@{0}`!
    let pop_err = stash_pop(&executor, &wt_linked, 0)
        .await
        .expect_err("stash pop must conflict");
    assert_eq!(pop_err.code, AppErrorCode::MergeConflict);
    assert_eq!(
        pop_err
            .extra
            .as_ref()
            .and_then(|e| e.conflicted_files.as_ref()),
        Some(&vec!["notes.txt".to_string()])
    );

    // Stash entry MUST still be preserved (`spec.md` approval condition #3)!
    let stashes_after_conflict = list_stashes(&executor, &wt_linked).await.unwrap();
    assert_eq!(stashes_after_conflict.len(), 1);
    assert_eq!(stashes_after_conflict[0].message, "precious stash");

    // Conflict state MUST be `Stash` with `can_abort == false` and `ready_to_complete == false`.
    let state = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("detect stash conflict");
    assert_eq!(state.kind, ConflictKind::Stash);
    assert!(!state.can_abort);
    assert!(!state.ready_to_complete);
    assert_eq!(state.conflicted_files, vec!["notes.txt"]);

    // Destructive Abort MUST be refused (`spec.md` approval condition #3)!
    let abort_err = abort_conflict(&executor, &wt_linked)
        .await
        .expect_err("abort must be refused for Stash conflict");
    assert_eq!(abort_err.code, AppErrorCode::MergeConflict);
    // Stash entry and conflicted worktree remain untouched
    assert_eq!(list_stashes(&executor, &wt_linked).await.unwrap().len(), 1);

    // Resolve `notes.txt` externally and stage it -> returns cleanly to normal dirty state!
    fs::write(
        wt_linked.join("notes.txt"),
        "line 1\nmerged stash + commit\nline 3\n",
    )
    .unwrap();
    run_git(&wt_linked, &["add", "notes.txt"]);

    let after_resolve = detect_conflict_state(&executor, &wt_linked)
        .await
        .expect("after stash conflict resolved");
    assert_eq!(after_resolve.kind, ConflictKind::None);
    assert!(after_resolve.conflicted_files.is_empty());
    assert!(!after_resolve.ready_to_complete);
    assert!(!after_resolve.can_abort);

    // Stash entry is STILL preserved intact after resolving the pop conflict!
    let stashes_after_resolve = list_stashes(&executor, &wt_linked).await.unwrap();
    assert_eq!(stashes_after_resolve.len(), 1);
    assert_eq!(stashes_after_resolve[0].message, "precious stash");

    assert_git_fsck_clean(&repo_main);
}

#[test]
fn external_editor_launcher_builds_exact_argv_for_ide_terminal_and_finder() {
    use std::cell::RefCell;
    use wa_diff_lib::ipc::types::ExternalEditor;
    use wa_diff_lib::os::{open_in_external_tool_with, LaunchInvocation, ProcessLauncher};

    struct CapturingLauncher(RefCell<Vec<LaunchInvocation>>);
    impl ProcessLauncher for CapturingLauncher {
        fn spawn_detached(&self, invocation: &LaunchInvocation) -> AppResult<()> {
            self.0.borrow_mut().push(invocation.clone());
            Ok(())
        }
    }

    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("handoff-repo");
    fs::create_dir_all(repo.join("src")).unwrap();
    let target_file = repo.join("src/main.rs");
    fs::write(&target_file, "fn main() {}\n").unwrap();

    let detected = vec![
        ExternalEditor {
            id: "intellij-idea".into(),
            name: "IntelliJ IDEA".into(),
            app_path: "/Applications/IntelliJ IDEA.app".into(),
            cli_path: Some("/Applications/IntelliJ IDEA.app/Contents/MacOS/idea".into()),
            kind: "editor".into(),
            available: true,
        },
        ExternalEditor {
            id: "vscode".into(),
            name: "Visual Studio Code".into(),
            app_path: "/Applications/Visual Studio Code.app".into(),
            cli_path: Some(
                "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code".into(),
            ),
            kind: "editor".into(),
            available: true,
        },
        ExternalEditor {
            id: "iterm2".into(),
            name: "iTerm 2".into(),
            app_path: "/Applications/iTerm.app".into(),
            cli_path: None,
            kind: "terminal".into(),
            available: true,
        },
        ExternalEditor {
            id: "finder".into(),
            name: "Finder".into(),
            app_path: "/System/Library/CoreServices/Finder.app".into(),
            cli_path: None,
            kind: "finder".into(),
            available: true,
        },
    ];

    let launcher = CapturingLauncher(RefCell::new(Vec::new()));
    let allowed = vec![repo.clone()];

    open_in_external_tool_with(
        "intellij-idea",
        &target_file,
        Some(42),
        &allowed,
        &detected,
        &launcher,
    )
    .expect("idea launch");
    open_in_external_tool_with(
        "vscode",
        &target_file,
        Some(17),
        &allowed,
        &detected,
        &launcher,
    )
    .expect("vscode launch");
    open_in_external_tool_with("iterm2", &target_file, None, &allowed, &detected, &launcher)
        .expect("iterm2 launch");
    open_in_external_tool_with("finder", &target_file, None, &allowed, &detected, &launcher)
        .expect("finder reveal");

    let calls = launcher.0.borrow();
    assert_eq!(calls.len(), 4);
    let canon_file = fs::canonicalize(&target_file).unwrap().display().to_string();
    let canon_src_dir = fs::canonicalize(repo.join("src"))
        .unwrap()
        .display()
        .to_string();

    assert_eq!(
        calls[0].program,
        PathBuf::from("/Applications/IntelliJ IDEA.app/Contents/MacOS/idea")
    );
    assert_eq!(calls[0].args, vec!["--line", "42", &canon_file]);

    assert_eq!(
        calls[1].program,
        PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code")
    );
    assert_eq!(calls[1].args, vec!["--goto", &format!("{canon_file}:17")]);

    assert_eq!(calls[2].program, PathBuf::from("/usr/bin/open"));
    assert_eq!(
        calls[2].args,
        vec!["-a", "/Applications/iTerm.app", &canon_src_dir]
    );

    assert_eq!(calls[3].program, PathBuf::from("/usr/bin/open"));
    assert_eq!(calls[3].args, vec!["-R", &canon_file]);
}
