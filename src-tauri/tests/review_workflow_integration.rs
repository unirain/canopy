use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Instant, UNIX_EPOCH};

use chrono::{Duration, SecondsFormat, Utc};
use tempfile::TempDir;

use wa_diff_lib::diff::{
    compute_untracked_large_sha256, get_all_dirty_diff, get_worktree_diff, LARGE_FILE_BYTES,
};
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::ipc::types::{
    Annotation, AppResult, CreateAnnotationInput, DiffScope, ViewedStatus,
};
use wa_diff_lib::os::ClipboardBackend;
use wa_diff_lib::review::{
    compute_snippet_hash, compute_uncommitted_file_diff_sha256, create_annotation_service,
    export_annotations_with_reconcile, list_annotations_service, reconcile_uncommitted_viewed_states,
    run_review_housekeeping_at_service, set_file_viewed_service,
};
use wa_diff_lib::store::{ReviewStore, StoredRepo};

struct RecordingClipboard {
    captured: Mutex<Vec<String>>,
}

impl RecordingClipboard {
    fn new() -> Self {
        Self {
            captured: Mutex::new(Vec::new()),
        }
    }

    fn last_text(&self) -> Option<String> {
        self.captured.lock().unwrap().last().cloned()
    }
}

impl ClipboardBackend for RecordingClipboard {
    fn set_text(&self, text: &str) -> AppResult<()> {
        self.captured.lock().unwrap().push(text.to_string());
        Ok(())
    }
}

fn run_git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "wa-diff test")
        .env("GIT_AUTHOR_EMAIL", "test@wa-diff.local")
        .env("GIT_COMMITTER_NAME", "wa-diff test")
        .env("GIT_COMMITTER_EMAIL", "test@wa-diff.local")
        .output()
        .expect("failed to execute git");
    assert!(
        output.status.success(),
        "git {:?} failed in {}:\nstdout: {}\nstderr: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).expect("create repo dir");
    run_git(dir, &["init", "-b", "main"]);
    run_git(dir, &["config", "user.name", "wa-diff test"]);
    run_git(dir, &["config", "user.email", "test@wa-diff.local"]);
}

fn register_repo(store: &ReviewStore, repo_dir: &Path, id: &str, name: &str) -> String {
    let canon_root = fs::canonicalize(repo_dir).expect("canonicalize repo");
    let common_git_dir = canon_root.join(".git").display().to_string();
    store
        .upsert_repo(&StoredRepo {
            id: id.to_string(),
            common_git_dir: common_git_dir.clone(),
            name: name.to_string(),
            root_path: canon_root.display().to_string(),
            root_id: None,
            missing_on_disk: false,
            last_scanned_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
            snapshot_json: None,
        })
        .expect("upsert repo");
    common_git_dir
}

#[tokio::test]
async fn viewed_uncommitted_persists_across_reopen_shared_views_and_hunk_staging() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let repo = tmp.path().join("review-repo");
    init_repo(&repo);

    // Seed two files; file_b has 30 lines so two edits create two separate hunks.
    fs::write(repo.join("file_a.rs"), "pub fn a() -> i32 {\n    1\n}\n").unwrap();
    let mut b_lines: Vec<String> = (1..=30).map(|i| format!("let v{i} = {i};")).collect();
    fs::write(repo.join("file_b.rs"), format!("{}\n", b_lines.join("\n"))).unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "initial commit"]);

    // Modify both files in working tree (unstaged).
    fs::write(repo.join("file_a.rs"), "pub fn a() -> i32 {\n    42\n}\n").unwrap();
    b_lines[1] = "let v2 = 200;".to_string();
    b_lines[27] = "let v28 = 2800;".to_string();
    fs::write(repo.join("file_b.rs"), format!("{}\n", b_lines.join("\n"))).unwrap();

    let executor = GitExecutor::new();
    {
        let store = ReviewStore::open(&db_path).expect("open store");
        register_repo(&store, &repo, "repo-1", "review-repo");

        // Fetch via All Dirty Overview (`scope_key = "uncommitted"`).
        let all_dirty = get_all_dirty_diff(&executor, &store, None)
            .await
            .expect("get_all_dirty_diff");
        assert_eq!(all_dirty.scope_key, "uncommitted");
        assert_eq!(all_dirty.total_files, 2);

        let entry_a = all_dirty.files.iter().find(|f| f.path == "file_a.rs").unwrap();
        let entry_b = all_dirty.files.iter().find(|f| f.path == "file_b.rs").unwrap();

        // Confirm review::fingerprint matches diff::service byte-for-byte.
        let fp_a = compute_uncommitted_file_diff_sha256(&executor, &repo, "file_a.rs")
            .await
            .unwrap();
        let fp_b = compute_uncommitted_file_diff_sha256(&executor, &repo, "file_b.rs")
            .await
            .unwrap();
        assert_eq!(fp_a, entry_a.diff_sha256);
        assert_eq!(fp_b, entry_b.diff_sha256);

        // Mark both files Viewed in All Dirty Overview.
        set_file_viewed_service(
            &executor,
            &store,
            &entry_a.repo_common_git_dir,
            &entry_a.worktree_path,
            "uncommitted",
            &entry_a.path,
            &entry_a.diff_sha256,
            true,
        )
        .await
        .expect("mark file_a viewed");
        set_file_viewed_service(
            &executor,
            &store,
            &entry_b.repo_common_git_dir,
            &entry_b.worktree_path,
            "uncommitted",
            &entry_b.path,
            &entry_b.diff_sha256,
            true,
        )
        .await
        .expect("mark file_b viewed");
    }

    // Reopen SQLite store to verify persistence across app restart.
    let store = ReviewStore::open(&db_path).expect("reopen store");

    // Single-worktree Uncommitted view must reflect BOTH files as Viewed (`DR-002`).
    let single_wt_before = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("single worktree diff");
    assert_eq!(single_wt_before.viewed_count, 2);
    assert!(single_wt_before
        .files
        .iter()
        .all(|f| f.viewed_status == ViewedStatus::Viewed));

    // Stage ONLY the first hunk of file_b.rs via `git apply --cached --unidiff-zero`.
    let hunk1_patch = "\
diff --git a/file_b.rs b/file_b.rs
--- a/file_b.rs
+++ b/file_b.rs
@@ -2,1 +2,1 @@
-let v2 = 2;
+let v2 = 200;
";
    executor
        .run_write_with_stdin(
            &repo,
            &["apply", "--cached", "--unidiff-zero"],
            hunk1_patch.as_bytes(),
        )
        .await
        .expect("stage first hunk of file_b");

    // Verify file_b is now partially staged yet STILL Viewed (working-tree-vs-HEAD hash unchanged!).
    let after_stage = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("diff after hunk stage");
    let b_after_stage = after_stage.files.iter().find(|f| f.path == "file_b.rs").unwrap();
    assert!(b_after_stage.staged);
    assert!(b_after_stage.unstaged);
    assert_eq!(b_after_stage.viewed_status, ViewedStatus::Viewed);
    assert_eq!(after_stage.viewed_count, 2);

    // Externally edit ONLY file_a.rs -> ONLY file_a transitions to Stale; file_b remains Viewed!
    fs::write(repo.join("file_a.rs"), "pub fn a() -> i32 {\n    999\n}\n").unwrap();
    let newly_stale = reconcile_uncommitted_viewed_states(&executor, &store, &repo)
        .await
        .expect("reconcile viewed states");
    assert_eq!(newly_stale, vec!["file_a.rs".to_string()]);

    let after_edit = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("diff after external edit");
    let a_after = after_edit.files.iter().find(|f| f.path == "file_a.rs").unwrap();
    let b_after = after_edit.files.iter().find(|f| f.path == "file_b.rs").unwrap();
    assert_eq!(a_after.viewed_status, ViewedStatus::Stale);
    assert_eq!(b_after.viewed_status, ViewedStatus::Viewed);
    assert_eq!(after_edit.viewed_count, 1);

    // Ensure repository integrity & zero stray metadata files (`BR-005`).
    run_git(&repo, &["fsck", "--no-progress"]);
}

#[tokio::test]
async fn untracked_over_2mb_fingerprints_via_size_and_mtime_cap_quickly() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let store = ReviewStore::open(&db_path).expect("open store");
    let repo = tmp.path().join("large-untracked-repo");
    init_repo(&repo);
    fs::write(repo.join("README.md"), "# repo\n").unwrap();
    run_git(&repo, &["add", "README.md"]);
    run_git(&repo, &["commit", "-m", "init"]);

    // Create a 2.5 MB untracked file strictly above LARGE_FILE_BYTES (2 MB).
    let large_path = repo.join("dump.bin");
    let payload_size = (LARGE_FILE_BYTES as usize) + 512 * 1024;
    fs::write(&large_path, vec![b'A'; payload_size]).unwrap();

    let meta = fs::metadata(&large_path).unwrap();
    let mtime_ns = meta
        .modified()
        .unwrap()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i128;
    let expected_sha = compute_untracked_large_sha256(meta.len(), mtime_ns);

    let executor = GitExecutor::new();
    let started = Instant::now();
    let computed_sha = compute_uncommitted_file_diff_sha256(&executor, &repo, "dump.bin")
        .await
        .expect("fingerprint large untracked file");
    let elapsed_ms = started.elapsed().as_millis();

    assert_eq!(computed_sha, expected_sha);
    assert!(
        elapsed_ms < 2_000,
        "large untracked fingerprint should avoid full hash and stay fast (took {elapsed_ms} ms)"
    );

    // Mark Viewed using computed sha, verify get_worktree_diff recognizes it as Viewed.
    let bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .unwrap();
    let large_entry = bundle.files.iter().find(|f| f.path == "dump.bin").unwrap();
    assert_eq!(large_entry.diff_sha256, expected_sha);

    set_file_viewed_service(
        &executor,
        &store,
        &large_entry.repo_common_git_dir,
        &large_entry.worktree_path,
        "uncommitted",
        "dump.bin",
        &large_entry.diff_sha256,
        true,
    )
    .await
    .unwrap();

    // Appending bytes alters size -> fingerprint changes -> flips to Stale.
    fs::write(&large_path, vec![b'B'; payload_size + 4096]).unwrap();
    let after = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .unwrap();
    let large_after = after.files.iter().find(|f| f.path == "dump.bin").unwrap();
    assert_ne!(large_after.diff_sha256, expected_sha);
    assert_eq!(large_after.viewed_status, ViewedStatus::Stale);
}

#[tokio::test]
async fn unborn_head_repo_fingerprints_cleanly_with_empty_tree_sha() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let store = ReviewStore::open(&db_path).expect("open store");
    let repo = tmp.path().join("unborn-repo");
    init_repo(&repo);

    fs::write(repo.join("staged_new.rs"), "pub const VERSION: u32 = 1;\n").unwrap();
    fs::write(repo.join("untracked_new.rs"), "pub fn hello() {}\n").unwrap();
    run_git(&repo, &["add", "staged_new.rs"]);

    let executor = GitExecutor::new();
    assert!(executor.is_unborn_head(&repo).await.unwrap());

    let fp_staged = compute_uncommitted_file_diff_sha256(&executor, &repo, "staged_new.rs")
        .await
        .expect("unborn staged fingerprint");
    let fp_untracked = compute_uncommitted_file_diff_sha256(&executor, &repo, "untracked_new.rs")
        .await
        .expect("unborn untracked fingerprint");

    let bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .unwrap();
    let staged_entry = bundle
        .files
        .iter()
        .find(|f| f.path == "staged_new.rs")
        .unwrap();
    let untracked_entry = bundle
        .files
        .iter()
        .find(|f| f.path == "untracked_new.rs")
        .unwrap();
    assert_eq!(staged_entry.diff_sha256, fp_staged);
    assert_eq!(untracked_entry.diff_sha256, fp_untracked);

    set_file_viewed_service(
        &executor,
        &store,
        &staged_entry.repo_common_git_dir,
        &staged_entry.worktree_path,
        "uncommitted",
        "staged_new.rs",
        "",
        true,
    )
    .await
    .expect("auto-fingerprint unborn staged file on mark viewed");

    let viewed_bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .unwrap();
    assert_eq!(
        viewed_bundle
            .files
            .iter()
            .find(|f| f.path == "staged_new.rs")
            .unwrap()
            .viewed_status,
        ViewedStatus::Viewed
    );
}

#[tokio::test]
async fn external_edit_marks_annotation_outdated_while_preserving_text_and_snippet() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let store = ReviewStore::open(&db_path).expect("open store");
    let repo = tmp.path().join("notes-repo");
    init_repo(&repo);

    fs::write(
        repo.join("auth.rs"),
        "fn login() {\n    let token = fetch();\n    verify(token);\n    Ok(())\n}\n",
    )
    .unwrap();
    fs::write(repo.join("util.rs"), "pub fn stable() -> bool {\n    true\n}\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "initial"]);

    // Modify working tree to create uncommitted review context.
    fs::write(
        repo.join("auth.rs"),
        "fn login() {\n    let token = fetch_v2();\n    verify_strict(token);\n    Ok(())\n}\n",
    )
    .unwrap();

    let canon_repo = fs::canonicalize(&repo).unwrap();
    let common_git = canon_repo.join(".git").display().to_string();
    let wt_str = canon_repo.display().to_string();

    let original_snippet = "    let token = fetch_v2();\n    verify_strict(token);";
    let original_body = "Please ensure `fetch_v2` handles expired refresh tokens.";

    let note_auth = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: common_git.clone(),
            repo_name: "notes-repo".to_string(),
            worktree_path: wt_str.clone(),
            worktree_name: "main".to_string(),
            branch_or_sha: "main".to_string(),
            scope_key: "uncommitted".to_string(),
            file_path: "auth.rs".to_string(),
            side: "new".to_string(),
            start_line: 2,
            end_line: 3,
            snippet_text: original_snippet.to_string(),
            body_markdown: original_body.to_string(),
        },
    )
    .expect("create auth note");

    let note_util = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: common_git,
            repo_name: "notes-repo".to_string(),
            worktree_path: wt_str.clone(),
            worktree_name: "main".to_string(),
            branch_or_sha: "main".to_string(),
            scope_key: "uncommitted".to_string(),
            file_path: "util.rs".to_string(),
            side: "new".to_string(),
            start_line: 1,
            end_line: 2,
            snippet_text: "pub fn stable() -> bool {\n    true".to_string(),
            body_markdown: "Looks clean.".to_string(),
        },
    )
    .expect("create util note");

    let executor = GitExecutor::new();
    let before = list_annotations_service(&executor, &store, Some(&wt_str), Some("uncommitted"))
        .await
        .expect("list annotations before external edit");
    assert_eq!(before.len(), 2);
    assert!(before.iter().all(|a| a.status == "open"));

    // Simulate external AI agent modifying line 3 of auth.rs while util.rs stays untouched.
    fs::write(
        repo.join("auth.rs"),
        "fn login() {\n    let token = fetch_v2();\n    verify_with_refresh(token)?;\n    Ok(())\n}\n",
    )
    .unwrap();

    let after = list_annotations_service(&executor, &store, Some(&wt_str), Some("uncommitted"))
        .await
        .expect("list annotations after external edit");
    assert_eq!(after.len(), 2, "outdated annotations must NEVER be deleted");

    let updated_auth = after.iter().find(|a| a.id == note_auth.id).unwrap();
    let updated_util = after.iter().find(|a| a.id == note_util.id).unwrap();

    assert_eq!(updated_auth.status, "outdated");
    assert_eq!(updated_auth.body_markdown, original_body);
    assert_eq!(updated_auth.snippet_text, original_snippet);
    assert_eq!(updated_auth.start_line, 2);
    assert_eq!(updated_auth.end_line, 3);
    assert_eq!(updated_util.status, "open");
}

#[tokio::test]
async fn housekeeping_preserves_all_open_and_outdated_notes_and_prunes_expired_items() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let store = ReviewStore::open(&db_path).expect("open store");
    let repo = tmp.path().join("housekeeping-repo");
    init_repo(&repo);

    fs::write(repo.join("dirty.rs"), "fn a() {}\n").unwrap();
    fs::write(repo.join("cleaned.rs"), "fn b() {}\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "initial"]);

    // Make both dirty and mark both Viewed.
    fs::write(repo.join("dirty.rs"), "fn a() { 1 }\n").unwrap();
    fs::write(repo.join("cleaned.rs"), "fn b() { 2 }\n").unwrap();

    let canon_repo = fs::canonicalize(&repo).unwrap();
    let common_git = canon_repo.join(".git").display().to_string();
    let wt_str = canon_repo.display().to_string();
    let executor = GitExecutor::new();

    for path in ["dirty.rs", "cleaned.rs"] {
        set_file_viewed_service(
            &executor,
            &store,
            &common_git,
            &wt_str,
            "uncommitted",
            path,
            "",
            true,
        )
        .await
        .unwrap();
    }

    // Commit cleaned.rs so it is no longer present in `uncommitted` scope.
    run_git(&repo, &["add", "cleaned.rs"]);
    run_git(&repo, &["commit", "-m", "commit cleaned"]);

    let now = Utc::now();
    let old_ts = (now - Duration::days(120)).to_rfc3339_opts(SecondsFormat::Micros, true);
    let recent_ts = (now - Duration::days(10)).to_rfc3339_opts(SecondsFormat::Micros, true);

    let insert_note = |id: &str, status: &str, ts: &str| {
        store
            .insert_annotation(&Annotation {
                id: id.to_string(),
                repo_common_git_dir: common_git.clone(),
                repo_name: "housekeeping-repo".to_string(),
                worktree_path: wt_str.clone(),
                worktree_name: "main".to_string(),
                branch_or_sha: "main".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "dirty.rs".to_string(),
                side: "new".to_string(),
                start_line: 1,
                end_line: 1,
                snippet_text: "fn a() { 1 }".to_string(),
                snippet_hash: compute_snippet_hash("fn a() { 1 }"),
                body_markdown: format!("Note {id}"),
                status: status.to_string(),
                created_at: ts.to_string(),
                updated_at: ts.to_string(),
            })
            .unwrap();
    };

    insert_note("open-old", "open", &old_ts);
    insert_note("outdated-old", "outdated", &old_ts);
    insert_note("resolved-expired", "resolved", &old_ts);
    insert_note("resolved-recent", "resolved", &recent_ts);

    let report = run_review_housekeeping_at_service(&executor, &store, now)
        .await
        .expect("run housekeeping");

    assert_eq!(report.pruned_viewed_count, 1);
    assert_eq!(report.pruned_resolved_annotations_count, 1);
    assert_eq!(report.total_pruned(), 2);

    // Viewed state for `dirty.rs` kept; `cleaned.rs` pruned.
    assert!(store
        .get_viewed_state(&common_git, &wt_str, "uncommitted", "dirty.rs")
        .unwrap()
        .is_some());
    assert!(store
        .get_viewed_state(&common_git, &wt_str, "uncommitted", "cleaned.rs")
        .unwrap()
        .is_none());

    // 100% of open & outdated notes preserved even at 120 days old; recent resolved preserved; expired resolved pruned.
    assert!(store.get_annotation("open-old").unwrap().is_some());
    assert!(store.get_annotation("outdated-old").unwrap().is_some());
    assert!(store.get_annotation("resolved-recent").unwrap().is_some());
    assert!(store.get_annotation("resolved-expired").unwrap().is_none());
}

#[tokio::test]
async fn export_markdown_formats_multi_repo_linked_detached_worktree_and_mark_resolved() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("wa-diff.db");
    let store = ReviewStore::open(&db_path).expect("open store");

    // Repo Alpha with main worktree + linked detached-HEAD worktree.
    let alpha_main = tmp.path().join("alpha");
    init_repo(&alpha_main);
    fs::write(alpha_main.join("docs.md"), "line 1\n```rs\nfn x() {}\n```\n").unwrap();
    run_git(&alpha_main, &["add", "."]);
    run_git(&alpha_main, &["commit", "-m", "alpha initial"]);
    run_git(&alpha_main, &["checkout", "-b", "feat/review-ui"]);
    let short_sha = run_git(&alpha_main, &["rev-parse", "--short", "HEAD"]);

    let alpha_detached = tmp.path().join("alpha-wt-detached");
    run_git(
        &alpha_main,
        &[
            "worktree",
            "add",
            "--detach",
            alpha_detached.to_str().unwrap(),
            "HEAD",
        ],
    );
    fs::write(alpha_detached.join("service.rs"), "pub fn run() -> bool {\n    false\n}\n").unwrap();

    // Repo Beta on main branch.
    let beta_main = tmp.path().join("beta");
    init_repo(&beta_main);
    fs::write(beta_main.join("app.ts"), "export const timeoutMs = 500;\n").unwrap();
    run_git(&beta_main, &["add", "."]);
    run_git(&beta_main, &["commit", "-m", "beta initial"]);

    let executor = GitExecutor::new();
    let alpha_common = executor
        .resolve_common_git_dir(&alpha_main)
        .await
        .unwrap()
        .display()
        .to_string();
    let alpha_main_canon = fs::canonicalize(&alpha_main).unwrap().display().to_string();
    let alpha_det_canon = fs::canonicalize(&alpha_detached).unwrap().display().to_string();
    let beta_common = executor
        .resolve_common_git_dir(&beta_main)
        .await
        .unwrap()
        .display()
        .to_string();
    let beta_main_canon = fs::canonicalize(&beta_main).unwrap().display().to_string();

    // 1. Multi-line note containing triple backticks in snippet.
    let note1 = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: alpha_common.clone(),
            repo_name: "alpha".to_string(),
            worktree_path: alpha_main_canon,
            worktree_name: "main".to_string(),
            branch_or_sha: "feat/review-ui".to_string(),
            scope_key: "uncommitted".to_string(),
            file_path: "docs.md".to_string(),
            side: "new".to_string(),
            start_line: 2,
            end_line: 4,
            snippet_text: "```rs\nfn x() {}\n```".to_string(),
            body_markdown: "Add doc test assertions to this fenced block.".to_string(),
        },
    )
    .unwrap();

    // 2. Single-line note on detached-HEAD linked worktree.
    let note2 = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: alpha_common,
            repo_name: "alpha".to_string(),
            worktree_path: alpha_det_canon,
            worktree_name: "alpha-wt-detached".to_string(),
            branch_or_sha: format!("detached@{short_sha}"),
            scope_key: "uncommitted".to_string(),
            file_path: "service.rs".to_string(),
            side: "new".to_string(),
            start_line: 2,
            end_line: 2,
            snippet_text: "    false".to_string(),
            body_markdown: "Return `true` after handshake completes.".to_string(),
        },
    )
    .unwrap();

    // 3. Note in Repo Beta that drifts externally before export -> tagged [OUTDATED].
    let note3 = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: beta_common,
            repo_name: "beta".to_string(),
            worktree_path: beta_main_canon,
            worktree_name: "main".to_string(),
            branch_or_sha: "main".to_string(),
            scope_key: "uncommitted".to_string(),
            file_path: "app.ts".to_string(),
            side: "new".to_string(),
            start_line: 1,
            end_line: 1,
            snippet_text: "export const timeoutMs = 500;".to_string(),
            body_markdown: "Increase timeout to 2000ms.".to_string(),
        },
    )
    .unwrap();

    // Externally edit beta/app.ts so note3 becomes Outdated before export (`AC-005`).
    fs::write(beta_main.join("app.ts"), "export const timeoutMs = 1500;\n").unwrap();

    let clipboard = RecordingClipboard::new();
    let res1 = export_annotations_with_reconcile(&executor, &store, None, None, false, &clipboard)
        .await
        .expect("export markdown without mark_resolved");

    assert_eq!(res1.repo_count, 2);
    assert_eq!(res1.file_count, 3);
    assert_eq!(res1.note_count, 3);
    assert!(res1.copied_to_clipboard);
    assert_eq!(clipboard.last_text().as_deref(), Some(res1.markdown.as_str()));

    // Verify deterministic headers including detached HEAD short SHA & backtick-safe fence.
    assert!(res1
        .markdown
        .contains(&format!("## alpha ({short_sha} @ alpha-wt-detached)")));
    assert!(res1.markdown.contains("## alpha (feat/review-ui @ main)"));
    assert!(res1.markdown.contains("## beta (main @ main)"));
    assert!(res1.markdown.contains("### docs.md (L2-L4, new)"));
    assert!(res1
        .markdown
        .contains("````markdown\n```rs\nfn x() {}\n```\n````"));
    assert!(res1.markdown.contains("### service.rs (L2, new)"));
    assert!(res1
        .markdown
        .contains("### app.ts (L1, new) [OUTDATED]"));
    assert!(res1.markdown.contains("Increase timeout to 2000ms."));

    // Determinism check: re-exporting produces identical Markdown string.
    let res_repeat =
        export_annotations_with_reconcile(&executor, &store, None, None, false, &clipboard)
            .await
            .unwrap();
    assert_eq!(res1.markdown, res_repeat.markdown);

    // Notes should still be open / outdated because mark_resolved == false.
    assert_eq!(store.get_annotation(&note1.id).unwrap().unwrap().status, "open");
    assert_eq!(store.get_annotation(&note2.id).unwrap().unwrap().status, "open");
    assert_eq!(
        store.get_annotation(&note3.id).unwrap().unwrap().status,
        "outdated"
    );

    // Export again with mark_resolved == true -> transitions all exported notes to resolved!
    let res_resolved =
        export_annotations_with_reconcile(&executor, &store, None, None, true, &clipboard)
            .await
            .expect("export with mark_resolved");
    assert_eq!(res_resolved.note_count, 3);
    assert_eq!(
        store.get_annotation(&note1.id).unwrap().unwrap().status,
        "resolved"
    );
    assert_eq!(
        store.get_annotation(&note2.id).unwrap().unwrap().status,
        "resolved"
    );
    assert_eq!(
        store.get_annotation(&note3.id).unwrap().unwrap().status,
        "resolved"
    );

    // Subsequent default export has 0 active notes and does not overwrite clipboard.
    let res_empty =
        export_annotations_with_reconcile(&executor, &store, None, None, false, &clipboard)
            .await
            .unwrap();
    assert_eq!(res_empty.note_count, 0);
    assert!(!res_empty.copied_to_clipboard);
    assert!(res_empty.markdown.is_empty());

    run_git(&alpha_main, &["fsck", "--no-progress"]);
    run_git(&beta_main, &["fsck", "--no-progress"]);
}
