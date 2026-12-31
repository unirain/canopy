use std::process::Command;
use wa_diff_lib::{
    git::{executor::GitExecutor, graph::get_commit_graph},
    ipc::types::CommitGraphFilter,
};

#[tokio::test]
async fn date_bounds_precede_pagination_and_tags_include_filtered_out_commits() {
    let repo = tempfile::tempdir().unwrap();
    let start = 1_700_000_000;
    let git = |args: &[&str], timestamp: i64| {
        let out = Command::new("git")
            .current_dir(repo.path())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_AUTHOR_DATE", "2020-01-01T12:00:00Z")
            .env("GIT_COMMITTER_DATE", format!("{timestamp} +0000"))
            .args(["-c", "user.name=Lin", "-c", "user.email=lin@example.test"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "-b", "main"], start);
    // A backdated commit must not hide its parent at the lower bound.
    for (subject, offset) in [("lower", 0), ("older", -1), ("upper", 60), ("newer", 61)] {
        git(&["commit", "--allow-empty", "-m", subject], start + offset);
    }
    git(&["tag", "v2", "HEAD~2"], start);
    git(&["tag", "-a", "v10", "-m", "Release"], start);
    std::fs::write(repo.path().join("untracked.txt"), "work in progress").unwrap();

    let executor = GitExecutor::new();
    let mut filter = CommitGraphFilter {
        since: Some(start),
        until: Some(start + 60),
        limit: 1,
        ..Default::default()
    };
    let first = get_commit_graph(&executor, repo.path(), &filter)
        .await
        .unwrap();
    assert_eq!(first.tags.unwrap(), ["v10", "v2"]);
    assert_eq!(first.nodes.len(), 1);
    assert_eq!(first.nodes[0].subject, "upper");
    assert!(first.has_more);
    assert_eq!(first.next_skip, 1);

    filter.skip = first.next_skip;
    let second = get_commit_graph(&executor, repo.path(), &filter)
        .await
        .unwrap();
    assert!(second.tags.is_none());
    assert_eq!(second.nodes.len(), 1);
    assert_eq!(second.nodes[0].subject, "lower");
    assert!(!second.has_more);

    let by_tag = CommitGraphFilter {
        branch: Some("refs/tags/v2".into()),
        ..Default::default()
    };
    let tagged = get_commit_graph(&executor, repo.path(), &by_tag)
        .await
        .unwrap();
    assert_eq!(tagged.nodes.len(), 2);
    assert_eq!(tagged.nodes[0].subject, "older");
    assert_eq!(tagged.nodes[1].subject, "lower");
}
