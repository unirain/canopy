use std::collections::BTreeSet;
use std::fs;
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::TempDir;
use wa_diff_lib::edit::save_guard::{open_inline_edit, save_inline_edit, MAX_INLINE_EDIT_BYTES};
use wa_diff_lib::git::executor::GitExecutor;
use wa_diff_lib::ipc::types::{AppErrorCode, InlineEditSaveRequest};

fn run_git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {:?} failed in {}:\nstdout: {}\nstderr: {}",
        args,
        repo.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn init_temp_repo() -> (TempDir, PathBuf) {
    let dir = TempDir::new().expect("create temp dir");
    let repo = dir.path().join("repo");
    fs::create_dir_all(&repo).expect("create repo dir");
    run_git(&repo, &["init", "-b", "main"]);
    run_git(&repo, &["config", "user.name", "Test User"]);
    run_git(&repo, &["config", "user.email", "test@example.com"]);
    (dir, repo)
}

fn collect_relative_entries(root: &Path) -> BTreeSet<PathBuf> {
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

fn assert_git_fsck_clean(repo: &Path) {
    run_git(repo, &["fsck", "--no-progress"]);
}

#[tokio::test]
async fn clean_save_preserves_mode_inode_crlf_zero_temp_files_and_passes_git_fsck() {
    let (_tmp, repo) = init_temp_repo();
    let script_rel = "scripts/deploy.sh";
    let script_path = repo.join(script_rel);
    fs::create_dir_all(script_path.parent().unwrap()).expect("mkdir scripts");
    let head_bytes = b"#!/bin/sh\r\necho \"v1\"\r\necho \"done\"\r\n";
    fs::write(&script_path, head_bytes).expect("write initial script");
    fs::set_permissions(&script_path, fs::Permissions::from_mode(0o755)).expect("chmod 0755");
    run_git(&repo, &["add", script_rel]);
    run_git(&repo, &["commit", "-m", "initial crlf script"]);

    // Modify working tree with CRLF endings
    let wt_bytes = b"#!/bin/sh\r\necho \"v2\"\r\necho \"extra line\"\r\n";
    fs::write(&script_path, wt_bytes).expect("write working tree crlf");
    fs::set_permissions(&script_path, fs::Permissions::from_mode(0o755)).expect("chmod 0755");

    let before_entries = collect_relative_entries(&repo);
    let before_meta = fs::symlink_metadata(&script_path).expect("lstat before");
    let before_ino = before_meta.ino();
    let before_mode = before_meta.permissions().mode() & 0o777;
    assert_eq!(before_mode, 0o755);

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, script_rel)
        .await
        .expect("open inline edit");

    assert_eq!(session.line_ending, "crlf");
    assert!(!session.content.contains("\r\n"), "editor content should normalize to LF");
    assert_eq!(session.content, "#!/bin/sh\necho \"v2\"\necho \"extra line\"\n");
    assert_eq!(
        session.base_content.as_deref(),
        Some("#!/bin/sh\necho \"v1\"\necho \"done\"\n")
    );
    assert!(!session.has_staged_hunks);
    assert_eq!(session.ino, before_ino);

    // Save SHORTER content to verify `ftruncate` works cleanly without trailing garbage
    let shorter_content = "#!/bin/sh\necho \"v3\"\n".to_string();
    let refreshed = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: script_rel.to_string(),
            content: shorter_content.clone(),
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
    .expect("save shorter crlf edit");

    let disk_after = fs::read(&script_path).expect("read saved bytes");
    assert_eq!(disk_after, b"#!/bin/sh\r\necho \"v3\"\r\n");

    let after_meta = fs::symlink_metadata(&script_path).expect("lstat after");
    assert_eq!(after_meta.ino(), before_ino, "in-place save must preserve inode");
    assert_eq!(
        after_meta.permissions().mode() & 0o777,
        0o755,
        "in-place save must preserve POSIX executable mode"
    );
    assert_eq!(
        collect_relative_entries(&repo),
        before_entries,
        "zero stray or temporary files may appear inside target repo (BR-005)"
    );
    assert_eq!(refreshed.content, shorter_content);
    assert_eq!(refreshed.line_ending, "crlf");
    assert_eq!(refreshed.byte_size, disk_after.len() as u64);
    assert_ne!(refreshed.content_sha256, session.content_sha256);

    // Immediate second save using refreshed baseline identity must also succeed
    let longer_content = "#!/bin/sh\necho \"v4\"\necho \"line two\"\necho \"line three\"\n";
    let refreshed2 = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: script_rel.to_string(),
            content: longer_content.to_string(),
            line_ending: refreshed.line_ending.clone(),
            expected_dev: refreshed.dev,
            expected_ino: refreshed.ino,
            expected_mtime_ns: refreshed.mtime_ns,
            expected_byte_size: refreshed.byte_size,
            expected_content_sha256: refreshed.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect("second sequential save with refreshed session");

    assert_eq!(
        fs::read(&script_path).expect("read second save"),
        b"#!/bin/sh\r\necho \"v4\"\r\necho \"line two\"\r\necho \"line three\"\r\n"
    );
    assert_eq!(refreshed2.ino, before_ino);
    assert_eq!(collect_relative_entries(&repo), before_entries);
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn external_content_modification_blocks_save_without_overwriting() {
    let (_tmp, repo) = init_temp_repo();
    let rel = "src/app.ts";
    let full = repo.join(rel);
    fs::create_dir_all(full.parent().unwrap()).expect("mkdir src");
    fs::write(&full, "export const value = 100;\n").expect("write initial");
    run_git(&repo, &["add", rel]);
    run_git(&repo, &["commit", "-m", "initial"]);

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open edit");

    // External AI agent writes a same-length edit on disk
    let external_content = "export const value = 999;\n";
    fs::write(&full, external_content).expect("external edit");

    let err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "export const value = 200;\n".to_string(),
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
    .expect_err("external edit must trigger conflict");

    assert_eq!(err.code, AppErrorCode::ExternalEditConflict);
    // Zero bytes overwritten — external AI agent edit remains intact!
    assert_eq!(fs::read_to_string(&full).expect("read disk"), external_content);
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn external_atomic_rename_inode_replacement_blocks_save() {
    let (_tmp, repo) = init_temp_repo();
    let rel = "src/config.json";
    let full = repo.join(rel);
    fs::create_dir_all(full.parent().unwrap()).expect("mkdir src");
    let identical_content = "{\n  \"port\": 8080\n}\n";
    fs::write(&full, identical_content).expect("write initial");
    run_git(&repo, &["add", rel]);
    run_git(&repo, &["commit", "-m", "initial"]);

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open edit");

    // External process performs atomic temp -> rename replacement with identical bytes (new inode!)
    let temp_sibling = repo.join("src/.external-tmp-rename");
    fs::write(&temp_sibling, identical_content).expect("write temp sibling");
    fs::rename(&temp_sibling, &full).expect("atomic rename over target");

    let replaced_ino = fs::symlink_metadata(&full).expect("lstat replaced").ino();
    assert_ne!(replaced_ino, session.ino, "atomic rename should allocate a new inode");

    let err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "{\n  \"port\": 9090\n}\n".to_string(),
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
    .expect_err("inode replacement must trigger conflict");

    assert_eq!(err.code, AppErrorCode::ExternalEditConflict);
    let details = err
        .extra
        .as_ref()
        .and_then(|e| e.details.as_deref())
        .unwrap_or("");
    assert!(
        details.contains("inode replaced"),
        "expected inode mismatch detail, got: {details}"
    );
    assert_eq!(fs::read_to_string(&full).expect("read untouched"), identical_content);
}

#[tokio::test]
async fn symlink_targets_and_symlink_swap_race_return_symlink_read_only() {
    let (tmp, repo) = init_temp_repo();
    let outside_secret = tmp.path().join("outside_secret.txt");
    let secret_original = "DO_NOT_MODIFY_OUTSIDE_REPO\n";
    fs::write(&outside_secret, secret_original).expect("write outside file");

    let regular_rel = "src/regular.txt";
    let regular_full = repo.join(regular_rel);
    fs::create_dir_all(regular_full.parent().unwrap()).expect("mkdir src");
    fs::write(&regular_full, "regular content\n").expect("write regular");

    // 1. Direct symlink inside repo pointing outside repo
    let direct_link = repo.join("src/link_out.txt");
    symlink(&outside_secret, &direct_link).expect("create direct symlink");

    // 2. Intermediate symlink directory inside repo
    let real_dir = tmp.path().join("outside_dir");
    fs::create_dir_all(&real_dir).expect("mkdir outside_dir");
    fs::write(real_dir.join("nested.txt"), "nested outside\n").expect("write nested");
    let linked_dir = repo.join("linked_dir");
    symlink(&real_dir, &linked_dir).expect("create dir symlink");

    run_git(&repo, &["add", "src/regular.txt"]);
    run_git(&repo, &["commit", "-m", "add regular"]);

    let executor = GitExecutor::new();

    let direct_err = open_inline_edit(&executor, &repo, "src/link_out.txt")
        .await
        .expect_err("direct symlink must fail");
    assert_eq!(direct_err.code, AppErrorCode::SymlinkReadOnly);

    let intermediate_err = open_inline_edit(&executor, &repo, "linked_dir/nested.txt")
        .await
        .expect_err("intermediate symlink dir must fail");
    assert_eq!(intermediate_err.code, AppErrorCode::SymlinkReadOnly);

    // 3. Symlink swap race: open regular file cleanly, then swap path to a symlink before save
    let session = open_inline_edit(&executor, &repo, regular_rel)
        .await
        .expect("open regular file");

    fs::remove_file(&regular_full).expect("remove regular");
    symlink(&outside_secret, &regular_full).expect("swap with symlink");

    let race_err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: regular_rel.to_string(),
            content: "pwned\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect_err("symlink swap race must fail");
    assert_eq!(race_err.code, AppErrorCode::SymlinkReadOnly);

    // Even force_overwrite MUST refuse to follow a symlink!
    let forced_race_err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: regular_rel.to_string(),
            content: "pwned force\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: true,
        },
    )
    .await
    .expect_err("force overwrite must NEVER follow symlink");
    assert_eq!(forced_race_err.code, AppErrorCode::SymlinkReadOnly);

    // Verify outside secret file was never touched
    assert_eq!(
        fs::read_to_string(&outside_secret).expect("read outside secret"),
        secret_original
    );
}

#[tokio::test]
async fn rejects_lfs_pointer_binary_oversized_non_utf8_readonly_and_path_escapes() {
    let (_tmp, repo) = init_temp_repo();
    fs::write(repo.join("README.md"), "# init\n").expect("write readme");
    run_git(&repo, &["add", "README.md"]);
    run_git(&repo, &["commit", "-m", "init"]);

    // Git LFS pointer file
    let lfs_content = concat!(
        "version https://git-lfs.github.com/spec/v1\n",
        "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\n",
        "size 123456\n"
    );
    fs::write(repo.join("model.bin"), lfs_content).expect("write lfs pointer");

    // Binary file with NUL byte
    fs::write(repo.join("binary.dat"), [0x7f, b'E', b'L', b'F', 0x00, 0x01, 0x02])
        .expect("write binary");

    // Oversized file (> 2 MB)
    let oversized = vec![b'a'; (MAX_INLINE_EDIT_BYTES as usize) + 1];
    fs::write(repo.join("huge.txt"), oversized).expect("write huge file");

    // Non-UTF-8 byte stream (invalid Latin-1 / CP1252 bytes)
    fs::write(repo.join("latin1.txt"), [b'c', b'a', b'f', 0xe9, b'\n']).expect("write non-utf8");

    // Read-only permissions (0444)
    let ro_path = repo.join("locked.txt");
    fs::write(&ro_path, "cannot edit\n").expect("write locked");
    fs::set_permissions(&ro_path, fs::Permissions::from_mode(0o444)).expect("chmod 0444");

    let executor = GitExecutor::new();

    let lfs_err = open_inline_edit(&executor, &repo, "model.bin")
        .await
        .expect_err("LFS pointer must be read-only");
    assert!(
        lfs_err.message.to_ascii_lowercase().contains("lfs"),
        "expected LFS reason, got: {}",
        lfs_err.message
    );

    let bin_err = open_inline_edit(&executor, &repo, "binary.dat")
        .await
        .expect_err("binary file must be read-only");
    assert!(
        bin_err.message.to_ascii_lowercase().contains("binary"),
        "expected binary reason, got: {}",
        bin_err.message
    );

    let big_err = open_inline_edit(&executor, &repo, "huge.txt")
        .await
        .expect_err(">2MB file must be read-only");
    assert!(
        big_err.message.contains("2 MB"),
        "expected 2 MB limit reason, got: {}",
        big_err.message
    );

    let utf8_err = open_inline_edit(&executor, &repo, "latin1.txt")
        .await
        .expect_err("non-UTF-8 file must be read-only");
    assert!(
        utf8_err.message.to_ascii_lowercase().contains("utf-8"),
        "expected UTF-8 reason, got: {}",
        utf8_err.message
    );

    let ro_err = open_inline_edit(&executor, &repo, "locked.txt")
        .await
        .expect_err("0444 file must be read-only");
    assert!(
        ro_err.message.to_ascii_lowercase().contains("read-only"),
        "expected read-only reason, got: {}",
        ro_err.message
    );

    // Path traversal & .git internal escapes
    assert_eq!(
        open_inline_edit(&executor, &repo, "../escape.txt")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        open_inline_edit(&executor, &repo, ".git/config")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        open_inline_edit(&executor, &repo, "/etc/hosts")
            .await
            .unwrap_err()
            .code,
        AppErrorCode::InvalidPath
    );

    // Restore write bit so TempDir cleanup succeeds cleanly
    fs::set_permissions(&ro_path, fs::Permissions::from_mode(0o644)).expect("restore mode");
}

#[tokio::test]
async fn force_overwrite_succeeds_after_conflict_and_returns_refreshed_identity() {
    let (_tmp, repo) = init_temp_repo();
    let rel = "notes.md";
    let full = repo.join(rel);
    fs::write(&full, "# Title\nline 1\n").expect("write initial");
    run_git(&repo, &["add", rel]);
    run_git(&repo, &["commit", "-m", "init"]);

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open edit");

    // External writer modifies disk
    fs::write(&full, "# Title\nexternal agent edit\n").expect("external write");

    // First attempt without force must fail
    let conflict = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "# Title\nuser confirmed overwrite\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect_err("conflict expected");
    assert_eq!(conflict.code, AppErrorCode::ExternalEditConflict);

    // Retry with explicit strong-confirmed force_overwrite = true
    let overwritten = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "# Title\nuser confirmed overwrite\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: true,
        },
    )
    .await
    .expect("force overwrite should succeed");

    assert_eq!(
        fs::read_to_string(&full).expect("read overwritten"),
        "# Title\nuser confirmed overwrite\n"
    );
    assert_eq!(overwritten.content, "# Title\nuser confirmed overwrite\n");

    // Follow-up normal save using refreshed identity must pass cleanly
    let follow_up = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "# Title\nfollow-up edit\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: overwritten.dev,
            expected_ino: overwritten.ino,
            expected_mtime_ns: overwritten.mtime_ns,
            expected_byte_size: overwritten.byte_size,
            expected_content_sha256: overwritten.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect("follow-up clean save should succeed");
    assert_eq!(follow_up.content, "# Title\nfollow-up edit\n");
    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn detects_partially_staged_hunks_and_preserves_staged_index_on_save() {
    let (_tmp, repo) = init_temp_repo();
    let rel = "src/lib.rs";
    let full = repo.join(rel);
    fs::create_dir_all(full.parent().unwrap()).expect("mkdir src");
    let head_content = "pub fn a() -> i32 { 1 }\npub fn b() -> i32 { 2 }\n";
    fs::write(&full, head_content).expect("write head");
    run_git(&repo, &["add", rel]);
    run_git(&repo, &["commit", "-m", "initial"]);

    // Stage change to fn a()
    let staged_content = "pub fn a() -> i32 { 10 }\npub fn b() -> i32 { 2 }\n";
    fs::write(&full, staged_content).expect("write staged");
    run_git(&repo, &["add", rel]);

    // Make additional unstaged change to fn b()
    let wt_content = "pub fn a() -> i32 { 10 }\npub fn b() -> i32 { 20 }\n";
    fs::write(&full, wt_content).expect("write unstaged");

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open partially staged file");

    assert!(
        session.has_staged_hunks,
        "must accurately detect staged index hunks for partially staged file"
    );
    assert_eq!(session.base_content.as_deref(), Some(head_content));

    // Inline save modifies working tree only — must NOT touch staged index
    let updated = "pub fn a() -> i32 { 10 }\npub fn b() -> i32 { 30 }\n";
    let saved = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: updated.to_string(),
            line_ending: "lf".to_string(),
            expected_dev: session.dev,
            expected_ino: session.ino,
            expected_mtime_ns: session.mtime_ns,
            expected_byte_size: session.byte_size,
            expected_content_sha256: session.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect("save working tree edit");

    assert!(saved.has_staged_hunks);
    assert_eq!(fs::read_to_string(&full).expect("read wt"), updated);
    let index_blob = run_git(&repo, &["show", &format!(":{rel}")]);
    assert_eq!(
        index_blob, staged_content,
        "staged index hunks must remain untouched by inline working-tree save"
    );

    // Untracked file should report has_staged_hunks = false and base_content = None
    let untracked = "src/new_untracked.rs";
    fs::write(repo.join(untracked), "pub const NEW: bool = true;\n").expect("write untracked");
    let untracked_session = open_inline_edit(&executor, &repo, untracked)
        .await
        .expect("open untracked file");
    assert!(!untracked_session.has_staged_hunks);
    assert!(untracked_session.base_content.is_none());

    assert_git_fsck_clean(&repo);
}

#[tokio::test]
async fn linked_worktree_inline_edit_succeeds_cleanly_with_zero_temp_files() {
    let (tmp, main_repo) = init_temp_repo();
    let rel = "app.py";
    fs::write(main_repo.join(rel), "print('main')\n").expect("write main app.py");
    run_git(&main_repo, &["add", rel]);
    run_git(&main_repo, &["commit", "-m", "init main"]);

    let linked_wt = tmp.path().join("linked-wt");
    run_git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/inline",
            linked_wt.to_str().unwrap(),
        ],
    );

    let before_entries = collect_relative_entries(&linked_wt);
    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &linked_wt, rel)
        .await
        .expect("open linked worktree file");
    assert_eq!(session.base_content.as_deref(), Some("print('main')\n"));
    assert!(!session.has_staged_hunks);

    let saved = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: linked_wt.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "print('linked-worktree-edit')\n".to_string(),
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
    .expect("save in linked worktree");

    assert_eq!(saved.content, "print('linked-worktree-edit')\n");
    assert_eq!(
        fs::read_to_string(linked_wt.join(rel)).expect("read linked"),
        "print('linked-worktree-edit')\n"
    );
    assert_eq!(collect_relative_entries(&linked_wt), before_entries);
    assert_git_fsck_clean(&main_repo);
}

#[tokio::test]
async fn unborn_head_and_external_mtime_change_are_handled_safely() {
    let (_tmp, repo) = init_temp_repo();
    // Unborn HEAD repository (zero commits yet)
    let rel = "first.txt";
    let full = repo.join(rel);
    fs::write(&full, "draft v1\n").expect("write unborn file");

    let executor = GitExecutor::new();
    let session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open file in unborn-HEAD repo");
    assert!(session.base_content.is_none());
    assert!(!session.has_staged_hunks);

    // Stage the file on unborn HEAD and confirm has_staged_hunks becomes true
    run_git(&repo, &["add", rel]);
    let staged_session = open_inline_edit(&executor, &repo, rel)
        .await
        .expect("open staged file in unborn-HEAD repo");
    assert!(staged_session.has_staged_hunks);

    // Externally touch mtime forward without changing content, byte_size, or inode
    let file_handle = fs::OpenOptions::new()
        .write(true)
        .open(&full)
        .expect("open for mtime touch");
    let future_time = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
    file_handle.set_modified(future_time).expect("set_modified");
    drop(file_handle);

    let err = save_inline_edit(
        &executor,
        InlineEditSaveRequest {
            worktree_path: repo.to_string_lossy().into_owned(),
            file_path: rel.to_string(),
            content: "draft v2\n".to_string(),
            line_ending: "lf".to_string(),
            expected_dev: staged_session.dev,
            expected_ino: staged_session.ino,
            expected_mtime_ns: staged_session.mtime_ns,
            expected_byte_size: staged_session.byte_size,
            expected_content_sha256: staged_session.content_sha256.clone(),
            force_overwrite: false,
        },
    )
    .await
    .expect_err("mtime-only modification must trigger conflict");
    assert_eq!(err.code, AppErrorCode::ExternalEditConflict);
    assert_eq!(fs::read_to_string(&full).expect("read untouched"), "draft v1\n");
}
