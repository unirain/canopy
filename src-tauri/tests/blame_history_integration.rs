use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;
use wa_diff_lib::git::blame::{
    get_diff_file_blame, get_file_blame, get_file_blame_report, is_shallow_repository, UNCOMMITTED_SHA,
};
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::git::files::{list_repo_files, read_repo_file, MAX_READABLE_FILE_BYTES};
use wa_diff_lib::git::history::{
    get_file_history, get_file_history_report, get_line_history, get_line_history_report,
};
use wa_diff_lib::ipc::types::{AppErrorCode, DiffBlameOutcome};
use serde_json::json;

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
    run_git(dir, &["config", "user.name", "Alice Reviewer"]);
    run_git(dir, &["config", "user.email", "alice@wa-diff.local"]);
    run_git(dir, &["config", "commit.gpgsign", "false"]);
}

fn commit_as(dir: &Path, author: &str, email: &str, message: &str) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", author)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_COMMITTER_NAME", author)
        .env("GIT_COMMITTER_EMAIL", email)
        .args(["commit", "-m", message])
        .output()
        .expect("git commit");
    assert!(
        out.status.success(),
        "git commit failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    run_git(dir, &["rev-parse", "HEAD"]).trim().to_string()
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

#[tokio::test]
async fn list_repo_files_includes_unchanged_and_special_filenames_and_handles_unborn_head() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("repo");
    init_repo(&repo);
    let executor = GitExecutor::new();

    // Unborn HEAD must return empty list cleanly without crashing.
    let unborn_files = list_repo_files(&executor, &repo)
        .await
        .expect("list_repo_files on unborn HEAD");
    assert!(unborn_files.is_empty());

    fs::create_dir_all(repo.join("src/nested")).expect("mkdir");
    fs::write(repo.join("README.md"), "# wa-diff\n").expect("write readme");
    fs::write(repo.join("src/nested/unchanged.rs"), "pub fn stable() -> u32 { 42 }\n")
        .expect("write unchanged");
    fs::write(repo.join("-dash file.txt"), "special filename content\n").expect("write special");

    run_git(&repo, &["add", "--", "README.md", "src/nested/unchanged.rs", "-dash file.txt"]);
    commit_as(&repo, "Alice Reviewer", "alice@wa-diff.local", "Initial commit");

    // Add an untracked file — must not appear in tracked files list.
    fs::write(repo.join("untracked.tmp"), "not tracked\n").expect("write untracked");

    let files = list_repo_files(&executor, &repo)
        .await
        .expect("list_repo_files");
    assert_eq!(
        files,
        vec![
            "-dash file.txt".to_string(),
            "README.md".to_string(),
            "src/nested/unchanged.rs".to_string(),
        ]
    );
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn read_repo_file_reads_valid_files_and_enforces_sec002_size_and_binary_guards() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("repo");
    let outside_secret = tmp.path().join("outside-secret.txt");
    fs::write(&outside_secret, "TOP SECRET OUTSIDE REPO\n").expect("write outside");

    init_repo(&repo);
    fs::create_dir_all(repo.join("src")).expect("mkdir src");
    fs::write(repo.join("src/hello.ts"), "export const greeting = 'hi';\n").expect("write ts");
    fs::write(repo.join("-flag.txt"), "dash file ok\n").expect("write dash");
    fs::write(repo.join("bin.dat"), b"\x7fELF\x00\x01\x02").expect("write bin");
    fs::write(repo.join("latin1.txt"), b"caf\xe9\n").expect("write non-utf8");

    let oversized = vec![b'x'; (MAX_READABLE_FILE_BYTES as usize) + 64];
    fs::write(repo.join("huge.log"), oversized).expect("write huge");

    // Symlink pointing outside repository root (`SEC-002`).
    symlink(&outside_secret, repo.join("escape-link.txt")).expect("symlink outside");

    // Valid reads succeed.
    assert_eq!(
        read_repo_file(&repo, "src/hello.ts").expect("read ts"),
        "export const greeting = 'hi';\n"
    );
    assert_eq!(
        read_repo_file(&repo, "-flag.txt").expect("read dash"),
        "dash file ok\n"
    );

    // Path traversal `../` rejected with InvalidPath.
    let err_traversal = read_repo_file(&repo, "../outside-secret.txt").expect_err("reject ..");
    assert_eq!(err_traversal.code, AppErrorCode::InvalidPath);

    // Absolute path escape rejected with InvalidPath.
    let err_abs = read_repo_file(&repo, outside_secret.to_str().unwrap()).expect_err("reject abs");
    assert_eq!(err_abs.code, AppErrorCode::InvalidPath);

    // Out-of-root symlink rejected with InvalidPath (`SEC-002`).
    let err_symlink = read_repo_file(&repo, "escape-link.txt").expect_err("reject symlink escape");
    assert_eq!(err_symlink.code, AppErrorCode::InvalidPath);

    // Internal `.git/HEAD` rejected with InvalidPath.
    let err_dotgit = read_repo_file(&repo, ".git/HEAD").expect_err("reject .git");
    assert_eq!(err_dotgit.code, AppErrorCode::InvalidPath);

    // Oversized > 2 MB rejected cleanly.
    let err_large = read_repo_file(&repo, "huge.log").expect_err("reject >2MB");
    assert_eq!(err_large.code, AppErrorCode::IoError);
    assert!(err_large.message.contains("2 MB"));

    // Binary file rejected cleanly.
    let err_bin = read_repo_file(&repo, "bin.dat").expect_err("reject binary");
    assert_eq!(err_bin.code, AppErrorCode::IoError);
    assert!(err_bin.message.to_ascii_lowercase().contains("binary"));

    // Non-UTF-8 file rejected cleanly.
    let err_utf8 = read_repo_file(&repo, "latin1.txt").expect_err("reject non-utf8");
    assert_eq!(err_utf8.code, AppErrorCode::IoError);
    assert!(err_utf8.message.contains("UTF-8"));
}

#[tokio::test]
async fn get_file_blame_deduplicates_porcelain_headers_marks_uncommitted_and_handles_untracked() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("repo");
    init_repo(&repo);
    let executor = GitExecutor::new();

    // Unborn HEAD blame returns empty cleanly.
    fs::write(repo.join("early.rs"), "fn early() {}\n").expect("write early");
    let unborn_blame = get_file_blame(&executor, &repo, "early.rs", None)
        .await
        .expect("blame on unborn");
    assert!(unborn_blame.is_empty());

    // Commit 1 by Alice creates 5 lines.
    fs::write(
        repo.join("core.rs"),
        "fn line_1() {}\nfn line_2() {}\nfn line_3() {}\nfn line_4() {}\nfn line_5() {}\n",
    )
    .expect("write core v1");
    run_git(&repo, &["add", "core.rs"]);
    let sha1 = commit_as(&repo, "Alice Origin", "alice@wa-diff.local", "Add core module");

    // Commit 2 by Bob edits line 3 only, splitting Alice's lines (1-2 and 4-5) so Git omits
    // repeated headers for Alice on lines 2, 4, and 5!
    fs::write(
        repo.join("core.rs"),
        "fn line_1() {}\nfn line_2() {}\nfn line_3_bob() {}\nfn line_4() {}\nfn line_5() {}\n",
    )
    .expect("write core v2");
    run_git(&repo, &["add", "core.rs"]);
    let sha2 = commit_as(&repo, "Bob Maintainer", "bob@wa-diff.local", "Update line 3");

    // Uncommitted working-tree edit modifies line 4 and appends line 6.
    fs::write(
        repo.join("core.rs"),
        "fn line_1() {}\nfn line_2() {}\nfn line_3_bob() {}\nfn line_4_wip() {}\nfn line_5() {}\nfn line_6_wip() {}\n",
    )
    .expect("write core wip");

    let lines = get_file_blame(&executor, &repo, "core.rs", None)
        .await
        .expect("get_file_blame");
    assert_eq!(lines.len(), 6);

    // Lines 1, 2, 5 all attributed to sha1 with COMPLETE deduplicated metadata.
    for idx in [0usize, 1, 4] {
        assert_eq!(lines[idx].line_number, idx + 1);
        assert_eq!(lines[idx].sha, sha1);
        assert_eq!(lines[idx].short_sha, &sha1[..7]);
        assert_eq!(lines[idx].author, "Alice Origin");
        assert_eq!(lines[idx].summary, "Add core module");
        assert!(lines[idx].timestamp > 0);
        assert!(!lines[idx].is_uncommitted);
    }

    // Line 3 attributed to sha2 (Bob).
    assert_eq!(lines[2].line_number, 3);
    assert_eq!(lines[2].sha, sha2);
    assert_eq!(lines[2].author, "Bob Maintainer");
    assert_eq!(lines[2].summary, "Update line 3");
    assert!(!lines[2].is_uncommitted);
    assert_eq!(lines[2].content, "fn line_3_bob() {}");

    // Lines 4 and 6 are uncommitted working-tree changes.
    for idx in [3usize, 5] {
        assert!(lines[idx].is_uncommitted);
        assert_eq!(lines[idx].sha, UNCOMMITTED_SHA);
    }
    assert_eq!(lines[3].content, "fn line_4_wip() {}");
    assert_eq!(lines[5].content, "fn line_6_wip() {}");

    // Historical rev blame at sha1 returns the original 5 lines, all attributed to Alice.
    let hist_lines = get_file_blame(&executor, &repo, "core.rs", Some(&sha1))
        .await
        .expect("blame at historical rev");
    assert_eq!(hist_lines.len(), 5);
    assert!(hist_lines.iter().all(|l| l.sha == sha1 && !l.is_uncommitted));

    // Flag-injection rev rejected (`SEC-005`).
    let bad_rev = get_file_blame(&executor, &repo, "core.rs", Some("--contents=evil"))
        .await
        .expect_err("reject flag rev");
    assert_eq!(bad_rev.code, AppErrorCode::InvalidPath);

    // Untracked file handled cleanly without crashing.
    fs::write(repo.join("brand_new.rs"), "fn brand_new() {}\n").expect("write untracked");
    let untracked_report = get_file_blame_report(&executor, &repo, "brand_new.rs", None)
        .await
        .expect("blame on untracked");
    assert!(untracked_report.lines.is_empty());
    assert!(untracked_report.is_untracked);
    assert!(!untracked_report.is_shallow);
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn get_file_history_follows_renames_and_get_line_history_isolates_line_ranges() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("repo");
    init_repo(&repo);
    let executor = GitExecutor::new();

    // Commit 1: create file with 8 lines under old path (including special leading-dash filename).
    fs::create_dir_all(repo.join("legacy")).expect("mkdir legacy");
    fs::write(
        repo.join("legacy/-engine.rs"),
        "line 1\nline 2 alpha\nline 3 alpha\nline 4\nline 5\nline 6\nline 7 omega\nline 8 omega\n",
    )
    .expect("write v1");
    run_git(&repo, &["add", "--", "legacy/-engine.rs"]);
    let sha1 = commit_as(&repo, "Alice", "alice@wa-diff.local", "C1: initial engine");

    // Commit 2: edit ONLY lines 2-3.
    fs::write(
        repo.join("legacy/-engine.rs"),
        "line 1\nline 2 beta\nline 3 beta\nline 4\nline 5\nline 6\nline 7 omega\nline 8 omega\n",
    )
    .expect("write v2");
    run_git(&repo, &["add", "--", "legacy/-engine.rs"]);
    let sha2 = commit_as(&repo, "Bob", "bob@wa-diff.local", "C2: refine lines 2-3");

    // Commit 3: git mv rename `legacy/-engine.rs` -> `modern/engine.rs`.
    fs::create_dir_all(repo.join("modern")).expect("mkdir modern");
    run_git(&repo, &["mv", "--", "legacy/-engine.rs", "modern/engine.rs"]);
    let sha3 = commit_as(&repo, "Carol", "carol@wa-diff.local", "C3: rename to modern/engine.rs");

    // Commit 4: edit ONLY lines 7-8.
    fs::write(
        repo.join("modern/engine.rs"),
        "line 1\nline 2 beta\nline 3 beta\nline 4\nline 5\nline 6\nline 7 zeta\nline 8 zeta\n",
    )
    .expect("write v4");
    run_git(&repo, &["add", "modern/engine.rs"]);
    let sha4 = commit_as(&repo, "Dave", "dave@wa-diff.local", "C4: update lines 7-8");

    // 1. File history (`--follow`) traces all 4 commits across rename and populates `old_path`.
    let file_hist = get_file_history(&executor, &repo, "modern/engine.rs", None)
        .await
        .expect("get_file_history");
    assert_eq!(file_hist.len(), 4);
    assert_eq!(file_hist[0].sha, sha4);
    assert_eq!(file_hist[0].old_path, None);
    assert_eq!(file_hist[1].sha, sha3);
    assert_eq!(
        file_hist[1].old_path.as_deref(),
        Some("legacy/-engine.rs"),
        "rename commit must capture exact old_path"
    );
    assert_eq!(file_hist[2].sha, sha2);
    assert_eq!(file_hist[3].sha, sha1);

    // Bounded limit honored.
    let limited = get_file_history(&executor, &repo, "modern/engine.rs", Some(2))
        .await
        .expect("limited history");
    assert_eq!(limited.len(), 2);
    assert_eq!(limited[0].sha, sha4);
    assert_eq!(limited[1].sha, sha3);

    // 2. Line history (`-L 2,3:modern/engine.rs`) returns C2 and C1 ONLY (excluding C4!).
    let top_lines_hist = get_line_history(&executor, &repo, "modern/engine.rs", 2, 3, None)
        .await
        .expect("line history 2..3");
    let top_shas: Vec<&str> = top_lines_hist.iter().map(|e| e.sha.as_str()).collect();
    assert_eq!(top_shas, vec![sha2.as_str(), sha1.as_str()]);
    assert!(!top_shas.contains(&sha4.as_str()));

    // 3. Line history (`-L 7,8:modern/engine.rs`) returns C4 and C1 ONLY (excluding C2!).
    let bottom_lines_hist = get_line_history(&executor, &repo, "modern/engine.rs", 7, 8, None)
        .await
        .expect("line history 7..8");
    let bottom_shas: Vec<&str> = bottom_lines_hist.iter().map(|e| e.sha.as_str()).collect();
    assert_eq!(bottom_shas, vec![sha4.as_str(), sha1.as_str()]);
    assert!(!bottom_shas.contains(&sha2.as_str()));

    // 4. Invalid line ranges rejected with InvalidPath.
    let err_zero = get_line_history(&executor, &repo, "modern/engine.rs", 0, 2, None)
        .await
        .expect_err("reject start_line == 0");
    assert_eq!(err_zero.code, AppErrorCode::InvalidPath);

    let err_inverted = get_line_history(&executor, &repo, "modern/engine.rs", 5, 2, None)
        .await
        .expect_err("reject start > end");
    assert_eq!(err_inverted.code, AppErrorCode::InvalidPath);

    // 5. Untracked file returns empty history cleanly without crashing.
    fs::write(repo.join("untracked.rs"), "fn hi() {}\n").expect("write untracked");
    assert!(get_file_history(&executor, &repo, "untracked.rs", None)
        .await
        .expect("untracked file history")
        .is_empty());
    assert!(get_line_history(&executor, &repo, "untracked.rs", 1, 1, None)
        .await
        .expect("untracked line history")
        .is_empty());

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn shallow_clone_blame_and_history_succeed_with_boundary_markers() {
    let tmp = tempdir().expect("tempdir");
    let origin = tmp.path().join("origin");
    init_repo(&origin);

    fs::write(origin.join("app.ts"), "export const v = 1;\nexport const stable = true;\n")
        .expect("write v1");
    run_git(&origin, &["add", "app.ts"]);
    commit_as(&origin, "Alice", "alice@wa-diff.local", "Commit 1");

    fs::write(origin.join("app.ts"), "export const v = 2;\nexport const stable = true;\n")
        .expect("write v2");
    run_git(&origin, &["add", "app.ts"]);
    let tip_sha = commit_as(&origin, "Bob", "bob@wa-diff.local", "Commit 2 (shallow tip)");

    let shallow = tmp.path().join("shallow");
    let url = format!("file://{}", origin.display());
    run_git(tmp.path(), &["clone", "--depth", "1", &url, shallow.to_str().unwrap()]);

    let executor = GitExecutor::new();
    assert!(is_shallow_repository(&executor, &shallow)
        .await
        .expect("is_shallow"));

    let blame_report = get_file_blame_report(&executor, &shallow, "app.ts", None)
        .await
        .expect("shallow blame");
    assert!(blame_report.is_shallow);
    assert!(blame_report.has_shallow_boundary);
    assert_eq!(blame_report.lines.len(), 2);
    assert_eq!(blame_report.lines[0].sha, tip_sha);
    assert_eq!(blame_report.lines[0].short_sha, format!("^{}", &tip_sha[..7]));
    assert_eq!(blame_report.lines[1].short_sha, format!("^{}", &tip_sha[..7]));

    let file_hist_report = get_file_history_report(&executor, &shallow, "app.ts", None)
        .await
        .expect("shallow file history");
    assert!(file_hist_report.is_shallow);
    assert!(file_hist_report.has_shallow_boundary);
    assert_eq!(file_hist_report.entries.len(), 1);
    assert_eq!(file_hist_report.entries[0].sha, tip_sha);
    assert_eq!(
        file_hist_report.entries[0].short_sha,
        format!("^{}", &tip_sha[..7])
    );

    let line_hist_report = get_line_history_report(&executor, &shallow, "app.ts", 1, 2, None)
        .await
        .expect("shallow line history");
    assert!(line_hist_report.is_shallow);
    assert!(line_hist_report.has_shallow_boundary);
    assert_eq!(line_hist_report.entries.len(), 1);
    assert_eq!(line_hist_report.entries[0].sha, tip_sha);
    assert!(line_hist_report.entries[0].short_sha.starts_with('^'));

    assert_git_fsck_clean(&shallow);
}

#[tokio::test]
async fn diff_blame_checks_bytes_and_lines_before_spawning_git_blame() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("guardrails");
    init_repo(&repo);
    let diag = std::sync::Arc::new(wa_diff_lib::diagnostics::DiagnosticsService::new(
        tmp.path().join("logs"), tmp.path().join("db"),
    ));
    let executor = GitExecutor::new().with_diagnostics(diag.clone());

    let max = MAX_READABLE_FILE_BYTES as usize;
    fs::write(repo.join("large"), vec![b'x'; max + 1]).unwrap();
    fs::write(repo.join("many"), "\n".repeat(20_001)).unwrap();
    fs::write(repo.join("manual"), format!("{}x", "x\r\n".repeat(5_000))).unwrap();
    fs::write(repo.join("cap"), "x\n".repeat(20_000)).unwrap();
    fs::write(repo.join("auto"), "x\n".repeat(5_000)).unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "Boundaries"]);
    run_git(&repo, &["tag", "-a", "annotated", "-m", "Pinned"]);

    for rev in [None, Some("annotated")] {
        for allow_large in [false, true] {
            let huge = get_diff_file_blame(&executor, &repo, "large", rev, allow_large).await.unwrap();
            assert_eq!(serde_json::to_value(huge).unwrap(), json!({
                "kind": "blocked_too_large", "lineCount": null, "byteSize": max + 1,
            }));
        }
    }
    assert!(!diag.recent_commands().iter().any(|cmd|
        cmd.args.first().is_some_and(|arg| arg == "cat-file") && cmd.args[1] == "blob"
    ));

    for rev in [None, Some("annotated")] {
        let many = get_diff_file_blame(&executor, &repo, "many", rev, true).await.unwrap();
        assert_eq!(serde_json::to_value(many).unwrap(), json!({
            "kind": "blocked_too_large", "lineCount": 20_001, "byteSize": 20_001,
        }));
        let manual = get_diff_file_blame(&executor, &repo, "manual", rev, false).await.unwrap();
        assert_eq!(serde_json::to_value(manual).unwrap(), json!({
            "kind": "needs_manual_load", "lineCount": 5_001, "byteSize": 15_001,
        }));
        let at_cap = get_diff_file_blame(&executor, &repo, "cap", rev, false).await.unwrap();
        assert!(matches!(at_cap, DiffBlameOutcome::NeedsManualLoad { line_count: 20_000, .. }));
    }
    assert!(!diag.recent_commands().iter().any(|cmd| cmd.args.iter().any(|arg| arg == "blame")));

    for (file, rev, allow_large, count) in [
        ("auto", None, false, 5_000),
        ("manual", None, true, 5_001),
        ("manual", Some("annotated"), true, 5_001),
    ] {
        let result = get_diff_file_blame(&executor, &repo, file, rev, allow_large).await.unwrap();
        assert!(matches!(result, DiffBlameOutcome::Loaded { lines, .. } if lines.len() == count));
    }
}

#[tokio::test]
async fn diff_blame_distinguishes_missing_untracked_empty_unborn_and_bad_revisions() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path();
    init_repo(repo);
    let executor = GitExecutor::new();
    fs::write(repo.join("a"), "a\n").unwrap();
    let unborn = get_diff_file_blame(&executor, repo, "a", None, false).await.unwrap();
    assert_eq!(serde_json::to_value(unborn).unwrap(), json!({"kind":"empty", "reason":"unborn_head"}));
    fs::write(repo.join("empty"), "").unwrap();
    run_git(repo, &["add", "."]);
    run_git(repo, &["commit", "-m", "Add file"]);
    fs::write(repo.join("new"), "new\n").unwrap();
    for (path, rev, reason) in [
        ("new", None, "untracked"),
        ("gone", None, "missing"),
        ("new", Some("HEAD"), "missing"),
        ("empty", None, "empty_file"),
        ("empty", Some("HEAD"), "empty_file"),
    ] {
        let result = get_diff_file_blame(&executor, repo, path, rev, false).await.unwrap();
        assert_eq!(serde_json::to_value(result).unwrap(), json!({"kind":"empty", "reason":reason}));
    }
    for rev in ["bad-ref", "HEAD^{tree}"] {
        let err = get_diff_file_blame(&executor, repo, "gone", Some(rev), true).await.unwrap_err();
        assert_eq!(err.code, AppErrorCode::GitError);
    }
    run_git(repo, &["mv", "a", "old name"]);
    let result = get_diff_file_blame(&executor, repo, "a", Some("HEAD"), false).await.unwrap();
    let json = serde_json::to_value(result).unwrap();
    assert_eq!(json["kind"], "loaded");
    assert_eq!(json["lines"][0]["content"], "a");
    assert_eq!(json["isShallow"], false);
    assert_eq!(json["hasShallowBoundary"], false);
}

#[tokio::test]
async fn both_blame_paths_reject_internal_metadata_aliases_traversal_and_invalid_refs() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("repo");
    init_repo(&repo);
    let executor = GitExecutor::new();
    fs::create_dir(repo.join("dir")).unwrap();
    fs::write(repo.join("dir/file"), "valid\n").unwrap();
    symlink("dir/file", repo.join("link")).unwrap();
    symlink(".git", repo.join("alias")).unwrap();
    symlink(tmp.path(), repo.join("escape")).unwrap();
    run_git(&repo, &["add", "dir/file", "link"]);
    run_git(&repo, &["commit", "-m", "Add file and symlink"]);
    for rev in [None, Some("HEAD")] {
        for path in [".git/HEAD", ".Git/config", "dir/.git/index", "../secret", "/tmp/secret", "a\0b"] {
            let legacy = get_file_blame(&executor, &repo, path, rev).await.unwrap_err();
            let diff = get_diff_file_blame(&executor, &repo, path, rev, true).await.unwrap_err();
            assert_eq!(legacy.code, AppErrorCode::InvalidPath);
            assert_eq!(diff.code, AppErrorCode::InvalidPath);
        }
        for path in ["dir", "link"] {
            let err = get_diff_file_blame(&executor, &repo, path, rev, true).await.unwrap_err();
            assert_eq!(err.code, AppErrorCode::InvalidPath);
        }
    }
    let socket = std::os::unix::net::UnixListener::bind(repo.join("socket")).unwrap();
    for path in ["alias/config", "escape/repo/dir/file", "socket"] {
        let legacy = get_file_blame(&executor, &repo, path, None).await.unwrap_err();
        let diff = get_diff_file_blame(&executor, &repo, path, None, false).await.unwrap_err();
        assert_eq!(legacy.code, AppErrorCode::InvalidPath);
        assert_eq!(diff.code, AppErrorCode::InvalidPath);
    }
    drop(socket);
    for rev in ["--contents=bad", "HEAD\n", "HEAD\0", "HEAD other"] {
        let err = get_diff_file_blame(&executor, &repo, "dir/file", Some(rev), true).await.unwrap_err();
        assert_eq!(err.code, AppErrorCode::InvalidPath);
    }
}

#[tokio::test]
async fn uncached_blame_on_500_changed_lines_with_ten_authors_meets_latency_budget() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path();
    init_repo(repo);
    fs::create_dir(repo.join("src")).unwrap();
    let path = "src/bench_diff_500.ts";
    let mut content = String::new();
    for part in 0..10 {
        for i in part * 100..(part + 1) * 100 {
            content.push_str(&format!("export const value{i} = {i};\n"));
        }
        fs::write(repo.join(path), &content).unwrap();
        run_git(repo, &["add", path]);
        commit_as(repo, &format!("Author {part}"), &format!("a{part}@wa-diff.local"), "Add lines");
    }
    let mut changed = String::new();
    for (i, line) in content.lines().enumerate() {
        changed.push_str(line);
        if i % 2 == 0 {
            changed.push_str(" // edited");
        }
        changed.push('\n');
    }
    fs::write(repo.join(path), changed).unwrap();

    let executor = GitExecutor::new().with_max_read_concurrency(6);
    let mut samples = Vec::new();
    for _ in 0..5 {
        let start = std::time::Instant::now();
        let outcome = get_diff_file_blame(&executor, repo, path, None, false).await.unwrap();
        samples.push(start.elapsed().as_secs_f64() * 1_000.0);
        let DiffBlameOutcome::Loaded { lines, .. } = outcome else {
            panic!("expected loaded blame");
        };
        assert_eq!(lines.len(), 1_000);
        assert_eq!(lines.iter().filter(|l| l.is_uncommitted).count(), 500);
    }
    let p95 = samples.iter().copied().fold(0.0, f64::max);
    eprintln!("Uncached 500-line blame runs (ms): {samples:.2?}, p95: {p95:.2} ms");
    assert!(p95 <= 800.0, "p95: {p95:.2} ms");
}
