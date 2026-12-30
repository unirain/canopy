use std::process::Command;
use wa_diff_lib::{diff::get_worktree_diff, git::executor::GitExecutor, ipc::types::DiffScope};

#[tokio::test]
async fn graph_detail_without_a_loaded_row_distinguishes_commit_and_author_time() {
    let repo = tempfile::tempdir().unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["commit", "--allow-empty", "-m", "initial", "-m", "details"],
    ] {
        let status = Command::new("git")
            .current_dir(repo.path())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_AUTHOR_DATE", "2026-01-01T12:00:00Z")
            .env("GIT_COMMITTER_DATE", "2026-01-02T12:00:00Z")
            .args(["-c", "user.name=Lin", "-c", "user.email=lin@example.test"])
            .args(args)
            .output()
            .unwrap();
        assert!(status.status.success(), "{:?}", status.stderr);
    }
    let scope = DiffScope::Commit { sha: "HEAD".into() };
    let diff = get_worktree_diff(&GitExecutor::new(), None, repo.path(), &scope)
        .await
        .unwrap();
    let meta = serde_json::to_value(diff.commit_meta.unwrap()).unwrap();
    assert_eq!(meta["timestamp"], 1767268800);
    assert_eq!(meta["committedAt"], 1767355200);
    assert_eq!(meta["subject"], "initial");
    assert_eq!(meta["body"], "details");
}
