use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use tempfile::tempdir;

use wa_diff_lib::ipc::types::{
    AppErrorCode, ConflictKind, CreateAnnotationInput, ViewedRecord,
};
use wa_diff_lib::store::ReviewStore;
use wa_diff_lib::watcher::FsWatcher;
use wa_diff_lib::workspace::WorkspaceRegistry;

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
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn run_git_allow_fail(dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git")
}

fn init_commit_repo(dir: &Path, initial_file: &str, content: &str) {
    fs::create_dir_all(dir).expect("mkdir repo");
    run_git(dir, &["init", "-b", "main"]);
    run_git(dir, &["config", "user.name", "Test Owner"]);
    run_git(dir, &["config", "user.email", "owner@example.test"]);
    fs::write(dir.join(initial_file), content).expect("write initial file");
    run_git(dir, &["add", initial_file]);
    run_git(dir, &["commit", "-m", "initial commit"]);
}

#[tokio::test]
async fn workspace_root_scan_discovers_repos_linked_worktrees_skips_ignored_and_hydrates_notes() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");
    let ws_root = tmp.path().join("workspace");
    fs::create_dir_all(&ws_root).expect("mkdir ws_root");

    // Repo A with bare remote (for ahead/behind), dirty files, and two linked worktrees (branch + detached)
    let bare_remote = tmp.path().join("remotes").join("alpha.git");
    fs::create_dir_all(&bare_remote).expect("mkdir remote");
    run_git(&bare_remote, &["init", "--bare", "-b", "main"]);

    let repo_a = ws_root.join("alpha");
    init_commit_repo(&repo_a, "src.rs", "fn main() {\n    println!(\"v1\");\n}\n");
    run_git(
        &repo_a,
        &["remote", "add", "origin", bare_remote.to_str().unwrap()],
    );
    run_git(&repo_a, &["push", "-u", "origin", "main"]);

    // Make main ahead by 1 commit relative to origin/main
    fs::write(
        repo_a.join("src.rs"),
        "fn main() {\n    println!(\"v2\");\n}\n",
    )
    .unwrap();
    run_git(&repo_a, &["add", "src.rs"]);
    run_git(&repo_a, &["commit", "-m", "local ahead commit"]);

    // Dirty uncommitted changes on main (1 modified tracked + 1 untracked)
    fs::write(
        repo_a.join("src.rs"),
        "fn main() {\n    println!(\"v2\");\n    println!(\"dirty line\");\n}\n",
    )
    .unwrap();
    fs::write(repo_a.join("untracked.txt"), "brand new\n").unwrap();

    // Linked worktree 1 on a named branch inside workspace root
    let wt_feat = ws_root.join("alpha-wt-feat");
    run_git(
        &repo_a,
        &["worktree", "add", "-b", "feat/radar", wt_feat.to_str().unwrap()],
    );
    fs::write(wt_feat.join("feat.ts"), "export const x = 1;\n").unwrap();

    // Linked worktree 2 in detached HEAD state outside workspace root (still discovered via list_worktrees)
    let wt_detached = tmp.path().join("external-worktrees").join("alpha-wt-detached");
    fs::create_dir_all(wt_detached.parent().unwrap()).unwrap();
    run_git(
        &repo_a,
        &["worktree", "add", "--detach", wt_detached.to_str().unwrap(), "HEAD"],
    );

    // Repo B clean nested inside a team folder
    let repo_b = ws_root.join("services").join("beta");
    init_commit_repo(&repo_b, "README.md", "# Beta\n");

    // Fake repos inside skipped directories MUST NOT be discovered (`FR-001`)
    for ignored_parent in ["node_modules/dep-repo", "target/build-repo", "dist/out-repo", ".venv/pkg-repo"] {
        let ignored_repo = ws_root.join(ignored_parent);
        init_commit_repo(&ignored_repo, "ignored.txt", "skip me\n");
    }

    let registry = WorkspaceRegistry::new(db_path.clone(), None);
    let snap = registry
        .add_workspace_root(ws_root.to_str().unwrap(), Some("Main Code".to_string()))
        .await
        .expect("add_workspace_root");

    assert_eq!(snap.roots.len(), 1);
    assert_eq!(snap.roots[0].label, "Main Code");
    assert_eq!(
        snap.repos.len(),
        2,
        "only alpha and beta should be discovered; node_modules/target/dist/.venv must be skipped"
    );

    let alpha = snap.repos.iter().find(|r| r.name == "alpha").expect("alpha repo");
    assert!(!alpha.missing_on_disk);
    assert_eq!(
        alpha.worktrees.len(),
        3,
        "alpha should group main + named linked worktree + external detached worktree"
    );

    let main_wt = alpha.worktrees.iter().find(|w| w.is_main).expect("main wt");
    assert_eq!(main_wt.branch.as_deref(), Some("main"));
    assert_eq!(main_wt.ahead, 1);
    assert_eq!(main_wt.behind, 0);
    assert_eq!(main_wt.dirty_file_count, 2);
    assert_eq!(main_wt.unstaged_count, 1);
    assert_eq!(main_wt.untracked_count, 1);
    assert_eq!(main_wt.insertions, 1);
    assert!(main_wt.is_local_volume);
    assert!(!main_wt.manual_refresh_only);

    let feat_wt = alpha
        .worktrees
        .iter()
        .find(|w| w.branch.as_deref() == Some("feat/radar"))
        .expect("feat linked wt");
    assert!(!feat_wt.is_main);
    assert_eq!(feat_wt.dirty_file_count, 1);
    assert_eq!(feat_wt.untracked_count, 1);

    let det_wt = alpha
        .worktrees
        .iter()
        .find(|w| w.detached)
        .expect("detached linked wt");
    assert!(!det_wt.is_main);
    assert_eq!(det_wt.branch, None);
    assert!(det_wt.head_short_sha.as_ref().is_some_and(|s| s.len() == 7));

    // Seed open + outdated annotations in ReviewStore and verify hydration + cold-start cache
    let store = ReviewStore::open(&db_path).expect("open store");
    let open_note = store
        .create_annotation(
            &CreateAnnotationInput {
                repo_common_git_dir: alpha.common_git_dir.clone(),
                repo_name: "alpha".to_string(),
                worktree_path: main_wt.path.clone(),
                worktree_name: main_wt.name.clone(),
                branch_or_sha: "main".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "src.rs".to_string(),
                side: "new".to_string(),
                start_line: 2,
                end_line: 3,
                snippet_text: "println!(\"dirty line\");".to_string(),
                body_markdown: "Please use tracing".to_string(),
            },
            None,
        )
        .expect("create open note");
    let outdated_note = store
        .create_annotation(
            &CreateAnnotationInput {
                repo_common_git_dir: alpha.common_git_dir.clone(),
                repo_name: "alpha".to_string(),
                worktree_path: feat_wt.path.clone(),
                worktree_name: feat_wt.name.clone(),
                branch_or_sha: "feat/radar".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "feat.ts".to_string(),
                side: "new".to_string(),
                start_line: 1,
                end_line: 1,
                snippet_text: "export const x = 1;".to_string(),
                body_markdown: "Old comment".to_string(),
            },
            None,
        )
        .expect("create outdated note");
    store
        .mark_annotation_outdated(&outdated_note.id)
        .expect("mark outdated");
    assert_eq!(open_note.status, "open");

    // Cold-start cached snapshot immediately hydrates cached repos + fresh note counts
    let cached = registry
        .load_cached_snapshot()
        .expect("load_cached_snapshot");
    let cached_alpha = cached.repos.iter().find(|r| r.name == "alpha").unwrap();
    let cached_main = cached_alpha.worktrees.iter().find(|w| w.is_main).unwrap();
    let cached_feat = cached_alpha
        .worktrees
        .iter()
        .find(|w| w.branch.as_deref() == Some("feat/radar"))
        .unwrap();
    assert_eq!(cached_main.open_note_count, 1);
    assert_eq!(cached_main.outdated_note_count, 0);
    assert_eq!(cached_feat.open_note_count, 0);
    assert_eq!(cached_feat.outdated_note_count, 1);

    // Incremental single-worktree refresh updates dirty count after external edit
    fs::write(wt_feat.join("another.ts"), "export const y = 2;\n").unwrap();
    let refreshed_wt = registry
        .refresh_single_worktree(&wt_feat)
        .await
        .expect("refresh_single_worktree")
        .expect("worktree matched");
    assert_eq!(refreshed_wt.dirty_file_count, 2);
    assert_eq!(refreshed_wt.outdated_note_count, 1);

    // BR-005 cleanliness check: target repos pass git fsck with zero stray wa-diff files
    run_git(&repo_a, &["fsck", "--no-progress"]);
    run_git(&repo_b, &["fsck", "--no-progress"]);
}

#[tokio::test]
async fn missing_on_disk_and_relocate_atomically_cascade_viewed_and_annotations() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");

    let original_dir = tmp.path().join("active").join("gamma");
    init_commit_repo(&original_dir, "lib.rs", "pub fn answer() -> i32 { 42 }\n");
    fs::write(original_dir.join("lib.rs"), "pub fn answer() -> i32 { 43 }\n").unwrap();

    let registry = WorkspaceRegistry::new(db_path.clone(), None);
    let snap1 = registry
        .add_repo_path(original_dir.to_str().unwrap())
        .await
        .expect("add_repo_path");
    assert_eq!(snap1.repos.len(), 1);
    let repo_id = snap1.repos[0].id.clone();
    let old_common_git = snap1.repos[0].common_git_dir.clone();
    let old_root_path = snap1.repos[0].root_path.clone();

    // Seed viewed_states and annotations tied to the original path
    let store = ReviewStore::open(&db_path).expect("open store");
    store
        .upsert_viewed_state(&ViewedRecord {
            repo_common_git_dir: old_common_git.clone(),
            worktree_path: old_root_path.clone(),
            scope_key: "uncommitted".to_string(),
            file_path: "lib.rs".to_string(),
            diff_sha256: "deadbeef".to_string(),
            status: "viewed".to_string(),
            updated_at: Utc::now().to_rfc3339(),
        })
        .expect("seed viewed");
    store
        .create_annotation(
            &CreateAnnotationInput {
                repo_common_git_dir: old_common_git.clone(),
                repo_name: "gamma".to_string(),
                worktree_path: old_root_path.clone(),
                worktree_name: "gamma".to_string(),
                branch_or_sha: "main".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "lib.rs".to_string(),
                side: "new".to_string(),
                start_line: 1,
                end_line: 1,
                snippet_text: "pub fn answer() -> i32 { 43 }".to_string(),
                body_markdown: "Verify constant".to_string(),
            },
            None,
        )
        .expect("seed annotation");

    // Move the repository on disk to simulate external directory move
    let moved_dir = tmp.path().join("archived").join("gamma-moved");
    fs::create_dir_all(moved_dir.parent().unwrap()).unwrap();
    fs::rename(&original_dir, &moved_dir).expect("move repo on disk");

    // Rescan marks repository and its cached worktree as Missing on Disk
    let missing_snap = registry.scan_workspace().await.expect("scan missing");
    assert_eq!(missing_snap.repos.len(), 1);
    assert!(missing_snap.repos[0].missing_on_disk);
    assert!(missing_snap.repos[0].worktrees[0].missing_on_disk);
    assert_eq!(missing_snap.repos[0].worktrees[0].open_note_count, 1);

    // Relocate to a non-existent path returns RepoMissing without corrupting state
    let bad_err = registry
        .relocate_repo(&repo_id, "/nonexistent/wa-diff/path")
        .await
        .expect_err("nonexistent relocate must fail");
    assert_eq!(bad_err.code, AppErrorCode::RepoMissing);

    // Relocate atomically to the moved path
    let relocated_snap = registry
        .relocate_repo(&repo_id, moved_dir.to_str().unwrap())
        .await
        .expect("relocate_repo");
    assert_eq!(relocated_snap.repos.len(), 1);
    let relocated = &relocated_snap.repos[0];
    assert_eq!(relocated.id, repo_id);
    assert!(!relocated.missing_on_disk);
    assert_eq!(relocated.name, "gamma-moved");
    assert_eq!(relocated.worktrees.len(), 1);
    assert!(!relocated.worktrees[0].missing_on_disk);
    assert_eq!(relocated.worktrees[0].dirty_file_count, 1);
    assert_eq!(
        relocated.worktrees[0].open_note_count, 1,
        "cascaded open annotation must remain attached after Relocate"
    );

    // Verify SQLite cascade left zero orphans at old_common_git and moved both tables atomically
    let canon_moved_root = fs::canonicalize(&moved_dir).unwrap().display().to_string();
    let canon_moved_git = fs::canonicalize(moved_dir.join(".git"))
        .unwrap()
        .display()
        .to_string();

    assert!(store
        .list_viewed_states(Some(&old_common_git), None, None)
        .unwrap()
        .is_empty());
    assert!(store
        .list_annotations_for_repo(&old_common_git)
        .unwrap()
        .is_empty());

    let new_viewed = store
        .list_viewed_states(Some(&canon_moved_git), None, None)
        .unwrap();
    assert_eq!(new_viewed.len(), 1);
    assert_eq!(new_viewed[0].worktree_path, canon_moved_root);
    assert_eq!(new_viewed[0].status, "viewed");

    let new_notes = store.list_annotations_for_repo(&canon_moved_git).unwrap();
    assert_eq!(new_notes.len(), 1);
    assert_eq!(new_notes[0].worktree_path, canon_moved_root);
    assert_eq!(new_notes[0].body_markdown, "Verify constant");
}

#[tokio::test]
async fn linked_worktree_conflict_detection_and_ready_to_complete_transition() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");
    let repo_dir = tmp.path().join("conflict-repo");
    init_commit_repo(&repo_dir, "shared.txt", "line 1\nbase value\nline 3\n");

    // Branch A commit on main
    fs::write(repo_dir.join("shared.txt"), "line 1\nmain change\nline 3\n").unwrap();
    run_git(&repo_dir, &["add", "shared.txt"]);
    run_git(&repo_dir, &["commit", "-m", "main edit"]);

    // Linked worktree created from initial parent commit with conflicting edit
    let wt_conflict = tmp.path().join("conflict-wt");
    run_git(
        &repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "feat/conflict",
            wt_conflict.to_str().unwrap(),
            "HEAD~1",
        ],
    );
    fs::write(
        wt_conflict.join("shared.txt"),
        "line 1\nfeature change\nline 3\n",
    )
    .unwrap();
    run_git(&wt_conflict, &["add", "shared.txt"]);
    run_git(&wt_conflict, &["commit", "-m", "feature edit"]);

    // Trigger real merge conflict inside the linked worktree
    let merge_out = run_git_allow_fail(&wt_conflict, &["merge", "main"]);
    assert!(
        !merge_out.status.success(),
        "expected merge conflict in linked worktree"
    );

    let registry = WorkspaceRegistry::new(db_path, None);
    let snap_conflicted = registry
        .add_repo_path(repo_dir.to_str().unwrap())
        .await
        .expect("scan conflicted repo");
    let repo = &snap_conflicted.repos[0];
    let main_wt = repo.worktrees.iter().find(|w| w.is_main).unwrap();
    let linked_wt = repo.worktrees.iter().find(|w| !w.is_main).unwrap();

    assert_eq!(main_wt.conflict_state.kind, ConflictKind::None);
    assert_eq!(linked_wt.conflict_state.kind, ConflictKind::Merge);
    assert_eq!(
        linked_wt.conflict_state.conflicted_files,
        vec!["shared.txt"]
    );
    assert!(!linked_wt.conflict_state.ready_to_complete);
    assert!(linked_wt.conflict_state.can_abort);

    // Resolve and stage conflict externally -> transitions to Ready to Complete with MERGE_MSG
    fs::write(
        wt_conflict.join("shared.txt"),
        "line 1\nresolved value\nline 3\n",
    )
    .unwrap();
    run_git(&wt_conflict, &["add", "shared.txt"]);

    let snap_ready = registry.scan_workspace().await.expect("scan resolved");
    let linked_ready = snap_ready.repos[0]
        .worktrees
        .iter()
        .find(|w| !w.is_main)
        .unwrap();
    assert_eq!(linked_ready.conflict_state.kind, ConflictKind::Merge);
    assert!(linked_ready.conflict_state.conflicted_files.is_empty());
    assert!(linked_ready.conflict_state.ready_to_complete);
    assert!(linked_ready.conflict_state.can_abort);
    assert!(
        linked_ready
            .conflict_state
            .prepared_message
            .as_deref()
            .is_some_and(|m| m.contains("Merge branch 'main'")),
        "expected MERGE_MSG to populate prepared_message, got: {:?}",
        linked_ready.conflict_state.prepared_message
    );
}

#[tokio::test]
async fn non_local_volume_sets_manual_refresh_and_skips_fswatcher_plus_default_editor_persists() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");

    let local_repo = tmp.path().join("local-repo");
    let remote_mount_repo = tmp.path().join("smb-mount").join("network-repo");
    // Also test a real macOS cloud-synced path heuristic (no mock needed)
    let cloud_repo = tmp
        .path()
        .join("Library")
        .join("CloudStorage")
        .join("Dropbox")
        .join("cloud-repo");

    init_commit_repo(&local_repo, "a.rs", "fn a() {}\n");
    init_commit_repo(&remote_mount_repo, "b.rs", "fn b() {}\n");
    init_commit_repo(&cloud_repo, "c.rs", "fn c() {}\n");

    let remote_canon = fs::canonicalize(&remote_mount_repo).unwrap();
    let checker_remote = remote_canon.clone();
    let volume_checker: Arc<dyn Fn(&Path) -> bool + Send + Sync> = Arc::new(move |p: &Path| {
        if p.starts_with(&checker_remote) {
            return false;
        }
        wa_diff_lib::os::volume::is_local_volume(p)
    });

    let registry = WorkspaceRegistry::new(db_path.clone(), None)
        .with_volume_checker(Arc::clone(&volume_checker));

    registry
        .add_repo_path(local_repo.to_str().unwrap())
        .await
        .expect("add local");
    registry
        .add_repo_path(remote_mount_repo.to_str().unwrap())
        .await
        .expect("add remote");
    let snap = registry
        .add_repo_path(cloud_repo.to_str().unwrap())
        .await
        .expect("add cloud");

    let local_wt = snap
        .repos
        .iter()
        .find(|r| r.name == "local-repo")
        .unwrap()
        .worktrees[0]
        .clone();
    let remote_wt = snap
        .repos
        .iter()
        .find(|r| r.name == "network-repo")
        .unwrap()
        .worktrees[0]
        .clone();
    let cloud_wt = snap
        .repos
        .iter()
        .find(|r| r.name == "cloud-repo")
        .unwrap()
        .worktrees[0]
        .clone();

    assert!(local_wt.is_local_volume);
    assert!(!local_wt.manual_refresh_only);

    assert!(!remote_wt.is_local_volume);
    assert!(remote_wt.manual_refresh_only);

    assert!(!cloud_wt.is_local_volume);
    assert!(cloud_wt.manual_refresh_only);

    // Verify FsWatcher with the same locality checker only actively watches the local APFS repo
    let watcher =
        FsWatcher::with_config(Duration::from_millis(50), volume_checker, None).expect("watcher");
    for wt in [&local_wt, &remote_wt, &cloud_wt] {
        let _ = watcher.register_worktree(Path::new(&wt.path)).unwrap();
    }
    assert_eq!(
        watcher.watched_count(),
        1,
        "only local APFS repo should have an active FSEvents watcher"
    );
    assert!(watcher
        .status_for(Path::new(&remote_wt.path))
        .unwrap()
        .manual_refresh_only);
    assert!(watcher
        .status_for(Path::new(&cloud_wt.path))
        .unwrap()
        .manual_refresh_only);

    // Default external editor persistence (`FR-021`)
    assert_eq!(snap.default_editor_id, None);
    registry
        .set_default_editor("intellij-idea")
        .expect("set default editor");

    // Reopen fresh WorkspaceRegistry instance against same SQLite DB to prove durability
    let reopened = WorkspaceRegistry::new(db_path, None);
    let cached = reopened.load_cached_snapshot().expect("reopen cached");
    assert_eq!(cached.default_editor_id.as_deref(), Some("intellij-idea"));

    reopened
        .set_default_editor("vscode")
        .expect("update default editor");
    let refreshed = reopened.scan_workspace().await.expect("reopen scan");
    assert_eq!(refreshed.default_editor_id.as_deref(), Some("vscode"));
}

#[tokio::test]
async fn remove_repo_and_remove_workspace_root_behave_cleanly() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");
    let root_dir = tmp.path().join("code-root");
    let repo_one = root_dir.join("one");
    let repo_two = root_dir.join("two");
    let standalone = tmp.path().join("standalone-repo");

    init_commit_repo(&repo_one, "a.txt", "a\n");
    init_commit_repo(&repo_two, "b.txt", "b\n");
    init_commit_repo(&standalone, "c.txt", "c\n");

    let registry = WorkspaceRegistry::new(db_path, None);
    registry
        .add_workspace_root(root_dir.to_str().unwrap(), Some("Root".into()))
        .await
        .expect("add root");
    let snap = registry
        .add_repo_path(standalone.to_str().unwrap())
        .await
        .expect("add standalone");
    assert_eq!(snap.repos.len(), 3);

    // Removing a repo discovered inside a root excludes it from subsequent root scans
    let one_id = snap.repos.iter().find(|r| r.name == "one").unwrap().id.clone();
    let after_rm_one = registry.remove_repo(&one_id).await.expect("remove one");
    assert_eq!(after_rm_one.repos.len(), 2);
    assert!(after_rm_one.repos.iter().all(|r| r.name != "one"));

    // Explicitly re-adding un-excludes it
    let after_readd = registry
        .add_repo_path(repo_one.to_str().unwrap())
        .await
        .expect("readd one");
    assert_eq!(after_readd.repos.len(), 3);

    // Removing the workspace root removes root-scoped repos while preserving standalone repos
    let root_id = after_readd.roots[0].id.clone();
    let after_rm_root = registry
        .remove_workspace_root(&root_id)
        .await
        .expect("remove root");
    assert!(after_rm_root.roots.is_empty());
    let remaining_names: Vec<&str> = after_rm_root.repos.iter().map(|r| r.name.as_str()).collect();
    assert!(
        remaining_names.contains(&"standalone-repo"),
        "standalone repo must survive workspace root removal; got {remaining_names:?}"
    );
    assert!(
        !remaining_names.contains(&"two"),
        "root-discovered repo 'two' should be removed with root; got {remaining_names:?}"
    );

    // Unused PathBuf import guard check
    let _p: PathBuf = standalone;
}
