//! Independent Outer-Loop Black-Box Integration & Regression Test Suite (`TASK-014`).
//!
//! Derived strictly from approved `docs/plans/wa-diff-v1/{intent,spec,plan}.md` to verify
//! `AC-001`–`AC-015`, `AC-017`–`AC-020`, `BR-001`–`BR-006`, `DR-001`–`DR-005`,
//! `IR-001`–`IR-005`, `SEC-001`–`SEC-006`, and `OBS-001`–`OBS-003` against real Git CLI,
//! real local APFS repositories & linked worktrees, real SQLite WAL storage, real `FSEvents`,
//! real macOS Trash, real `O_NOFOLLOW` file descriptors, and real `phys_footprint` probes.

use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use chrono::{Duration as ChronoDuration, Utc};
use notify::event::Flag;
use notify::{Event, EventKind};
use tempfile::TempDir;

use wa_diff_lib::diagnostics::footprint::measure_wa_diff_footprint;
use wa_diff_lib::diagnostics::logger::{redact_sensitive, RotatingRedactedLogger};
use wa_diff_lib::diff::{
    compute_untracked_large_sha256, get_all_dirty_diff, get_worktree_diff,
    load_oversized_file_diff, LARGE_FILE_BYTES,
};
use wa_diff_lib::edit::{open_inline_edit, save_inline_edit, MAX_INLINE_EDIT_BYTES};
use wa_diff_lib::env::{parse_env_nul_bytes, EnvResolver};
use wa_diff_lib::git::blame::{get_file_blame_report, UNCOMMITTED_SHA};
use wa_diff_lib::git::branch_worktree::{
    create_branch, create_worktree, delete_branch, list_branches, remove_worktree, switch_branch,
};
use wa_diff_lib::git::commit::{check_head_pushed, commit_changes};
use wa_diff_lib::git::conflicts::{abort_conflict, detect_conflict_state};
use wa_diff_lib::git::executor::{validate_not_bare_force_push, GitExecutor};
use wa_diff_lib::git::files::{list_repo_files, read_repo_file};
use wa_diff_lib::git::graph::get_commit_graph;
use wa_diff_lib::git::history::{get_file_history_report, get_line_history_report};
use wa_diff_lib::git::ops::{
    discard_tracked_file, discard_tracked_hunk, discard_untracked_path,
    discard_untracked_path_with, list_stashes, revert_commit, stash_apply, stash_drop, stash_pop,
    stash_save,
};
use wa_diff_lib::git::patch::{build_parsed_hunk_patch, parse_unified_patch_hunks};
use wa_diff_lib::git::remote::{build_push_args, enrich_remote_error, git_fetch, git_pull, git_push};
use wa_diff_lib::git::staging::{stage_files, stage_hunk, unstage_files, unstage_hunk};
use wa_diff_lib::ipc::types::{
    AppError, AppErrorCode, AppResult, AttributionMethod, CommitGraphFilter, ConflictKind,
    CreateAnnotationInput, DiffChangeStatus, DiffFileKind, DiffScope, InlineEditSaveRequest,
    ViewedStatus,
};
use wa_diff_lib::is_navigation_allowed;
use wa_diff_lib::os::{
    canonicalize_inside_roots, detect_external_editors, open_in_external_tool_with,
    validate_trash_target, ClipboardBackend, LaunchInvocation, ProcessLauncher, TrashBackend,
};
use wa_diff_lib::review::{
    create_annotation_service, export_annotations_with_reconcile, list_annotations_service,
    reconcile_uncommitted_viewed_states, run_review_housekeeping_at_service,
    set_file_viewed_service,
};
use wa_diff_lib::store::{
    list_migration_backups, ReviewStore, SchemaMigration, LATEST_SCHEMA_VERSION,
    MAX_MIGRATION_BACKUPS, MIGRATIONS,
};
use wa_diff_lib::watcher::{FsWatcher, WorktreeWatchEvent, DEFAULT_DEBOUNCE_WINDOW};
use wa_diff_lib::workspace::WorkspaceRegistry;

// -----------------------------------------------------------------------------
// Shared deterministic black-box test helpers
// -----------------------------------------------------------------------------

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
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
    run_git(dir, &["config", "user.name", "Outer Loop Tester"]);
    run_git(dir, &["config", "user.email", "outer@wa-diff.local"]);
    run_git(dir, &["config", "commit.gpgsign", "false"]);
}

fn init_bare_remote(dir: &Path) {
    fs::create_dir_all(dir).expect("mkdir bare remote");
    run_git(dir, &["init", "--bare", "-b", "main"]);
}

fn commit_as(dir: &Path, author: &str, email: &str, msg: &str) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", author)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_COMMITTER_NAME", author)
        .env("GIT_COMMITTER_EMAIL", email)
        .args(["commit", "-m", msg])
        .output()
        .expect("git commit");
    assert!(
        out.status.success(),
        "git commit failed: {}",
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

fn assert_zero_stray_wa_diff_files(dir: &Path) {
    fn walk(cur: &Path) {
        let Ok(rd) = fs::read_dir(cur) else {
            return;
        };
        for entry in rd.flatten() {
            let name = entry.file_name();
            let s = name.to_string_lossy();
            assert!(
                !s.contains("wa-diff") && !s.ends_with(".tmp.wadiff") && !s.ends_with(".swp"),
                "found forbidden stray application/temp file inside target repo: {}",
                entry.path().display()
            );
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                walk(&entry.path());
            }
        }
    }
    walk(dir);
}

fn collect_non_git_entries(root: &Path) -> BTreeSet<PathBuf> {
    fn walk(base: &Path, cur: &Path, out: &mut BTreeSet<PathBuf>) {
        let Ok(rd) = fs::read_dir(cur) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if let Ok(rel) = path.strip_prefix(base) {
                if rel.components().next().is_some_and(|c| c.as_os_str() == ".git") {
                    continue;
                }
                out.insert(rel.to_path_buf());
            }
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                walk(base, &path, out);
            }
        }
    }
    let mut entries = BTreeSet::new();
    walk(root, root, &mut entries);
    entries
}

struct MemoryClipboard(Mutex<Vec<String>>);

impl MemoryClipboard {
    fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    fn last(&self) -> Option<String> {
        self.0.lock().expect("lock").last().cloned()
    }
}

impl ClipboardBackend for MemoryClipboard {
    fn set_text(&self, text: &str) -> AppResult<()> {
        self.0.lock().expect("lock").push(text.to_string());
        Ok(())
    }
}

struct FailingTrash;

impl TrashBackend for FailingTrash {
    fn trash_path(&self, validated_path: &Path) -> AppResult<()> {
        Err(AppError::new(
            AppErrorCode::TrashFailed,
            format!("simulated trash error for {}", validated_path.display()),
        ))
    }
}

fn cleanup_macos_trash_prefix(prefix: &str) {
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let trash_dir = home.join(".Trash");
        if let Ok(entries) = fs::read_dir(&trash_dir) {
            for entry in entries.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.starts_with(prefix) {
                        let p = entry.path();
                        let _ = if p.is_dir() && !p.is_symlink() {
                            fs::remove_dir_all(&p)
                        } else {
                            fs::remove_file(&p)
                        };
                    }
                }
            }
        }
    }
}

// =============================================================================
// 1. AC-001, AC-002, AC-004, AC-005, AC-018:
//    Multi-repo + linked/detached worktrees + All Dirty (`uncommitted`) +
//    Viewed working-tree-vs-HEAD stability across hunk staging + >2 MB untracked
//    cap + unborn-HEAD + Outdated annotation retention + Markdown export +
//    Housekeeping + Transactional Relocate cascade
// =============================================================================

#[tokio::test]
async fn ac001_ac002_ac004_ac005_ac018_end_to_end_review_relocate_and_housekeeping() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("app-data").join("wa-diff.db");
    let ws_root = tmp.path().join("workspace");
    fs::create_dir_all(&ws_root).expect("mkdir ws_root");

    // Local bare remote for repo-alpha so ahead/behind counts are real.
    let bare = tmp.path().join("remotes/alpha.git");
    init_bare_remote(&bare);

    // Repo Alpha (main + linked named worktree + linked detached HEAD worktree)
    let alpha = ws_root.join("repo-alpha");
    init_repo(&alpha);
    let mut alpha_b_lines: Vec<String> = (1..=32).map(|i| format!("let val_{i} = {i};")).collect();
    fs::write(alpha.join("file_a.rs"), "pub fn alpha() -> i32 {\n    1\n}\n").unwrap();
    fs::write(
        alpha.join("file_b.rs"),
        format!("{}\n", alpha_b_lines.join("\n")),
    )
    .unwrap();
    run_git(&alpha, &["add", "."]);
    run_git(&alpha, &["commit", "-m", "alpha initial"]);
    run_git(&alpha, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run_git(&alpha, &["push", "-u", "origin", "main"]);

    // Make alpha main ahead by 1 commit relative to origin/main
    fs::write(alpha.join("ahead.txt"), "ahead commit\n").unwrap();
    run_git(&alpha, &["add", "ahead.txt"]);
    run_git(&alpha, &["commit", "-m", "ahead commit"]);

    // Dirty edits on alpha main (file_a + 2-hunk file_b)
    fs::write(alpha.join("file_a.rs"), "pub fn alpha() -> i32 {\n    42\n}\n").unwrap();
    alpha_b_lines[1] = "let val_2 = 200;".to_string();
    alpha_b_lines[29] = "let val_30 = 3000;".to_string();
    fs::write(
        alpha.join("file_b.rs"),
        format!("{}\n", alpha_b_lines.join("\n")),
    )
    .unwrap();

    // Linked named worktree on feat/worker
    let alpha_wt_named = tmp.path().join("worktrees/alpha-feat");
    fs::create_dir_all(alpha_wt_named.parent().unwrap()).unwrap();
    run_git(
        &alpha,
        &[
            "worktree",
            "add",
            "-b",
            "feat/worker",
            alpha_wt_named.to_str().unwrap(),
        ],
    );
    fs::write(
        alpha_wt_named.join("worker.ts"),
        "export function run() {\n  return 'v1';\n}\n",
    )
    .unwrap();

    // Linked detached-HEAD worktree with dirty edit for AC-005 detached export
    let alpha_wt_detached = tmp.path().join("worktrees/alpha-detached");
    run_git(
        &alpha,
        &[
            "worktree",
            "add",
            "--detach",
            alpha_wt_detached.to_str().unwrap(),
            "HEAD",
        ],
    );
    let detached_short_sha = run_git(&alpha_wt_detached, &["rev-parse", "--short=7", "HEAD"])
        .trim()
        .to_string();
    fs::write(
        alpha_wt_detached.join("ahead.txt"),
        "ahead commit\ndetached review note target\n",
    )
    .unwrap();

    // Repo Beta with >2 MB untracked file (tests DR-002 >2 MB untracked cap)
    let beta = ws_root.join("repo-beta");
    init_repo(&beta);
    fs::write(beta.join("README.md"), "# Beta\n").unwrap();
    run_git(&beta, &["add", "README.md"]);
    run_git(&beta, &["commit", "-m", "beta init"]);
    fs::write(beta.join("service.ts"), "export const beta = true;\n").unwrap();
    let huge_untracked = beta.join("blob_over_2mb.bin");
    fs::write(&huge_untracked, vec![b'X'; (LARGE_FILE_BYTES as usize) + 65536]).unwrap();

    // Repo Gamma: Unborn HEAD (zero commits yet) — tests approval condition #4
    let gamma_unborn = ws_root.join("repo-gamma-unborn");
    init_repo(&gamma_unborn);
    fs::write(gamma_unborn.join("draft.rs"), "pub const DRAFT: u8 = 1;\n").unwrap();
    run_git(&gamma_unborn, &["add", "--", "draft.rs"]);

    // Ignored directories with nested git repos MUST be skipped by FR-001 scanner
    for ignored in ["node_modules/nested-pkg", "target/nested-build", "dist/bundle-repo"] {
        init_repo(&ws_root.join(ignored));
    }

    let registry = WorkspaceRegistry::new(db_path.clone(), None);
    let snapshot = registry
        .add_workspace_root(ws_root.to_str().unwrap(), Some("Outer Workspace".into()))
        .await
        .expect("discover workspace root");

    assert_eq!(
        snapshot.repos.len(),
        3,
        "must discover repo-alpha, repo-beta, repo-gamma-unborn and skip node_modules/target/dist"
    );

    let alpha_group = snapshot
        .repos
        .iter()
        .find(|r| r.name == "repo-alpha")
        .expect("alpha group");
    assert_eq!(alpha_group.worktrees.len(), 3);
    let alpha_main_wt = alpha_group.worktrees.iter().find(|w| w.is_main).unwrap();
    assert_eq!(alpha_main_wt.branch.as_deref(), Some("main"));
    assert_eq!(alpha_main_wt.ahead, 1);
    assert_eq!(alpha_main_wt.behind, 0);
    assert_eq!(alpha_main_wt.dirty_file_count, 2);

    let gamma_group = snapshot
        .repos
        .iter()
        .find(|r| r.name == "repo-gamma-unborn")
        .expect("gamma unborn");
    assert!(gamma_group.worktrees[0].unborn);

    // AC-002 + AC-004: All Dirty Overview aggregates across all dirty repos & worktrees
    let executor = GitExecutor::new();
    let store = ReviewStore::open(&db_path).expect("open store");
    let all_dirty = get_all_dirty_diff(&executor, &store, None)
        .await
        .expect("get_all_dirty_diff");
    assert_eq!(all_dirty.scope_key, "uncommitted");
    assert!(
        all_dirty.total_files >= 6,
        "expected dirty files across alpha(main+2 wts), beta(2), gamma(1); got {}",
        all_dirty.total_files
    );

    // Check >2 MB untracked file uses size + mtime_ns cap (`DR-002`)
    let huge_entry = all_dirty
        .files
        .iter()
        .find(|f| f.path == "blob_over_2mb.bin")
        .expect("huge untracked file present");
    let huge_meta = fs::metadata(&huge_untracked).unwrap();
    let huge_mtime_ns = huge_meta
        .modified()
        .unwrap()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i128;
    assert_eq!(
        huge_entry.diff_sha256,
        compute_untracked_large_sha256(huge_meta.len(), huge_mtime_ns)
    );
    assert_eq!(huge_entry.kind, DiffFileKind::Large);
    assert!(!huge_entry.editable);

    // Verify unborn-HEAD unstage falls back cleanly to `git rm --cached --`
    unstage_files(&executor, &gamma_unborn, &["draft.rs".to_string()])
        .await
        .expect("unstage on unborn HEAD must use git rm --cached");
    let gamma_diff = get_worktree_diff(&executor, Some(&store), &gamma_unborn, &DiffScope::Uncommitted)
        .await
        .expect("unborn diff after unstage");
    assert_eq!(gamma_diff.files[0].status, DiffChangeStatus::Untracked);

    // Mark file_a.rs and file_b.rs Viewed in All Dirty Overview (`scope_key = "uncommitted"`)
    let entry_a = all_dirty
        .files
        .iter()
        .find(|f| f.repo_name == "repo-alpha" && f.path == "file_a.rs")
        .unwrap();
    let entry_b = all_dirty
        .files
        .iter()
        .find(|f| f.repo_name == "repo-alpha" && f.path == "file_b.rs")
        .unwrap();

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
    drop(store);

    // Reopen SQLite from disk to prove persistence across restart (`DR-001`, `AC-004`)
    let store = ReviewStore::open(&db_path).expect("reopen store");
    let single_wt = get_worktree_diff(&executor, Some(&store), &alpha, &DiffScope::Uncommitted)
        .await
        .expect("single-worktree uncommitted");
    assert_eq!(single_wt.viewed_count, 2);

    // Stage ONLY hunk 0 of file_b.rs -> file_b MUST stay Viewed (working-tree-vs-HEAD invariance)
    let raw_b_diff = run_git(&alpha, &["diff", "--no-color", "--", "file_b.rs"]);
    let parsed_b = parse_unified_patch_hunks(&raw_b_diff);
    assert_eq!(parsed_b[0].hunks.len(), 2);
    let hunk0 = build_parsed_hunk_patch(&parsed_b[0], 0, false).expect("hunk0");
    stage_hunk(&executor, &alpha, &hunk0)
        .await
        .expect("stage hunk 0 of file_b");

    let after_stage = get_worktree_diff(&executor, Some(&store), &alpha, &DiffScope::Uncommitted)
        .await
        .expect("after hunk stage");
    let b_after_stage = after_stage
        .files
        .iter()
        .find(|f| f.path == "file_b.rs")
        .unwrap();
    assert!(b_after_stage.staged && b_after_stage.unstaged);
    assert_eq!(b_after_stage.viewed_status, ViewedStatus::Viewed);

    // External edit to file_a.rs -> ONLY file_a resets to Stale; file_b stays Viewed (`AC-004`)
    fs::write(alpha.join("file_a.rs"), "pub fn alpha() -> i32 {\n    777\n}\n").unwrap();
    let stale_paths = reconcile_uncommitted_viewed_states(&executor, &store, &alpha)
        .await
        .expect("reconcile viewed");
    assert_eq!(stale_paths, vec!["file_a.rs".to_string()]);
    let after_edit = get_worktree_diff(&executor, Some(&store), &alpha, &DiffScope::Uncommitted)
        .await
        .expect("after external edit");
    assert_eq!(
        after_edit
            .files
            .iter()
            .find(|f| f.path == "file_a.rs")
            .unwrap()
            .viewed_status,
        ViewedStatus::Stale
    );
    assert_eq!(
        after_edit
            .files
            .iter()
            .find(|f| f.path == "file_b.rs")
            .unwrap()
            .viewed_status,
        ViewedStatus::Viewed
    );

    // AC-005: Annotations across main + detached-HEAD worktree, Outdated retention & Markdown export
    let note_open = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: alpha_group.common_git_dir.clone(),
            repo_name: "repo-alpha".into(),
            worktree_path: fs::canonicalize(&alpha_wt_detached)
                .unwrap()
                .display()
                .to_string(),
            worktree_name: "alpha-detached".into(),
            branch_or_sha: detached_short_sha.clone(),
            scope_key: "uncommitted".into(),
            file_path: "ahead.txt".into(),
            side: "new".into(),
            start_line: 1,
            end_line: 2,
            snippet_text: "ahead commit\ndetached review note target".into(),
            body_markdown: "Verify detached HEAD export heading & multi-line range.".into(),
        },
    )
    .expect("create detached note");

    let note_will_drift = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: alpha_group.common_git_dir.clone(),
            repo_name: "repo-alpha".into(),
            worktree_path: fs::canonicalize(&alpha).unwrap().display().to_string(),
            worktree_name: "repo-alpha".into(),
            branch_or_sha: "main".into(),
            scope_key: "uncommitted".into(),
            file_path: "file_a.rs".into(),
            side: "new".into(),
            start_line: 2,
            end_line: 2,
            snippet_text: "    777".into(),
            body_markdown: "Avoid magic number 777".into(),
        },
    )
    .expect("create drifting note");

    let note_resolved = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: alpha_group.common_git_dir.clone(),
            repo_name: "repo-alpha".into(),
            worktree_path: fs::canonicalize(&alpha).unwrap().display().to_string(),
            worktree_name: "repo-alpha".into(),
            branch_or_sha: "main".into(),
            scope_key: "uncommitted".into(),
            file_path: "file_b.rs".into(),
            side: "new".into(),
            start_line: 2,
            end_line: 2,
            snippet_text: "let val_2 = 200;".into(),
            body_markdown: "Already addressed".into(),
        },
    )
    .expect("create resolved note");
    store
        .update_annotation(&note_resolved.id, None, Some("resolved"))
        .expect("mark resolved");

    // Mutate file_a.rs line 2 so `note_will_drift` becomes `outdated` while preserving original text
    fs::write(alpha.join("file_a.rs"), "pub fn alpha() -> i32 {\n    888\n}\n").unwrap();

    let reconciled = list_annotations_service(&executor, &store, None, None)
        .await
        .expect("list_annotations_service");
    let drifted = reconciled
        .iter()
        .find(|n| n.id == note_will_drift.id)
        .expect("drifted note preserved");
    assert_eq!(drifted.status, "outdated");
    assert_eq!(drifted.snippet_text, "    777");
    assert_eq!(drifted.body_markdown, "Avoid magic number 777");

    let clip = MemoryClipboard::new();
    let exported = export_annotations_with_reconcile(&executor, &store, None, None, false, &clip)
        .await
        .expect("export markdown");
    assert!(exported.copied_to_clipboard);
    assert_eq!(exported.note_count, 2);
    assert!(exported
        .markdown
        .contains(&format!("## repo-alpha ({detached_short_sha} @ alpha-detached)")));
    assert!(exported.markdown.contains("### ahead.txt (L1-L2, new)"));
    assert!(exported.markdown.contains("### file_a.rs (L2, new) [OUTDATED]"));
    assert!(exported.markdown.contains("```rust\n    777\n```"));
    assert_eq!(clip.last().as_deref(), Some(exported.markdown.as_str()));

    // AC-018: Housekeeping at +91 days prunes expired resolved notes while preserving open & outdated
    let hk = run_review_housekeeping_at_service(
        &executor,
        &store,
        Utc::now() + ChronoDuration::days(91),
    )
    .await
    .expect("run housekeeping");
    assert_eq!(hk.pruned_resolved_annotations_count, 1);
    let remaining_notes = store.list_annotations(None, None).expect("remaining notes");
    assert!(remaining_notes.iter().any(|n| n.id == note_open.id));
    assert!(remaining_notes.iter().any(|n| n.id == note_will_drift.id));
    assert!(!remaining_notes.iter().any(|n| n.id == note_resolved.id));

    // AC-018: Relocate cascade — move standalone repo-beta on disk, detect Missing, Relocate atomically
    let beta_group = snapshot
        .repos
        .iter()
        .find(|r| r.name == "repo-beta")
        .unwrap();
    let beta_orig_wt = beta_group.worktrees[0].path.clone();
    set_file_viewed_service(
        &executor,
        &store,
        &beta_group.common_git_dir,
        &beta_orig_wt,
        "uncommitted",
        "service.ts",
        "beta-sha-1",
        true,
    )
    .await
    .expect("mark beta viewed");
    let beta_note = create_annotation_service(
        &store,
        CreateAnnotationInput {
            repo_common_git_dir: beta_group.common_git_dir.clone(),
            repo_name: "repo-beta".into(),
            worktree_path: beta_orig_wt.clone(),
            worktree_name: "repo-beta".into(),
            branch_or_sha: "main".into(),
            scope_key: "uncommitted".into(),
            file_path: "service.ts".into(),
            side: "new".into(),
            start_line: 1,
            end_line: 1,
            snippet_text: "export const beta = true;".into(),
            body_markdown: "Must survive Relocate".into(),
        },
    )
    .expect("beta note");
    drop(store);

    let moved_beta = tmp.path().join("relocated/repo-beta-moved");
    fs::create_dir_all(moved_beta.parent().unwrap()).unwrap();
    fs::rename(&beta, &moved_beta).expect("move repo-beta");

    let missing_snap = registry.scan_workspace().await.expect("scan after move");
    let missing_beta = missing_snap
        .repos
        .iter()
        .find(|r| r.id == beta_group.id)
        .expect("beta still tracked");
    assert!(missing_beta.missing_on_disk);

    let relocated_snap = registry
        .relocate_repo(&beta_group.id, moved_beta.to_str().unwrap())
        .await
        .expect("relocate repo-beta");
    let relocated_beta = relocated_snap
        .repos
        .iter()
        .find(|r| r.id == beta_group.id)
        .expect("relocated beta present");
    assert!(!relocated_beta.missing_on_disk);

    let store = ReviewStore::open(&db_path).expect("reopen after relocate");
    let canon_moved = fs::canonicalize(&moved_beta).unwrap();
    let canon_moved_git = canon_moved.join(".git").display().to_string();
    let canon_moved_wt = canon_moved.display().to_string();
    assert!(store
        .get_viewed_state(&canon_moved_git, &canon_moved_wt, "uncommitted", "service.ts")
        .unwrap()
        .is_some());
    let moved_notes = store
        .list_annotations(Some(&canon_moved_wt), None)
        .expect("list moved notes");
    assert!(moved_notes.iter().any(|n| n.id == beta_note.id));

    assert_git_fsck_clean(&alpha);
    assert_git_fsck_clean(&moved_beta);
    assert_zero_stray_wa_diff_files(&alpha);
    assert_zero_stray_wa_diff_files(&moved_beta);
}

// =============================================================================
// 2. AC-003, FR-005, FR-007, BR-006:
//    4 Diff Scopes + Fallback Cards (Large, Minified, Binary, Image, Symlink,
//    LFS, Dirty Submodule) + Load Anyway
// =============================================================================

#[tokio::test]
async fn ac003_multi_scope_diffs_and_all_safe_fallback_degradations() {
    let tmp = TempDir::new().expect("tempdir");
    let sub_origin = tmp.path().join("sub-origin");
    init_repo(&sub_origin);
    fs::write(sub_origin.join("sub.rs"), "pub fn sub_v1() {}\n").unwrap();
    run_git(&sub_origin, &["add", "."]);
    run_git(&sub_origin, &["commit", "-m", "sub init"]);

    let repo = tmp.path().join("fallback-repo");
    init_repo(&repo);

    // Root commit C1
    fs::write(repo.join("base.rs"), "pub fn root() -> i32 { 1 }\n").unwrap();
    run_git(&repo, &["add", "base.rs"]);
    let c1 = commit_as(&repo, "Alice", "alice@wa-diff.local", "root commit");
    run_git(&repo, &["tag", "v0.1"]);

    // Add a real Git submodule
    run_git(
        &repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            sub_origin.to_str().unwrap(),
            "deps/submod",
        ],
    );
    run_git(&repo, &["commit", "-m", "add submodule"]);

    // Feature branch commits F1, F2
    run_git(&repo, &["checkout", "-b", "feat/scopes"]);
    fs::write(repo.join("feature.rs"), "pub fn f1() {}\n").unwrap();
    run_git(&repo, &["add", "feature.rs"]);
    let f1 = commit_as(&repo, "Alice", "alice@wa-diff.local", "feat 1");

    fs::write(repo.join("feature.rs"), "pub fn f1() {}\npub fn f2() {}\n").unwrap();
    run_git(&repo, &["add", "feature.rs"]);
    let f2 = commit_as(&repo, "Alice", "alice@wa-diff.local", "feat 2");

    // Advance main independently so merge-base excludes main-only commits
    run_git(&repo, &["checkout", "main"]);
    fs::write(repo.join("main_only.txt"), "diverged\n").unwrap();
    run_git(&repo, &["add", "main_only.txt"]);
    commit_as(&repo, "Bob", "bob@wa-diff.local", "main diverge");
    run_git(&repo, &["checkout", "feat/scopes"]);

    // Seed all fallback kinds in working tree
    fs::write(repo.join("raw.bin"), [0x89, 0x50, 0x00, 0x01, 0x02, 0x03]).unwrap();
    // Minimal valid 1x1 PNG header
    fs::write(
        repo.join("preview.png"),
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00],
    )
    .unwrap();
    let lfs_ptr = concat!(
        "version https://git-lfs.github.com/spec/v1\n",
        "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\n",
        "size 999999\n"
    );
    fs::write(repo.join("weights.lfs"), lfs_ptr).unwrap();
    symlink(repo.join("base.rs"), repo.join("link_to_base.rs")).unwrap();
    let minified = format!("const m='{}';\n", "x".repeat(2500));
    fs::write(repo.join("bundle.min.js"), minified).unwrap();
    let big_line = "pub const PAD: usize = 1234567890;\n";
    let large_text = big_line.repeat((LARGE_FILE_BYTES as usize / big_line.len()) + 50);
    fs::write(repo.join("huge.rs"), &large_text).unwrap();

    // Dirty the submodule worktree
    fs::write(repo.join("deps/submod/sub.rs"), "pub fn sub_dirty() {}\n").unwrap();

    let executor = GitExecutor::new();

    // Scope 1: Uncommitted — verify every fallback kind + read-only safety
    let uncommitted = get_worktree_diff(&executor, None, &repo, &DiffScope::Uncommitted)
        .await
        .expect("uncommitted diff");
    let find_file = |p: &str| {
        uncommitted
            .files
            .iter()
            .find(|f| f.path == p)
            .unwrap_or_else(|| panic!("missing {p} in uncommitted diff"))
    };

    assert_eq!(find_file("raw.bin").kind, DiffFileKind::Binary);
    assert!(!find_file("raw.bin").editable);
    assert_eq!(find_file("preview.png").kind, DiffFileKind::Image);
    assert!(!find_file("preview.png").editable);
    assert_eq!(find_file("weights.lfs").kind, DiffFileKind::Lfs);
    assert!(!find_file("weights.lfs").editable);
    assert_eq!(find_file("link_to_base.rs").kind, DiffFileKind::Symlink);
    assert!(!find_file("link_to_base.rs").editable);
    assert_eq!(find_file("bundle.min.js").kind, DiffFileKind::Minified);
    assert_eq!(find_file("huge.rs").kind, DiffFileKind::Large);
    assert!(!find_file("huge.rs").editable);
    assert_eq!(find_file("deps/submod").kind, DiffFileKind::Submodule);
    assert!(!find_file("deps/submod").editable);

    // Explicit `Load Anyway` hydrates minified/oversized file cleanly
    let loaded_min = load_oversized_file_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Uncommitted,
        "bundle.min.js",
    )
    .await
    .expect("load_oversized_file_diff for minified");
    assert!(loaded_min.patch_text.as_deref().unwrap_or("").contains("const m="));

    // Scope 2: BranchBase (`merge-base main HEAD..HEAD`) excludes main_only.txt
    let branch_base = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::BranchBase {
            base_ref: "main".into(),
        },
    )
    .await
    .expect("branch_base diff");
    assert_eq!(branch_base.scope_key, "branch_base:main");
    assert!(branch_base.files.iter().any(|f| f.path == "feature.rs"));
    assert!(!branch_base.files.iter().any(|f| f.path == "main_only.txt"));

    // Scope 3a: Single Root Commit (C1 with no parent uses EMPTY_TREE_SHA)
    let root_commit = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Commit { sha: c1.clone() },
    )
    .await
    .expect("root commit diff");
    assert_eq!(root_commit.files.len(), 1);
    assert_eq!(root_commit.files[0].path, "base.rs");

    // Scope 3b: Multi-commit Range (`f1..f2`)
    let range = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Range {
            from_sha: f1.clone(),
            to_sha: f2.clone(),
        },
    )
    .await
    .expect("range diff");
    assert_eq!(range.files.len(), 1);
    assert_eq!(range.files[0].path, "feature.rs");

    // Scope 4: Arbitrary Compare Refs (`v0.1..main`)
    let refs = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Refs {
            ref_a: "v0.1".into(),
            ref_b: "main".into(),
        },
    )
    .await
    .expect("compare refs diff");
    assert!(refs.files.iter().any(|f| f.path == "main_only.txt"));

    assert_git_fsck_clean(&repo);
    assert_zero_stray_wa_diff_files(&repo);
}

// =============================================================================
// 3. AC-006, AC-007, AC-008, AC-009:
//    Hunk/file staging & Trash discard + Amend/Revert/Stash/--force-with-lease +
//    Bare --force prohibition + pre-commit/commit-msg/pre-push hook stderr +
//    Dirty/Main worktree guards + Linked-worktree Merge/Revert vs Stash conflicts
// =============================================================================

#[tokio::test]
async fn ac006_ac007_ac008_ac009_git_ops_hooks_worktrees_and_linked_conflicts() {
    let tmp = TempDir::new().expect("tempdir");
    let bare = tmp.path().join("origin.git");
    let main_repo = tmp.path().join("main-repo");
    let linked_wt = tmp.path().join("linked-wt");
    let peer = tmp.path().join("peer");
    init_bare_remote(&bare);
    init_repo(&main_repo);

    let initial_lines: String = (1..=20).map(|i| format!("row-{i:02}\n")).collect();
    fs::write(main_repo.join("multi.rs"), &initial_lines).unwrap();
    fs::write(main_repo.join("-dash-file.txt"), "one\ntwo\n").unwrap();
    fs::write(main_repo.join("shared.txt"), "line1\nbase\nline3\n").unwrap();
    run_git(&main_repo, &["add", "--", "multi.rs", "-dash-file.txt", "shared.txt"]);
    run_git(&main_repo, &["commit", "-m", "initial"]);
    run_git(
        &main_repo,
        &["remote", "add", "origin", bare.to_str().unwrap()],
    );
    run_git(&main_repo, &["push", "-u", "origin", "main"]);

    let executor = GitExecutor::new();

    // --- AC-006: Partial-stage discard preserves staged hunk; Trash discard recovers & aborts on failure ---
    let mut edited: Vec<String> = (1..=20).map(|i| format!("row-{i:02}")).collect();
    edited[1] = "row-02-STAGED".into();
    edited[18] = "row-19-DISCARD".into();
    fs::write(main_repo.join("multi.rs"), format!("{}\n", edited.join("\n"))).unwrap();

    let raw_diff = run_git(&main_repo, &["diff", "--no-color", "--", "multi.rs"]);
    let parsed = parse_unified_patch_hunks(&raw_diff);
    let hunk0 = build_parsed_hunk_patch(&parsed[0], 0, false).unwrap();
    stage_hunk(&executor, &main_repo, &hunk0)
        .await
        .expect("stage hunk 0");

    let unstaged_diff = run_git(&main_repo, &["diff", "--no-color", "--", "multi.rs"]);
    let parsed_u = parse_unified_patch_hunks(&unstaged_diff);
    let hunk1 = build_parsed_hunk_patch(&parsed_u[0], 0, false).unwrap();
    discard_tracked_hunk(&executor, &main_repo, &hunk1)
        .await
        .expect("discard unstaged hunk 1");

    let disk_multi = fs::read_to_string(main_repo.join("multi.rs")).unwrap();
    assert!(disk_multi.contains("row-02-STAGED"));
    assert!(!disk_multi.contains("row-19-DISCARD"));
    // Unstage hunk 0 back cleanly
    let staged_diff = run_git(&main_repo, &["diff", "--no-color", "--cached", "--", "multi.rs"]);
    let parsed_s = parse_unified_patch_hunks(&staged_diff);
    let rev_hunk0 = build_parsed_hunk_patch(&parsed_s[0], 0, true).unwrap();
    unstage_hunk(&executor, &main_repo, &rev_hunk0)
        .await
        .expect("unstage hunk 0");
    discard_tracked_file(&executor, &main_repo, "multi.rs")
        .await
        .expect("discard tracked file");

    // Untracked file + directory + out-of-root symlink to real macOS Trash (`BR-003`)
    let prefix = format!("wadiff-outer-{}", std::process::id());
    let u_file = format!("{prefix}-note.txt");
    let u_dir = format!("{prefix}-dir");
    let u_link = format!("{prefix}-link");
    let outside_keep = tmp.path().join("outside-keep.txt");
    fs::write(&outside_keep, "KEEP_ME").unwrap();
    fs::write(main_repo.join(&u_file), "trash me\n").unwrap();
    fs::create_dir_all(main_repo.join(&u_dir)).unwrap();
    fs::write(main_repo.join(&u_dir).join("sub.txt"), "nested\n").unwrap();
    symlink(&outside_keep, main_repo.join(&u_link)).unwrap();

    // Failing Trash aborts WITHOUT unlinking (`BR-003`)
    let trash_fail = discard_untracked_path_with(&executor, &main_repo, &u_file, &FailingTrash)
        .await
        .expect_err("must abort on trash error");
    assert_eq!(trash_fail.code, AppErrorCode::TrashFailed);
    assert!(main_repo.join(&u_file).is_file());

    // Real macOS Trash succeeds & leaves outside symlink target untouched
    discard_untracked_path(&executor, &main_repo, &u_file)
        .await
        .expect("trash file");
    discard_untracked_path(&executor, &main_repo, &u_dir)
        .await
        .expect("trash dir");
    discard_untracked_path(&executor, &main_repo, &u_link)
        .await
        .expect("trash symlink");
    assert!(!main_repo.join(&u_file).exists());
    assert!(!main_repo.join(&u_dir).exists());
    assert!(fs::symlink_metadata(main_repo.join(&u_link)).is_err());
    assert_eq!(fs::read_to_string(&outside_keep).unwrap(), "KEEP_ME");
    cleanup_macos_trash_prefix(&prefix);

    // --- AC-009: Rejecting `pre-commit` & `commit-msg` hooks preserve staged index + full stderr ---
    fs::write(main_repo.join("-dash-file.txt"), "one\ntwo\nthree\n").unwrap();
    stage_files(&executor, &main_repo, &["-dash-file.txt".into()])
        .await
        .expect("stage -dash-file.txt");

    let pre_commit_hook = main_repo.join(".git/hooks/pre-commit");
    fs::write(
        &pre_commit_hook,
        "#!/bin/sh\necho \"PRE_COMMIT_BLOCK: lint error on line 3\" >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&pre_commit_hook, fs::Permissions::from_mode(0o755)).unwrap();

    let pc_err = commit_changes(&executor, &main_repo, "feat: test pre-commit", false)
        .await
        .expect_err("pre-commit must reject");
    assert_eq!(pc_err.code, AppErrorCode::HookRejected);
    assert!(pc_err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("")
        .contains("PRE_COMMIT_BLOCK: lint error on line 3"));
    // Staged index MUST still contain the change
    assert!(run_git(&main_repo, &["show", ":-dash-file.txt"]).contains("three"));
    fs::remove_file(&pre_commit_hook).unwrap();

    let commit_msg_hook = main_repo.join(".git/hooks/commit-msg");
    fs::write(
        &commit_msg_hook,
        "#!/bin/sh\necho \"COMMIT_MSG_BLOCK: missing ticket id\" >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&commit_msg_hook, fs::Permissions::from_mode(0o755)).unwrap();

    let cm_err = commit_changes(&executor, &main_repo, "bad message", false)
        .await
        .expect_err("commit-msg must reject");
    assert_eq!(cm_err.code, AppErrorCode::HookRejected);
    assert!(cm_err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("")
        .contains("COMMIT_MSG_BLOCK: missing ticket id"));
    fs::remove_file(&commit_msg_hook).unwrap();

    // Commit succeeds cleanly once hooks pass
    let c_sha = commit_changes(&executor, &main_repo, "feat: add line three", false)
        .await
        .expect("commit succeeds");
    assert!(!c_sha.is_empty());

    // --- AC-007 & AC-009: pre-push hook rejection, Amend pushed check, --force-with-lease, BR-002 ---
    let pre_push_hook = main_repo.join(".git/hooks/pre-push");
    fs::write(
        &pre_push_hook,
        "#!/bin/sh\necho \"PRE_PUSH_BLOCK: audit gate failed\" >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&pre_push_hook, fs::Permissions::from_mode(0o755)).unwrap();
    let pp_err = git_push(&executor, &main_repo, false)
        .await
        .expect_err("pre-push must reject");
    assert_eq!(pp_err.code, AppErrorCode::HookRejected);
    assert!(pp_err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("")
        .contains("PRE_PUSH_BLOCK: audit gate failed"));
    fs::remove_file(&pre_push_hook).unwrap();

    // Bare --force strictly prohibited (`BR-002`)
    assert!(!build_push_args(true, None).contains(&"--force"));
    assert!(validate_not_bare_force_push(&["push", "--force"]).is_err());
    assert_eq!(
        executor
            .run_remote(&main_repo, &["push", "--force", "origin", "main"])
            .await
            .unwrap_err()
            .code,
        AppErrorCode::GitError
    );

    // Normal push -> check_head_pushed == true -> Amend -> --force-with-lease succeeds
    git_push(&executor, &main_repo, false)
        .await
        .expect("normal push");
    assert!(check_head_pushed(&executor, &main_repo).await.unwrap());

    commit_changes(&executor, &main_repo, "feat: add line three (amended)", true)
        .await
        .expect("amend commit");
    assert!(git_push(&executor, &main_repo, false).await.is_err());
    git_push(&executor, &main_repo, true)
        .await
        .expect("--force-with-lease succeeds");

    // Stash save/apply/pop/drop + revert_commit
    fs::write(main_repo.join("-dash-file.txt"), "one\ntwo\nstashed\n").unwrap();
    stash_save(&executor, &main_repo, Some("outer-stash"), false)
        .await
        .expect("stash save");
    assert_eq!(list_stashes(&executor, &main_repo).await.unwrap().len(), 1);
    stash_apply(&executor, &main_repo, 0)
        .await
        .expect("stash apply");
    discard_tracked_file(&executor, &main_repo, "-dash-file.txt")
        .await
        .expect("restore");
    stash_drop(&executor, &main_repo, 0)
        .await
        .expect("stash drop");
    assert!(list_stashes(&executor, &main_repo).await.unwrap().is_empty());

    // --- AC-008: Branch CRUD + Clean vs Dirty vs Main Worktree BR-004 guards ---
    create_branch(&executor, &main_repo, "feat/tmp-branch", None)
        .await
        .expect("create branch");
    switch_branch(&executor, &main_repo, "feat/tmp-branch")
        .await
        .expect("switch branch");
    assert!(list_branches(&executor, &main_repo)
        .await
        .unwrap()
        .iter()
        .any(|b| b.name == "feat/tmp-branch" && b.is_current));
    switch_branch(&executor, &main_repo, "main")
        .await
        .expect("switch main");
    delete_branch(&executor, &main_repo, "feat/tmp-branch", false)
        .await
        .expect("delete merged branch");

    // Create dirty linked worktree -> blocked without force -> removed with strong force
    let wt_dirty = tmp.path().join("wt-dirty-br004");
    create_worktree(
        &executor,
        &main_repo,
        wt_dirty.to_str().unwrap(),
        "feat/dirty-guard",
        true,
    )
    .await
    .expect("create wt_dirty");
    fs::write(wt_dirty.join("untracked_wip.txt"), "do not lose\n").unwrap();
    let blocked = remove_worktree(&executor, &main_repo, &wt_dirty, false)
        .await
        .expect_err("dirty wt must be blocked");
    assert_eq!(blocked.code, AppErrorCode::DirtyWorktreeBlocked);
    assert!(wt_dirty.exists());
    remove_worktree(&executor, &main_repo, &wt_dirty, true)
        .await
        .expect("force remove dirty wt");
    assert!(!wt_dirty.exists());

    // Main worktree delete ALWAYS denied even with force_confirmed=true
    assert_eq!(
        remove_worktree(&executor, &main_repo, &main_repo, true)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::DirtyWorktreeBlocked
    );

    // --- AC-009: Linked-worktree Pull merge conflict, Revert conflict, Stash pop conflict, & index.lock ---
    create_worktree(
        &executor,
        &main_repo,
        linked_wt.to_str().unwrap(),
        "feat/linked-conflicts",
        true,
    )
    .await
    .expect("create linked_wt");
    run_git(&linked_wt, &["push", "-u", "origin", "feat/linked-conflicts"]);

    // Linked-worktree `index.lock` resolved via `--git-path` & NEVER deleted
    let wt_lock = executor
        .resolve_git_path(&linked_wt, "index.lock")
        .await
        .expect("resolve linked wt lock");
    assert!(wt_lock.to_string_lossy().contains("worktrees"));
    fs::write(&wt_lock, "external lock").unwrap();
    // GIT_OPTIONAL_LOCKS=0 read succeeds under lock
    executor
        .run_read(&linked_wt, &["status", "--porcelain=v2", "-z"])
        .await
        .expect("read succeeds under index.lock");
    let fast_exec =
        GitExecutor::new().with_index_lock_retry_delays(vec![Duration::from_millis(10)]);
    fs::write(linked_wt.join("lock_probe.txt"), "probe\n").unwrap();
    let lock_err = fast_exec
        .run_write(&linked_wt, &["add", "--", "lock_probe.txt"])
        .await
        .map_err(enrich_remote_error)
        .expect_err("write must fail under index.lock");
    assert_eq!(lock_err.code, AppErrorCode::IndexLocked);
    assert!(wt_lock.exists(), "must NEVER auto-delete index.lock");
    assert_eq!(
        lock_err
            .extra
            .as_ref()
            .and_then(|e| e.lock_path.as_deref())
            .map(PathBuf::from),
        Some(wt_lock.clone())
    );
    fs::remove_file(&wt_lock).unwrap();
    fs::remove_file(linked_wt.join("lock_probe.txt")).unwrap();

    // Create Pull merge conflict in linked worktree via peer clone
    run_git(
        tmp.path(),
        &[
            "clone",
            "-b",
            "feat/linked-conflicts",
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    run_git(&peer, &["config", "user.name", "Peer"]);
    run_git(&peer, &["config", "user.email", "peer@wa-diff.local"]);
    run_git(&peer, &["config", "commit.gpgsign", "false"]);
    fs::write(peer.join("shared.txt"), "line1\npeer-remote\nline3\n").unwrap();
    run_git(&peer, &["add", "shared.txt"]);
    run_git(&peer, &["commit", "-m", "peer change"]);
    run_git(&peer, &["push", "origin", "feat/linked-conflicts"]);

    fs::write(linked_wt.join("shared.txt"), "line1\nlocal-linked\nline3\n").unwrap();
    run_git(&linked_wt, &["add", "shared.txt"]);
    run_git(&linked_wt, &["commit", "-m", "local linked change"]);

    git_fetch(&executor, &linked_wt).await.expect("fetch");
    let pull_err = git_pull(&executor, &linked_wt)
        .await
        .expect_err("pull must conflict");
    assert_eq!(pull_err.code, AppErrorCode::MergeConflict);

    let merge_state = detect_conflict_state(&executor, &linked_wt)
        .await
        .expect("detect merge conflict");
    assert_eq!(merge_state.kind, ConflictKind::Merge);
    assert!(merge_state.can_abort);
    assert!(!merge_state.ready_to_complete);

    // Resolve merge conflict -> Ready to Complete Merge with MERGE_MSG -> complete commit
    fs::write(linked_wt.join("shared.txt"), "line1\nresolved-merge\nline3\n").unwrap();
    run_git(&linked_wt, &["add", "shared.txt"]);
    let ready_merge = detect_conflict_state(&executor, &linked_wt)
        .await
        .expect("ready merge");
    assert!(ready_merge.ready_to_complete);
    assert!(ready_merge.prepared_message.is_some());
    commit_changes(
        &executor,
        &linked_wt,
        ready_merge.prepared_message.as_deref().unwrap(),
        false,
    )
    .await
    .expect("complete merge commit");
    assert_eq!(
        detect_conflict_state(&executor, &linked_wt)
            .await
            .unwrap()
            .kind,
        ConflictKind::None
    );

    // Revert conflict in linked worktree -> Abort works cleanly
    fs::write(linked_wt.join("rev.txt"), "r1\n").unwrap();
    run_git(&linked_wt, &["add", "rev.txt"]);
    let r1 = commit_as(&linked_wt, "Outer", "outer@wa-diff.local", "r1");
    fs::write(linked_wt.join("rev.txt"), "r2\n").unwrap();
    run_git(&linked_wt, &["add", "rev.txt"]);
    commit_as(&linked_wt, "Outer", "outer@wa-diff.local", "r2");

    assert_eq!(
        revert_commit(&executor, &linked_wt, &r1)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::MergeConflict
    );
    let rev_state = detect_conflict_state(&executor, &linked_wt).await.unwrap();
    assert_eq!(rev_state.kind, ConflictKind::Revert);
    assert!(rev_state.can_abort);
    abort_conflict(&executor, &linked_wt)
        .await
        .expect("abort revert");
    assert_eq!(
        detect_conflict_state(&executor, &linked_wt)
            .await
            .unwrap()
            .kind,
        ConflictKind::None
    );

    // Stash pop conflict in linked worktree -> disables destructive Abort, preserves stash entry
    fs::write(linked_wt.join("rev.txt"), "stashed-conflict\n").unwrap();
    stash_save(&executor, &linked_wt, Some("keep-me-on-conflict"), false)
        .await
        .expect("stash save");
    fs::write(linked_wt.join("rev.txt"), "committed-conflict\n").unwrap();
    run_git(&linked_wt, &["add", "rev.txt"]);
    commit_as(&linked_wt, "Outer", "outer@wa-diff.local", "conflict commit");

    assert_eq!(
        stash_pop(&executor, &linked_wt, 0).await.unwrap_err().code,
        AppErrorCode::MergeConflict
    );
    let stash_state = detect_conflict_state(&executor, &linked_wt).await.unwrap();
    assert_eq!(stash_state.kind, ConflictKind::Stash);
    assert!(!stash_state.can_abort, "Stash conflict MUST disable destructive Abort");
    assert_eq!(
        abort_conflict(&executor, &linked_wt)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::MergeConflict
    );
    // Resolve externally -> returns to normal dirty state while stash entry stays preserved
    fs::write(linked_wt.join("rev.txt"), "resolved-stash\n").unwrap();
    run_git(&linked_wt, &["add", "rev.txt"]);
    assert_eq!(
        detect_conflict_state(&executor, &linked_wt)
            .await
            .unwrap()
            .kind,
        ConflictKind::None
    );
    assert_eq!(list_stashes(&executor, &linked_wt).await.unwrap().len(), 1);

    assert_git_fsck_clean(&main_repo);
    assert_git_fsck_clean(&bare);
    assert_zero_stray_wa_diff_files(&main_repo);
}

// =============================================================================
// 4. AC-010 & AC-011:
//    Paginated >220-commit Commit Graph + 5 filters + WIP/Worktrees AND
//    Files tree + Blame + --follow rename history + -L line history + shallow
// =============================================================================

#[tokio::test]
async fn ac010_ac011_commit_graph_pagination_filters_and_files_blame_line_history() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("graph-blame-repo");
    init_repo(&repo);

    // Seed 225 commits quickly via git fast-import for AC-010 pagination (> 200)
    let mut script = String::with_capacity(225 * 180);
    for i in 1..=225 {
        let ts = 1_710_000_000_i64 + (i as i64) * 60;
        let msg = format!("chore: seed commit #{i:03}");
        let body = format!("seed {i}\n");
        script.push_str(&format!(
            "commit refs/heads/main\nmark :{i}\nauthor Seed Bot <seed@wa-diff.local> {ts} +0000\ncommitter Seed Bot <seed@wa-diff.local> {ts} +0000\ndata {}\n{msg}\n",
            msg.len()
        ));
        if i > 1 {
            script.push_str(&format!("from :{}\n", i - 1));
        }
        script.push_str(&format!(
            "M 100644 inline seed.txt\ndata {}\n{body}\n",
            body.len()
        ));
    }
    script.push_str("done\n");
    let mut child = Command::new("git")
        .current_dir(&repo)
        .args(["fast-import", "--quiet", "--done"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn fast-import");
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(script.as_bytes())
        .unwrap();
    assert!(child.wait_with_output().unwrap().status.success());
    run_git(&repo, &["reset", "--hard", "main"]);

    // Add multi-author renamed file for AC-011 Blame, --follow, and -L line history
    fs::create_dir_all(repo.join("src")).unwrap();
    fs::write(
        repo.join("src/legacy.rs"),
        "pub fn alpha() -> i32 {\n    1\n}\npub fn beta() -> i32 {\n    2\n}\n",
    )
    .unwrap();
    run_git(&repo, &["add", "src/legacy.rs"]);
    let sha_create = commit_as(&repo, "Alice Author", "alice@wa-diff.local", "feat: create legacy.rs");

    run_git(&repo, &["mv", "src/legacy.rs", "src/modern.rs"]);
    let sha_rename = commit_as(&repo, "Alice Author", "alice@wa-diff.local", "refactor: rename to modern.rs");

    fs::write(
        repo.join("src/modern.rs"),
        "pub fn alpha() -> i32 {\n    10\n}\npub fn beta() -> i32 {\n    2\n}\n",
    )
    .unwrap();
    run_git(&repo, &["add", "src/modern.rs"]);
    let sha_bob = commit_as(&repo, "Bob Maintainer", "bob@wa-diff.local", "fix(alpha): return 10");

    // Add a dirty linked worktree so WIP + worktree scoping appear in Commit Graph
    let wt_side = tmp.path().join("wt-side");
    run_git(
        &repo,
        &["worktree", "add", "-b", "feat/side", wt_side.to_str().unwrap()],
    );
    fs::write(wt_side.join("side.txt"), "side branch\n").unwrap();
    run_git(&wt_side, &["add", "side.txt"]);
    commit_as(&wt_side, "Carol Side", "carol@wa-diff.local", "feat(side): side work");
    fs::write(wt_side.join("side.txt"), "side branch dirty wip\n").unwrap();

    let executor = GitExecutor::new();

    // AC-010: Page 1 (200) + Page 2 (remaining) + WIP + Filters
    let page1 = get_commit_graph(
        &executor,
        &repo,
        &CommitGraphFilter {
            skip: 0,
            limit: 200,
            ..Default::default()
        },
    )
    .await
    .expect("graph page 1");
    assert_eq!(page1.nodes.len(), 200);
    assert!(page1.has_more);
    assert_eq!(page1.next_skip, 200);

    let page2 = get_commit_graph(
        &executor,
        &repo,
        &CommitGraphFilter {
            skip: page1.next_skip,
            limit: 200,
            ..Default::default()
        },
    )
    .await
    .expect("graph page 2");
    assert!(!page2.nodes.is_empty());
    assert!(!page2.has_more);

    // Worktree-scoped filter on dirty `wt_side` surfaces WIP node & Carol's commit
    let wt_graph = get_commit_graph(
        &executor,
        &repo,
        &CommitGraphFilter {
            worktree_path: Some(wt_side.to_string_lossy().into_owned()),
            skip: 0,
            limit: 20,
            ..Default::default()
        },
    )
    .await
    .expect("worktree-scoped graph");
    assert!(wt_graph.nodes[0].is_wip);

    let bob_filtered = get_commit_graph(
        &executor,
        &repo,
        &CommitGraphFilter {
            author: Some("Bob Maintainer".into()),
            message: Some("return 10".into()),
            path: Some("src/modern.rs".into()),
            branch: Some("main".into()),
            skip: 0,
            limit: 20,
            ..Default::default()
        },
    )
    .await
    .expect("multi-axis filtered graph");
    assert_eq!(bob_filtered.nodes.len(), 1);
    assert_eq!(bob_filtered.nodes[0].sha, sha_bob);

    // AC-011: Files tree (incl. unchanged files), Blame (incl. uncommitted line), --follow, -L
    let tracked = list_repo_files(&executor, &repo)
        .await
        .expect("list_repo_files");
    assert!(tracked.contains(&"src/modern.rs".to_string()));
    assert!(tracked.contains(&"seed.txt".to_string()));
    assert!(read_repo_file(&repo, "src/modern.rs")
        .unwrap()
        .contains("return 10")
        || read_repo_file(&repo, "src/modern.rs").unwrap().contains("10"));
    // Path escape blocked (`SEC-002`)
    assert_eq!(
        read_repo_file(&repo, "../wt-side/side.txt").unwrap_err().code,
        AppErrorCode::InvalidPath
    );

    // Add uncommitted edit to line 5 so Blame surfaces Alice + Bob + Uncommitted
    fs::write(
        repo.join("src/modern.rs"),
        "pub fn alpha() -> i32 {\n    10\n}\npub fn beta() -> i32 {\n    222\n}\n",
    )
    .unwrap();
    let blame_rep = get_file_blame_report(&executor, &repo, "src/modern.rs", None)
        .await
        .expect("blame report");
    assert_eq!(blame_rep.lines.len(), 6);
    assert_eq!(blame_rep.lines[0].author, "Alice Author");
    assert_eq!(blame_rep.lines[1].sha, sha_bob);
    assert_eq!(blame_rep.lines[1].author, "Bob Maintainer");
    assert!(blame_rep.lines[4].is_uncommitted);
    assert_eq!(blame_rep.lines[4].sha, UNCOMMITTED_SHA);

    // File history with `--follow` tracks rename from `src/legacy.rs`
    let follow_hist = get_file_history_report(&executor, &repo, "src/modern.rs", Some(20))
        .await
        .expect("file history --follow");
    let shas: Vec<&str> = follow_hist.entries.iter().map(|e| e.sha.as_str()).collect();
    assert!(shas.contains(&sha_bob.as_str()));
    assert!(shas.contains(&sha_rename.as_str()));
    assert!(shas.contains(&sha_create.as_str()));

    // Line range history (`git log -L 1,3:src/modern.rs`)
    run_git(&repo, &["restore", "--worktree", "--", "src/modern.rs"]);
    let line_hist = get_line_history_report(&executor, &repo, "src/modern.rs", 1, 3, Some(20))
        .await
        .expect("line history -L");
    assert!(line_hist.entries.iter().any(|e| e.sha == sha_bob));

    // Shallow clone reports `is_shallow == true` cleanly
    let shallow_clone = tmp.path().join("shallow-clone");
    let file_url = format!("file://{}", repo.display());
    run_git(
        tmp.path(),
        &["clone", "--depth", "1", &file_url, shallow_clone.to_str().unwrap()],
    );
    let shallow_blame = get_file_blame_report(&executor, &shallow_clone, "src/modern.rs", None)
        .await
        .expect("shallow blame");
    assert!(shallow_blame.is_shallow);

    assert_git_fsck_clean(&repo);
    assert_zero_stray_wa_diff_files(&repo);
}

// =============================================================================
// 5. AC-012 & AC-014 (Concurrent External Writer Stress):
//    O_NOFOLLOW CRLF zero-temp-file inline save, external conflict, symlink race,
//    and parallel external-writer stress confirming `git fsck` clean & BR-005
// =============================================================================

#[tokio::test]
async fn ac012_ac014_inline_edit_onofollow_and_concurrent_external_writer_stress() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("inline-stress-repo");
    init_repo(&repo);

    let script_rel = "bin/check.sh";
    fs::create_dir_all(repo.join("bin")).unwrap();
    fs::write(repo.join(script_rel), b"#!/bin/sh\r\necho v1\r\necho ok\r\n").unwrap();
    fs::set_permissions(repo.join(script_rel), fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(repo.join("shared.rs"), "pub fn tick() -> u32 { 0 }\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "init"]);

    // Stage partial edit on check.sh while leaving extra working-tree edit
    fs::write(repo.join(script_rel), b"#!/bin/sh\r\necho v1_staged\r\necho ok\r\n").unwrap();
    run_git(&repo, &["add", script_rel]);
    fs::write(repo.join(script_rel), b"#!/bin/sh\r\necho v1_staged\r\necho wt\r\n").unwrap();

    let before_entries = collect_non_git_entries(&repo);
    let before_meta = fs::symlink_metadata(repo.join(script_rel)).unwrap();
    let executor = GitExecutor::new();

    // Open & clean in-place O_NOFOLLOW save preserves inode, 0755 mode, CRLF, staged index, and zero temp files
    let session = open_inline_edit(&executor, &repo, script_rel)
        .await
        .expect("open inline edit");
    assert_eq!(session.line_ending, "crlf");
    assert!(session.has_staged_hunks);

    let saved = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: script_rel.into(),
            content: "#!/bin/sh\necho v1_staged\necho saved\n".into(),
            line_ending: session.line_ending.clone(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect("save inline edit");

    assert_eq!(
        fs::read(repo.join(script_rel)).unwrap(),
        b"#!/bin/sh\r\necho v1_staged\r\necho saved\r\n"
    );
    let after_meta = fs::symlink_metadata(repo.join(script_rel)).unwrap();
    assert_eq!(after_meta.ino(), before_meta.ino());
    assert_eq!(after_meta.permissions().mode() & 0o777, 0o755);
    assert_eq!(collect_non_git_entries(&repo), before_entries);
    assert_eq!(
        run_git(&repo, &["show", ":bin/check.sh"]),
        "#!/bin/sh\r\necho v1_staged\r\necho ok\r\n"
    );

    // External concurrent edit blocks save without overwriting
    fs::write(
        repo.join(script_rel),
        b"#!/bin/sh\r\necho EXTERNAL_AGENT_EDIT\r\n",
    )
    .unwrap();
    let conflict = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: script_rel.into(),
            content: "#!/bin/sh\necho stale_user\n".into(),
            line_ending: saved.line_ending.clone(),
            expected_dev: saved.dev,
            expected_ino: saved.ino,
            expected_mtime_ns: saved.mtime_ns,
            expected_byte_size: saved.byte_size,
            expected_content_sha256: saved.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect_err("external edit must conflict");
    assert_eq!(conflict.code, AppErrorCode::ExternalEditConflict);
    assert_eq!(
        fs::read(repo.join(script_rel)).unwrap(),
        b"#!/bin/sh\r\necho EXTERNAL_AGENT_EDIT\r\n"
    );

    // Symlink swap race MUST fail with SymlinkReadOnly even under force_overwrite=true
    let outside_secret = tmp.path().join("outside-secret.txt");
    fs::write(&outside_secret, "SECRET").unwrap();
    let swapped = repo.join("swap_target.txt");
    fs::write(&swapped, "regular\n").unwrap();
    let swap_session = open_inline_edit(&executor, &repo, "swap_target.txt")
        .await
        .expect("open regular");
    fs::remove_file(&swapped).unwrap();
    symlink(&outside_secret, &swapped).unwrap();
    let race_err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: "swap_target.txt".into(),
            content: "overwrite\n".into(),
            line_ending: "lf".into(),
            expected_dev: swap_session.dev,
            expected_ino: swap_session.ino,
            expected_mtime_ns: swap_session.mtime_ns,
            expected_byte_size: swap_session.byte_size,
            expected_content_sha256: swap_session.content_sha256,
            force_overwrite: true,
        },
    )
    .await
    .expect_err("symlink swap race must be denied");
    assert_eq!(race_err.code, AppErrorCode::SymlinkReadOnly);
    assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "SECRET");
    fs::remove_file(&swapped).unwrap();

    // Non-UTF-8 and >2 MB files rejected cleanly by open_inline_edit
    fs::write(repo.join("bad_utf8.txt"), [0xff, 0xfe, b'a']).unwrap();
    fs::write(repo.join("over_2mb.txt"), vec![b'z'; (MAX_INLINE_EDIT_BYTES as usize) + 1]).unwrap();
    assert!(open_inline_edit(&executor, &repo, "bad_utf8.txt").await.is_err());
    assert!(open_inline_edit(&executor, &repo, "over_2mb.txt").await.is_err());
    fs::remove_file(repo.join("bad_utf8.txt")).unwrap();
    fs::remove_file(repo.join("over_2mb.txt")).unwrap();

    // --- Concurrent external-writer stress (BR-005, NFR-005, AC-014) ---
    let linked_wt = tmp.path().join("stress-linked-wt");
    run_git(
        &repo,
        &["worktree", "add", "-b", "feat/stress", linked_wt.to_str().unwrap()],
    );

    let repo_ext = repo.clone();
    let wt_ext = linked_wt.clone();
    let external_writer = tokio::task::spawn_blocking(move || {
        for round in 1..=20 {
            let _ = fs::write(
                repo_ext.join("shared.rs"),
                format!("pub fn tick() -> u32 {{ {round} }}\n"),
            );
            let _ = fs::write(
                wt_ext.join("shared.rs"),
                format!("pub fn tick() -> u32 {{ {} }}\n", round + 100),
            );
            let _ = Command::new("git")
                .current_dir(&repo_ext)
                .env("GIT_OPTIONAL_LOCKS", "0")
                .args(["status", "--porcelain"])
                .output();
            std::thread::sleep(Duration::from_millis(8));
        }
    });

    let exec_r1 = executor.clone();
    let repo_r1 = repo.clone();
    let reader_task = tokio::spawn(async move {
        for _ in 0..12 {
            let _ = get_worktree_diff(&exec_r1, None, &repo_r1, &DiffScope::Uncommitted).await;
            let _ = get_file_blame_report(&exec_r1, &repo_r1, "shared.rs", None).await;
        }
    });

    let exec_w = executor.clone();
    let wt_w = linked_wt.clone();
    let writer_task = tokio::spawn(async move {
        for idx in 0..6 {
            let path = format!("agent_note_{idx}.txt");
            let _ = fs::write(wt_w.join(&path), format!("note {idx}\n"));
            let _ = stage_files(&exec_w, &wt_w, std::slice::from_ref(&path)).await;
            let _ = unstage_files(&exec_w, &wt_w, std::slice::from_ref(&path)).await;
            let _ = fs::remove_file(wt_w.join(&path));
        }
    });

    external_writer.await.expect("external writer join");
    reader_task.await.expect("reader join");
    writer_task.await.expect("writer join");

    assert_git_fsck_clean(&repo);
    assert_zero_stray_wa_diff_files(&repo);
    assert_zero_stray_wa_diff_files(&linked_wt);
}

// =============================================================================
// 6. AC-013, AC-014, AC-015, AC-017, AC-019:
//    SEC-001..SEC-006, DR-004 backup rotation, IR-002/IR-004, OBS-001/OBS-002,
//    and AC-017 FSEvents ignore/debounce/overflow + non-local downgrade
// =============================================================================

#[tokio::test]
async fn ac013_ac014_ac015_ac017_security_env_editors_fsevents_footprint_and_logs() {
    let tmp = TempDir::new().expect("tempdir");

    // SEC-001 & DR-004: 0700 dir, 0600 DB, WAL mode, 5-backup rotation
    let db_dir = tmp.path().join("secure-store");
    let db_path = db_dir.join("wa-diff.db");
    {
        let store = ReviewStore::open(&db_path).expect("open store");
        assert_eq!(store.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        assert_eq!(store.journal_mode().unwrap().to_ascii_lowercase(), "wal");
    }
    assert_eq!(fs::metadata(&db_dir).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(&db_path).unwrap().permissions().mode() & 0o777, 0o600);

    let mut chain = MIGRATIONS.to_vec();
    for v in 2..=7 {
        chain.push(SchemaMigration {
            version: v,
            sql: "SELECT 1;",
        });
        let s = ReviewStore::open_with_migrations(&db_path, &chain).expect("migrate");
        assert_eq!(s.schema_version().unwrap(), v);
    }
    let backups = list_migration_backups(&db_path).expect("list backups");
    assert_eq!(backups.len(), MAX_MIGRATION_BACKUPS);
    for b in &backups {
        assert_eq!(fs::metadata(b).unwrap().permissions().mode() & 0o777, 0o600);
    }

    // SEC-004: Strict Tauri CSP + on_navigation host guard
    let conf_text =
        fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json")).unwrap();
    let conf: serde_json::Value = serde_json::from_str(&conf_text).unwrap();
    let csp = conf["app"]["security"]["csp"].as_str().unwrap();
    for required_directive in [
        "default-src 'self'",
        "connect-src 'none'",
        "worker-src 'self' blob:",
        "img-src 'self' asset: blob: data:",
        "object-src 'none'",
        "frame-ancestors 'none'",
    ] {
        assert!(csp.contains(required_directive), "missing CSP directive: {required_directive}");
    }
    assert!(is_navigation_allowed("tauri://localhost/index.html"));
    assert!(!is_navigation_allowed("https://evil.example.com"));
    assert!(!is_navigation_allowed("file:///etc/passwd"));
    assert!(!is_navigation_allowed("javascript:alert(1)"));

    // SEC-006 & OBS-001: Redacted rotating logger scrubs embedded credentials & tokens
    let log_dir = tmp.path().join("logs");
    let logger = RotatingRedactedLogger::new(log_dir.clone(), "outer.log", 512, 3);
    let secret_msg = "clone https://bob:ghp_SecretToken999@github.com/org/repo.git OPENAI_API_KEY=sk-live-secret Bearer jwt_secret_token";
    let redacted = redact_sensitive(secret_msg);
    assert!(!redacted.contains("ghp_SecretToken999"));
    assert!(!redacted.contains("sk-live-secret"));
    assert!(!redacted.contains("jwt_secret_token"));
    for i in 0..20 {
        logger.log("INFO", "outer", &format!("iter={i} {secret_msg}"));
    }
    let active_log = fs::read_to_string(log_dir.join("outer.log")).unwrap();
    assert!(!active_log.contains("ghp_SecretToken999"));
    assert!(log_dir.join("outer.log.1").exists());

    // IR-002 & SEC-003: EnvResolver allowlist scrubbing & real login-shell probe (< 3s)
    let raw_env = b"PATH=/opt/homebrew/bin:/usr/bin\0SSH_AUTH_SOCK=/tmp/agent.sock\0AWS_SECRET_ACCESS_KEY=supersecret\0OPENAI_API_KEY=sk-123\0LC_ALL=en_US.UTF-8\0";
    let parsed_env = parse_env_nul_bytes(raw_env);
    assert!(parsed_env.contains_key("PATH"));
    assert!(parsed_env.contains_key("SSH_AUTH_SOCK"));
    assert!(parsed_env.contains_key("LC_ALL"));
    assert!(!parsed_env.contains_key("AWS_SECRET_ACCESS_KEY"));
    assert!(!parsed_env.contains_key("OPENAI_API_KEY"));

    let live_env = EnvResolver::resolve();
    assert!(live_env.hints().path_present);
    assert!(live_env.hints().probe_duration_ms < 3000);
    assert!(!format!("{live_env:?}").contains(live_env.path().unwrap_or("___")));

    // AC-013 / IR-004: Live macOS editor discovery + argv-only launcher (zero shell interpolation)
    let detected = detect_external_editors();
    assert!(detected.iter().any(|e| e.id == "finder" && e.available));
    assert!(detected.iter().any(|e| e.id == "terminal" && e.available));
    assert!(
        detected.iter().any(|e| e.kind == "editor" && e.available),
        "expected at least one installed IDE/editor detected on host"
    );

    struct CaptureLauncher(Mutex<Vec<LaunchInvocation>>);
    impl ProcessLauncher for CaptureLauncher {
        fn spawn_detached(&self, inv: &LaunchInvocation) -> AppResult<()> {
            self.0.lock().unwrap().push(inv.clone());
            Ok(())
        }
    }
    let repo_launch = tmp.path().join("launch-repo");
    fs::create_dir_all(&repo_launch).unwrap();
    let tricky_file = repo_launch.join("file $(whoami).rs");
    fs::write(&tricky_file, "fn main() {}\n").unwrap();
    let cap = CaptureLauncher(Mutex::new(Vec::new()));
    open_in_external_tool_with(
        "finder",
        &tricky_file,
        Some(1),
        std::slice::from_ref(&repo_launch),
        &detected,
        &cap,
    )
    .expect("argv-only finder launch");
    {
        let calls = cap.0.lock().unwrap();
        assert_eq!(calls[0].program, PathBuf::from("/usr/bin/open"));
        assert_ne!(calls[0].program, PathBuf::from("/bin/sh"));
    }

    // AC-015 / OBS-002: Live macOS phys_footprint probe with responsible-PID attribution
    let fp = measure_wa_diff_footprint();
    assert!(fp.total_phys_footprint_bytes > 0);
    #[cfg(target_os = "macos")]
    assert_eq!(fp.attribution_method, AttributionMethod::ResponsiblePid);

    // AC-017 / IR-003: FSEvents ignore bursts, 250ms debounce coalescing, overflow rescan, non-local downgrade
    let watch_repo = tmp.path().join("watch-apfs-repo");
    init_repo(&watch_repo);
    fs::create_dir_all(watch_repo.join("src")).unwrap();
    fs::create_dir_all(watch_repo.join("node_modules/pkg")).unwrap();
    fs::create_dir_all(watch_repo.join("target/debug")).unwrap();
    fs::write(watch_repo.join("src/lib.rs"), "pub fn init() {}\n").unwrap();
    run_git(&watch_repo, &["add", "src/lib.rs"]);
    run_git(&watch_repo, &["commit", "-m", "init"]);

    let watcher = FsWatcher::new(None).expect("create FsWatcher");
    let mut rx = watcher.subscribe();
    let wt_status = watcher.register_worktree(&watch_repo).expect("watch apfs");
    assert!(wt_status.is_local_volume && !wt_status.manual_refresh_only && wt_status.watching);

    // Drain initial FSEvents stream setup events
    let drain_end = Instant::now() + Duration::from_millis(450);
    while Instant::now() < drain_end {
        let rem = drain_end.saturating_duration_since(Instant::now());
        if tokio::time::timeout(rem, rx.recv()).await.is_err() {
            break;
        }
    }

    // Burst in ignored paths -> ZERO events
    for i in 0..15 {
        fs::write(watch_repo.join(format!("node_modules/pkg/f{i}.js")), "x").unwrap();
        fs::write(watch_repo.join(format!("target/debug/f{i}.o")), "y").unwrap();
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(550), rx.recv())
            .await
            .is_err(),
        "ignored path burst must produce zero watcher events"
    );

    // Tracked burst -> coalesced into <= 2 events over 250ms window
    let start = Instant::now();
    for i in 0..15 {
        fs::write(watch_repo.join(format!("src/item_{i}.rs")), format!("pub const X: usize = {i};\n")).unwrap();
    }
    let first = tokio::time::timeout(Duration::from_millis(1500), rx.recv())
        .await
        .expect("coalesced tracked event")
        .expect("broadcast ok");
    assert!(start.elapsed() >= Duration::from_millis(200));
    assert!(matches!(first, WorktreeWatchEvent::Changed { .. }));

    // Synthetic overflow burst -> single coalesced RescanAll
    let drain_end2 = Instant::now() + Duration::from_millis(450);
    while Instant::now() < drain_end2 {
        let rem = drain_end2.saturating_duration_since(Instant::now());
        if tokio::time::timeout(rem, rx.recv()).await.is_err() {
            break;
        }
    }
    for _ in 0..4 {
        watcher.handle_raw_event(Ok(Event::new(EventKind::Other)
            .set_flag(Flag::Rescan)
            .set_info("rescan: kernel dropped")));
    }
    let overflow_ev = tokio::time::timeout(Duration::from_millis(1200), rx.recv())
        .await
        .expect("coalesced overflow")
        .expect("broadcast ok");
    assert!(matches!(overflow_ev, WorktreeWatchEvent::RescanAll { .. }));

    // Simulated non-local volume -> automatic manual-refresh downgrade (`AC-017`)
    let nonlocal_watcher =
        FsWatcher::with_config(DEFAULT_DEBOUNCE_WINDOW, Arc::new(|_| false), None)
            .expect("nonlocal watcher");
    let nl_status = nonlocal_watcher
        .register_worktree(&watch_repo)
        .expect("register nonlocal");
    assert!(!nl_status.is_local_volume);
    assert!(nl_status.manual_refresh_only);
    assert!(!nl_status.watching);
    assert_eq!(nonlocal_watcher.watched_count(), 0);
}

// =============================================================================
// 7. Rework Round 1 Regression — FR-019 End-to-End Merge & Revert Completion
//    via WorkspaceRegistry (`scan_workspace` + `refresh_single_worktree`) ->
//    `git::commit::commit_changes` (`git commit -F -`) with ZERO `#` comments
// =============================================================================

#[tokio::test]
async fn fr019_workspace_registry_merge_and_revert_completion_strips_hash_comments() {
    let tmp = TempDir::new().expect("tempdir");
    let db_path = tmp.path().join("app-data").join("wa-diff.db");
    let ws_root = tmp.path().join("workspace");
    fs::create_dir_all(&ws_root).expect("mkdir ws_root");

    // --- Part A: Main repository real Git merge conflict ---
    let main_repo = ws_root.join("repo-merge-fr019");
    init_repo(&main_repo);
    fs::write(main_repo.join("conflict.txt"), "base line\n").unwrap();
    run_git(&main_repo, &["add", "conflict.txt"]);
    commit_as(&main_repo, "Outer", "outer@wa-diff.local", "base commit");

    run_git(&main_repo, &["switch", "-c", "feature/merge-target"]);
    fs::write(main_repo.join("conflict.txt"), "feature branch change\n").unwrap();
    run_git(&main_repo, &["add", "conflict.txt"]);
    commit_as(&main_repo, "Outer", "outer@wa-diff.local", "feature change");

    run_git(&main_repo, &["switch", "main"]);
    fs::write(main_repo.join("conflict.txt"), "main branch change\n").unwrap();
    run_git(&main_repo, &["add", "conflict.txt"]);
    commit_as(&main_repo, "Outer", "outer@wa-diff.local", "main change");

    // Create linked worktree before triggering main-repo conflict so both appear in registry
    let linked_wt = tmp.path().join("wt-linked-fr019");
    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/linked-merge",
            linked_wt.to_str().unwrap(),
            "main",
        ],
    );

    // Produce a real Git merge conflict in main_repo -> writes MERGE_HEAD + MERGE_MSG with `# Conflicts:`
    let merge_out = Command::new("git")
        .current_dir(&main_repo)
        .args(["merge", "feature/merge-target"])
        .output()
        .expect("git merge");
    assert!(!merge_out.status.success(), "expected real merge conflict");

    let raw_merge_msg =
        fs::read_to_string(main_repo.join(".git/MERGE_MSG")).expect("read raw MERGE_MSG");
    assert!(
        raw_merge_msg.contains("# Conflicts:"),
        "Git must have written `# Conflicts:` into raw MERGE_MSG: {raw_merge_msg}"
    );

    let executor = GitExecutor::new();
    let registry = WorkspaceRegistry::new(db_path.clone(), None).with_executor(executor.clone());
    let snap_conflicted = registry
        .add_workspace_root(ws_root.to_str().unwrap(), Some("FR019 Root".into()))
        .await
        .expect("add_workspace_root");

    let canon_main = fs::canonicalize(&main_repo).unwrap();
    let wt_conflicted = snap_conflicted
        .repos
        .iter()
        .flat_map(|r| r.worktrees.iter())
        .find(|w| Path::new(&w.path) == canon_main)
        .expect("main worktree present in WorkspaceRegistry snapshot");
    assert_eq!(wt_conflicted.conflict_state.kind, ConflictKind::Merge);
    assert!(wt_conflicted.conflict_state.can_abort);
    assert!(!wt_conflicted.conflict_state.ready_to_complete);
    assert!(wt_conflicted
        .conflict_state
        .conflicted_files
        .contains(&"conflict.txt".to_string()));
    let conflicted_msg = wt_conflicted
        .conflict_state
        .prepared_message
        .as_deref()
        .expect("prepared_message during active merge conflict");
    assert!(
        !conflicted_msg
            .lines()
            .any(|l| l.trim_start().starts_with('#')),
        "WorkspaceRegistry must strip '#' lines during active conflict: {conflicted_msg}"
    );

    // Resolve and stage conflict.txt -> WorkspaceRegistry must report ready_to_complete == true
    // with ZERO `#` comment lines via BOTH scan_workspace() and refresh_single_worktree()
    fs::write(main_repo.join("conflict.txt"), "resolved cleanly\n").unwrap();
    run_git(&main_repo, &["add", "conflict.txt"]);

    let snap_ready = registry.scan_workspace().await.expect("scan_workspace");
    let wt_ready_scan = snap_ready
        .repos
        .iter()
        .flat_map(|r| r.worktrees.iter())
        .find(|w| Path::new(&w.path) == canon_main)
        .expect("main wt after resolve");
    assert_eq!(wt_ready_scan.conflict_state.kind, ConflictKind::Merge);
    assert!(wt_ready_scan.conflict_state.ready_to_complete);
    assert!(wt_ready_scan.conflict_state.conflicted_files.is_empty());

    let wt_ready_single = registry
        .refresh_single_worktree(&main_repo)
        .await
        .expect("refresh_single_worktree")
        .expect("worktree summary returned");
    assert_eq!(wt_ready_single.conflict_state.kind, ConflictKind::Merge);
    assert!(wt_ready_single.conflict_state.ready_to_complete);
    assert!(wt_ready_single.conflict_state.conflicted_files.is_empty());

    let prepared_main = wt_ready_single
        .conflict_state
        .prepared_message
        .expect("prepared_message present when ready_to_complete");
    assert_eq!(
        wt_ready_scan.conflict_state.prepared_message.as_deref(),
        Some(prepared_main.as_str())
    );
    assert!(
        prepared_main.contains("Merge branch 'feature/merge-target'"),
        "expected merge subject in prepared_message: {prepared_main}"
    );
    assert!(
        !prepared_main
            .lines()
            .any(|line| line.trim_start().starts_with('#')),
        "prepared_message must contain ZERO '#' comment lines: {prepared_main}"
    );

    // Commit exact prepared_message via production `git::commit::commit_changes` (`git commit -F -`)
    commit_changes(&executor, &main_repo, &prepared_main, false)
        .await
        .expect("complete resolved merge commit with prepared_message");

    let logged_main_msg = run_git(&main_repo, &["log", "-1", "--pretty=%B"]);
    assert!(
        logged_main_msg.contains("Merge branch 'feature/merge-target'"),
        "commit log missing merge subject: {logged_main_msg}"
    );
    assert!(
        !logged_main_msg.contains("# Conflicts:"),
        "git log -1 --pretty=%B MUST NOT contain '# Conflicts:': {logged_main_msg}"
    );
    assert!(
        !logged_main_msg
            .lines()
            .any(|line| line.trim_start().starts_with('#')),
        "git log -1 --pretty=%B MUST NOT contain any '#' comment lines: {logged_main_msg}"
    );

    let wt_after_commit = registry
        .refresh_single_worktree(&main_repo)
        .await
        .expect("refresh after merge commit")
        .expect("worktree present");
    assert_eq!(wt_after_commit.conflict_state.kind, ConflictKind::None);
    assert!(!wt_after_commit.conflict_state.ready_to_complete);

    // --- Part B: Linked worktree real Merge conflict & Revert conflict via WorkspaceRegistry ---
    let linked_merge_out = Command::new("git")
        .current_dir(&linked_wt)
        .args(["merge", "feature/merge-target"])
        .output()
        .expect("linked git merge");
    assert!(
        !linked_merge_out.status.success(),
        "expected real merge conflict in linked worktree"
    );

    let linked_merge_msg_path = executor
        .resolve_git_path(&linked_wt, "MERGE_MSG")
        .await
        .expect("resolve linked MERGE_MSG");
    let raw_linked_msg = fs::read_to_string(&linked_merge_msg_path).expect("read linked MERGE_MSG");
    assert!(
        raw_linked_msg.contains("# Conflicts:"),
        "linked worktree raw MERGE_MSG must contain '# Conflicts:': {raw_linked_msg}"
    );

    fs::write(linked_wt.join("conflict.txt"), "linked resolved\n").unwrap();
    run_git(&linked_wt, &["add", "conflict.txt"]);

    let linked_ready = registry
        .refresh_single_worktree(&linked_wt)
        .await
        .expect("refresh linked wt")
        .expect("linked wt returned");
    assert_eq!(linked_ready.conflict_state.kind, ConflictKind::Merge);
    assert!(linked_ready.conflict_state.ready_to_complete);
    let prepared_linked = linked_ready
        .conflict_state
        .prepared_message
        .expect("linked prepared_message");
    assert!(
        !prepared_linked
            .lines()
            .any(|line| line.trim_start().starts_with('#')),
        "linked worktree prepared_message must contain ZERO '#' lines: {prepared_linked}"
    );

    commit_changes(&executor, &linked_wt, &prepared_linked, false)
        .await
        .expect("commit linked resolved merge");
    let logged_linked_msg = run_git(&linked_wt, &["log", "-1", "--pretty=%B"]);
    assert!(
        !logged_linked_msg.contains("# Conflicts:")
            && !logged_linked_msg
                .lines()
                .any(|line| line.trim_start().starts_with('#')),
        "linked worktree commit message must contain ZERO '#' lines: {logged_linked_msg}"
    );

    // Trigger real Revert conflict in linked worktree -> resolve -> complete via WorkspaceRegistry
    fs::write(linked_wt.join("revert_target.txt"), "rev-v1\n").unwrap();
    run_git(&linked_wt, &["add", "revert_target.txt"]);
    let rev_v1 = commit_as(&linked_wt, "Outer", "outer@wa-diff.local", "feat: add rev-v1");
    fs::write(linked_wt.join("revert_target.txt"), "rev-v2\n").unwrap();
    run_git(&linked_wt, &["add", "revert_target.txt"]);
    commit_as(&linked_wt, "Outer", "outer@wa-diff.local", "feat: update to rev-v2");

    let rev_err = revert_commit(&executor, &linked_wt, &rev_v1)
        .await
        .expect_err("revert must conflict");
    assert_eq!(rev_err.code, AppErrorCode::MergeConflict);

    fs::write(linked_wt.join("revert_target.txt"), "rev-reverted-clean\n").unwrap();
    run_git(&linked_wt, &["add", "revert_target.txt"]);

    let rev_ready = registry
        .refresh_single_worktree(&linked_wt)
        .await
        .expect("refresh linked revert")
        .expect("linked wt present");
    assert_eq!(rev_ready.conflict_state.kind, ConflictKind::Revert);
    assert!(rev_ready.conflict_state.ready_to_complete);
    let prepared_revert = rev_ready
        .conflict_state
        .prepared_message
        .expect("revert prepared_message");
    assert!(
        prepared_revert.contains("Revert \"feat: add rev-v1\""),
        "expected revert subject: {prepared_revert}"
    );
    assert!(
        !prepared_revert
            .lines()
            .any(|line| line.trim_start().starts_with('#')),
        "revert prepared_message must contain ZERO '#' lines: {prepared_revert}"
    );

    commit_changes(&executor, &linked_wt, &prepared_revert, false)
        .await
        .expect("complete resolved revert");
    let logged_revert_msg = run_git(&linked_wt, &["log", "-1", "--pretty=%B"]);
    assert!(
        !logged_revert_msg.contains("# Conflicts:")
            && !logged_revert_msg
                .lines()
                .any(|line| line.trim_start().starts_with('#')),
        "revert commit message must contain ZERO '#' lines: {logged_revert_msg}"
    );

    assert_git_fsck_clean(&main_repo);
    assert_zero_stray_wa_diff_files(&main_repo);
    assert_zero_stray_wa_diff_files(&linked_wt);
}

// =============================================================================
// 8. Rework Round 1 Regression — SEC-002 Registered-Root Separation &
//    Path / Symlink Containment Across WorkspaceRegistry, ReviewStore,
//    File Reader, Inline Edit Save Guard, Trash Validator & External Launcher
// =============================================================================

#[tokio::test]
async fn sec002_registered_root_isolation_and_path_containment_regression() {
    let tmp = TempDir::new().expect("tempdir");
    let app_support_dir = tmp.path().join("app-support");
    let db_path = app_support_dir.join("wa-diff.db");
    let ws_root = tmp.path().join("registered-workspace");
    let registered_repo = ws_root.join("repo-registered");
    let sibling_linked_wt = tmp.path().join("repo-registered-linked-wt");
    let unregistered_secret_dir = tmp.path().join("fake-ssh");
    let unregistered_repo = tmp.path().join("unregistered-repo");

    fs::create_dir_all(&ws_root).unwrap();
    fs::create_dir_all(&unregistered_secret_dir).unwrap();
    let secret_file = unregistered_secret_dir.join("id_ed25519");
    fs::write(&secret_file, "PRIVATE_KEY_DO_NOT_READ\n").unwrap();

    init_repo(&registered_repo);
    fs::write(registered_repo.join("README.md"), "# Registered\n").unwrap();
    run_git(&registered_repo, &["add", "README.md"]);
    commit_as(&registered_repo, "Outer", "outer@wa-diff.local", "init registered");

    run_git(
        &registered_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/linked",
            sibling_linked_wt.to_str().unwrap(),
        ],
    );

    init_repo(&unregistered_repo);
    fs::write(unregistered_repo.join("secret_repo.txt"), "unregistered\n").unwrap();
    run_git(&unregistered_repo, &["add", "secret_repo.txt"]);
    commit_as(&unregistered_repo, "Outer", "outer@wa-diff.local", "init unregistered");

    // Symlinks attempting to escape registered roots into unregistered host directories
    let ws_escape_dir_link = ws_root.join("escape-ssh-dir");
    symlink(&unregistered_secret_dir, &ws_escape_dir_link).unwrap();
    let repo_escape_file_link = registered_repo.join("escape_key_link");
    symlink(&secret_file, &repo_escape_file_link).unwrap();

    // Register ONLY `ws_root` in WorkspaceRegistry -> verify strict separation from unregistered dirs
    let executor = GitExecutor::new();
    let registry = WorkspaceRegistry::new(db_path.clone(), None).with_executor(executor.clone());
    let snap = registry
        .add_workspace_root(ws_root.to_str().unwrap(), Some("SEC002 Root".into()))
        .await
        .expect("register workspace");
    assert_eq!(snap.repos.len(), 1);
    assert_eq!(snap.repos[0].name, "repo-registered");
    assert_eq!(snap.repos[0].worktrees.len(), 2);

    // Reconstruct the exact registered-repo roots stored in SQLite (excluding app_support/wa-diff.db)
    let store = ReviewStore::open(&db_path).expect("open ReviewStore");
    let mut registered_roots: Vec<PathBuf> = store
        .list_workspaces()
        .unwrap()
        .into_iter()
        .map(|w| PathBuf::from(w.path))
        .collect();
    for repo in store.list_repos().unwrap() {
        registered_roots.push(PathBuf::from(&repo.root_path));
        if let Some(ref json) = repo.snapshot_json {
            let wts: Vec<wa_diff_lib::ipc::types::WorktreeSummary> =
                serde_json::from_str(json).expect("parse cached worktrees");
            for wt in wts {
                registered_roots.push(PathBuf::from(wt.path));
            }
        }
    }

    // Allowed registered paths resolve cleanly
    assert_eq!(
        canonicalize_inside_roots(&registered_repo, &registered_roots).unwrap(),
        fs::canonicalize(&registered_repo).unwrap()
    );
    assert_eq!(
        canonicalize_inside_roots(&sibling_linked_wt, &registered_roots).unwrap(),
        fs::canonicalize(&sibling_linked_wt).unwrap()
    );

    // Every unregistered host dir, unregistered repo, DB dir, and symlink escape is denied
    for forbidden in [
        unregistered_secret_dir.clone(),
        secret_file.clone(),
        unregistered_repo.clone(),
        app_support_dir.clone(),
        db_path.clone(),
        ws_escape_dir_link.clone(),
        ws_escape_dir_link.join("id_ed25519"),
        repo_escape_file_link.clone(),
        registered_repo.join("../../fake-ssh/id_ed25519"),
    ] {
        let err = canonicalize_inside_roots(&forbidden, &registered_roots)
            .expect_err(&format!("must reject forbidden path {}", forbidden.display()));
        assert_eq!(err.code, AppErrorCode::InvalidPath);
    }

    // Intra-worktree read_repo_file and open_inline_edit block traversal & symlink escapes
    assert_eq!(
        read_repo_file(&registered_repo, "../../fake-ssh/id_ed25519")
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        read_repo_file(&registered_repo, "escape_key_link")
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        open_inline_edit(&executor, &registered_repo, "../../fake-ssh/id_ed25519")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        open_inline_edit(&executor, &registered_repo, "escape_key_link")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::SymlinkReadOnly
    );

    // validate_trash_target rejects unregistered paths, symlinked parent escapes, DB dir, and roots
    for forbidden_trash in [
        secret_file.clone(),
        ws_escape_dir_link.join("id_ed25519"),
        db_path.clone(),
        ws_root.clone(),
    ] {
        let err = validate_trash_target(&forbidden_trash, &registered_roots)
            .expect_err(&format!("must reject trash target {}", forbidden_trash.display()));
        assert_eq!(err.code, AppErrorCode::InvalidPath);
    }
    // Scoped to the single worktree root (matching production `discard_untracked_path`),
    // trashing the repository root itself is also strictly rejected.
    let err_wt_root =
        validate_trash_target(&registered_repo, std::slice::from_ref(&registered_repo))
            .expect_err("must refuse trashing worktree root itself");
    assert_eq!(err_wt_root.code, AppErrorCode::InvalidPath);
    // In-root symlink itself passes lstat + parent realpath check WITHOUT dereferencing secret target
    let valid_link = validate_trash_target(&repo_escape_file_link, &registered_roots)
        .expect("in-root symlink itself is trashable");
    assert_eq!(
        valid_link,
        fs::canonicalize(&registered_repo)
            .unwrap()
            .join("escape_key_link")
    );

    // External tool launcher scoped to registered roots blocks unregistered secret & symlink escapes
    struct DenyLauncher;
    impl ProcessLauncher for DenyLauncher {
        fn spawn_detached(&self, inv: &LaunchInvocation) -> AppResult<()> {
            panic!("launcher must not be invoked for forbidden target: {inv:?}");
        }
    }
    let editors = detect_external_editors();
    for forbidden_open in [secret_file.clone(), ws_escape_dir_link.join("id_ed25519")] {
        let err = open_in_external_tool_with(
            "finder",
            &forbidden_open,
            None,
            &registered_roots,
            &editors,
            &DenyLauncher,
        )
        .expect_err("external open must deny out-of-root target");
        assert_eq!(err.code, AppErrorCode::InvalidPath);
    }

    // Host secret file outside registered roots remains completely intact
    assert_eq!(
        fs::read_to_string(&secret_file).unwrap(),
        "PRIVATE_KEY_DO_NOT_READ\n"
    );
}

// UX v2. Exercise the same OS-authorized selection boundary as the picker and
// Finder drop, leaving registration, Git discovery and SQLite fully live.
#[tokio::test]
async fn ux_v2_ac002_mixed_intake_is_single_use_bounded_and_atomic() {
    use wa_diff_lib::workspace::intake::{IntakeOutcome, IntakeParentChoice, IntakeRegistry};

    let dir = TempDir::new().unwrap();
    let base = dir.path().canonicalize().unwrap();
    let direct = base.join("direct");
    let parent = base.join("projects");
    let other = base.join("other");
    for path in [&direct, &parent.join("child"), &other.join("sub")] {
        init_repo(path);
        run_git(path, &["commit", "--allow-empty", "-m", "start"]);
    }
    run_git(&direct, &["worktree", "add", "--detach", "../linked"]);
    let file = base.join("plain.txt");
    fs::write(&file, b"text").unwrap();
    let invalid = base.join("broken");
    fs::create_dir(&invalid).unwrap();
    fs::write(invalid.join(".git"), "gitdir: ../missing\n").unwrap();
    let registry = WorkspaceRegistry::new(base.join("state.db"), None);
    let intake = IntakeRegistry::default();
    let issued = Utc::now();
    let preview = intake
        .intake(
            &registry,
            vec![
                direct.clone(),
                base.join("linked"),
                parent.clone(),
                other,
                file,
                invalid,
            ],
        )
        .await
        .unwrap();
    let IntakeOutcome::NeedsConfirmation {
        intake_token,
        expires_at,
        auto_committed_repo_ids,
        auto_committed_snapshot,
        parent_candidates,
        skipped_items,
    } = preview
    else {
        panic!("two parents require confirmation")
    };
    let expiry = chrono::DateTime::parse_from_rfc3339(&expires_at).unwrap();
    assert!(expiry >= issued + ChronoDuration::seconds(299));
    assert!(expiry <= Utc::now() + ChronoDuration::seconds(300));
    assert_eq!(auto_committed_repo_ids.len(), 1);
    let snapshot = auto_committed_snapshot.unwrap();
    assert_eq!(snapshot.repos.len(), 1);
    assert_eq!(snapshot.repos[0].worktrees.len(), 2);
    assert_eq!(parent_candidates.len(), 2);
    assert_eq!(parent_candidates[0].repos, [parent.join("child")]);
    assert_eq!(skipped_items.len(), 2);
    assert_eq!(skipped_items[0].reason, "不是文件夹");
    assert_eq!(skipped_items[1].reason, "仓库元数据无效");

    let root = |parent_index| IntakeParentChoice {
        parent_index,
        add_as_root: true,
        selected_repo_indices: None,
    };
    for token in ["", "unknown", &intake_token, &intake_token] {
        // The first valid token is consumed by the invalid second choice.
        let result = intake
            .confirm(&registry, token, vec![root(0), root(2)])
            .await;
        assert_eq!(result.unwrap_err().code, AppErrorCode::InvalidPath);
    }
    assert!(intake.cancel(&intake_token).is_err());
    let store = ReviewStore::open(registry.db_path()).unwrap();
    assert!(store.list_workspaces().unwrap().is_empty());
    assert_eq!(store.list_repos().unwrap().len(), 1);

    let mut tokens = vec![];
    for _ in 0..33 {
        let preview = intake
            .intake(&registry, vec![parent.clone()])
            .await
            .unwrap();
        let IntakeOutcome::NeedsConfirmation { intake_token, .. } = preview else {
            panic!("parent registration must wait for consent");
        };
        tokens.push(intake_token);
    }
    assert_eq!(tokens.iter().collect::<BTreeSet<_>>().len(), 33);
    assert_eq!(
        intake.cancel(&tokens[0]).unwrap_err().code,
        AppErrorCode::InvalidPath
    );
    intake.cancel(&tokens[1]).unwrap();
    let last = &tokens[32];
    let confirmed = intake
        .confirm(&registry, last, vec![root(0)])
        .await
        .unwrap();
    assert_eq!(confirmed.added_root_ids.len(), 1);
    assert_eq!(confirmed.snapshot.repos.len(), 2);
    for invalid in [&tokens[0], &tokens[1], last] {
        assert_eq!(
            intake
                .confirm(&registry, invalid, vec![root(0)])
                .await
                .unwrap_err()
                .code,
            AppErrorCode::InvalidPath
        );
    }
    for path in [&direct, &parent.join("child")] {
        assert_git_fsck_clean(path);
        assert!(run_git(path, &["status", "--porcelain"]).is_empty());
        assert_zero_stray_wa_diff_files(path);
    }
}

#[test]
fn ux_v2_ac011_discovery_30_apfs_five_runs_then_sorted_bfs_cap() {
    use wa_diff_lib::git::worktree::{
        discover_repos_under_root, discover_repos_under_root_bounded,
    };

    let dir = TempDir::new().unwrap();
    let base = dir.path().canonicalize().unwrap();
    let make = |index| base.join(format!("repo-{index:03}"));
    for index in (0..30).rev() {
        fs::create_dir_all(make(index)).unwrap();
        run_git(&make(index), &["init", "-q", "-b", "main"]);
    }
    let expected: Vec<_> = (0..30).map(make).collect();
    let mut samples = vec![];
    for _ in 0..5 {
        let start = Instant::now();
        let preview = discover_repos_under_root_bounded(&base).unwrap();
        samples.push(start.elapsed());
        assert_eq!(preview.repos, expected);
        assert!(!preview.truncated);
    }
    let p95 = samples.iter().max().unwrap(); // nearest rank, N=5
    println!("30 real repositories {samples:?}, p95 {p95:?}");
    assert!(*p95 <= Duration::from_millis(1500));

    // Create shallow and deep peers in reverse lexical order. A depth-first
    // traversal would incorrectly fill the cap under 000-nested first.
    for index in (30..99).rev() {
        fs::create_dir_all(make(index).join(".git")).unwrap();
    }
    let deep = base.join("000-nested");
    for name in ["z", "a"] {
        fs::create_dir_all(deep.join(name).join(".git")).unwrap();
    }
    fs::create_dir_all(base.join("dist/ignored/.git")).unwrap();
    symlink(&base, base.join("cycle")).unwrap();
    let mut expected: Vec<_> = (0..99).map(make).collect();
    expected.push(deep.join("a"));
    let preview = discover_repos_under_root_bounded(&base).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.repos, expected);
    assert_eq!(discover_repos_under_root(&base).unwrap(), expected);
}

#[tokio::test]
async fn ux_v2_ac006_untracked_dirs_are_index_aware_even_with_unchanged_files() {
    let dir = TempDir::new().unwrap();
    let repo = dir.path();
    init_repo(repo);
    fs::create_dir_all(repo.join("mixed/isolated")).unwrap();
    fs::write(repo.join("mixed/kept"), b"indexed").unwrap();
    run_git(repo, &["add", "."]);
    run_git(repo, &["commit", "-m", "tracked"]);
    fs::write(repo.join("mixed/isolated/new"), b"untracked").unwrap();
    fs::write(repo.join("mixed/loose"), b"untracked").unwrap();
    let original = run_git(repo, &["status", "--porcelain", "-uall"]);
    let bundle = get_worktree_diff(&GitExecutor::new(), None, repo, &DiffScope::Uncommitted)
        .await
        .unwrap();
    assert_eq!(bundle.untracked_dirs, ["mixed/isolated"]);
    assert_eq!(
        serde_json::to_value(&bundle).unwrap()["untrackedDirs"],
        serde_json::json!(["mixed/isolated"])
    );
    assert_eq!(run_git(repo, &["status", "--porcelain", "-uall"]), original);
    assert_git_fsck_clean(repo);
}

#[test]
fn ux_v2_ac009_existing_v1_database_preserves_every_column() {
    use rusqlite::{types::Value, Connection};

    fn dump(db: &Path) -> Vec<Vec<Value>> {
        let conn = Connection::open(db).unwrap();
        let mut rows = vec![];
        for table in [
            "workspaces",
            "repos",
            "viewed_states",
            "annotations",
            "preferences",
        ] {
            let mut stmt = conn
                .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
                .unwrap();
            let columns = stmt.column_count();
            let result = stmt
                .query_map([], |row| {
                    (0..columns)
                        .map(|i| row.get(i))
                        .collect::<rusqlite::Result<Vec<_>>>()
                })
                .unwrap();
            rows.extend(result.map(Result::unwrap));
        }
        rows
    }

    let dir = TempDir::new().unwrap();
    let db = dir.path().join("wa-diff.db");
    // Construct a pre-existing WAL database directly, without v2 write APIs.
    // Migration 1 is shared verbatim with the approved v1 release.
    let conn = Connection::open(&db).unwrap();
    assert_eq!(MIGRATIONS[0].version, 1);
    conn.execute_batch(MIGRATIONS[0].sql).unwrap();
    conn.execute_batch(
        "PRAGMA user_version=1;
         PRAGMA journal_mode=WAL;
         INSERT INTO workspaces VALUES ('ws','/old','旧项目','2026-12-26T01:20:30Z');
         INSERT INTO repos VALUES ('repo','/old/a/.git','a','/old/a','ws',0,'2026-12-26T01:20:30Z','[]');
         INSERT INTO viewed_states VALUES ('/old/a/.git','/old/a','uncommitted','lib.rs','abcd','viewed','2026-12-26T01:20:30Z');
         INSERT INTO annotations VALUES ('note','/old/a/.git','a','/old/a','a','main','uncommitted',
             'lib.rs','new',1,2,'fn main() {}','hash','**请检查**','outdated','2026-12-26T01:20:30Z','2026-12-26T01:20:31Z');
         INSERT INTO preferences VALUES ('default_editor_id','vscode','2026-12-26T01:20:30Z');
         INSERT INTO preferences VALUES ('excluded_repo_common_dirs','[\"/old/excluded/.git\"]','2026-12-26T01:20:30Z');",
    ).unwrap();
    drop(conn);
    let before = dump(&db);
    assert_eq!(before.len(), 6);
    for _ in 0..2 {
        let store = ReviewStore::open(&db).unwrap();
        assert_eq!(store.list_workspaces().unwrap()[0].label, "旧项目");
        assert_eq!(
            store.list_repos().unwrap()[0].root_id.as_deref(),
            Some("ws")
        );
        assert_eq!(
            store.list_viewed_states(None, None, None).unwrap()[0].status,
            "viewed"
        );
        assert_eq!(
            store.list_annotations(None, None).unwrap()[0].body_markdown,
            "**请检查**"
        );
        assert_eq!(
            store
                .get_preference("default_editor_id")
                .unwrap()
                .as_deref(),
            Some("vscode")
        );
        drop(store);
        assert_eq!(dump(&db), before);
        assert_eq!(
            fs::metadata(&db).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn ux_v2_ac002_ac010_webview_commands_and_minimum_privilege_contract() {
    let handlers = include_str!("../src/lib.rs")
        .split_once("tauri::generate_handler![")
        .unwrap()
        .1
        .split_once(']')
        .unwrap()
        .0
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|path| path.rsplit("::").next().unwrap())
        .collect::<BTreeSet<_>>();
    let retained = "
        get_diagnostics_snapshot get_memory_footprint detect_external_editors
        open_in_external_tool copy_to_clipboard run_bench_scan get_workspace_snapshot
        remove_workspace_root remove_repo refresh_workspace set_default_editor get_diff_file_blame
        get_worktree_diff load_oversized_file_diff set_file_viewed list_annotations create_annotation
        update_annotation delete_annotation export_annotations_markdown run_review_housekeeping
        stage_files unstage_files stage_hunk unstage_hunk commit_changes check_head_pushed
        discard_tracked_file discard_tracked_hunk discard_untracked_path revert_commit list_stashes
        stash_save stash_apply stash_pop stash_drop git_fetch git_pull git_push list_branches
        create_branch switch_branch delete_branch create_worktree remove_worktree abort_conflict
        get_commit_graph list_repo_files read_repo_file get_file_blame get_file_history
        get_line_history open_inline_edit save_inline_edit";
    let native = "pick_folders_for_intake confirm_workspace_intake cancel_workspace_intake pick_folder_for_relocate";
    let expected = retained
        .split_whitespace()
        .chain(native.split_whitespace())
        .collect::<BTreeSet<_>>();
    assert_eq!(handlers, expected);
    assert!(handlers.contains("get_diff_file_blame"));
    assert!(!handlers.contains("get_all_dirty_diff"));
    let menu = include_str!("../src/lib.rs");
    assert!(menu.contains(r#"item("toggle_dirty_filter", "仅看有改动", "Cmd+1")"#));
    assert!(!menu.contains("focus_inbox"));
    for raw in ["add_workspace_root", "add_repo_path", "relocate_repo"] {
        assert!(!handlers.contains(raw));
    }
    let acl: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(acl["permissions"], serde_json::json!(["core:default"]));
    let csp = config["app"]["security"]["csp"].as_str().unwrap();
    assert!(csp
        .split(';')
        .any(|rule| rule.trim() == "connect-src 'none'"));

    // The crate-private policy functions are independently exercised at runtime
    // by commands::tests. Also guard their use at the public IPC entry points.
    let worktree = include_str!("../src/commands/git_ops.rs")
        .split_once("pub async fn create_worktree(")
        .unwrap()
        .1;
    assert!(worktree.contains("validate_new_worktree_target(&state, &validated_repo, &new_path)?"));
    let scope = include_str!("../src/commands/mod.rs");
    assert!(scope.contains("Some(canonical_parent.as_path()) != canonical_repo_path.parent()"));
    assert!(scope.contains("canonical_parent.starts_with(root)"));
    let bench = include_str!("../src/commands/bench.rs");
    let scan = bench.split_once("async fn prepare_payload(").unwrap().1;
    assert!(
        scan.find("validate_bench_root(").unwrap()
            < scan.find("discover_repos_under_root(").unwrap()
    );
    assert!(scan.contains("state.git_executor()"));
    assert!(!scan.contains("GitExecutor::new()"));
    assert!(bench.contains("registered_workspace_roots(state)?.contains(&root)"));
    assert!(bench.contains("fs::canonicalize(path).ok().as_ref() == Some(&root)"));
}

// UX v3, TASK-007. These fixtures use the system Git and on-disk SQLite.
#[tokio::test]
async fn ux_v3_ac004_resolved_sides_and_detached_commit_metadata() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path();
    init_repo(repo);
    let executor = GitExecutor::new();
    let executor = &executor;
    let diff = |scope: DiffScope| async move {
        get_worktree_diff(executor, None, repo, &scope)
            .await
            .unwrap()
    };
    let unborn = diff(DiffScope::Uncommitted).await;
    assert_eq!((unborn.old_ref, unborn.new_ref), (None, None));
    fs::write(repo.join("源 code.txt"), "base\n").unwrap();
    run_git(repo, &["add", "."]);
    let root = commit_as(repo, "Root", "root@example.org", "init");
    run_git(repo, &["tag", "-a", "base", "-m", "annotated root"]);
    let first = diff(DiffScope::Commit { sha: "base".into() }).await;
    assert!(first.old_ref.is_none());
    assert_eq!(first.new_ref.as_ref(), Some(&root));
    assert!(first.commit_meta.unwrap().parents.is_empty());

    run_git(repo, &["switch", "-c", "side"]);
    fs::write(repo.join("side.txt"), "second parent\n").unwrap();
    run_git(repo, &["add", "."]);
    let side = commit_as(repo, "Side", "side@example.org", "side");
    run_git(repo, &["switch", "main"]);
    fs::write(repo.join("源 code.txt"), "first parent\n").unwrap();
    run_git(repo, &["add", "."]);
    let main = commit_as(repo, "Main", "main@example.org", "main");
    let branch = diff(DiffScope::BranchBase {
        base_ref: "side".into(),
    })
    .await;
    assert_eq!(branch.old_ref.as_ref(), Some(&root));
    assert_eq!(branch.new_ref.as_ref(), Some(&main));
    assert!(branch.commit_meta.is_none());

    run_git(
        repo,
        &[
            "merge",
            "--no-ff",
            "side",
            "-m",
            "合并分支",
            "-m",
            "说明 A\n说明 B",
        ],
    );
    run_git(repo, &["tag", "-a", "tip", "-m", "annotated merge"]);
    let head = run_git(repo, &["rev-parse", "HEAD"]).trim().to_owned();
    let current = diff(DiffScope::Uncommitted).await;
    assert_eq!(current.old_ref.as_ref(), Some(&head));
    assert!(current.new_ref.is_none() && current.commit_meta.is_none());
    let merged = diff(DiffScope::Commit { sha: "tip".into() }).await;
    assert_eq!(merged.old_ref.as_ref(), Some(&main));
    assert_eq!(merged.new_ref.as_ref(), Some(&head));
    assert_eq!(merged.files.len(), 1);
    assert_eq!(merged.files[0].path, "side.txt");
    let meta = serde_json::to_value(merged).unwrap()["commitMeta"].clone();
    assert_eq!(meta["parents"], serde_json::json!([main, side]));
    assert_eq!(meta["sha"], head);
    assert_eq!(
        meta["shortSha"],
        run_git(repo, &["rev-parse", "--short", "HEAD"]).trim()
    );
    assert_eq!(meta["subject"], "合并分支");
    assert_eq!(meta["body"], "说明 A\n说明 B");
    assert_eq!(meta["authorName"], "Outer Loop Tester");
    assert_eq!(meta["authorEmail"], "outer@wa-diff.local");
    assert_eq!(
        meta["timestamp"],
        run_git(repo, &["show", "-s", "--format=%at"])
            .trim()
            .parse::<i64>()
            .unwrap()
    );
    for scope in [
        DiffScope::Range {
            from_sha: "base".into(),
            to_sha: "tip".into(),
        },
        DiffScope::Refs {
            ref_a: "base".into(),
            ref_b: "tip".into(),
        },
    ] {
        let json = serde_json::to_value(diff(scope).await).unwrap();
        assert_eq!(json["oldRef"], root);
        assert_eq!(json["newRef"], head);
        assert!(json.get("commitMeta").is_none());
    }
    assert!(run_git(repo, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn ux_v3_ac006_blame_caps_apply_to_exact_side_before_git_blame() {
    use wa_diff_lib::git::blame::{get_diff_file_blame, get_file_blame};
    use wa_diff_lib::ipc::types::DiffBlameOutcome::*;
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("仓库 1");
    init_repo(&repo);
    let diag = Arc::new(wa_diff_lib::diagnostics::DiagnosticsService::new(
        tmp.path().join("logs"),
        tmp.path().join("db"),
    ));
    let executor = GitExecutor::new().with_diagnostics(diag.clone());
    fs::create_dir(repo.join("folder")).unwrap();
    fs::write(repo.join("folder/auto"), "a\n".repeat(5_000)).unwrap();
    fs::write(repo.join("manual"), format!("{}x", "a\r\n".repeat(5_000))).unwrap();
    fs::write(repo.join("limit"), "a\n".repeat(20_000)).unwrap();
    fs::write(repo.join("blocked"), format!("{}z", "a\n".repeat(20_000))).unwrap();
    fs::write(repo.join("huge"), vec![b'a'; 2_097_153]).unwrap();
    symlink("folder/auto", repo.join("link")).unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "sizes"]);
    run_git(&repo, &["tag", "-a", "pinned", "-m", "v1"]);
    let index = fs::read(repo.join(".git/index")).unwrap();
    for rev in [None, Some("pinned")] {
        for path in [
            ".git/config",
            "folder/.GiT/HEAD",
            "../file",
            "/tmp/elsewhere",
            "a\0b",
        ] {
            assert_eq!(
                get_file_blame(&executor, &repo, path, rev)
                    .await
                    .unwrap_err()
                    .code,
                AppErrorCode::InvalidPath
            );
            assert_eq!(
                get_diff_file_blame(&executor, &repo, path, rev, true)
                    .await
                    .unwrap_err()
                    .code,
                AppErrorCode::InvalidPath
            );
        }
        for path in ["folder", "link"] {
            assert_eq!(
                get_diff_file_blame(&executor, &repo, path, rev, true)
                    .await
                    .unwrap_err()
                    .code,
                AppErrorCode::InvalidPath
            );
        }
        for allow in [false, true] {
            let bytes = get_diff_file_blame(&executor, &repo, "huge", rev, allow)
                .await
                .unwrap();
            assert_eq!(
                serde_json::to_value(bytes).unwrap(),
                serde_json::json!({
                    "kind": "blocked_too_large", "lineCount": null, "byteSize": 2097153
                })
            );
            assert!(!diag
                .recent_commands()
                .iter()
                .any(|c| c.args.iter().any(|a| a == "blob" || a == "blame")));
        }
    }
    for rev in [None, Some("pinned")] {
        for allow in [true, false] {
            let lines = get_diff_file_blame(&executor, &repo, "blocked", rev, allow)
                .await
                .unwrap();
            assert!(matches!(
                lines,
                BlockedTooLarge {
                    line_count: Some(20_001),
                    byte_size: 40_001
                }
            ));
        }
        for (file, count) in [("manual", 5_001), ("limit", 20_000)] {
            let value = get_diff_file_blame(&executor, &repo, file, rev, false)
                .await
                .unwrap();
            assert!(matches!(value, NeedsManualLoad { line_count, .. } if line_count == count));
        }
        assert!(!diag
            .recent_commands()
            .iter()
            .any(|c| c.args.iter().any(|a| a == "blame")));
    }
    assert_eq!(
        get_diff_file_blame(&executor, &repo, "link", Some("unknown_rev"), false)
            .await
            .unwrap_err()
            .code,
        AppErrorCode::GitError
    );
    fs::write(repo.join("manual"), "now short\n").unwrap();
    for (path, rev, allow, expected) in [
        ("manual", None, false, 1),
        ("manual", Some("pinned"), true, 5_001),
        ("folder/auto", None, false, 5_000),
        ("limit", Some("pinned"), true, 20_000),
    ] {
        let value = get_diff_file_blame(&executor, &repo, path, rev, allow)
            .await
            .unwrap();
        assert!(matches!(value, Loaded { lines, .. } if lines.len() == expected));
    }
    assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
    assert_zero_stray_wa_diff_files(&repo);
}

#[tokio::test]
async fn ux_v3_ac006_uncached_five_runs_500_changed_lines() {
    use wa_diff_lib::git::blame::get_diff_file_blame;
    use wa_diff_lib::ipc::types::DiffBlameOutcome;
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path();
    init_repo(repo);
    let mut body = String::new();
    for n in 0..10 {
        for line in 0..50 {
            body.push_str(&format!("author {n} line {line}\nkeep {n} line {line}\n"));
        }
        fs::write(repo.join("bench"), &body).unwrap();
        run_git(repo, &["add", "bench"]);
        commit_as(
            repo,
            &format!("Author {n}"),
            &format!("{n}@example.org"),
            "segment",
        );
    }
    fs::write(repo.join("bench"), body.replace("author", "changed")).unwrap();
    let executor = GitExecutor::new();
    let mut times = vec![];
    for _ in 0..5 {
        let start = Instant::now();
        let result = get_diff_file_blame(&executor, repo, "bench", None, false)
            .await
            .unwrap();
        times.push(start.elapsed());
        let DiffBlameOutcome::Loaded { lines, .. } = result else {
            panic!("missing blame")
        };
        assert_eq!(lines.len(), 1_000);
        assert_eq!(lines.iter().filter(|l| l.is_uncommitted).count(), 500);
        assert_eq!(
            lines
                .iter()
                .filter(|l| !l.is_uncommitted)
                .map(|l| &l.author)
                .collect::<BTreeSet<_>>()
                .len(),
            10
        );
    }
    eprintln!("500 changed lines, 5 uncached calls: {times:?}");
    assert!(times.into_iter().max().unwrap() <= Duration::from_millis(800));
}

#[test]
fn ux_v3_ac007_unchanged_v2_schema_and_wal_rows_after_write() {
    use rusqlite::Connection;
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(include_bytes!("../src/store/migrations.rs"));
    // sha256 of a9634f1:src-tauri/src/store/migrations.rs (released v2).
    assert_eq!(
        format!("{hash:x}"),
        "412629765179eb98102a07b04b349941e97fce0f9108789b042767030cb23080"
    );
    let tmp = TempDir::new().unwrap();
    let db = tmp.path().join("wa-diff.db");
    let old = Connection::open(&db).unwrap();
    old.execute_batch(MIGRATIONS[0].sql).unwrap();
    old.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA user_version=1;
         INSERT INTO workspaces VALUES ('ws','/src','工作区','2026-12-20T01:00:00Z');
         INSERT INTO repos VALUES ('repo','/src/a/.git','a','/src/a','ws',0,'2026-12-20T01:00:00Z','[]');
         INSERT INTO viewed_states VALUES ('/src/a/.git','/src/a','uncommitted','a.md','abc','stale','2026-12-20T01:00:00Z');
         INSERT INTO annotations VALUES ('n','/src/a/.git','a','/src/a','a','main','uncommitted',
             'a.md','old',1,1,'abc','fixed','保留正文','open','2026-12-20T01:00:00Z','2026-12-20T01:00:00Z');
         INSERT INTO preferences VALUES ('default_editor_id','vscode','2026-12-20T01:00:00Z');",
    ).unwrap();
    let tables = [
        "workspaces",
        "repos",
        "viewed_states",
        "annotations",
        "preferences",
    ];
    for table in tables {
        old.execute_batch(&format!(
            "CREATE TEMP TABLE saved_{table} AS SELECT * FROM {table}"
        ))
        .unwrap();
    }
    let store = ReviewStore::open(&db).unwrap();
    assert_eq!(store.list_workspaces().unwrap()[0].label, "工作区");
    assert_eq!(
        store.list_repos().unwrap()[0].root_id.as_deref(),
        Some("ws")
    );
    assert_eq!(
        store.list_viewed_states(None, None, None).unwrap()[0].status,
        "stale"
    );
    assert_eq!(
        store.list_annotations(None, None).unwrap()[0].body_markdown,
        "保留正文"
    );
    assert_eq!(
        store
            .get_preference("default_editor_id")
            .unwrap()
            .as_deref(),
        Some("vscode")
    );
    store.set_preference("outer", "v3").unwrap();
    drop(store);
    let reopened = ReviewStore::open(&db).unwrap();
    assert_eq!(
        reopened.get_preference("outer").unwrap().as_deref(),
        Some("v3")
    );
    for table in tables {
        let lost: i64 = old.query_row(
            &format!("SELECT COUNT(*) FROM (SELECT * FROM saved_{table} EXCEPT SELECT * FROM {table})"),
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(lost, 0, "changed v2 data in {table}");
        let count: i64 = old
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, if table == "preferences" { 2 } else { 1 });
    }
    assert_eq!(
        old.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert_eq!(
        fs::metadata(&db).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

// The public command signature requires tauri::State. Run this supplemental case
// with cargo rustc --features tauri/test --test outer_loop_ac_regression -- --cfg ux_v3_ipc.
// Only the window runtime is substituted. Both command entry points, their
// registration checks, the review DB and the repository are real.
#[allow(unexpected_cfgs)]
mod ipc_boundary {
    #[cfg(ux_v3_ipc)]
    #[tokio::test]
    async fn ux_v3_ac006_unregistered_repository_rejected_by_both_commands() {
        use super::*;
        use tauri::Manager;
        use wa_diff_lib::commands::blame_history::{get_diff_file_blame, get_file_blame};
        let tmp = TempDir::new().unwrap();
        let mut state = wa_diff_lib::AppState::new_default();
        state.db_path = tmp.path().join("store/db");
        state.log_dir = tmp.path().join("logs");
        state.diagnostics = Arc::new(wa_diff_lib::diagnostics::DiagnosticsService::new(
            state.log_dir.clone(),
            state.db_path.clone(),
        ));
        let db = ReviewStore::open(&state.db_path).unwrap();
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let repo = tmp.path().join("repo-01");
        init_repo(&repo);
        fs::write(repo.join("file"), "line\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "tracked"]);
        let path = repo.to_str().unwrap().to_owned();
        for rev in [None, Some("HEAD".to_string())] {
            let error =
                get_diff_file_blame(app.state(), path.clone(), "file".into(), rev.clone(), true)
                    .await
                    .unwrap_err();
            assert_eq!(error.code, AppErrorCode::InvalidPath);
            let error = get_file_blame(app.state(), path.clone(), "file".into(), rev)
                .await
                .unwrap_err();
            assert_eq!(error.code, AppErrorCode::InvalidPath);
        }
        assert!(db.list_repos().unwrap().is_empty());
        assert!(app
            .state::<wa_diff_lib::AppState>()
            .diagnostics
            .recent_commands()
            .is_empty());
    }
}
