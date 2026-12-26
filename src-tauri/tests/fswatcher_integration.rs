use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::event::Flag;
use notify::{Event, EventKind};
use tempfile::tempdir;
use tokio::sync::broadcast;
use wa_diff_lib::watcher::{
    default_is_local_volume, should_ignore_path, FsWatcher, WorktreeWatchEvent,
    DEFAULT_DEBOUNCE_WINDOW,
};

fn run_git_sync(dir: &Path, args: &[&str]) {
    let output = StdCommand::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).expect("mkdir repo");
    run_git_sync(dir, &["init", "-b", "main"]);
    run_git_sync(dir, &["config", "user.name", "Test Owner"]);
    run_git_sync(dir, &["config", "user.email", "owner@example.com"]);
    run_git_sync(dir, &["config", "commit.gpgsign", "false"]);
    fs::create_dir_all(dir.join("src")).expect("mkdir src");
    fs::write(dir.join("src/app.rs"), "pub fn init() {}\n").expect("write app.rs");
    run_git_sync(dir, &["add", "--", "src/app.rs"]);
    run_git_sync(dir, &["commit", "-m", "init"]);
}

async fn drain_initial_events(rx: &mut broadcast::Receiver<WorktreeWatchEvent>, quiet_ms: u64) {
    // Allow macOS FSEvents stream startup & drain any setup events created right before watch().
    let deadline = Instant::now() + Duration::from_millis(quiet_ms);
    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        match tokio::time::timeout(remaining, rx.recv()).await {
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }
}

#[tokio::test]
async fn fsevents_ignores_node_modules_and_build_bursts_and_coalesces_tracked_bursts() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("apfs-repo");
    init_repo(&repo);

    // Pre-create ignored parent directories before attaching watcher so directory creation
    // itself cannot race with the burst test.
    for rel in [
        "node_modules/pkg",
        "target/debug",
        "dist",
        "build",
        ".venv/lib",
        ".git/objects/aa",
        ".git/logs",
    ] {
        fs::create_dir_all(repo.join(rel)).expect("mkdir ignored dir");
    }

    let canonical_repo = fs::canonicalize(&repo).expect("canon repo");
    assert!(
        default_is_local_volume(&canonical_repo),
        "temp APFS directory must be detected as a local volume"
    );

    let watcher = FsWatcher::new(None).expect("create FsWatcher");
    let mut rx = watcher.subscribe();
    let status = watcher
        .register_worktree(&repo)
        .expect("register local APFS worktree");

    assert!(status.is_local_volume);
    assert!(!status.manual_refresh_only);
    assert!(status.watching);
    assert_eq!(watcher.watched_count(), 1);

    // Let FSEvents initialize and drain any initial directory setup noise.
    drain_initial_events(&mut rx, 450).await;

    // 1. Burst writes inside ignored directories MUST emit zero watch events (`AC-017`).
    for idx in 0..25 {
        fs::write(
            repo.join(format!("node_modules/pkg/file_{idx}.js")),
            format!("module.exports = {idx};\n"),
        )
        .expect("write node_modules");
        fs::write(
            repo.join(format!("target/debug/out_{idx}.o")),
            format!("obj-{idx}"),
        )
        .expect("write target");
        fs::write(repo.join(format!("dist/chunk_{idx}.js")), "bundled")
            .expect("write dist");
        fs::write(repo.join(format!("build/gen_{idx}.txt")), "gen")
            .expect("write build");
        fs::write(repo.join(format!(".venv/lib/mod_{idx}.py")), "x = 1")
            .expect("write .venv");
    }
    fs::write(repo.join(".DS_Store"), "finder").expect("write .DS_Store");
    fs::write(repo.join(".git/objects/aa/deadbeef"), "obj").expect("write .git/objects");
    fs::write(repo.join(".git/logs/custom_log"), "log").expect("write .git/logs");

    let spurious = tokio::time::timeout(Duration::from_millis(650), rx.recv()).await;
    assert!(
        spurious.is_err(),
        "expected ZERO watcher events from ignored directory bursts, got: {:?}",
        spurious
    );

    // 2. Rapid burst in tracked source files coalesces across the 250 ms debounce window (`AC-017`).
    let burst_start = Instant::now();
    for idx in 0..20 {
        fs::write(
            repo.join(format!("src/burst_{idx}.rs")),
            format!("pub const N_{idx}: usize = {idx};\n"),
        )
        .expect("write tracked file");
    }

    let first_event = tokio::time::timeout(Duration::from_millis(1500), rx.recv())
        .await
        .expect("tracked burst must emit coalesced event within 1.5s")
        .expect("broadcast ok");
    let first_elapsed = burst_start.elapsed();

    assert!(
        first_elapsed >= Duration::from_millis(200),
        "event should wait for the 250 ms debounce window, arrived too early at {:?}",
        first_elapsed
    );

    match &first_event {
        WorktreeWatchEvent::Changed {
            worktree_path,
            changed_paths,
        } => {
            assert_eq!(worktree_path, &canonical_repo);
            assert!(
                !changed_paths.is_empty(),
                "coalesced event should include changed file paths"
            );
        }
        other => panic!("expected WorktreeWatchEvent::Changed, got {:?}", other),
    }

    // Collect any straggler events over the next 450 ms; 20 rapid writes must have coalesced tightly.
    let mut extra_events = Vec::new();
    let collect_until = Instant::now() + Duration::from_millis(450);
    loop {
        let now = Instant::now();
        if now >= collect_until {
            break;
        }
        match tokio::time::timeout(collect_until.saturating_duration_since(now), rx.recv()).await {
            Ok(Ok(ev)) => extra_events.push(ev),
            _ => break,
        }
    }

    let total_emitted = 1 + extra_events.len();
    assert!(
        total_emitted <= 2,
        "20 rapid tracked writes should coalesce across 250 ms into 1 event (max 2 under OS jitter), got {}",
        total_emitted
    );
}

#[tokio::test]
async fn synthetic_overflow_emits_single_coalesced_rescan_signal() {
    let tmp = tempdir().expect("tempdir");
    let repo_a = tmp.path().join("repo-a");
    let repo_b = tmp.path().join("repo-b");
    init_repo(&repo_a);
    init_repo(&repo_b);

    let watcher = FsWatcher::new(None).expect("create FsWatcher");
    let mut rx = watcher.subscribe();
    watcher.register_worktree(&repo_a).expect("watch repo_a");
    watcher.register_worktree(&repo_b).expect("watch repo_b");
    drain_initial_events(&mut rx, 400).await;

    // Inject a normal path change followed immediately by a burst of 5 global overflow/rescan events.
    watcher.handle_raw_event(Ok(Event::new(EventKind::Modify(
        notify::event::ModifyKind::Any,
    ))
    .add_path(repo_a.join("src/app.rs"))));

    for i in 0..5 {
        let overflow = Event::new(EventKind::Other)
            .set_flag(Flag::Rescan)
            .set_info(if i == 4 {
                "rescan: kernel dropped"
            } else {
                "rescan: user dropped"
            });
        watcher.handle_raw_event(Ok(overflow));
    }

    // Expect a SINGLE coalesced RescanAll event after the 250 ms debounce window.
    let ev = tokio::time::timeout(Duration::from_millis(1200), rx.recv())
        .await
        .expect("expected coalesced rescan event within 1.2s")
        .expect("broadcast ok");

    match ev {
        WorktreeWatchEvent::RescanAll { reason } => {
            assert!(
                reason.contains("rescan"),
                "expected rescan reason, got: {reason}"
            );
        }
        other => panic!("expected WorktreeWatchEvent::RescanAll, got {:?}", other),
    }

    // No duplicate overflow or superseded Changed events should follow.
    let followup = tokio::time::timeout(Duration::from_millis(450), rx.recv()).await;
    assert!(
        followup.is_err(),
        "overflow burst must coalesce into exactly ONE rescan event, got extra: {:?}",
        followup
    );

    // Also test a worktree-scoped overflow event emitting a single RescanWorktree.
    let canonical_a = fs::canonicalize(&repo_a).expect("canon repo_a");
    for _ in 0..3 {
        let scoped = Event::new(EventKind::Other)
            .set_flag(Flag::Rescan)
            .add_path(repo_a.clone());
        watcher.handle_raw_event(Ok(scoped));
    }

    let scoped_ev = tokio::time::timeout(Duration::from_millis(1200), rx.recv())
        .await
        .expect("expected scoped rescan event")
        .expect("broadcast ok");
    assert_eq!(
        scoped_ev,
        WorktreeWatchEvent::RescanWorktree {
            worktree_path: canonical_a,
            reason: "watcher rescan/overflow".to_string(),
        }
    );
}

#[tokio::test]
async fn non_local_volume_downgrades_to_manual_refresh_without_attaching_watcher() {
    let tmp = tempdir().expect("tempdir");
    let local_repo = tmp.path().join("local-apfs");
    let remote_repo = tmp.path().join("simulated-smb");
    init_repo(&local_repo);
    init_repo(&remote_repo);

    let canonical_local = fs::canonicalize(&local_repo).expect("canon local");
    let canonical_remote = fs::canonicalize(&remote_repo).expect("canon remote");
    let remote_marker = canonical_remote.clone();

    let volume_checker = Arc::new(move |path: &Path| !path.starts_with(&remote_marker));
    let watcher = FsWatcher::with_config(DEFAULT_DEBOUNCE_WINDOW, volume_checker, None)
        .expect("create FsWatcher with custom volume checker");
    let mut rx = watcher.subscribe();

    let local_status = watcher
        .register_worktree(&local_repo)
        .expect("register local repo");
    let remote_status = watcher
        .register_worktree(&remote_repo)
        .expect("register simulated non-local repo");

    assert!(local_status.is_local_volume);
    assert!(!local_status.manual_refresh_only);
    assert!(local_status.watching);

    assert!(!remote_status.is_local_volume);
    assert!(remote_status.manual_refresh_only);
    assert!(!remote_status.watching);

    // Only the local repo counts as actively watched (`FR-009`, `AC-017`).
    assert_eq!(watcher.watched_count(), 1);
    assert_eq!(watcher.all_statuses().len(), 2);
    assert_eq!(
        watcher.status_for(&remote_repo).expect("remote status"),
        remote_status
    );

    drain_initial_events(&mut rx, 400).await;

    // Writes inside the non-local repo must emit ZERO watcher events.
    fs::write(remote_repo.join("src/app.rs"), "pub fn remote_edit() {}\n")
        .expect("edit remote repo");
    let remote_ev = tokio::time::timeout(Duration::from_millis(600), rx.recv()).await;
    assert!(
        remote_ev.is_err(),
        "non-local manual-refresh repo must never emit FSEvents notifications, got: {:?}",
        remote_ev
    );

    // Writes inside the local APFS repo continue triggering coalesced notifications normally.
    fs::write(local_repo.join("src/app.rs"), "pub fn local_edit() {}\n")
        .expect("edit local repo");
    let local_ev = tokio::time::timeout(Duration::from_millis(1500), rx.recv())
        .await
        .expect("local repo edit must emit event")
        .expect("broadcast ok");
    match local_ev {
        WorktreeWatchEvent::Changed { worktree_path, .. } => {
            assert_eq!(worktree_path, canonical_local);
        }
        other => panic!("expected Changed for local repo, got {:?}", other),
    }

    // Verify iCloud Drive path detection in default_is_local_volume and ignore path helper.
    assert!(!default_is_local_volume(&PathBuf::from(
        "/Users/lim/Library/Mobile Documents/com~apple~CloudDocs/my-repo"
    )));
    assert!(should_ignore_path(Path::new(
        "/repo/.git/objects/12/abcdef"
    )));
    assert!(should_ignore_path(Path::new("/repo/.git/logs/HEAD")));
    assert!(should_ignore_path(Path::new("/repo/node_modules/a/b.js")));
    assert!(!should_ignore_path(Path::new("/repo/.git/HEAD")));
}

#[tokio::test]
async fn linked_worktree_git_metadata_change_notifies_and_unregister_stops_events() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("main-repo");
    let linked_wt = tmp.path().join("linked-wt");
    init_repo(&main_repo);
    run_git_sync(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/watched-wt",
            linked_wt.to_str().unwrap(),
        ],
    );

    let canonical_wt = fs::canonicalize(&linked_wt).expect("canon linked wt");
    let watcher = FsWatcher::new(None).expect("create FsWatcher");
    let mut rx = watcher.subscribe();
    let status = watcher
        .register_worktree(&linked_wt)
        .expect("register linked wt");
    assert!(status.watching);
    assert_eq!(watcher.watched_count(), 1);

    drain_initial_events(&mut rx, 450).await;

    // External git branch checkout inside linked worktree mutates `.git/worktrees/<name>/HEAD`.
    run_git_sync(&linked_wt, &["checkout", "-b", "feat/renamed-wt"]);

    let ev = tokio::time::timeout(Duration::from_millis(1500), rx.recv())
        .await
        .expect("linked worktree git metadata update must emit event")
        .expect("broadcast ok");
    match ev {
        WorktreeWatchEvent::Changed { worktree_path, .. } => {
            assert_eq!(worktree_path, canonical_wt);
        }
        other => panic!("expected Changed for linked worktree, got {:?}", other),
    }

    // Unregistering stops further event delivery for that worktree.
    watcher
        .unregister_worktree(&linked_wt)
        .expect("unregister linked wt");
    assert_eq!(watcher.watched_count(), 0);
    drain_initial_events(&mut rx, 350).await;

    fs::write(linked_wt.join("src/after_unwatch.rs"), "pub const X: u8 = 1;\n")
        .expect("write after unwatch");
    let after = tokio::time::timeout(Duration::from_millis(600), rx.recv()).await;
    assert!(
        after.is_err(),
        "unregistered worktree must not emit further events, got: {:?}",
        after
    );
}
