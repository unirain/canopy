use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use tempfile::tempdir;
use wa_diff_lib::diagnostics::DiagnosticsService;
use wa_diff_lib::env::EnvResolver;
use wa_diff_lib::git::commit::{check_head_pushed, commit_changes};
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::git::patch::{
    build_hunk_patch, build_line_selection_patch, build_parsed_hunk_patch,
    build_parsed_line_selection_patch, parse_unified_patch_hunks, PatchBuildOptions,
};
use wa_diff_lib::git::staging::{stage_files, stage_hunk, unstage_files, unstage_hunk};
use wa_diff_lib::ipc::types::{AppErrorCode, DiffHunk, DiffLine};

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
    run_git(dir, &["init", "-b", "main"]);
    run_git(dir, &["config", "user.name", "wa-diff Tester"]);
    run_git(dir, &["config", "user.email", "tester@wa-diff.local"]);
    run_git(dir, &["config", "commit.gpgsign", "false"]);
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

fn index_blob_content(dir: &Path, path: &str) -> String {
    let spec = format!(":{path}");
    run_git(dir, &["show", &spec])
}

fn check_patch_with_git_apply(dir: &Path, patch: &str, reverse: bool) {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .arg("apply")
        .arg("--cached")
        .arg("--check")
        .arg("--unidiff-zero");
    if reverse {
        cmd.arg("--reverse");
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().expect("spawn git apply --check");
    use std::io::Write;
    child
        .stdin
        .as_mut()
        .expect("stdin")
        .write_all(patch.as_bytes())
        .expect("write patch");
    let out = child.wait_with_output().expect("wait git apply --check");
    assert!(
        out.status.success(),
        "git apply --cached --check (reverse={reverse}) rejected patch:\n--- PATCH ---\n{patch}\n--- STDERR ---\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn patch_builder_handles_eof_no_newline_single_line_and_adjacent_hunks() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("patch-edge-repo");
    fs::create_dir_all(&repo).unwrap();
    init_repo(&repo);

    // 1. EOF no-newline: file without trailing newline
    fs::write(repo.join("eof.txt"), "line1\nline2").unwrap();
    // 2. Single-line file for single-line delete / add
    fs::write(repo.join("single.txt"), "only\n").unwrap();
    // 3. Multi-hunk file with 20 lines so two separate hunks exist
    let initial_multi: String = (1..=20).map(|i| format!("row-{i:02}\n")).collect();
    fs::write(repo.join("multi.txt"), &initial_multi).unwrap();

    run_git(&repo, &["add", "--", "eof.txt", "single.txt", "multi.txt"]);
    run_git(&repo, &["commit", "-m", "initial fixture"]);

    let executor = GitExecutor::new();

    // --- Edge Case A: EOF no-newline append line, stage ONLY appended line ---
    fs::write(repo.join("eof.txt"), "line1\nline2\nline3\n").unwrap();
    let eof_diff = run_git(&repo, &["diff", "--no-color", "--", "eof.txt"]);
    let parsed_eof = parse_unified_patch_hunks(&eof_diff);
    assert_eq!(parsed_eof.len(), 1);
    assert_eq!(parsed_eof[0].hunks.len(), 1);

    // Line indices: 0=` line1`, 1=`-line2` (no_nl), 2=`+line2`, 3=`+line3`
    let line3_only_patch =
        build_parsed_line_selection_patch(&parsed_eof[0], 0, &[3], false).expect("line3 patch");
    check_patch_with_git_apply(&repo, &line3_only_patch, false);
    stage_hunk(&executor, &repo, &line3_only_patch)
        .await
        .expect("stage eof line3");
    assert_eq!(index_blob_content(&repo, "eof.txt"), "line1\nline2\nline3\n");

    // Unstage whole staged hunk back to no-newline EOF
    let staged_eof_diff = run_git(&repo, &["diff", "--no-color", "--cached", "--", "eof.txt"]);
    let parsed_staged_eof = parse_unified_patch_hunks(&staged_eof_diff);
    let reverse_eof_patch =
        build_parsed_hunk_patch(&parsed_staged_eof[0], 0, true).expect("reverse eof patch");
    check_patch_with_git_apply(&repo, &reverse_eof_patch, true);
    unstage_hunk(&executor, &repo, &reverse_eof_patch)
        .await
        .expect("unstage eof hunk");
    assert_eq!(index_blob_content(&repo, "eof.txt"), "line1\nline2");

    // --- Edge Case B: Replace EOF no-newline line with another no-newline line ---
    fs::write(repo.join("eof.txt"), "line1\nline2_updated").unwrap();
    let eof_replace_diff = run_git(&repo, &["diff", "--no-color", "--", "eof.txt"]);
    let parsed_replace = parse_unified_patch_hunks(&eof_replace_diff);
    let replace_patch =
        build_parsed_hunk_patch(&parsed_replace[0], 0, false).expect("replace no-nl patch");
    check_patch_with_git_apply(&repo, &replace_patch, false);
    stage_hunk(&executor, &repo, &replace_patch)
        .await
        .expect("stage no-nl replace");
    assert_eq!(index_blob_content(&repo, "eof.txt"), "line1\nline2_updated");

    // --- Edge Case C: Single-line deletion & single-line addition ---
    fs::write(repo.join("single.txt"), "").unwrap();
    let del_diff = run_git(&repo, &["diff", "--no-color", "--", "single.txt"]);
    let parsed_del = parse_unified_patch_hunks(&del_diff);
    let del_patch = build_parsed_hunk_patch(&parsed_del[0], 0, false).expect("single del patch");
    check_patch_with_git_apply(&repo, &del_patch, false);
    stage_hunk(&executor, &repo, &del_patch)
        .await
        .expect("stage single line deletion");
    assert_eq!(index_blob_content(&repo, "single.txt"), "");

    // Now add a single line into the empty indexed file
    fs::write(repo.join("single.txt"), "reborn\n").unwrap();
    let add_diff = run_git(&repo, &["diff", "--no-color", "--", "single.txt"]);
    let parsed_add = parse_unified_patch_hunks(&add_diff);
    let add_patch = build_parsed_hunk_patch(&parsed_add[0], 0, false).expect("single add patch");
    check_patch_with_git_apply(&repo, &add_patch, false);
    stage_hunk(&executor, &repo, &add_patch)
        .await
        .expect("stage single line add");
    assert_eq!(index_blob_content(&repo, "single.txt"), "reborn\n");

    // --- Edge Case D: Adjacent / multi-hunk file (stage Hunk 1 first, then Hunk 0, then unstage Hunk 1) ---
    let mut multi_lines: Vec<String> = (1..=20).map(|i| format!("row-{i:02}")).collect();
    multi_lines[1] = "row-02-edited".to_string();
    multi_lines.insert(2, "row-02-inserted-a".to_string());
    multi_lines.insert(3, "row-02-inserted-b".to_string());
    // Edit near bottom (Hunk 1)
    let last_idx = multi_lines.len() - 2;
    multi_lines[last_idx] = "row-19-edited".to_string();
    let new_multi = format!("{}\n", multi_lines.join("\n"));
    fs::write(repo.join("multi.txt"), &new_multi).unwrap();

    let multi_diff = run_git(&repo, &["diff", "--no-color", "--", "multi.txt"]);
    let parsed_multi = parse_unified_patch_hunks(&multi_diff);
    assert_eq!(parsed_multi[0].hunks.len(), 2, "expected 2 separate hunks");

    // Stage Hunk 1 ONLY while Hunk 0 remains unstaged!
    let hunk1_patch = build_parsed_hunk_patch(&parsed_multi[0], 1, false).expect("hunk 1 patch");
    check_patch_with_git_apply(&repo, &hunk1_patch, false);
    stage_hunk(&executor, &repo, &hunk1_patch)
        .await
        .expect("stage hunk 1");

    let index_after_hunk1 = index_blob_content(&repo, "multi.txt");
    assert!(index_after_hunk1.contains("row-02\n"));
    assert!(!index_after_hunk1.contains("row-02-edited"));
    assert!(index_after_hunk1.contains("row-19-edited\n"));

    // Now line-level stage ONLY `row-02-edited` and `row-02-inserted-a` from Hunk 0 (leaving `row-02-inserted-b` unstaged!)
    let remaining_diff = run_git(&repo, &["diff", "--no-color", "--", "multi.txt"]);
    let parsed_rem = parse_unified_patch_hunks(&remaining_diff);
    assert_eq!(parsed_rem[0].hunks.len(), 1);
    let h0 = &parsed_rem[0].hunks[0];
    let idx_del = h0
        .lines
        .iter()
        .position(|l| l.content == "row-02")
        .expect("del row-02");
    let idx_edited = h0
        .lines
        .iter()
        .position(|l| l.content == "row-02-edited")
        .expect("add row-02-edited");
    let idx_ins_a = h0
        .lines
        .iter()
        .position(|l| l.content == "row-02-inserted-a")
        .expect("add ins-a");

    let partial_h0_patch = build_parsed_line_selection_patch(
        &parsed_rem[0],
        0,
        &[idx_del, idx_edited, idx_ins_a],
        false,
    )
    .expect("partial h0");
    check_patch_with_git_apply(&repo, &partial_h0_patch, false);
    stage_hunk(&executor, &repo, &partial_h0_patch)
        .await
        .expect("stage partial h0");

    let index_after_partial = index_blob_content(&repo, "multi.txt");
    assert!(index_after_partial.contains("row-02-edited\n"));
    assert!(index_after_partial.contains("row-02-inserted-a\n"));
    assert!(!index_after_partial.contains("row-02-inserted-b"));
    assert!(index_after_partial.contains("row-19-edited\n"));

    // Now unstage ONLY `row-02-inserted-a` from the staged multi-hunk diff, AND unstage Hunk 1 (which is shifted by +1 line!)
    let staged_multi_diff = run_git(&repo, &["diff", "--no-color", "--cached", "--", "multi.txt"]);
    let parsed_staged_multi = parse_unified_patch_hunks(&staged_multi_diff);
    assert_eq!(parsed_staged_multi[0].hunks.len(), 2);

    // Unstage Hunk 1 first (whose `new_start` is shifted relative to `old_start`!)
    let unstage_h1 =
        build_parsed_hunk_patch(&parsed_staged_multi[0], 1, true).expect("unstage hunk 1");
    check_patch_with_git_apply(&repo, &unstage_h1, true);
    unstage_hunk(&executor, &repo, &unstage_h1)
        .await
        .expect("unstage hunk 1");

    let index_after_unstage_h1 = index_blob_content(&repo, "multi.txt");
    assert!(index_after_unstage_h1.contains("row-19\n"));
    assert!(!index_after_unstage_h1.contains("row-19-edited"));
    assert!(index_after_unstage_h1.contains("row-02-inserted-a\n"));

    // Now line-level unstage ONLY `row-02-inserted-a` using `DiffHunk` API (`build_line_selection_patch`)
    let staged_after_h1 = run_git(&repo, &["diff", "--no-color", "--cached", "--", "multi.txt"]);
    let parsed_staged_h0 = parse_unified_patch_hunks(&staged_after_h1);
    let ph0 = &parsed_staged_h0[0].hunks[0];
    let diff_hunk = DiffHunk {
        index: 0,
        header: format!(
            "@@ -{},{} +{},{} @@",
            ph0.old_start, ph0.old_lines, ph0.new_start, ph0.new_lines
        ),
        old_start: ph0.old_start,
        old_lines: ph0.old_lines,
        new_start: ph0.new_start,
        new_lines: ph0.new_lines,
        staged: true,
        lines: ph0
            .lines
            .iter()
            .map(|l| DiffLine {
                kind: match l.kind {
                    wa_diff_lib::git::patch::PatchLineKind::Add => "add".into(),
                    wa_diff_lib::git::patch::PatchLineKind::Del => "del".into(),
                    wa_diff_lib::git::patch::PatchLineKind::Context => "context".into(),
                },
                old_line: None,
                new_line: None,
                content: l.content.clone(),
            })
            .collect(),
    };
    let ins_a_idx = diff_hunk
        .lines
        .iter()
        .position(|l| l.content == "row-02-inserted-a")
        .expect("staged ins-a");
    let unstage_ins_a = build_line_selection_patch(
        "multi.txt",
        "multi.txt",
        &diff_hunk,
        &[ins_a_idx],
        true,
        &PatchBuildOptions::default(),
    )
    .expect("build_line_selection_patch reverse");
    check_patch_with_git_apply(&repo, &unstage_ins_a, true);
    unstage_hunk(&executor, &repo, &unstage_ins_a)
        .await
        .expect("unstage ins-a");

    let index_final = index_blob_content(&repo, "multi.txt");
    assert!(index_final.contains("row-02-edited\n"));
    assert!(!index_final.contains("row-02-inserted-a"));
    assert!(!index_final.contains("row-02-inserted-b"));

    // --- Edge Case E: `build_hunk_patch` on an untracked new file ---
    fs::write(repo.join("brand_new.txt"), "alpha\nbeta\ngamma\n").unwrap();
    let new_hunk = DiffHunk {
        index: 0,
        header: "@@ -0,0 +1,3 @@".into(),
        old_start: 0,
        old_lines: 0,
        new_start: 1,
        new_lines: 3,
        staged: false,
        lines: vec![
            DiffLine { kind: "add".into(), old_line: None, new_line: Some(1), content: "alpha".into() },
            DiffLine { kind: "add".into(), old_line: None, new_line: Some(2), content: "beta".into() },
            DiffLine { kind: "add".into(), old_line: None, new_line: Some(3), content: "gamma".into() },
        ],
    };
    let new_opts = PatchBuildOptions {
        new_file: true,
        ..Default::default()
    };
    let partial_new =
        build_line_selection_patch("brand_new.txt", "brand_new.txt", &new_hunk, &[0, 2], false, &new_opts)
            .expect("partial new file patch");
    stage_hunk(&executor, &repo, &partial_new)
        .await
        .expect("stage partial new file");
    assert_eq!(index_blob_content(&repo, "brand_new.txt"), "alpha\ngamma\n");

    // Partial unstage of `gamma` leaves `alpha` in index; whole unstage removes file from index
    let staged_new_diff = run_git(&repo, &["diff", "--no-color", "--cached", "--", "brand_new.txt"]);
    let parsed_staged_new = parse_unified_patch_hunks(&staged_new_diff);
    let partial_unstage_new =
        build_parsed_line_selection_patch(&parsed_staged_new[0], 0, &[1], true)
            .expect("partial unstage new");
    unstage_hunk(&executor, &repo, &partial_unstage_new)
        .await
        .expect("unstage gamma from new file");
    assert_eq!(index_blob_content(&repo, "brand_new.txt"), "alpha\n");

    let whole_hunk_patch =
        build_hunk_patch("brand_new.txt", "brand_new.txt", &DiffHunk {
            index: 0,
            header: "@@ -0,0 +1,1 @@".into(),
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: 1,
            staged: true,
            lines: vec![DiffLine {
                kind: "add".into(),
                old_line: None,
                new_line: Some(1),
                content: "alpha".into(),
            }],
        }, true, &new_opts).expect("whole unstage new");
    unstage_hunk(&executor, &repo, &whole_hunk_patch)
        .await
        .expect("unstage whole new file");
    let status_after = run_git(&repo, &["status", "--porcelain", "--", "brand_new.txt"]);
    assert_eq!(status_after.trim(), "?? brand_new.txt");

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn unstage_files_uses_git_rm_cached_on_unborn_head_and_handles_special_filenames() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("unborn-repo");
    fs::create_dir_all(&repo).unwrap();
    init_repo(&repo);

    // Special filenames: leading `-` (flag injection guard) & spaces/Unicode (`SEC-005`)
    let special_a = "-evil.txt".to_string();
    let special_b = "spaces & quotes 中文.txt".to_string();
    fs::write(repo.join(&special_a), "flag file\n").unwrap();
    fs::write(repo.join(&special_b), "unicode file\n").unwrap();

    let executor = GitExecutor::new();
    assert!(executor.is_unborn_head(&repo).await.expect("is_unborn_head"));
    assert!(
        !check_head_pushed(&executor, &repo)
            .await
            .expect("check_head_pushed on unborn"),
        "unborn HEAD must return false cleanly"
    );

    // Stage both files on unborn HEAD
    stage_files(&executor, &repo, &[special_a.clone(), special_b.clone()])
        .await
        .expect("stage files on unborn HEAD");
    let staged_list = run_git(&repo, &["diff", "--cached", "--name-only"]);
    assert!(staged_list.contains("-evil.txt"));

    // Unstage one file on unborn HEAD via `git rm --cached --` (spec.md approval condition #4)
    unstage_files(&executor, &repo, std::slice::from_ref(&special_a))
        .await
        .expect("unstage on unborn HEAD must succeed via git rm --cached --");

    // File must STILL exist on disk and be untracked, while special_b stays staged!
    assert!(repo.join(&special_a).exists());
    let status = run_git(&repo, &["status", "--porcelain"]);
    assert!(status.contains("?? -evil.txt"));
    assert!(status.contains("A  \"spaces & quotes "));

    // Commit special_b so HEAD is born, then verify `git restore --staged --` works normally
    let sha = commit_changes(&executor, &repo, "initial commit", false)
        .await
        .expect("initial commit");
    assert_eq!(sha.len(), 40);
    assert!(!executor.is_unborn_head(&repo).await.unwrap());

    fs::write(repo.join(&special_b), "unicode updated\n").unwrap();
    stage_files(&executor, &repo, std::slice::from_ref(&special_b))
        .await
        .expect("stage updated");
    unstage_files(&executor, &repo, std::slice::from_ref(&special_b))
        .await
        .expect("unstage with born HEAD");
    let status_post = run_git(&repo, &["status", "--porcelain"]);
    assert!(status_post.contains(" M \"spaces & quotes "));

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn commit_amend_and_check_head_pushed_against_real_bare_remote() {
    let tmp = tempdir().expect("tempdir");
    let remote = tmp.path().join("origin.git");
    let repo = tmp.path().join("local-repo");
    fs::create_dir_all(&remote).unwrap();
    fs::create_dir_all(&repo).unwrap();

    run_git(&remote, &["init", "--bare", "-b", "main"]);
    init_repo(&repo);
    run_git(
        &repo,
        &["remote", "add", "origin", remote.to_str().expect("remote str")],
    );

    let executor = GitExecutor::new();

    fs::write(repo.join("app.rs"), "fn main() {}\n").unwrap();
    stage_files(&executor, &repo, &["app.rs".to_string()])
        .await
        .expect("stage app.rs");

    // Multi-line message with shell metacharacters (verified safe via stdin `-F -`)
    let complex_msg = "feat: add app entrypoint\n\nIncludes $HOME `backticks` \"quotes\" and --no-verify text.";
    let first_sha = commit_changes(&executor, &repo, complex_msg, false)
        .await
        .expect("commit first");
    assert_eq!(first_sha.len(), 40);
    let logged_msg = run_git(&repo, &["log", "-1", "--pretty=%B"]);
    assert_eq!(logged_msg.trim(), complex_msg);

    // No upstream yet -> false
    assert!(!check_head_pushed(&executor, &repo).await.unwrap());

    // Push to local bare remote -> HEAD is now pushed -> true!
    run_git(&repo, &["push", "-u", "origin", "main"]);
    assert!(
        check_head_pushed(&executor, &repo).await.unwrap(),
        "HEAD must be detected as pushed after pushing to origin/main"
    );

    // Create a local commit ahead of origin/main -> false!
    fs::write(repo.join("app.rs"), "fn main() { println!(\"v2\"); }\n").unwrap();
    stage_files(&executor, &repo, &["app.rs".to_string()])
        .await
        .unwrap();
    let second_sha = commit_changes(&executor, &repo, "feat: v2 local commit", false)
        .await
        .expect("commit second");
    assert_ne!(second_sha, first_sha);
    assert!(
        !check_head_pushed(&executor, &repo).await.unwrap(),
        "unpushed local commit ahead of origin/main must return false"
    );

    // Amend the unpushed commit -> new SHA and updated message
    fs::write(repo.join("app.rs"), "fn main() { println!(\"v2 amended\"); }\n").unwrap();
    stage_files(&executor, &repo, &["app.rs".to_string()])
        .await
        .unwrap();
    let amended_sha = commit_changes(&executor, &repo, "feat: v2 amended commit", true)
        .await
        .expect("amend unpushed commit");
    assert_ne!(amended_sha, second_sha);
    assert_eq!(
        run_git(&repo, &["log", "-1", "--pretty=%s"]).trim(),
        "feat: v2 amended commit"
    );
    // Parent of amended commit is still first_sha
    assert_eq!(
        run_git(&repo, &["rev-parse", "HEAD^"]).trim(),
        first_sha
    );

    // Push amended commit -> now pushed again -> true
    run_git(&repo, &["push", "origin", "main"]);
    assert!(check_head_pushed(&executor, &repo).await.unwrap());

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn rejecting_pre_commit_and_commit_msg_hooks_preserve_staged_hunks_and_full_stderr() {
    let tmp = tempdir().expect("tempdir");
    let repo = tmp.path().join("hooks-repo");
    fs::create_dir_all(&repo).unwrap();
    init_repo(&repo);

    fs::write(repo.join("service.rs"), "pub fn run() -> i32 { 1 }\n").unwrap();
    run_git(&repo, &["add", "--", "service.rs"]);
    run_git(&repo, &["commit", "-m", "base commit"]);
    let base_head = run_git(&repo, &["rev-parse", "HEAD"]).trim().to_string();

    let log_dir = tmp.path().join("logs");
    let db_path = tmp.path().join("wa-diff.db");
    let diag = Arc::new(DiagnosticsService::new(log_dir, db_path));
    let env = EnvResolver::global();
    let executor = GitExecutor::new()
        .with_diagnostics(Arc::clone(&diag))
        .with_env(env.vars().iter().map(|(k, v)| (k.clone(), v.clone())).collect());

    // Stage a real edit that must remain untouched when hooks reject
    fs::write(repo.join("service.rs"), "pub fn run() -> i32 { 42 }\n").unwrap();
    stage_files(&executor, &repo, &["service.rs".to_string()])
        .await
        .unwrap();

    // 1. Install a rejecting `pre-commit` hook that outputs custom domain stderr & stdout
    //    WITHOUT literally containing the word "hook" or "pre-commit" — verifying robust detection!
    let hooks_dir = repo.join(".git/hooks");
    let pre_commit_path = hooks_dir.join("pre-commit");
    fs::write(
        &pre_commit_path,
        "#!/bin/sh\necho 'STDOUT_LINT_CHECK: running cargo clippy'\necho 'STDERR_LINT_FAIL: forbidden unwrap() at service.rs:1' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&pre_commit_path, fs::Permissions::from_mode(0o755)).unwrap();

    let pre_err = commit_changes(&executor, &repo, "feat: change return value", false)
        .await
        .expect_err("pre-commit hook must reject commit (never --no-verify)");
    assert_eq!(pre_err.code, AppErrorCode::HookRejected);
    let extra = pre_err.extra.as_ref().expect("extra payload");
    let combined_hook_output = format!(
        "{}\n{}",
        extra.stderr.as_deref().unwrap_or(""),
        extra.stdout.as_deref().unwrap_or("")
    );
    assert!(
        combined_hook_output.contains("STDERR_LINT_FAIL: forbidden unwrap() at service.rs:1"),
        "full pre-commit stderr must be preserved: {combined_hook_output:?}"
    );
    assert!(
        combined_hook_output.contains("STDOUT_LINT_CHECK: running cargo clippy"),
        "full pre-commit stdout (routed via git hook runner) must be preserved: {combined_hook_output:?}"
    );

    // Staged index content and HEAD MUST be completely untouched (`FR-020`)!
    assert_eq!(
        index_blob_content(&repo, "service.rs"),
        "pub fn run() -> i32 { 42 }\n"
    );
    assert_eq!(run_git(&repo, &["rev-parse", "HEAD"]).trim(), base_head);

    // Remove pre-commit hook and install a rejecting `commit-msg` hook
    fs::remove_file(&pre_commit_path).unwrap();
    let commit_msg_path = hooks_dir.join("commit-msg");
    fs::write(
        &commit_msg_path,
        "#!/bin/sh\nMSG=$(cat \"$1\")\necho \"commit-msg policy rejected: '$MSG' missing ticket ID\" >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&commit_msg_path, fs::Permissions::from_mode(0o755)).unwrap();

    let msg_err = commit_changes(&executor, &repo, "feat: missing ticket", false)
        .await
        .expect_err("commit-msg hook must reject commit");
    assert_eq!(msg_err.code, AppErrorCode::HookRejected);
    let msg_stderr = msg_err
        .extra
        .as_ref()
        .and_then(|e| e.stderr.as_deref())
        .unwrap_or("");
    assert!(
        msg_stderr.contains("commit-msg policy rejected: 'feat: missing ticket' missing ticket ID"),
        "full commit-msg stderr must be preserved: {msg_stderr}"
    );
    // Staged index STILL untouched!
    assert_eq!(
        index_blob_content(&repo, "service.rs"),
        "pub fn run() -> i32 { 42 }\n"
    );
    assert_eq!(run_git(&repo, &["rev-parse", "HEAD"]).trim(), base_head);

    // Diagnostics snapshot captures recent git commands, live memory footprint, and EnvResolver hints
    let snap = diag.snapshot(3, env.hints().clone());
    assert_eq!(snap.watched_repo_count, 3);
    assert!(snap.env_hints.path_present);
    assert!(snap.memory.total_phys_footprint_bytes > 0);
    assert!(
        snap.recent_commands
            .iter()
            .any(|c| c.args.first().map(String::as_str) == Some("commit") && c.exit_code != 0),
        "diagnostics must record failing commit command"
    );

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn linked_worktree_staging_and_persistent_index_lock_report_exact_lock_path() {
    let tmp = tempdir().expect("tempdir");
    let main_repo = tmp.path().join("main-repo");
    let linked_wt = tmp.path().join("linked-wt");
    fs::create_dir_all(&main_repo).unwrap();
    init_repo(&main_repo);

    fs::write(main_repo.join("README.md"), "# Main\n").unwrap();
    run_git(&main_repo, &["add", "--", "README.md"]);
    run_git(&main_repo, &["commit", "-m", "initial"]);
    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/wt-test",
            linked_wt.to_str().unwrap(),
        ],
    );

    let executor = GitExecutor::new().with_index_lock_retry_delays(vec![
        Duration::from_millis(10),
        Duration::from_millis(10),
    ]);

    // Resolve the linked worktree's exact index.lock path via git rev-parse --git-path
    let expected_lock: PathBuf = executor
        .resolve_git_path(&linked_wt, "index.lock")
        .await
        .expect("resolve linked worktree index.lock");
    fs::write(&expected_lock, b"locked").unwrap();

    fs::write(linked_wt.join("README.md"), "# Main\nUpdated in linked wt\n").unwrap();
    let lock_err = stage_files(&executor, &linked_wt, &["README.md".to_string()])
        .await
        .expect_err("persistent index.lock must return IndexLocked");
    assert_eq!(lock_err.code, AppErrorCode::IndexLocked);
    assert_eq!(
        lock_err.extra.as_ref().and_then(|e| e.lock_path.as_deref()),
        Some(expected_lock.to_str().unwrap()),
        "IndexLocked must report exact resolved linked-worktree lockPath"
    );
    // Must NEVER auto-delete index.lock!
    assert!(expected_lock.exists(), "wa-diff must never auto-delete index.lock");

    // Once external lock clears, stage + commit succeeds cleanly in linked worktree
    fs::remove_file(&expected_lock).unwrap();
    stage_files(&executor, &linked_wt, &["README.md".to_string()])
        .await
        .expect("stage after lock cleared");
    let sha = commit_changes(&executor, &linked_wt, "feat: commit from linked worktree", false)
        .await
        .expect("commit in linked worktree");
    assert_eq!(sha.len(), 40);

    assert_git_fsck_clean(&main_repo);
    assert_git_fsck_clean(&linked_wt);
}
