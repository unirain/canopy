use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use tempfile::tempdir;
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::git::graph::get_commit_graph;
use wa_diff_lib::ipc::types::{AppErrorCode, CommitGraphFilter};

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
    run_git(dir, &["config", "user.name", "Graph Tester"]);
    run_git(dir, &["config", "user.email", "tester@wa-diff.local"]);
    run_git(dir, &["config", "commit.gpgsign", "false"]);
}

fn commit_file(dir: &Path, rel_path: &str, content: &str, msg: &str, author: Option<(&str, &str)>) {
    let full = dir.join(rel_path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).expect("mkdir parent");
    }
    fs::write(&full, content).expect("write file");
    run_git(dir, &["add", "--", rel_path]);

    let mut cmd = Command::new("git");
    cmd.current_dir(dir);
    if let Some((name, email)) = author {
        cmd.env("GIT_AUTHOR_NAME", name)
            .env("GIT_AUTHOR_EMAIL", email)
            .env("GIT_COMMITTER_NAME", name)
            .env("GIT_COMMITTER_EMAIL", email);
    }
    let out = cmd
        .args(["commit", "-m", msg])
        .output()
        .expect("git commit");
    assert!(
        out.status.success(),
        "git commit failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn bulk_fast_import_commits(dir: &Path, branch: &str, count: usize, start_ts: i64) {
    let mut script = String::with_capacity(count * 180);
    for i in 1..=count {
        let ts = start_ts + (i as i64) * 60;
        let msg = format!("chore(seed): generated commit #{i:03}");
        let body = format!("seed line {i}\n");
        script.push_str(&format!(
            "commit refs/heads/{branch}\n\
             mark :{i}\n\
             author Seed Author <seed@wa-diff.local> {ts} +0000\n\
             committer Seed Author <seed@wa-diff.local> {ts} +0000\n\
             data {}\n{msg}\n",
            msg.len()
        ));
        if i > 1 {
            script.push_str(&format!("from :{}\n", i - 1));
        }
        script.push_str(&format!(
            "M 100644 inline seed/file.txt\ndata {}\n{body}\n",
            body.len()
        ));
    }
    script.push_str("done\n");

    let mut child = Command::new("git")
        .current_dir(dir)
        .args(["fast-import", "--quiet", "--done"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn fast-import");

    child
        .stdin
        .as_mut()
        .expect("stdin")
        .write_all(script.as_bytes())
        .expect("write fast-import");
    let out = child.wait_with_output().expect("wait fast-import");
    assert!(
        out.status.success(),
        "git fast-import failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    run_git(dir, &["reset", "--hard", branch]);
}

fn assert_git_fsck_clean(dir: &Path) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["fsck", "--no-progress"])
        .output()
        .expect("git fsck");
    assert!(
        out.status.success(),
        "git fsck failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn paginates_250_plus_commit_multi_branch_repo_with_linked_worktrees_and_wip() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("repo-main");
    let wt_alpha = tmp.path().join("wt-alpha");
    let wt_beta = tmp.path().join("wt-beta");

    init_repo(&main_repo);

    // Seed 252 linear commits on `main` via fast-import, then add multi-branch forks,
    // merges, an octopus merge, a tag, and 2 linked worktrees (> 260 total commits).
    bulk_fast_import_commits(&main_repo, "main", 252, 1_700_000_000);
    run_git(&main_repo, &["tag", "v1.0.0"]);

    // Create 3 topic branches off `main` for octopus merge + 2 linked worktrees.
    run_git(&main_repo, &["checkout", "-b", "topic-a"]);
    commit_file(&main_repo, "topics/a.txt", "topic a\n", "feat: topic a", None);

    run_git(&main_repo, &["checkout", "main"]);
    run_git(&main_repo, &["checkout", "-b", "topic-b"]);
    commit_file(&main_repo, "topics/b.txt", "topic b\n", "feat: topic b", None);

    run_git(&main_repo, &["checkout", "main"]);
    run_git(&main_repo, &["checkout", "-b", "topic-c"]);
    commit_file(&main_repo, "topics/c.txt", "topic c\n", "feat: topic c", None);

    // Perform an octopus merge (3+ parents) onto `main`.
    run_git(&main_repo, &["checkout", "main"]);
    commit_file(&main_repo, "topics/main.txt", "main base\n", "feat: main prep", None);
    run_git(
        &main_repo,
        &[
            "merge",
            "--no-ff",
            "-m",
            "merge: octopus topics a b c",
            "topic-a",
            "topic-b",
            "topic-c",
        ],
    );

    // Add 2 linked worktrees on distinct branches with additional commits.
    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/alpha",
            wt_alpha.to_str().unwrap(),
        ],
    );
    commit_file(
        &wt_alpha,
        "alpha/work.rs",
        "pub fn alpha() {}\n",
        "feat(alpha): add alpha worker",
        None,
    );

    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/beta",
            wt_beta.to_str().unwrap(),
        ],
    );
    commit_file(
        &wt_beta,
        "beta/work.rs",
        "pub fn beta() {}\n",
        "feat(beta): add beta worker",
        None,
    );

    let main_head = run_git(&main_repo, &["rev-parse", "HEAD"]).trim().to_string();
    let alpha_head = run_git(&wt_alpha, &["rev-parse", "HEAD"]).trim().to_string();
    let beta_head = run_git(&wt_beta, &["rev-parse", "HEAD"]).trim().to_string();
    let total_expected: usize = run_git(&main_repo, &["rev-list", "--all", "--count"])
        .trim()
        .parse()
        .expect("rev-list count");
    assert!(
        total_expected >= 258,
        "expected >= 258 commits, got {total_expected}"
    );

    let executor = GitExecutor::new();

    // --- Page 1 (default limit = 200 when limit == 0) ---
    let page1 = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            skip: 0,
            limit: 0,
            ..Default::default()
        },
    )
    .await
    .expect("page 1");

    assert_eq!(page1.nodes.len(), 200);
    assert!(page1.has_more);
    assert_eq!(page1.next_skip, 200);
    assert!(page1.nodes.iter().all(|n| !n.is_wip));

    // Verify linked worktree pointers & HEAD/tag/octopus metadata.
    let main_node = page1
        .nodes
        .iter()
        .find(|n| n.sha == main_head)
        .expect("main HEAD commit in page 1");
    assert!(main_node.is_head);
    assert!(main_node.refs.contains(&"HEAD".to_string()));
    assert!(main_node.refs.contains(&"main".to_string()));
    assert!(main_node.worktree_names.contains(&"repo-main".to_string()));
    assert_eq!(
        main_node.parents.len(),
        4,
        "octopus merge of main + 3 topic branches should expose 4 parents"
    );

    let alpha_node = page1
        .nodes
        .iter()
        .find(|n| n.sha == alpha_head)
        .expect("alpha tip commit in page 1");
    assert!(alpha_node.refs.contains(&"feat/alpha".to_string()));
    assert!(alpha_node.worktree_names.contains(&"wt-alpha".to_string()));

    let beta_node = page1
        .nodes
        .iter()
        .find(|n| n.sha == beta_head)
        .expect("beta tip commit in page 1");
    assert!(beta_node.refs.contains(&"feat/beta".to_string()));
    assert!(beta_node.worktree_names.contains(&"wt-beta".to_string()));

    // --- Page 2 (remaining 58+ commits) ---
    let page2 = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            skip: page1.next_skip,
            limit: 200,
            ..Default::default()
        },
    )
    .await
    .expect("page 2");

    assert_eq!(page2.nodes.len(), total_expected - 200);
    assert!(!page2.has_more);
    assert_eq!(page2.next_skip, total_expected);

    let all_shas: HashSet<String> = page1
        .nodes
        .iter()
        .chain(page2.nodes.iter())
        .map(|n| n.sha.clone())
        .collect();
    assert_eq!(
        all_shas.len(),
        total_expected,
        "page 1 + page 2 must cover every unique commit with zero duplicates"
    );

    // Verify tag `v1.0.0` is decorated cleanly.
    let tagged_exists = page1
        .nodes
        .iter()
        .chain(page2.nodes.iter())
        .any(|n| n.refs.iter().any(|r| r == "tag: v1.0.0"));
    assert!(tagged_exists, "tag: v1.0.0 decoration should appear on graph");

    // --- Dirty worktree synthetic WIP node ---
    fs::write(main_repo.join("topics/main.txt"), "main base + wip edit\n").expect("modify tracked");
    fs::write(main_repo.join("untracked_note.md"), "wip note\n").expect("write untracked");

    let dirty_p1 = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            skip: 0,
            limit: 200,
            ..Default::default()
        },
    )
    .await
    .expect("dirty page 1");

    assert_eq!(dirty_p1.nodes.len(), 201, "1 WIP node + 200 real commits");
    assert!(dirty_p1.has_more);
    assert_eq!(dirty_p1.next_skip, 200);

    let wip = &dirty_p1.nodes[0];
    assert_eq!(wip.sha, "WIP");
    assert_eq!(wip.short_sha, "WIP");
    assert!(wip.is_wip);
    assert!(!wip.is_head);
    assert_eq!(wip.parents, vec![main_head.clone()]);
    assert!(wip.refs.contains(&"WIP".to_string()));
    assert!(wip.worktree_names.contains(&"repo-main".to_string()));
    assert!(wip.subject.contains("Uncommitted changes"));

    // Page 2 must NOT repeat WIP and must stay aligned with `next_skip = 200`.
    let dirty_p2 = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            skip: dirty_p1.next_skip,
            limit: 200,
            ..Default::default()
        },
    )
    .await
    .expect("dirty page 2");
    assert!(dirty_p2.nodes.iter().all(|n| !n.is_wip));
    assert_eq!(dirty_p2.nodes.len(), total_expected - 200);

    assert_git_fsck_clean(&main_repo);
}

#[tokio::test]
async fn filters_by_branch_author_message_path_and_worktree_scope() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("repo-filter");
    let wt_isolated = tmp.path().join("wt-isolated");

    init_repo(&main_repo);

    commit_file(
        &main_repo,
        "src/auth.rs",
        "pub fn login() {}\n",
        "feat(auth): initial login",
        Some(("Alice Engineer", "alice@wa-diff.local")),
    );
    commit_file(
        &main_repo,
        "docs/guide.md",
        "# Guide\n",
        "docs: add user guide",
        Some(("Bob Reviewer", "bob@wa-diff.local")),
    );
    commit_file(
        &main_repo,
        "-leading-dash.txt",
        "safe dash path\n",
        "chore: add leading-dash filename",
        Some(("Alice Engineer", "alice@wa-diff.local")),
    );

    // Linked worktree on isolated branch with its own commit + dirty edit.
    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/isolated",
            wt_isolated.to_str().unwrap(),
        ],
    );
    commit_file(
        &wt_isolated,
        "src/auth.rs",
        "pub fn login() {}\npub fn rotate_token() {}\n",
        "fix(auth): token rotation [critical]",
        Some(("Bob Reviewer", "bob@wa-diff.local")),
    );
    let isolated_tip = run_git(&wt_isolated, &["rev-parse", "HEAD"])
        .trim()
        .to_string();

    // Add a main-only commit after the branch diverged.
    commit_file(
        &main_repo,
        "src/main_only.rs",
        "pub fn main_only() {}\n",
        "feat(core): main only change",
        Some(("Alice Engineer", "alice@wa-diff.local")),
    );
    let main_only_sha = run_git(&main_repo, &["rev-parse", "HEAD"])
        .trim()
        .to_string();

    // Dirty `src/auth.rs` inside `wt_isolated`.
    fs::write(
        wt_isolated.join("src/auth.rs"),
        "pub fn login() {}\npub fn rotate_token() { /* wip */ }\n",
    )
    .expect("dirty wt_isolated");

    let executor = GitExecutor::new();

    // 1. Filter by `branch`
    let branch_page = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            branch: Some("feat/isolated".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("branch filter");
    assert!(branch_page.nodes.iter().any(|n| n.sha == isolated_tip));
    assert!(
        branch_page.nodes.iter().all(|n| n.sha != main_only_sha),
        "branch filter must exclude commits only on main"
    );

    // Non-existent branch returns empty page cleanly.
    let missing_branch = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            branch: Some("branch-does-not-exist".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("non-existent branch returns empty");
    assert!(missing_branch.nodes.is_empty());

    // 2. Filter by `author` (case-insensitive, excludes WIP)
    let author_page = get_commit_graph(
        &executor,
        &wt_isolated,
        &CommitGraphFilter {
            author: Some("bob".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("author filter");
    assert_eq!(author_page.nodes.len(), 2);
    assert!(author_page.nodes.iter().all(|n| !n.is_wip));
    assert!(author_page
        .nodes
        .iter()
        .all(|n| n.author_name.to_lowercase().contains("bob")));

    // 3. Filter by `message` (fixed-string safe with `[critical]` brackets)
    let msg_page = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            message: Some("token rotation [critical]".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("message filter");
    assert_eq!(msg_page.nodes.len(), 1);
    assert_eq!(msg_page.nodes[0].sha, isolated_tip);

    // 4. Filter by `path` (including leading-dash file & WIP path matching)
    let auth_path_page = get_commit_graph(
        &executor,
        &wt_isolated,
        &CommitGraphFilter {
            path: Some("src/auth.rs".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("path filter matching dirty file");
    assert!(
        auth_path_page.nodes.first().is_some_and(|n| n.is_wip),
        "WIP should be kept when dirty file matches path filter"
    );
    assert_eq!(
        auth_path_page.nodes.iter().filter(|n| !n.is_wip).count(),
        2
    );

    let docs_path_page = get_commit_graph(
        &executor,
        &wt_isolated,
        &CommitGraphFilter {
            path: Some("docs/guide.md".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("path filter excluding dirty file");
    assert!(
        docs_path_page.nodes.iter().all(|n| !n.is_wip),
        "WIP should be excluded when dirty files do not touch filtered path"
    );
    assert_eq!(docs_path_page.nodes.len(), 1);
    assert!(docs_path_page.nodes[0].subject.contains("guide"));

    let dash_path_page = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            path: Some("-leading-dash.txt".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("leading-dash filename safe via -- separator");
    assert_eq!(dash_path_page.nodes.len(), 1);
    assert!(dash_path_page.nodes[0].subject.contains("leading-dash"));

    // 5. Filter by `worktree_path` (scopes to `wt_isolated` HEAD + its WIP, excludes `main_only_sha`)
    let wt_scoped = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            worktree_path: Some(wt_isolated.display().to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("worktree scope filter");
    assert!(wt_scoped.nodes[0].is_wip);
    assert_eq!(wt_scoped.nodes[0].parents, vec![isolated_tip.clone()]);
    assert!(wt_scoped.nodes[0]
        .worktree_names
        .contains(&"wt-isolated".to_string()));
    assert!(wt_scoped.nodes.iter().any(|n| n.sha == isolated_tip && n.is_head));
    assert!(
        wt_scoped.nodes.iter().all(|n| n.sha != main_only_sha),
        "worktree scope must exclude commits unreachable from scoped worktree HEAD"
    );

    // 6. Security guards (`SEC-002`, `SEC-005`)
    let bad_branch = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            branch: Some("--exec=echo".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect_err("flag-like branch must be rejected");
    assert_eq!(bad_branch.code, AppErrorCode::InvalidPath);

    let bad_path = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            path: Some("../escape.txt".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect_err("traversal path must be rejected");
    assert_eq!(bad_path.code, AppErrorCode::InvalidPath);

    let external_dir = tempdir().expect("external tempdir");
    let bad_wt = get_commit_graph(
        &executor,
        &main_repo,
        &CommitGraphFilter {
            worktree_path: Some(external_dir.path().display().to_string()),
            ..Default::default()
        },
    )
    .await
    .expect_err("foreign worktree_path must be rejected");
    assert_eq!(bad_wt.code, AppErrorCode::InvalidPath);
}

#[tokio::test]
async fn handles_unborn_head_repository_cleanly_with_and_without_wip() {
    let tmp = tempdir().expect("tempdir");
    let unborn_repo = tmp.path().join("unborn-repo");
    init_repo(&unborn_repo);

    let executor = GitExecutor::new();

    // Clean unborn repo -> empty page, no error.
    let empty_page = get_commit_graph(&executor, &unborn_repo, &CommitGraphFilter::default())
        .await
        .expect("unborn clean repo should succeed");
    assert!(empty_page.nodes.is_empty());
    assert!(!empty_page.has_more);
    assert_eq!(empty_page.next_skip, 0);

    // Dirty unborn repo (untracked file) -> synthetic WIP node with empty parents.
    fs::write(unborn_repo.join("draft.txt"), "hello unborn\n").expect("write draft");
    let wip_page = get_commit_graph(&executor, &unborn_repo, &CommitGraphFilter::default())
        .await
        .expect("unborn dirty repo should return WIP node");
    assert_eq!(wip_page.nodes.len(), 1);
    assert!(wip_page.nodes[0].is_wip);
    assert_eq!(wip_page.nodes[0].sha, "WIP");
    assert!(wip_page.nodes[0].parents.is_empty());
    assert!(!wip_page.has_more);
    assert_eq!(wip_page.next_skip, 0);

    // Skip > 0 on unborn repo -> empty page.
    let page2 = get_commit_graph(
        &executor,
        &unborn_repo,
        &CommitGraphFilter {
            skip: 10,
            limit: 50,
            ..Default::default()
        },
    )
    .await
    .expect("unborn skip > 0");
    assert!(page2.nodes.is_empty());
    assert!(!page2.has_more);
}

#[tokio::test]
async fn includes_detached_head_linked_worktree_in_all_refs_graph() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("main-repo");
    let wt_detached = tmp.path().join("wt-detached");

    init_repo(&main_repo);
    commit_file(&main_repo, "base.txt", "v1\n", "chore: base", None);

    run_git(
        &main_repo,
        &["worktree", "add", "--detach", wt_detached.to_str().unwrap()],
    );
    commit_file(
        &wt_detached,
        "detached.txt",
        "only on detached head\n",
        "experiment: detached worktree commit",
        None,
    );
    let detached_sha = run_git(&wt_detached, &["rev-parse", "HEAD"])
        .trim()
        .to_string();

    let executor = GitExecutor::new();
    let page = get_commit_graph(&executor, &main_repo, &CommitGraphFilter::default())
        .await
        .expect("all refs with detached linked worktree");

    let detached_node = page
        .nodes
        .iter()
        .find(|n| n.sha == detached_sha)
        .expect("detached linked worktree commit should appear in --all view");
    assert!(detached_node
        .worktree_names
        .contains(&"wt-detached".to_string()));
}
