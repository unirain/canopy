use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;
use std::time::UNIX_EPOCH;

use tempfile::TempDir;

use wa_diff_lib::diff::{
    compute_untracked_large_sha256, get_all_dirty_diff, get_worktree_diff,
    load_oversized_file_diff, LARGE_FILE_BYTES,
};
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::ipc::types::{
    DiffChangeStatus, DiffFileKind, DiffScope, ViewedRecord, ViewedStatus,
};
use wa_diff_lib::store::{ReviewStore, StoredRepo};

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

fn open_temp_store(tmp: &TempDir) -> ReviewStore {
    let db_path = tmp.path().join("wa-diff-test.db");
    ReviewStore::open(&db_path).expect("open temp ReviewStore")
}

#[tokio::test]
async fn uncommitted_handles_unborn_head_and_special_filenames() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("unborn-repo");
    init_repo(&repo);

    fs::write(repo.join("staged.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
    fs::write(repo.join("-evil.txt"), "flag-like filename\n").unwrap();
    fs::write(repo.join("spaces & 中文.ts"), "export const v = 1;\n").unwrap();
    run_git(&repo, &["add", "--", "staged.rs", "-evil.txt"]);

    let executor = GitExecutor::new();
    let bundle = get_worktree_diff(&executor, None, &repo, &DiffScope::Uncommitted)
        .await
        .expect("unborn uncommitted diff");

    assert_eq!(bundle.scope_key, "uncommitted");
    assert_eq!(bundle.total_files, 3);
    let json = serde_json::to_value(&bundle).unwrap();
    for key in ["oldRef", "newRef", "commitMeta"] {
        assert!(json.get(key).is_none());
    }
    let unborn_base = get_worktree_diff(
        &executor, None, &repo, &DiffScope::BranchBase { base_ref: "main".into() },
    ).await.unwrap();
    assert!(unborn_base.old_ref.is_none() && unborn_base.new_ref.is_none());

    let staged = bundle.files.iter().find(|f| f.path == "staged.rs").unwrap();
    assert_eq!(staged.status, DiffChangeStatus::Added);
    assert_eq!(staged.kind, DiffFileKind::Text);
    assert!(staged.staged);
    assert!(!staged.unstaged);
    assert!(staged.editable);
    assert_eq!(staged.insertions, 3);
    assert!(staged.patch_text.as_deref().unwrap_or("").contains("+fn main()"));
    assert_eq!(staged.hunks.len(), 1);
    assert!(staged.hunks[0].staged);

    let evil = bundle.files.iter().find(|f| f.path == "-evil.txt").unwrap();
    assert!(evil.staged);
    assert_eq!(evil.insertions, 1);

    let unicode_untracked = bundle
        .files
        .iter()
        .find(|f| f.path == "spaces & 中文.ts")
        .unwrap();
    assert_eq!(unicode_untracked.status, DiffChangeStatus::Untracked);
    assert!(!unicode_untracked.staged);
    assert!(unicode_untracked.editable);
    assert_eq!(unicode_untracked.insertions, 1);
    assert_eq!(unicode_untracked.hunks.len(), 1);
    assert!(!unicode_untracked.hunks[0].staged);
}

#[tokio::test]
async fn diff_sha256_is_stable_across_staging_and_viewed_transitions_to_stale_on_edit() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("stable-sha");
    init_repo(&repo);
    let store = open_temp_store(&tmp);

    // Build a 30-line file so two edits produce 2 distinct hunks.
    let mut lines: Vec<String> = (1..=30).map(|i| format!("line {i}")).collect();
    fs::write(repo.join("multi.txt"), format!("{}\n", lines.join("\n"))).unwrap();
    run_git(&repo, &["add", "multi.txt"]);
    run_git(&repo, &["commit", "-m", "initial"]);

    // Modify line 2 and line 28 (both unstaged initially).
    lines[1] = "line 2 modified".to_string();
    lines[27] = "line 28 modified".to_string();
    fs::write(repo.join("multi.txt"), format!("{}\n", lines.join("\n"))).unwrap();

    let executor = GitExecutor::new();
    let unstaged_bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("unstaged diff");
    let head = run_git(&repo, &["rev-parse", "HEAD"]);
    assert_eq!(unstaged_bundle.old_ref.as_ref(), Some(&head));
    assert!(unstaged_bundle.new_ref.is_none() && unstaged_bundle.commit_meta.is_none());
    let f_before = unstaged_bundle
        .files
        .iter()
        .find(|f| f.path == "multi.txt")
        .unwrap();
    assert!(!f_before.staged);
    assert!(f_before.unstaged);
    assert_eq!(f_before.hunks.len(), 2);
    assert!(f_before.hunks.iter().all(|h| !h.staged));
    let original_sha = f_before.diff_sha256.clone();

    // Mark file as Viewed in ReviewStore.
    store
        .upsert_viewed_state(&ViewedRecord {
            repo_common_git_dir: f_before.repo_common_git_dir.clone(),
            worktree_path: f_before.worktree_path.clone(),
            scope_key: "uncommitted".to_string(),
            file_path: "multi.txt".to_string(),
            diff_sha256: original_sha.clone(),
            status: "viewed".to_string(),
            updated_at: "2026-12-26T00:00:00Z".to_string(),
        })
        .expect("upsert viewed");

    // Stage ONLY hunk 1 (line 2) while leaving hunk 2 (line 28) unstaged -> partially staged `MM`.
    let mut staged_only_hunk1: Vec<String> = (1..=30).map(|i| format!("line {i}")).collect();
    staged_only_hunk1[1] = "line 2 modified".to_string();
    fs::write(
        repo.join("multi.txt"),
        format!("{}\n", staged_only_hunk1.join("\n")),
    )
    .unwrap();
    run_git(&repo, &["add", "multi.txt"]);
    // Restore working tree with both edits (so index has hunk 1, working tree has hunk 1 + hunk 2).
    fs::write(repo.join("multi.txt"), format!("{}\n", lines.join("\n"))).unwrap();

    let partial_bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("partially staged diff");
    let f_partial = partial_bundle
        .files
        .iter()
        .find(|f| f.path == "multi.txt")
        .unwrap();
    assert!(f_partial.staged);
    assert!(f_partial.unstaged);
    assert_eq!(f_partial.hunks.len(), 2);
    assert!(f_partial.hunks[0].staged, "first hunk should be staged");
    assert!(!f_partial.hunks[1].staged, "second hunk should be unstaged");
    assert_eq!(
        f_partial.diff_sha256, original_sha,
        "staging a hunk must NOT alter working-tree-vs-HEAD diff_sha256"
    );
    assert_eq!(f_partial.viewed_status, ViewedStatus::Viewed);
    assert_eq!(partial_bundle.viewed_count, 1);

    // Stage all hunks -> diff_sha256 MUST STILL match and stay Viewed.
    run_git(&repo, &["add", "multi.txt"]);
    let fully_staged = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("fully staged diff");
    let f_staged = fully_staged
        .files
        .iter()
        .find(|f| f.path == "multi.txt")
        .unwrap();
    assert!(f_staged.staged);
    assert!(!f_staged.unstaged);
    assert_eq!(f_staged.diff_sha256, original_sha);
    assert_eq!(f_staged.viewed_status, ViewedStatus::Viewed);

    // Now externally edit working tree content -> diff_sha256 MUST change and transition Viewed -> Stale.
    lines[15] = "line 16 external AI edit".to_string();
    fs::write(repo.join("multi.txt"), format!("{}\n", lines.join("\n"))).unwrap();
    let edited_bundle = get_worktree_diff(&executor, Some(&store), &repo, &DiffScope::Uncommitted)
        .await
        .expect("edited diff");
    let f_edited = edited_bundle
        .files
        .iter()
        .find(|f| f.path == "multi.txt")
        .unwrap();
    assert_ne!(f_edited.diff_sha256, original_sha);
    assert_eq!(f_edited.viewed_status, ViewedStatus::Stale);
    assert_eq!(edited_bundle.viewed_count, 0);
}

#[tokio::test]
async fn supports_branch_base_commit_root_range_and_refs_scopes() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("multi-scope");
    init_repo(&repo);

    // Root commit C1 on main
    fs::write(repo.join("base.txt"), "base v1\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "root commit"]);
    let c1 = run_git(&repo, &["rev-parse", "HEAD"]);
    run_git(&repo, &["tag", "-a", "v1.0", "-m", "Annotated base"]);

    // Create feature branch at C1
    run_git(&repo, &["checkout", "-b", "feat/review"]);
    fs::write(repo.join("feat1.rs"), "pub fn one() -> i32 { 1 }\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "feat 1"]);
    let f1 = run_git(&repo, &["rev-parse", "HEAD"]);

    fs::write(repo.join("feat2.rs"), "pub fn two() -> i32 { 2 }\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "feat 2", "-m", "First line\nSecond line\n\nLast paragraph"]);
    run_git(&repo, &["tag", "-a", "feature", "-m", "Annotated tip"]);
    let f2 = run_git(&repo, &["rev-parse", "HEAD"]);

    // Advance main independently with main_only.txt (must NOT show up in merge-base BranchBase diff!)
    run_git(&repo, &["checkout", "main"]);
    fs::write(repo.join("main_only.txt"), "diverged main commit\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "main advance"]);
    let main_tip = run_git(&repo, &["rev-parse", "HEAD"]);

    // Switch back to feat/review
    run_git(&repo, &["checkout", "feat/review"]);

    let executor = GitExecutor::new();

    let clean = get_worktree_diff(&executor, None, &repo, &DiffScope::Uncommitted).await.unwrap();
    assert_eq!(clean.total_files, 0);
    assert_eq!(clean.old_ref.as_ref(), Some(&f2));
    assert!(clean.new_ref.is_none());

    // 1. BranchBase (`git merge-base main HEAD..HEAD`)
    let bb = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::BranchBase {
            base_ref: "main".to_string(),
        },
    )
    .await
    .expect("branch base diff");
    assert_eq!(bb.scope_key, "branch_base:main");
    assert_eq!(bb.old_ref.as_ref(), Some(&c1));
    assert_eq!(bb.new_ref.as_ref(), Some(&f2));
    assert!(bb.commit_meta.is_none());
    let bb_paths: Vec<&str> = bb.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(bb_paths, vec!["feat1.rs", "feat2.rs"]);
    assert!(bb.files.iter().all(|f| !f.editable));

    // BranchBase fallback when requested base_ref doesn't exist (falls back cleanly to `main`)
    let bb_fallback = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::BranchBase {
            base_ref: "nonexistent-base".to_string(),
        },
    )
    .await
    .expect("branch base fallback");
    assert_eq!(bb_fallback.files.len(), 2);

    // 2. Commit (root commit C1 against EMPTY_TREE_SHA)
    let root_diff = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Commit { sha: c1.clone() },
    )
    .await
    .expect("root commit diff");
    assert_eq!(root_diff.files.len(), 1);
    assert!(root_diff.old_ref.is_none());
    assert_eq!(root_diff.new_ref.as_ref(), Some(&c1));
    let meta = root_diff.commit_meta.as_ref().unwrap();
    assert!(meta.parents.is_empty() && meta.body.is_empty());
    assert_eq!(root_diff.files[0].path, "base.txt");
    assert_eq!(root_diff.files[0].status, DiffChangeStatus::Added);
    assert!(root_diff.files[0]
        .patch_text
        .as_deref()
        .unwrap_or("")
        .contains("+base v1"));

    // 3. Commit (non-root commit f2)
    let f2_diff = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Commit { sha: f2.clone() },
    )
    .await
    .expect("single commit diff");
    assert_eq!(f2_diff.files.len(), 1);
    let json = serde_json::to_value(&f2_diff).unwrap();
    assert_eq!(json["oldRef"], f1);
    assert_eq!(json["newRef"], f2);
    let meta = &json["commitMeta"];
    assert_eq!(meta["sha"], f2);
    assert_eq!(meta["shortSha"], run_git(&repo, &["rev-parse", "--short", "HEAD"]));
    assert_eq!(meta["parents"], serde_json::json!([f1]));
    assert_eq!(meta["authorName"], "wa-diff test");
    assert_eq!(meta["authorEmail"], "test@wa-diff.local");
    assert!(meta["timestamp"].as_i64().unwrap() > 0);
    assert_eq!(meta["subject"], "feat 2");
    assert_eq!(meta["body"], "First line\nSecond line\n\nLast paragraph");
    assert_eq!(f2_diff.files[0].path, "feat2.rs");

    // 4. Range (`c1..f2`)
    let range_diff = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Range {
            from_sha: "v1.0".into(),
            to_sha: "feature".into(),
        },
    )
    .await
    .expect("range diff");
    assert_eq!(range_diff.old_ref.as_ref(), Some(&c1));
    assert_eq!(range_diff.new_ref.as_ref(), Some(&f2));
    assert!(range_diff.commit_meta.is_none());
    let range_paths: Vec<&str> = range_diff.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(range_paths, vec!["feat1.rs", "feat2.rs"]);

    // 5. Compare Refs (`v1.0..main` and `main..feat/review`)
    let refs_diff = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Refs {
            ref_a: "v1.0".to_string(),
            ref_b: "main".to_string(),
        },
    )
    .await
    .expect("refs diff");
    assert_eq!(refs_diff.scope_key, "refs:v1.0..main");
    assert_eq!(refs_diff.old_ref.as_ref(), Some(&c1));
    assert_eq!(refs_diff.new_ref.as_ref(), Some(&main_tip));
    assert!(refs_diff.commit_meta.is_none());
    assert_eq!(refs_diff.files.len(), 1);
    assert_eq!(refs_diff.files[0].path, "main_only.txt");

    // 6. Range `f1..f2`
    let f1_to_f2 = get_worktree_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Range {
            from_sha: f1,
            to_sha: f2.clone(),
        },
    )
    .await
    .expect("f1..f2 range");
    assert_eq!(f1_to_f2.files.len(), 1);
    assert_eq!(f1_to_f2.files[0].path, "feat2.rs");

    run_git(&repo, &["merge", "--no-ff", "main", "-m", "Merge main"]);
    let merged = get_worktree_diff(
        &executor, None, &repo, &DiffScope::Commit { sha: "HEAD".into() },
    ).await.unwrap();
    assert_eq!(merged.old_ref.as_ref(), Some(&f2));
    assert_eq!(merged.new_ref.unwrap(), run_git(&repo, &["rev-parse", "HEAD"]));
    assert_eq!(merged.commit_meta.unwrap().parents, [f2, main_tip]);
    assert_eq!(merged.files.len(), 1);
    assert_eq!(merged.files[0].path, "main_only.txt");
}

#[tokio::test]
async fn empty_root_commit_in_sha256_repo_still_has_metadata_and_no_left_ref() {
    let repo = TempDir::new().unwrap();
    run_git(repo.path(), &["init", "--object-format=sha256", "-b", "main"]);
    run_git(repo.path(), &["commit", "--allow-empty", "-m", "Empty root"]);
    let head = run_git(repo.path(), &["rev-parse", "HEAD"]);
    assert_eq!(head.len(), 64);
    let bundle = get_worktree_diff(
        &GitExecutor::new(), None, repo.path(), &DiffScope::Commit { sha: "HEAD".into() },
    ).await.unwrap();
    assert!(bundle.files.is_empty() && bundle.old_ref.is_none());
    assert_eq!(bundle.new_ref.as_ref(), Some(&head));
    assert_eq!(bundle.commit_meta.unwrap().sha, head);
}

#[tokio::test]
async fn classifies_all_fallback_kinds_withholds_oversized_loads_anyway_and_preserves_submodule() {
    let tmp = TempDir::new().expect("tempdir");

    // Prepare a separate local git repo to attach as a real submodule.
    let sub_origin = tmp.path().join("sub-origin");
    init_repo(&sub_origin);
    fs::write(sub_origin.join("sub.txt"), "sub v1\n").unwrap();
    run_git(&sub_origin, &["add", "."]);
    run_git(&sub_origin, &["commit", "-m", "sub v1"]);

    let repo = tmp.path().join("fallbacks-repo");
    init_repo(&repo);
    fs::write(repo.join("normal.txt"), "hello world\n").unwrap();
    fs::write(repo.join("tracked_many.txt"), "seed\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "seed"]);

    // Attach real submodule
    run_git(
        &repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            sub_origin.to_str().unwrap(),
            "deps/sub",
        ],
    );
    run_git(&repo, &["commit", "-m", "add submodule"]);

    // Mutate submodule commit & dirty content to test BR-006 read-only handling
    let sub_worktree = repo.join("deps/sub");
    fs::write(sub_worktree.join("sub.txt"), "sub v2\n").unwrap();
    run_git(&sub_worktree, &["add", "."]);
    run_git(&sub_worktree, &["commit", "-m", "sub v2"]);
    let expected_sub_head = run_git(&sub_worktree, &["rev-parse", "HEAD"]);
    fs::write(sub_worktree.join("dirty_inside.txt"), "leave me untouched\n").unwrap();

    // 1. Untracked > 2 MB text file
    let big_untracked_path = repo.join("big_untracked.log");
    let big_content = "x".repeat((LARGE_FILE_BYTES as usize) + 4096);
    fs::write(&big_untracked_path, &big_content).unwrap();
    let big_meta = fs::symlink_metadata(&big_untracked_path).unwrap();
    let big_mtime_ns = big_meta
        .modified()
        .unwrap()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as i128;

    // 2. Tracked > 10,000 changed lines (< 2 MB)
    let many_lines: String = (0..10_200).map(|i| format!("row {i}\n")).collect();
    fs::write(repo.join("tracked_many.txt"), &many_lines).unwrap();

    // 3. Minified (> 2,000 chars on one line)
    let minified_js = format!("const bundle = \"{}\";\n", "a".repeat(2_500));
    fs::write(repo.join("bundle.min.js"), &minified_js).unwrap();

    // 4. Binary file (contains NUL bytes)
    fs::write(repo.join("blob.bin"), [0x7f, b'E', b'L', b'F', 0x00, 0x01, 0x02]).unwrap();

    // 5. Raster image (.png)
    let png_header: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00];
    fs::write(repo.join("preview.png"), png_header).unwrap();

    // 6. Symlink
    symlink("normal.txt", repo.join("alias.lnk")).unwrap();

    // 7. Git LFS pointer (even with .png extension, must classify as Lfs before Image!)
    let lfs_pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 987654\n";
    fs::write(repo.join("lfs_asset.png"), lfs_pointer).unwrap();

    // 8. Normal editable text change
    fs::write(repo.join("normal.txt"), "hello updated world\n").unwrap();

    let executor = GitExecutor::new();
    let bundle = get_worktree_diff(&executor, None, &repo, &DiffScope::Uncommitted)
        .await
        .expect("fallbacks uncommitted diff");

    let by_path = |p: &str| {
        bundle
            .files
            .iter()
            .find(|f| f.path == p)
            .unwrap_or_else(|| panic!("missing file {p} in bundle"))
    };

    // Assert Large (> 2 MB untracked)
    let f_big = by_path("big_untracked.log");
    assert_eq!(f_big.kind, DiffFileKind::Large);
    assert!(!f_big.editable);
    assert!(f_big.patch_text.is_none());
    assert!(f_big.old_content.is_none());
    assert!(f_big.new_content.is_none());
    assert!(f_big.hunks.is_empty());
    assert_eq!(
        f_big.diff_sha256,
        compute_untracked_large_sha256(big_meta.len(), big_mtime_ns),
        "untracked > 2 MB sha must use untracked-large:<size>:<mtime_ns> without full-file read"
    );

    // Assert Large (> 10,000 changed lines tracked)
    let f_many = by_path("tracked_many.txt");
    assert_eq!(f_many.kind, DiffFileKind::Large);
    assert!(!f_many.editable);
    assert!(f_many.patch_text.is_none());
    assert!(f_many.hunks.is_empty());
    assert!(f_many.insertions >= 10_200);

    // Assert Minified
    let f_min = by_path("bundle.min.js");
    assert_eq!(f_min.kind, DiffFileKind::Minified);
    assert!(!f_min.editable);
    assert!(f_min.patch_text.is_none());
    assert!(f_min.hunks.is_empty());

    // Assert Binary
    let f_bin = by_path("blob.bin");
    assert_eq!(f_bin.kind, DiffFileKind::Binary);
    assert!(!f_bin.editable);
    assert!(f_bin.patch_text.is_none());

    // Assert Image
    let f_img = by_path("preview.png");
    assert_eq!(f_img.kind, DiffFileKind::Image);
    assert!(!f_img.editable);
    assert!(f_img.patch_text.is_none());

    // Assert Symlink
    let f_sym = by_path("alias.lnk");
    assert_eq!(f_sym.kind, DiffFileKind::Symlink);
    assert!(!f_sym.editable);
    assert_eq!(f_sym.symlink_target.as_deref(), Some("normal.txt"));
    assert_eq!(
        f_sym.read_only_reason.as_deref(),
        Some("Symlink is read-only")
    );

    // Assert LFS pointer (takes precedence over .png extension)
    let f_lfs = by_path("lfs_asset.png");
    assert_eq!(f_lfs.kind, DiffFileKind::Lfs);
    assert!(!f_lfs.editable);

    // Assert Submodule (`BR-006`)
    let f_sub = by_path("deps/sub");
    assert_eq!(f_sub.kind, DiffFileKind::Submodule);
    assert_eq!(f_sub.status, DiffChangeStatus::Submodule);
    assert!(!f_sub.editable);
    assert_eq!(
        f_sub.read_only_reason.as_deref(),
        Some("Submodule pointer is read-only")
    );
    assert!(f_sub.submodule_status.is_some());

    // Assert Normal text
    let f_norm = by_path("normal.txt");
    assert_eq!(f_norm.kind, DiffFileKind::Text);
    assert!(f_norm.editable);
    assert!(f_norm.patch_text.is_some());

    // Load Anyway (`load_oversized_file_diff`) on Large (>10k lines), Large (>2MB), and Minified
    let loaded_many = load_oversized_file_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Uncommitted,
        "tracked_many.txt",
    )
    .await
    .expect("load oversized tracked_many.txt");
    assert_eq!(loaded_many.kind, DiffFileKind::Large);
    assert_eq!(loaded_many.diff_sha256, f_many.diff_sha256);
    assert!(loaded_many.patch_text.is_some());
    assert!(!loaded_many.hunks.is_empty());

    let loaded_big = load_oversized_file_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Uncommitted,
        "big_untracked.log",
    )
    .await
    .expect("load oversized big_untracked.log");
    assert!(loaded_big.patch_text.is_some());
    assert!(!loaded_big.hunks.is_empty());

    let loaded_min = load_oversized_file_diff(
        &executor,
        None,
        &repo,
        &DiffScope::Uncommitted,
        "bundle.min.js",
    )
    .await
    .expect("load oversized bundle.min.js");
    assert_eq!(loaded_min.kind, DiffFileKind::Minified);
    assert!(loaded_min.patch_text.is_some());
    assert!(!loaded_min.hunks.is_empty());

    // Verify submodule remained 100% untouched (`BR-006`) and repo passes `git fsck` (`BR-005`).
    assert_eq!(run_git(&sub_worktree, &["rev-parse", "HEAD"]), expected_sub_head);
    assert_eq!(
        fs::read_to_string(sub_worktree.join("dirty_inside.txt")).unwrap(),
        "leave me untouched\n"
    );
    run_git(&repo, &["fsck", "--no-progress"]);
}

#[tokio::test]
async fn get_all_dirty_diff_aggregates_registered_repos_and_linked_worktrees_with_filter() {
    let tmp = TempDir::new().expect("tempdir");
    let store = open_temp_store(&tmp);
    let executor = GitExecutor::new();

    // Repo 1 with a linked worktree
    let repo1 = tmp.path().join("repo-alpha");
    init_repo(&repo1);
    fs::write(repo1.join("a.rs"), "fn a() {}\n").unwrap();
    run_git(&repo1, &["add", "."]);
    run_git(&repo1, &["commit", "-m", "init alpha"]);

    let wt1_linked = tmp.path().join("repo-alpha-wt");
    run_git(
        &repo1,
        &[
            "worktree",
            "add",
            "-b",
            "feat/wt",
            wt1_linked.to_str().unwrap(),
        ],
    );

    // Dirty edits in both main & linked worktree of Repo 1
    fs::write(repo1.join("a.rs"), "fn a() { println!(\"main\"); }\n").unwrap();
    fs::write(wt1_linked.join("wt_new.rs"), "pub fn wt() {}\n").unwrap();

    // Repo 2
    let repo2 = tmp.path().join("repo-beta");
    init_repo(&repo2);
    fs::write(repo2.join("b.ts"), "export const b = 1;\n").unwrap();
    run_git(&repo2, &["add", "."]);
    run_git(&repo2, &["commit", "-m", "init beta"]);
    fs::write(repo2.join("b.ts"), "export const b = 2;\n").unwrap();

    // Register both repos in ReviewStore (without touching workspace::registry!)
    for (id, name, path) in [
        ("repo-alpha-id", "repo-alpha", &repo1),
        ("repo-beta-id", "repo-beta", &repo2),
    ] {
        let common_git_dir = executor
            .resolve_common_git_dir(path)
            .await
            .expect("common git dir");
        store
            .upsert_repo(&StoredRepo {
                id: id.to_string(),
                common_git_dir: common_git_dir.display().to_string(),
                name: name.to_string(),
                root_path: fs::canonicalize(path).unwrap().display().to_string(),
                root_id: None,
                missing_on_disk: false,
                last_scanned_at: "2026-12-26T00:00:00Z".to_string(),
                snapshot_json: None,
            })
            .expect("upsert repo");
    }

    // Full All Dirty aggregation across all repos & linked worktrees
    let all = get_all_dirty_diff(&executor, &store, None)
        .await
        .expect("get_all_dirty_diff");
    assert_eq!(all.scope_key, "uncommitted");
    assert_eq!(all.total_files, 3);
    let paths: Vec<&str> = all.files.iter().map(|f| f.path.as_str()).collect();
    assert!(paths.contains(&"a.rs"));
    assert!(paths.contains(&"wt_new.rs"));
    assert!(paths.contains(&"b.ts"));

    // Mark a.rs Viewed via canonical `uncommitted` scope and verify All Dirty reflects it
    let a_entry = all.files.iter().find(|f| f.path == "a.rs").unwrap();
    store
        .upsert_viewed_state(&ViewedRecord {
            repo_common_git_dir: a_entry.repo_common_git_dir.clone(),
            worktree_path: a_entry.worktree_path.clone(),
            scope_key: "uncommitted".to_string(),
            file_path: "a.rs".to_string(),
            diff_sha256: a_entry.diff_sha256.clone(),
            status: "viewed".to_string(),
            updated_at: "2026-12-26T00:00:00Z".to_string(),
        })
        .expect("mark viewed");

    let all_refreshed = get_all_dirty_diff(&executor, &store, None)
        .await
        .expect("refreshed all dirty");
    assert_eq!(all_refreshed.viewed_count, 1);

    // Filter to linked worktree only
    let wt_canon = fs::canonicalize(&wt1_linked).unwrap().display().to_string();
    let filtered = get_all_dirty_diff(&executor, &store, Some(vec![wt_canon]))
        .await
        .expect("filtered all dirty");
    assert_eq!(filtered.total_files, 1);
    assert_eq!(filtered.files[0].path, "wt_new.rs");
}

#[tokio::test]
async fn historical_commit_scope_classifies_fallbacks_and_loads_oversized_on_demand() {
    let tmp = TempDir::new().expect("tempdir");
    let repo = tmp.path().join("historical-fallbacks");
    init_repo(&repo);

    fs::write(repo.join("readme.md"), "# Seed\n").unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "initial"]);

    // Commit binary, image, symlink, LFS pointer, minified, and >10k-line files
    fs::write(repo.join("hist.bin"), [0x00, 0x01, 0x02, 0x03]).unwrap();
    fs::write(repo.join("hist.png"), [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]).unwrap();
    symlink("readme.md", repo.join("hist_link")).unwrap();
    fs::write(
        repo.join("hist_lfs.dat"),
        "version https://git-lfs.github.com/spec/v1\noid sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789\nsize 4096\n",
    )
    .unwrap();
    fs::write(
        repo.join("hist.min.js"),
        format!("var x='{}';\n", "z".repeat(2_200)),
    )
    .unwrap();
    let big_lines: String = (0..10_100).map(|i| format!("entry_{i}\n")).collect();
    fs::write(repo.join("hist_many.txt"), big_lines).unwrap();
    run_git(&repo, &["add", "."]);
    run_git(&repo, &["commit", "-m", "add fallback assets"]);
    let commit_sha = run_git(&repo, &["rev-parse", "HEAD"]);

    let executor = GitExecutor::new();
    let scope = DiffScope::Commit {
        sha: commit_sha.clone(),
    };
    let bundle = get_worktree_diff(&executor, None, &repo, &scope)
        .await
        .expect("historical commit fallbacks");

    let by_path = |p: &str| {
        bundle
            .files
            .iter()
            .find(|f| f.path == p)
            .unwrap_or_else(|| panic!("missing {p}"))
    };

    assert_eq!(by_path("hist.bin").kind, DiffFileKind::Binary);
    assert_eq!(by_path("hist.png").kind, DiffFileKind::Image);
    let sym = by_path("hist_link");
    assert_eq!(sym.kind, DiffFileKind::Symlink);
    assert_eq!(sym.symlink_target.as_deref(), Some("readme.md"));
    assert_eq!(by_path("hist_lfs.dat").kind, DiffFileKind::Lfs);

    let min = by_path("hist.min.js");
    assert_eq!(min.kind, DiffFileKind::Minified);
    assert!(min.patch_text.is_none());

    let many = by_path("hist_many.txt");
    assert_eq!(many.kind, DiffFileKind::Large);
    assert!(many.patch_text.is_none());

    // Verify `load_oversized_file_diff` works on Commit scope too!
    let loaded = load_oversized_file_diff(&executor, None, &repo, &scope, "hist_many.txt")
        .await
        .expect("load oversized in commit scope");
    assert_eq!(loaded.diff_sha256, many.diff_sha256);
    assert!(loaded.patch_text.is_some());
    assert!(!loaded.hunks.is_empty());
}

#[tokio::test]
async fn directory_trash_requires_no_indexed_descendants() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    init_repo(root);
    fs::create_dir_all(root.join("mixed/only/new")).unwrap();
    fs::write(root.join("mixed/tracked"), b"kept").unwrap();
    run_git(root, &["add", "."]);
    run_git(root, &["commit", "-m", "baseline"]);
    fs::write(root.join("mixed/only/new/a"), b"untracked").unwrap();
    fs::write(root.join("mixed/b"), b"untracked").unwrap();
    let bundle = get_worktree_diff(&GitExecutor::new(), None, root, &DiffScope::Uncommitted)
        .await
        .unwrap();
    assert_eq!(bundle.untracked_dirs, ["mixed/only", "mixed/only/new"]);
}
