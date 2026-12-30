use std::{fs, path::Path, process::Command};
use tempfile::tempdir;
use wa_diff_lib::{
    git::{executor::GitExecutor, graph::get_commit_graph},
    ipc::types::CommitGraphFilter,
};

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_DATE", "2026-01-01T12:00:00Z")
        .env("GIT_COMMITTER_DATE", "2026-01-02T12:00:00Z")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{:?}: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn graph_columns_count_real_deltas_and_use_commit_time() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "User"]);
    git(root, &["config", "user.email", "user@example.test"]);
    let path = "含 空格\t与\n分隔\x1e符";
    fs::write(root.join(path), "a\nb\nc\n").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-m", "initial"]);
    git(root, &["switch", "-c", "side"]);
    fs::write(root.join(path), "a\nb\n1\n2\n").unwrap();
    git(root, &["commit", "-am", "side change"]);
    git(root, &["switch", "main"]);
    fs::write(root.join("binary"), [0, 1, 2, 3]).unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-m", "binary"]);
    git(root, &["merge", "--no-ff", "side", "-m", "merge"]);
    git(root, &["mv", path, "new name"]);
    git(root, &["commit", "-m", "rename"]);
    git(root, &["commit", "--allow-empty", "-m", "empty"]);

    let page = get_commit_graph(&GitExecutor::new(), root, &CommitGraphFilter::default())
        .await
        .unwrap();
    assert_eq!(page.nodes.len(), 6);
    for (subject, add, del, files) in [
        ("initial", 3, 0, 1),
        ("side change", 2, 1, 1),
        ("binary", 0, 0, 1),
        ("merge", 2, 1, 1),
        ("rename", 0, 0, 1),
        ("empty", 0, 0, 0),
    ] {
        let node = page.nodes.iter().find(|n| n.subject == subject).unwrap();
        let data = serde_json::to_value(node).unwrap();
        assert_eq!(
            data["changes"],
            serde_json::json!({
                "insertions": add, "deletions": del, "files": files
            }),
            "{subject}"
        );
        assert_eq!(data["committedAt"], 1767355200);
    }
}
