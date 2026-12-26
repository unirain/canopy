use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tempfile::tempdir;
use wa_diff_lib::diagnostics::DiagnosticsService;
use wa_diff_lib::git::executor::{GitExecutor, GitService, DEFAULT_READ_CONCURRENCY, EMPTY_TREE_SHA};
use wa_diff_lib::git::parser::{
    parse_diff_numstat_z, parse_status_porcelain_v2_z, StatusEntryKind,
};
use wa_diff_lib::git::worktree::{discover_repos_under_root, list_worktrees};
use wa_diff_lib::ipc::types::AppErrorCode;

fn run_git_sync(dir: &Path, args: &[&str]) {
    let output = StdCommand::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {:?} failed in {}: stdout={} stderr={}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn init_test_repo(dir: &Path) {
    run_git_sync(dir, &["init", "-b", "main"]);
    run_git_sync(dir, &["config", "user.name", "Test Owner"]);
    run_git_sync(dir, &["config", "user.email", "owner@example.com"]);
    run_git_sync(dir, &["config", "commit.gpgsign", "false"]);
}

fn init_repo_with_initial_commit(dir: &Path) {
    init_test_repo(dir);
    fs::write(dir.join("README.md"), "# Initial\nline 2\n").expect("write README");
    run_git_sync(dir, &["add", "--", "README.md"]);
    run_git_sync(dir, &["commit", "-m", "initial commit"]);
}

#[tokio::test]
async fn linked_worktrees_share_common_git_dir_write_mutex_while_independent_repos_run_concurrently() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("repo-main");
    let linked_wt = tmp.path().join("repo-wt-1");
    let other_repo = tmp.path().join("repo-independent");
    fs::create_dir_all(&main_repo).expect("mkdir main");
    fs::create_dir_all(&other_repo).expect("mkdir other");

    init_repo_with_initial_commit(&main_repo);
    init_repo_with_initial_commit(&other_repo);

    run_git_sync(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/wt-1",
            linked_wt.to_str().unwrap(),
        ],
    );

    let executor = GitExecutor::new();

    // Verify worktree discovery parses main + linked worktrees accurately.
    let worktrees = list_worktrees(&executor, &main_repo)
        .await
        .expect("list_worktrees");
    assert_eq!(worktrees.len(), 2);
    assert!(worktrees[0].is_main);
    assert_eq!(worktrees[0].branch.as_deref(), Some("main"));
    assert!(!worktrees[1].is_main);
    assert_eq!(worktrees[1].branch.as_deref(), Some("feat/wt-1"));
    assert_eq!(
        worktrees[1].path,
        fs::canonicalize(&linked_wt).expect("canon linked wt")
    );

    // Verify both main repo and linked worktree resolve the identical CanonicalCommonGitDir and mutex.
    let main_common = executor
        .resolve_common_git_dir(&main_repo)
        .await
        .expect("main common git dir");
    let wt_common = executor
        .resolve_common_git_dir(&linked_wt)
        .await
        .expect("wt common git dir");
    assert_eq!(main_common, wt_common);

    let main_mutex = executor.write_mutex_for_common_dir(&main_common);
    let wt_mutex = executor.write_mutex_for_common_dir(&wt_common);
    assert!(Arc::ptr_eq(&main_mutex, &wt_mutex));

    // Hold the write guard on main_repo; a write on linked_wt must wait until released,
    // while a write on an independent repository completes immediately without blocking (`NFR-005`).
    fs::write(linked_wt.join("wt_change.txt"), "hello from wt\n").expect("write wt file");
    fs::write(other_repo.join("other_change.txt"), "hello from other\n").expect("write other file");

    let guard = executor
        .acquire_write_guard(&main_repo)
        .await
        .expect("acquire main write guard");

    let exec_wt = executor.clone();
    let wt_path_clone = linked_wt.clone();
    let wt_task = tokio::spawn(async move {
        let started = Instant::now();
        exec_wt
            .run_write(&wt_path_clone, &["add", "--", "wt_change.txt"])
            .await
            .expect("wt add succeeds after lock release");
        started.elapsed()
    });

    // Independent repo write must NOT be blocked by main_repo's mutex.
    let other_started = Instant::now();
    executor
        .run_write(&other_repo, &["add", "--", "other_change.txt"])
        .await
        .expect("independent repo write succeeds immediately");
    assert!(
        other_started.elapsed() < Duration::from_secs(2),
        "independent repo write should not block on another repo's write mutex"
    );

    // Hold main lock for 220 ms so linked_wt write is provably serialized behind it.
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(
        !wt_task.is_finished(),
        "linked worktree write must not complete while main repo holds shared write mutex"
    );
    drop(guard);

    let wt_elapsed = wt_task.await.expect("join wt task");
    assert!(
        wt_elapsed >= Duration::from_millis(200),
        "expected linked worktree write to wait >=200ms behind main write mutex, got {:?}",
        wt_elapsed
    );

    // Verify git fsck clean on all repos.
    executor
        .run_read(&main_repo, &["fsck", "--no-progress"])
        .await
        .expect("main fsck");
    executor
        .run_read(&other_repo, &["fsck", "--no-progress"])
        .await
        .expect("other fsck");
}

#[tokio::test]
async fn optional_locks_read_succeeds_under_index_lock_and_write_retries_without_deleting_lock() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("main-repo");
    let linked_wt = tmp.path().join("linked-wt");
    fs::create_dir_all(&main_repo).expect("mkdir");
    init_repo_with_initial_commit(&main_repo);
    run_git_sync(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/locked",
            linked_wt.to_str().unwrap(),
        ],
    );

    let executor = GitExecutor::new();

    // Resolve index.lock via `--git-path` in BOTH main repo and linked worktree.
    let main_lock = executor
        .resolve_git_path(&main_repo, "index.lock")
        .await
        .expect("resolve main index.lock");
    let wt_lock = executor
        .resolve_git_path(&linked_wt, "index.lock")
        .await
        .expect("resolve linked wt index.lock");

    assert_ne!(
        main_lock, wt_lock,
        "linked worktree must resolve its own per-worktree index.lock path"
    );
    assert!(
        wt_lock.to_string_lossy().contains("worktrees"),
        "expected linked worktree lock path inside .git/worktrees, got {}",
        wt_lock.display()
    );

    // Create live external index.lock in linked worktree.
    fs::write(&wt_lock, "external-agent-lock").expect("create wt index.lock");
    fs::write(linked_wt.join("dirty.txt"), "new content\n").expect("write dirty.txt");

    // 1. Read with GIT_OPTIONAL_LOCKS=0 MUST succeed while index.lock exists.
    let status_out = executor
        .run_read(
            &linked_wt,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await
        .expect("GIT_OPTIONAL_LOCKS=0 read must succeed alongside index.lock");
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);
    assert_eq!(parsed.branch.as_deref(), Some("feat/locked"));
    assert_eq!(parsed.untracked_count, 1);

    // 2. Write retries twice (300ms + 700ms) and surfaces exact `--git-path index.lock`
    // WITHOUT deleting the lock file.
    let started = Instant::now();
    let err = executor
        .run_write(&linked_wt, &["add", "--", "dirty.txt"])
        .await
        .expect_err("write must fail with IndexLocked when lock persists");
    let elapsed = started.elapsed();

    assert_eq!(err.code, AppErrorCode::IndexLocked);
    assert!(
        elapsed >= Duration::from_millis(950),
        "expected 300ms + 700ms retry backoff (>=950ms), elapsed={:?}",
        elapsed
    );
    let reported_lock = err
        .extra
        .as_ref()
        .and_then(|e| e.lock_path.as_deref())
        .expect("lock_path must be populated");
    assert_eq!(
        PathBuf::from(reported_lock),
        wt_lock,
        "error lock_path must match exact resolved --git-path index.lock"
    );
    assert!(
        wt_lock.exists(),
        "wa-diff must NEVER delete an existing .git/index.lock file"
    );

    // 3. Transient lock cleared during backoff allows retry to succeed cleanly.
    let lock_to_release = wt_lock.clone();
    let releaser = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        let _ = fs::remove_file(&lock_to_release);
    });

    executor
        .run_write(&linked_wt, &["add", "--", "dirty.txt"])
        .await
        .expect("write should succeed after transient lock clears during backoff");
    releaser.await.expect("join releaser");

    // Verify MERGE_HEAD path resolution on linked worktree too.
    let wt_merge_head = executor
        .resolve_git_path(&linked_wt, "MERGE_HEAD")
        .await
        .expect("resolve MERGE_HEAD");
    assert_eq!(wt_merge_head.parent(), wt_lock.parent());
}

#[tokio::test]
async fn handles_special_filenames_safely_without_flag_injection() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("special-names");
    fs::create_dir_all(&repo).expect("mkdir");
    init_repo_with_initial_commit(&repo);

    let executor = GitExecutor::new();
    let dash_name = "-evil.txt";
    let unicode_name = "spaces & quotes 中文.ts";
    let untracked_name = "untracked \"quote\" 名称.md";

    fs::write(repo.join(dash_name), "line 1\nline 2\n").expect("write -evil.txt");
    fs::write(repo.join(unicode_name), "export const x = 1;\n").expect("write unicode file");

    // Stage and commit using explicit `--` separator (`SEC-005`).
    executor
        .run_write(&repo, &["add", "--", dash_name, unicode_name])
        .await
        .expect("add special filenames");
    executor
        .run_write(&repo, &["commit", "-m", "add special filenames"])
        .await
        .expect("commit special filenames");

    // Modify both files, stage `-evil.txt`, leave unicode file unstaged, and add an untracked file.
    fs::write(repo.join(dash_name), "line 1\nline 2 modified\nline 3 added\n")
        .expect("modify -evil.txt");
    executor
        .run_write(&repo, &["add", "--", dash_name])
        .await
        .expect("stage -evil.txt");
    fs::write(
        repo.join(unicode_name),
        "export const x = 2;\nexport const y = 3;\n",
    )
    .expect("modify unicode file");
    fs::write(repo.join(untracked_name), "notes\n").expect("write untracked");

    let status_out = executor
        .run_read(
            &repo,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await
        .expect("status porcelain v2 -z");
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);

    assert_eq!(parsed.staged_count, 1);
    assert_eq!(parsed.unstaged_count, 1);
    assert_eq!(parsed.untracked_count, 1);
    assert_eq!(parsed.dirty_file_count, 3);

    let dash_entry = parsed
        .file_entries
        .iter()
        .find(|e| e.path == dash_name)
        .expect("-evil.txt entry");
    assert!(dash_entry.staged);
    assert!(!dash_entry.unstaged);

    let unicode_entry = parsed
        .file_entries
        .iter()
        .find(|e| e.path == unicode_name)
        .expect("unicode entry");
    assert!(!unicode_entry.staged);
    assert!(unicode_entry.unstaged);

    let untracked_entry = parsed
        .file_entries
        .iter()
        .find(|e| e.path == untracked_name)
        .expect("untracked entry");
    assert_eq!(untracked_entry.kind, StatusEntryKind::Untracked);

    // Parse combined working-tree vs HEAD numstat with `-z`.
    let numstat_out = executor
        .run_read(&repo, &["diff", "--numstat", "-z", "HEAD"])
        .await
        .expect("diff numstat -z");
    let numstat = parse_diff_numstat_z(&numstat_out.stdout);
    assert_eq!(numstat.by_path.get(dash_name), Some(&(2, 1)));
    assert_eq!(numstat.by_path.get(unicode_name), Some(&(2, 1)));
    assert_eq!(numstat.total_insertions, 4);
    assert_eq!(numstat.total_deletions, 2);
}

#[tokio::test]
async fn unborn_head_status_and_empty_tree_diff_succeed() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("unborn-repo");
    fs::create_dir_all(&repo).expect("mkdir");
    init_test_repo(&repo);

    let executor = GitExecutor::new();
    assert!(executor.is_unborn_head(&repo).await.expect("is_unborn_head"));
    assert_eq!(
        executor
            .head_or_empty_tree(&repo)
            .await
            .expect("head_or_empty_tree"),
        EMPTY_TREE_SHA
    );

    fs::write(repo.join("staged.rs"), "fn main() {\n    println!(\"hi\");\n}\n").expect("write");
    fs::write(repo.join("untracked.txt"), "draft\n").expect("write untracked");

    executor
        .run_write(&repo, &["add", "--", "staged.rs"])
        .await
        .expect("stage file on unborn repo");

    let status_out = executor
        .run_read(
            &repo,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await
        .expect("status on unborn repo");
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);
    assert!(parsed.unborn);
    assert_eq!(parsed.head_short_sha, None);
    assert_eq!(parsed.branch.as_deref(), Some("main"));
    assert_eq!(parsed.staged_count, 1);
    assert_eq!(parsed.untracked_count, 1);

    // Empty-tree comparison fallback succeeds cleanly on unborn HEAD.
    let base_ref = executor
        .head_or_empty_tree(&repo)
        .await
        .expect("empty tree base");
    let numstat_out = executor
        .run_read(&repo, &["diff", "--numstat", "-z", &base_ref])
        .await
        .expect("diff against EMPTY_TREE_SHA succeeds");
    let numstat = parse_diff_numstat_z(&numstat_out.stdout);
    assert_eq!(numstat.by_path.get("staged.rs"), Some(&(3, 0)));

    // After first commit, repo transitions cleanly to normal HEAD.
    executor
        .run_write(&repo, &["commit", "-m", "first commit"])
        .await
        .expect("first commit");
    assert!(
        !executor.is_unborn_head(&repo).await.expect("not unborn"),
        "repo should no longer be unborn after initial commit"
    );
    assert_eq!(
        executor.head_or_empty_tree(&repo).await.expect("HEAD ref"),
        "HEAD"
    );
}

#[tokio::test]
async fn run_write_with_stdin_patch_apply_timeout_diagnostics_and_repo_discovery() {
    let tmp = tempdir().expect("tempdir");
    let log_dir = tmp.path().join("logs");
    let db_path = tmp.path().join("wa-diff.db");
    let diagnostics = Arc::new(DiagnosticsService::new(log_dir, db_path));

    let workspace = tmp.path().join("workspace");
    let repo_a = workspace.join("team-a").join("repo-a");
    let repo_b_wt = workspace.join("repo-a-wt");
    let nested_inside_repo_a = repo_a.join("sub").join("nested-repo");
    let ignored_nm_repo = workspace.join("node_modules").join("dep-repo");
    let ignored_target_repo = workspace.join("target").join("cached-repo");
    let ignored_build_repo = workspace.join("build").join("artifact-repo");
    let ignored_venv_repo = workspace.join(".venv").join("pkg-repo");

    for dir in [
        &repo_a,
        &nested_inside_repo_a,
        &ignored_nm_repo,
        &ignored_target_repo,
        &ignored_build_repo,
        &ignored_venv_repo,
    ] {
        fs::create_dir_all(dir).expect("mkdir");
    }

    init_repo_with_initial_commit(&repo_a);
    init_test_repo(&nested_inside_repo_a);
    init_test_repo(&ignored_nm_repo);
    init_test_repo(&ignored_target_repo);
    init_test_repo(&ignored_build_repo);
    init_test_repo(&ignored_venv_repo);

    run_git_sync(
        &repo_a,
        &[
            "worktree",
            "add",
            "-b",
            "feat/linked",
            repo_b_wt.to_str().unwrap(),
        ],
    );

    // 1. Repository root discovery skips ignored dirs & does not recurse into discovered repo subdirs.
    let discovered = discover_repos_under_root(&workspace).expect("discover repos");
    let expected_a = fs::canonicalize(&repo_a).expect("canon repo_a");
    let expected_wt = fs::canonicalize(&repo_b_wt).expect("canon repo_b_wt");
    assert_eq!(discovered, vec![expected_wt, expected_a.clone()].into_iter().collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>());

    // 2. Patch application via run_write_with_stdin (`git apply --cached --unidiff-zero`).
    let mut env_map = HashMap::new();
    env_map.insert("LC_ALL".to_string(), "C".to_string());
    let executor = GitExecutor::new()
        .with_env(env_map)
        .with_diagnostics(Arc::clone(&diagnostics));

    let patch = b"--- a/README.md\n+++ b/README.md\n@@ -2,1 +2,2 @@\n line 2\n+staged via patch\n";
    executor
        .run_write_with_stdin(&repo_a, &["apply", "--cached", "--unidiff-zero"], patch)
        .await
        .expect("apply patch to index via stdin");

    let cached_diff = executor
        .run_read(&repo_a, &["diff", "--cached", "--numstat", "-z"])
        .await
        .expect("cached diff");
    let parsed_numstat = parse_diff_numstat_z(&cached_diff.stdout);
    assert_eq!(parsed_numstat.by_path.get("README.md"), Some(&(1, 0)));

    // 3. DiagnosticsService logged executed Git commands.
    let logged = diagnostics.recent_commands();
    assert!(
        logged.len() >= 2,
        "expected executed commands to be logged in DiagnosticsService"
    );

    // 4. Bare `git push --force` is rejected by GitExecutor (`BR-002`).
    let force_err = executor
        .run_remote(&repo_a, &["push", "--force", "origin", "main"])
        .await
        .expect_err("bare --force must be rejected");
    assert_eq!(force_err.code, AppErrorCode::GitError);

    // 5. Command timeout enforces clean `AppErrorCode::Timeout` and reaps child process.
    let timeout_executor = GitExecutor::new()
        .with_git_binary("/bin/sleep")
        .with_timeouts(Duration::from_millis(120), Duration::from_millis(120));
    let timeout_err = timeout_executor
        .run_read(&repo_a, &["5"])
        .await
        .expect_err("sleep 5 with 120ms timeout must time out");
    assert_eq!(timeout_err.code, AppErrorCode::Timeout);
}

#[tokio::test]
async fn bounded_read_semaphore_caps_concurrency_and_git_service_trait_is_dyn_compatible() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("sem-repo");
    fs::create_dir_all(&repo).expect("mkdir");
    init_repo_with_initial_commit(&repo);

    let default_exec = GitExecutor::new();
    assert_eq!(default_exec.max_read_concurrency(), DEFAULT_READ_CONCURRENCY);
    assert_eq!(default_exec.available_read_permits(), 8);

    // Exercise dyn-compatible `GitService` trait object.
    let service: Arc<dyn GitService> = Arc::new(default_exec);
    let rev = service
        .run_read(&repo, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .expect("trait run_read");
    assert_eq!(rev.stdout_lossy().trim(), "main");

    // Prove read semaphore enforces concurrency bound (2 permits across 6 * 120ms tasks -> >= 330ms).
    let bounded = GitExecutor::new()
        .with_git_binary("/bin/sleep")
        .with_max_read_concurrency(2);
    let started = Instant::now();
    let mut handles = Vec::new();
    for _ in 0..6 {
        let exec = bounded.clone();
        let dir = repo.clone();
        handles.push(tokio::spawn(async move {
            exec.run_read(&dir, &["0.12"]).await.expect("sleep 0.12")
        }));
    }
    for h in handles {
        h.await.expect("join bounded task");
    }
    let elapsed = started.elapsed();
    assert!(
        elapsed >= Duration::from_millis(320),
        "expected 6 tasks with semaphore=2 to take >=320ms, got {:?}",
        elapsed
    );
}

#[tokio::test]
async fn real_rename_hook_rejection_and_linked_worktree_merge_conflict_classify_cleanly() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("ops-repo");
    let linked_wt = tmp.path().join("ops-wt");
    fs::create_dir_all(&repo).expect("mkdir");
    init_repo_with_initial_commit(&repo);

    let executor = GitExecutor::new();

    // 1. Real rename parsed via both `status --porcelain=v2 -z` and `diff --cached --numstat -z`.
    fs::write(repo.join("old name.txt"), "alpha\nbeta\ngamma\n").expect("write old name");
    executor
        .run_write(&repo, &["add", "--", "old name.txt"])
        .await
        .expect("add old name");
    executor
        .run_write(&repo, &["commit", "-m", "add old name"])
        .await
        .expect("commit old name");

    executor
        .run_write(&repo, &["mv", "--", "old name.txt", "new name 中文.txt"])
        .await
        .expect("git mv");

    let status_out = executor
        .run_read(
            &repo,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await
        .expect("status after mv");
    let parsed_status = parse_status_porcelain_v2_z(&status_out.stdout);
    let renamed = parsed_status
        .file_entries
        .iter()
        .find(|e| e.kind == StatusEntryKind::RenamedOrCopied)
        .expect("renamed entry");
    assert_eq!(renamed.path, "new name 中文.txt");
    assert_eq!(renamed.orig_path.as_deref(), Some("old name.txt"));

    let numstat_out = executor
        .run_read(&repo, &["diff", "--cached", "--numstat", "-z", "-M"])
        .await
        .expect("numstat rename");
    let parsed_numstat = parse_diff_numstat_z(&numstat_out.stdout);
    let ns_entry = parsed_numstat
        .entries
        .iter()
        .find(|e| e.path == "new name 中文.txt")
        .expect("numstat rename entry");
    assert_eq!(ns_entry.old_path.as_deref(), Some("old name.txt"));

    // 2. Real rejecting `pre-commit` hook classifies as `HookRejected` while preserving staged rename.
    let hooks_dir = executor
        .resolve_git_path(&repo, "hooks")
        .await
        .expect("resolve hooks dir");
    fs::create_dir_all(&hooks_dir).expect("mkdir hooks");
    let pre_commit = hooks_dir.join("pre-commit");
    fs::write(
        &pre_commit,
        "#!/bin/sh\necho 'pre-commit hook failed: lint violation' >&2\nexit 1\n",
    )
    .expect("write pre-commit hook");
    let mut perms = fs::metadata(&pre_commit).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&pre_commit, perms).expect("chmod +x");

    let hook_err = executor
        .run_write(&repo, &["commit", "-m", "should be rejected by hook"])
        .await
        .expect_err("pre-commit hook must reject commit");
    assert_eq!(hook_err.code, AppErrorCode::HookRejected);
    assert!(
        hook_err
            .extra
            .as_ref()
            .and_then(|e| e.stderr.as_deref())
            .unwrap_or("")
            .contains("lint violation"),
        "full hook stderr must be preserved"
    );

    // Staged rename must remain intact after hook failure (`FR-020`).
    let status_after_hook = parse_status_porcelain_v2_z(
        &executor
            .run_read(&repo, &["status", "--porcelain=v2", "-z", "--branch"])
            .await
            .expect("status after hook")
            .stdout,
    );
    assert_eq!(status_after_hook.staged_count, 1);
    fs::remove_file(&pre_commit).expect("remove hook");
    executor
        .run_write(&repo, &["commit", "-m", "commit rename cleanly"])
        .await
        .expect("commit rename");

    // 3. Real merge conflict in a linked worktree classifies as `MergeConflict` and resolves `MERGE_HEAD`.
    run_git_sync(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/conflict",
            linked_wt.to_str().unwrap(),
        ],
    );
    fs::write(repo.join("README.md"), "# Main Branch Version\n").expect("edit main README");
    run_git_sync(&repo, &["add", "--", "README.md"]);
    run_git_sync(&repo, &["commit", "-m", "main edit"]);

    fs::write(linked_wt.join("README.md"), "# Linked WT Version\n").expect("edit wt README");
    run_git_sync(&linked_wt, &["add", "--", "README.md"]);
    run_git_sync(&linked_wt, &["commit", "-m", "wt edit"]);

    let merge_err = executor
        .run_write(&linked_wt, &["merge", "main"])
        .await
        .expect_err("divergent merge must conflict");
    assert_eq!(merge_err.code, AppErrorCode::MergeConflict);
    assert_eq!(
        merge_err
            .extra
            .as_ref()
            .and_then(|e| e.conflicted_files.as_ref()),
        Some(&vec!["README.md".to_string()])
    );

    let wt_merge_head = executor
        .resolve_git_path(&linked_wt, "MERGE_HEAD")
        .await
        .expect("resolve linked wt MERGE_HEAD");
    assert!(
        wt_merge_head.exists(),
        "MERGE_HEAD must exist at resolved linked-worktree git-path"
    );

    let conflict_status = parse_status_porcelain_v2_z(
        &executor
            .run_read(
                &linked_wt,
                &[
                    "status",
                    "--porcelain=v2",
                    "-z",
                    "--branch",
                    "--untracked-files=all",
                ],
            )
            .await
            .expect("status during conflict")
            .stdout,
    );
    assert_eq!(conflict_status.conflicted_files, vec!["README.md"]);

    executor
        .run_write(&linked_wt, &["merge", "--abort"])
        .await
        .expect("abort merge");
    executor
        .run_read(&repo, &["fsck", "--no-progress"])
        .await
        .expect("fsck clean");
}
