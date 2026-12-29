use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::Instant;

use tempfile::tempdir;
use wa_diff_lib::git::worktree::{
    discover_repos_under_root, discover_repos_under_root_bounded, is_git_worktree_root,
};
use wa_diff_lib::ipc::types::AppErrorCode;
use wa_diff_lib::workspace::intake::{IntakeOutcome, IntakeParentChoice, IntakeRegistry};
use wa_diff_lib::workspace::WorkspaceRegistry;

fn init(path: PathBuf) -> PathBuf {
    fs::create_dir_all(&path).unwrap();
    assert!(Command::new("git")
        .current_dir(&path)
        .args(["init", "-q", "-b", "main"])
        .status()
        .unwrap()
        .success());
    path.canonicalize().unwrap()
}

fn choice(index: usize) -> IntakeParentChoice {
    IntakeParentChoice {
        parent_index: 0,
        add_as_root: false,
        selected_repo_indices: Some(vec![index]),
    }
}

#[tokio::test]
async fn picker_and_drop_share_selection_contract() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    let registry = WorkspaceRegistry::new(base.join("store.db"), None);
    let intake = IntakeRegistry::default();
    let repo = init(base.join("direct"));
    init(repo.join("nested"));
    let parent = base.join("parent");
    init(parent.join("a"));
    init(parent.join("b"));
    let file = base.join("file");
    fs::write(&file, "file").unwrap();
    let invalid = base.join("invalid");
    fs::create_dir(&invalid).unwrap();
    fs::write(invalid.join(".git"), "gitdir: ../does-not-exist").unwrap();
    assert!(!is_git_worktree_root(&invalid));
    let empty = base.join("empty");
    fs::create_dir(&empty).unwrap();
    let result = intake
        .intake(&registry, vec![empty, invalid.clone(), file.clone()])
        .await
        .unwrap();
    assert!(matches!(result, IntakeOutcome::Empty { .. }));
    assert!(!registry.db_path().exists());

    let direct = intake
        .intake(&registry, vec![repo.clone(), repo.clone()])
        .await
        .unwrap();
    let json = serde_json::to_value(direct).unwrap();
    assert_eq!(json["kind"], "committed");
    assert!(json["focusWorktreeId"].is_string());
    assert_eq!(json["snapshot"]["repos"].as_array().unwrap().len(), 1);

    let mixed = intake
        .intake(&registry, vec![file, repo, invalid, parent.clone()])
        .await
        .unwrap();
    let IntakeOutcome::NeedsConfirmation {
        intake_token,
        parent_candidates,
        auto_committed_repo_ids,
        skipped_items,
        ..
    } = mixed
    else {
        panic!()
    };
    assert_eq!(auto_committed_repo_ids.len(), 1);
    assert_eq!(skipped_items.len(), 2);
    assert_eq!(skipped_items[1].reason, "仓库元数据无效");
    assert_eq!(parent_candidates[0].repos.len(), 2);
    assert_eq!(parent_candidates[0].worktree_count, 2);
    let committed = intake
        .confirm(&registry, &intake_token, vec![choice(1)])
        .await
        .unwrap();
    assert!(committed.snapshot.roots.is_empty());
    assert!(committed.snapshot.repos.iter().any(|r| r.name == "b"));
    assert_eq!(committed.snapshot.repos.len(), 2);
    for token in [&intake_token, "unknown", ""] {
        assert_eq!(
            intake
                .confirm(&registry, token, vec![choice(0)])
                .await
                .unwrap_err()
                .code,
            AppErrorCode::InvalidPath
        );
    }
    let preview = intake
        .intake(&registry, vec![parent.clone()])
        .await
        .unwrap();
    let IntakeOutcome::NeedsConfirmation { intake_token, .. } = preview else {
        panic!()
    };
    assert_eq!(
        intake
            .confirm(&registry, &intake_token, vec![choice(5)])
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert!(intake.cancel(&intake_token).is_err());
    let preview = intake.intake(&registry, vec![parent]).await.unwrap();
    let IntakeOutcome::NeedsConfirmation { intake_token, .. } = preview else {
        panic!()
    };
    let root = intake
        .confirm(
            &registry,
            &intake_token,
            vec![IntakeParentChoice {
                parent_index: 0,
                add_as_root: true,
                selected_repo_indices: None,
            }],
        )
        .await
        .unwrap();
    assert_eq!(root.added_root_ids.len(), 1);
    assert_eq!(root.snapshot.repos.len(), 3);
}

#[test]
fn stable_breadth_first_truncation_and_depth() {
    let dir = tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    for i in (0..101).rev() {
        fs::create_dir_all(base.join(format!("root-{i:03}/.git"))).unwrap();
    }
    fs::create_dir_all(base.join("aaa/nested/.git")).unwrap();
    let preview = discover_repos_under_root_bounded(&base).unwrap();
    assert!(preview.truncated);
    assert_eq!(preview.repos.len(), 100);
    assert!(preview.repos[99].ends_with("root-099"));
    assert_eq!(preview.repos, discover_repos_under_root(&base).unwrap());
}

#[test]
fn prescan_30_real_repositories() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    for i in 0..29 {
        init(base.join(format!("repo-{i:02}")));
    }
    let boundary = init(base.join("a/b/c/allowed"));
    init(base.join("a/b/c/d/too-deep"));
    init(base.join("node_modules/hidden"));
    std::os::unix::fs::symlink(base, base.join("cycle")).unwrap();
    let mut times = vec![];
    for _ in 0..5 {
        let start = Instant::now();
        let preview = discover_repos_under_root_bounded(base).unwrap();
        times.push(start.elapsed().as_secs_f64() * 1000.);
        assert!(!preview.truncated);
        assert_eq!(preview.repos.len(), 30);
        assert!(preview.repos.contains(&boundary));
    }
    times.sort_by(f64::total_cmp);
    println!("30-repo discovery ms {times:?}, p95 {:.3}", times[4]);
    assert!(times[4] <= 1500.);
}

#[test]
fn no_raw_workspace_path_handlers_and_no_separate_bench_executor() {
    let handlers = include_str!("../src/lib.rs")
        .split("tauri::generate_handler![")
        .nth(1)
        .unwrap()
        .split(']')
        .next()
        .unwrap();
    for retired in ["add_workspace_root", "add_repo_path", "relocate_repo"] {
        assert!(!handlers.contains(retired));
    }
    for active in [
        "pick_folders_for_intake",
        "confirm_workspace_intake",
        "cancel_workspace_intake",
        "pick_folder_for_relocate",
    ] {
        assert!(handlers.contains(active));
    }
    let bench = include_str!("../src/commands/bench.rs")
        .split("pub async fn run_bench_scan")
        .nth(1)
        .unwrap();
    assert!(bench.contains("validate_bench_root("));
    assert!(bench.contains("state.git_executor()"));
    assert!(!bench.contains("GitExecutor::new()"));
}
