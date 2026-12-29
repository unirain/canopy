use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{Duration as ChronoDuration, SecondsFormat, Utc};
use tempfile::tempdir;

use wa_diff_lib::env::{is_allowlisted_env_key, parse_env_nul_bytes, EnvResolver};
use wa_diff_lib::ipc::types::{
    Annotation, AppError, AppErrorCode, AppResult, CreateAnnotationInput, ExternalEditor,
    ViewedRecord, WorkspaceRoot,
};
use wa_diff_lib::os::{
    canonicalize_inside_roots, copy_to_clipboard_with, detect_external_editors,
    detect_external_editors_in, is_cloud_synced_path, is_local_volume, move_to_trash,
    move_to_trash_with, open_in_external_tool_with, probe_volume, validate_trash_target,
    ClipboardBackend, LaunchInvocation, ProcessLauncher, TrashBackend,
};
use wa_diff_lib::store::{
    backups_dir_for, list_migration_backups, PresentViewedKey, ReviewStore, SchemaMigration,
    StoredRepo, LATEST_SCHEMA_VERSION, MAX_MIGRATION_BACKUPS, MIGRATIONS,
};

// -----------------------------------------------------------------------------
// Store tests: permissions, WAL, migrations & backup rotation, CRUD, Relocate, Housekeeping
// -----------------------------------------------------------------------------

#[test]
fn store_enforces_0700_dir_0600_db_and_wal_mode() {
    let tmp = tempdir().expect("tempdir");
    let secure_dir = tmp.path().join("wa-diff-app-support");
    let db_path = secure_dir.join("wa-diff.db");

    let store = ReviewStore::open(&db_path).expect("open store");
    assert_eq!(store.schema_version().expect("schema_version"), LATEST_SCHEMA_VERSION);
    assert_eq!(
        store.journal_mode().expect("journal_mode").to_ascii_lowercase(),
        "wal"
    );

    let dir_mode = fs::metadata(&secure_dir)
        .expect("dir meta")
        .permissions()
        .mode()
        & 0o777;
    let db_mode = fs::metadata(&db_path)
        .expect("db meta")
        .permissions()
        .mode()
        & 0o777;

    assert_eq!(dir_mode, 0o700, "parent directory must be 0700 (SEC-001)");
    assert_eq!(db_mode, 0o600, "SQLite database file must be 0600 (SEC-001)");
}

#[test]
fn store_pre_migration_backups_created_and_rotated_to_latest_five() {
    let tmp = tempdir().expect("tempdir");
    let db_path = tmp.path().join("app-support").join("wa-diff.db");

    // Step 1: Initial creation at v1 should NOT create a backup (brand-new DB).
    {
        let store = ReviewStore::open(&db_path).expect("open initial v1");
        store.set_default_editor_id("vscode").expect("seed preference");
    }
    assert!(
        list_migration_backups(&db_path)
            .expect("list backups")
            .is_empty(),
        "brand-new DB creation should not emit a redundant backup"
    );

    // Re-opening at the same version should also NOT create a backup.
    {
        let _store = ReviewStore::open(&db_path).expect("reopen v1");
    }
    assert!(
        list_migration_backups(&db_path)
            .expect("list backups")
            .is_empty(),
        "re-opening without pending migration should not create a backup"
    );

    // Step 2: Run 7 sequential forward migrations (v2..=v8) to exercise DR-004 5-backup rotation.
    let extra_migrations: [SchemaMigration; 7] = [
        SchemaMigration {
            version: 2,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v2 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 3,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v3 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 4,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v4 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 5,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v5 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 6,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v6 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 7,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v7 (id INTEGER PRIMARY KEY);",
        },
        SchemaMigration {
            version: 8,
            sql: "CREATE TABLE IF NOT EXISTS mig_test_v8 (id INTEGER PRIMARY KEY);",
        },
    ];

    let mut chain = MIGRATIONS.to_vec();
    for mig in extra_migrations {
        chain.push(mig);
        let store = ReviewStore::open_with_migrations(&db_path, &chain)
            .expect("open with forward migration");
        assert_eq!(store.schema_version().expect("version"), mig.version);
        assert_eq!(
            store.get_default_editor_id().expect("read pref").as_deref(),
            Some("vscode")
        );
    }

    let backups_dir = backups_dir_for(&db_path).expect("backups dir");
    let backups_dir_mode = fs::metadata(&backups_dir)
        .expect("backups dir meta")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(backups_dir_mode, 0o700);

    let backups = list_migration_backups(&db_path).expect("list rotated backups");
    assert_eq!(
        backups.len(),
        MAX_MIGRATION_BACKUPS,
        "must retain strictly the latest 5 backups (DR-004)"
    );

    // The 7 migrations upgraded from v1..=v7, so the oldest 2 (v1, v2) should be pruned
    // and the latest 5 (v3, v4, v5, v6, v7) should remain.
    let names: Vec<String> = backups
        .iter()
        .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert!(names[0].starts_with("wa-diff-v3-"), "got: {names:?}");
    assert!(names[4].starts_with("wa-diff-v7-"), "got: {names:?}");

    for backup in &backups {
        let mode = fs::metadata(backup).expect("backup meta").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "backup files must also be 0600");
        assert!(fs::metadata(backup).unwrap().len() > 0);
    }
}

#[test]
fn store_crud_workspaces_repos_viewed_annotations_and_preferences() {
    let tmp = tempdir().expect("tempdir");
    let store = ReviewStore::open(tmp.path().join("store/wa-diff.db")).expect("open");

    let ws = WorkspaceRoot {
        id: "ws-1".to_string(),
        path: "/Users/lim/code".to_string(),
        label: "Code".to_string(),
        added_at: Utc::now().to_rfc3339(),
    };
    store.upsert_workspace(&ws).expect("upsert workspace");
    assert_eq!(store.list_workspaces().expect("list workspaces").len(), 1);

    let repo = StoredRepo {
        id: "repo-1".to_string(),
        common_git_dir: "/Users/lim/code/alpha/.git".to_string(),
        name: "alpha".to_string(),
        root_path: "/Users/lim/code/alpha".to_string(),
        root_id: Some("ws-1".to_string()),
        missing_on_disk: false,
        last_scanned_at: Utc::now().to_rfc3339(),
        snapshot_json: Some("[]".to_string()),
    };
    store.upsert_repo(&repo).expect("upsert repo");
    assert_eq!(
        store.get_repo("repo-1").expect("get repo").expect("present").name,
        "alpha"
    );

    let viewed = ViewedRecord {
        repo_common_git_dir: repo.common_git_dir.clone(),
        worktree_path: repo.root_path.clone(),
        scope_key: "uncommitted".to_string(),
        file_path: "src/main.rs".to_string(),
        diff_sha256: "abc123".to_string(),
        status: "viewed".to_string(),
        updated_at: Utc::now().to_rfc3339(),
    };
    store.upsert_viewed_state(&viewed).expect("upsert viewed");
    assert_eq!(
        store
            .get_viewed_state(&repo.common_git_dir, &repo.root_path, "uncommitted", "src/main.rs")
            .expect("get viewed")
            .expect("exists")
            .status,
        "viewed"
    );
    assert!(store
        .mark_viewed_stale(&repo.common_git_dir, &repo.root_path, "uncommitted", "src/main.rs")
        .expect("mark stale"));
    assert_eq!(
        store
            .get_viewed_state(&repo.common_git_dir, &repo.root_path, "uncommitted", "src/main.rs")
            .expect("get stale")
            .expect("exists")
            .status,
        "stale"
    );

    let created = store
        .create_annotation(
            &CreateAnnotationInput {
                repo_common_git_dir: repo.common_git_dir.clone(),
                repo_name: "alpha".to_string(),
                worktree_path: repo.root_path.clone(),
                worktree_name: "main".to_string(),
                branch_or_sha: "main".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "src/main.rs".to_string(),
                side: "new".to_string(),
                start_line: 10,
                end_line: 14,
                snippet_text: "fn main() {}".to_string(),
                body_markdown: "Please handle errors cleanly".to_string(),
            },
            None,
        )
        .expect("create annotation");
    assert_eq!(created.status, "open");
    assert!(!created.snippet_hash.is_empty());

    let updated = store
        .update_annotation(&created.id, Some("Updated note"), Some("resolved"))
        .expect("update annotation");
    assert_eq!(updated.body_markdown, "Updated note");
    assert_eq!(updated.status, "resolved");

    // Preferences including default_editor_id
    assert_eq!(store.get_default_editor_id().expect("none initially"), None);
    store.set_default_editor_id("openidea").expect("set default editor");
    assert_eq!(
        store.get_default_editor_id().expect("read editor").as_deref(),
        Some("openidea")
    );
    store.set_default_editor_id("antigravity").expect("overwrite default editor");
    assert_eq!(
        store.get_default_editor_id().expect("read overwritten").as_deref(),
        Some("antigravity")
    );
}

#[test]
fn store_relocate_repo_updates_all_tables_atomically_and_rolls_back_on_conflict() {
    let tmp = tempdir().expect("tempdir");
    let store = ReviewStore::open(tmp.path().join("db/wa-diff.db")).expect("open");

    let old_root = "/Users/lim/code/project-a";
    let old_git = "/Users/lim/code/project-a/.git";
    let nested_wt = "/Users/lim/code/project-a/.worktrees/feat-1";
    let sibling_wt = "/Users/lim/code/project-a-wt-2";
    let new_root = "/Users/lim/archive/project-a";
    let new_git = "/Users/lim/archive/project-a/.git";
    let expected_nested_wt = "/Users/lim/archive/project-a/.worktrees/feat-1";

    // Unrelated repo whose path shares a string prefix ("project-a2") to ensure exact component matching
    let other_root = "/Users/lim/code/project-a2";
    let other_git = "/Users/lim/code/project-a2/.git";

    for (id, git, name, root, missing) in [
        ("r1", old_git, "project-a", old_root, true),
        ("r2", other_git, "project-a2", other_root, false),
    ] {
        store
            .upsert_repo(&StoredRepo {
                id: id.to_string(),
                common_git_dir: git.to_string(),
                name: name.to_string(),
                root_path: root.to_string(),
                root_id: None,
                missing_on_disk: missing,
                last_scanned_at: Utc::now().to_rfc3339(),
                snapshot_json: None,
            })
            .expect("upsert repo");
    }

    for (git, wt, file) in [
        (old_git, old_root, "src/lib.rs"),
        (old_git, nested_wt, "src/nested.rs"),
        (old_git, sibling_wt, "src/sibling.rs"),
        (other_git, other_root, "src/other.rs"),
    ] {
        store
            .upsert_viewed_state(&ViewedRecord {
                repo_common_git_dir: git.to_string(),
                worktree_path: wt.to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: file.to_string(),
                diff_sha256: "sha".to_string(),
                status: "viewed".to_string(),
                updated_at: Utc::now().to_rfc3339(),
            })
            .expect("upsert viewed");

        store
            .create_annotation(
                &CreateAnnotationInput {
                    repo_common_git_dir: git.to_string(),
                    repo_name: "repo".to_string(),
                    worktree_path: wt.to_string(),
                    worktree_name: "wt".to_string(),
                    branch_or_sha: "main".to_string(),
                    scope_key: "uncommitted".to_string(),
                    file_path: file.to_string(),
                    side: "new".to_string(),
                    start_line: 1,
                    end_line: 2,
                    snippet_text: "let x = 1;".to_string(),
                    body_markdown: "note".to_string(),
                },
                None,
            )
            .expect("create annotation");
    }

    // 1. Atomic rollback test: colliding target common_git_dir (other_git already exists in repos)
    let conflict_err = store
        .relocate_repo(old_git, other_git, old_root, other_root)
        .expect_err("relocating onto existing repo common_git_dir must fail");
    assert_eq!(conflict_err.code, AppErrorCode::StoreError);

    // Verify viewed_states and annotations were completely rolled back!
    assert_eq!(
        store
            .list_viewed_states(Some(old_git), None, None)
            .expect("list old viewed")
            .len(),
        3,
        "rollback must preserve all original viewed_states"
    );
    assert_eq!(
        store
            .list_annotations_for_repo(old_git)
            .expect("list old notes")
            .len(),
        3,
        "rollback must preserve all original annotations"
    );

    // 2. Successful transactional relocate
    let stats = store
        .relocate_repo(old_git, new_git, old_root, new_root)
        .expect("relocate repo");
    assert_eq!(stats.repos_updated, 1);
    assert_eq!(stats.viewed_updated, 3);
    assert_eq!(stats.annotations_updated, 3);

    let relocated_repo = store
        .get_repo("r1")
        .expect("get r1")
        .expect("r1 exists");
    assert_eq!(relocated_repo.common_git_dir, new_git);
    assert_eq!(relocated_repo.root_path, new_root);
    assert!(!relocated_repo.missing_on_disk);

    // Old git dir should have zero orphaned rows.
    assert!(store
        .list_viewed_states(Some(old_git), None, None)
        .expect("old viewed")
        .is_empty());
    assert!(store
        .list_annotations_for_repo(old_git)
        .expect("old notes")
        .is_empty());

    // New git dir has all 3 viewed rows with accurately rewritten worktree paths.
    let new_viewed = store
        .list_viewed_states(Some(new_git), None, None)
        .expect("new viewed");
    let wt_paths: Vec<&str> = new_viewed.iter().map(|v| v.worktree_path.as_str()).collect();
    assert!(wt_paths.contains(&new_root), "main worktree rewritten");
    assert!(
        wt_paths.contains(&expected_nested_wt),
        "nested worktree prefix rewritten"
    );
    assert!(
        wt_paths.contains(&sibling_wt),
        "external sibling worktree keeps its path while updating common_git_dir"
    );

    let new_notes = store
        .list_annotations_for_repo(new_git)
        .expect("new notes");
    assert_eq!(new_notes.len(), 3);
    assert!(new_notes.iter().any(|n| n.worktree_path == new_root));
    assert!(new_notes.iter().any(|n| n.worktree_path == expected_nested_wt));
    assert!(new_notes.iter().any(|n| n.worktree_path == sibling_wt));

    // Unrelated repo ("project-a2") remains completely untouched.
    assert_eq!(
        store
            .list_viewed_states(Some(other_git), None, None)
            .expect("other viewed")
            .len(),
        1
    );
    assert_eq!(
        store
            .list_annotations_for_repo(other_git)
            .expect("other notes")
            .len(),
        1
    );
}

#[test]
fn store_housekeeping_prunes_stale_viewed_and_expired_resolved_while_preserving_open_and_outdated() {
    let tmp = tempdir().expect("tempdir");
    let store = ReviewStore::open(tmp.path().join("db/wa-diff.db")).expect("open");

    let now = Utc::now();
    let ts_old = (now - ChronoDuration::days(120)).to_rfc3339_opts(SecondsFormat::Micros, true);
    let ts_recent = (now - ChronoDuration::days(30)).to_rfc3339_opts(SecondsFormat::Micros, true);

    let git = "/repo/.git";
    let wt = "/repo";

    // Two viewed states: one still present in scope, one no longer present.
    for file in ["keep.rs", "gone.rs"] {
        store
            .upsert_viewed_state(&ViewedRecord {
                repo_common_git_dir: git.to_string(),
                worktree_path: wt.to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: file.to_string(),
                diff_sha256: "hash".to_string(),
                status: "viewed".to_string(),
                updated_at: ts_old.clone(),
            })
            .expect("upsert viewed");
    }

    // Four annotations:
    // - open (120 days old) -> MUST BE PRESERVED
    // - outdated (120 days old) -> MUST BE PRESERVED
    // - resolved (30 days old) -> MUST BE PRESERVED
    // - resolved (120 days old) -> MUST BE PRUNED
    for (id, status, updated_at) in [
        ("note-open-old", "open", &ts_old),
        ("note-outdated-old", "outdated", &ts_old),
        ("note-resolved-recent", "resolved", &ts_recent),
        ("note-resolved-expired", "resolved", &ts_old),
    ] {
        store
            .insert_annotation(&Annotation {
                id: id.to_string(),
                repo_common_git_dir: git.to_string(),
                repo_name: "repo".to_string(),
                worktree_path: wt.to_string(),
                worktree_name: "main".to_string(),
                branch_or_sha: "main".to_string(),
                scope_key: "uncommitted".to_string(),
                file_path: "keep.rs".to_string(),
                side: "new".to_string(),
                start_line: 1,
                end_line: 3,
                snippet_text: "code".to_string(),
                snippet_hash: "h".to_string(),
                body_markdown: "comment".to_string(),
                status: status.to_string(),
                created_at: updated_at.clone(),
                updated_at: updated_at.clone(),
            })
            .expect("insert annotation");
    }

    let present_keys = vec![PresentViewedKey::new(git, wt, "uncommitted", "keep.rs")];
    let report = store
        .run_housekeeping_at(&present_keys, now)
        .expect("run housekeeping");

    assert_eq!(report.pruned_viewed_count, 1);
    assert_eq!(report.pruned_resolved_annotations_count, 1);

    // Viewed checks
    assert!(store
        .get_viewed_state(git, wt, "uncommitted", "keep.rs")
        .expect("get keep")
        .is_some());
    assert!(store
        .get_viewed_state(git, wt, "uncommitted", "gone.rs")
        .expect("get gone")
        .is_none());

    // Annotation checks (DR-005)
    assert!(store.get_annotation("note-open-old").expect("open").is_some());
    assert!(store
        .get_annotation("note-outdated-old")
        .expect("outdated")
        .is_some());
    assert!(store
        .get_annotation("note-resolved-recent")
        .expect("resolved recent")
        .is_some());
    assert!(store
        .get_annotation("note-resolved-expired")
        .expect("resolved expired")
        .is_none());
}

// -----------------------------------------------------------------------------
// EnvResolver tests: allowlist scrubbing, secret isolation, real login shell probe, timeout
// -----------------------------------------------------------------------------

#[test]
fn env_parser_scrubs_secrets_and_retains_allowlist() {
    let payload = b"Welcome to macOS shell!\nPATH=/opt/homebrew/bin:/usr/bin\0\
        SSH_AUTH_SOCK=/private/tmp/com.apple.launchd.xxx/Listeners\0\
        GNUPGHOME=/Users/lim/.gnupg\0\
        GIT_SSH_COMMAND=ssh -i /Users/lim/.ssh/id_ed25519\0\
        LANG=en_US.UTF-8\0\
        LC_ALL=en_US.UTF-8\0\
        LC_CTYPE=UTF-8\0\
        HOME=/Users/lim\0\
        TMPDIR=/var/folders/tmp\0\
        OPENAI_API_KEY=sk-secret-openai-value\0\
        GITHUB_TOKEN=ghp_secret_github_token\0\
        ANTHROPIC_API_KEY=sk-ant-secret\0\
        AWS_SECRET_ACCESS_KEY=aws-secret\0\
        LC_=malformed_empty_suffix\0\
        UNRELATED_VAR=should_be_dropped\0";

    let parsed = parse_env_nul_bytes(payload);

    // Allowlisted keys retained
    assert_eq!(
        parsed.get("PATH").map(String::as_str),
        Some("/opt/homebrew/bin:/usr/bin")
    );
    assert_eq!(
        parsed.get("SSH_AUTH_SOCK").map(String::as_str),
        Some("/private/tmp/com.apple.launchd.xxx/Listeners")
    );
    assert_eq!(
        parsed.get("GNUPGHOME").map(String::as_str),
        Some("/Users/lim/.gnupg")
    );
    assert_eq!(
        parsed.get("GIT_SSH_COMMAND").map(String::as_str),
        Some("ssh -i /Users/lim/.ssh/id_ed25519")
    );
    assert_eq!(parsed.get("LANG").map(String::as_str), Some("en_US.UTF-8"));
    assert_eq!(parsed.get("LC_ALL").map(String::as_str), Some("en_US.UTF-8"));
    assert_eq!(parsed.get("LC_CTYPE").map(String::as_str), Some("UTF-8"));
    assert_eq!(parsed.get("HOME").map(String::as_str), Some("/Users/lim"));
    assert_eq!(
        parsed.get("TMPDIR").map(String::as_str),
        Some("/var/folders/tmp")
    );

    // Non-allowlisted secrets strictly discarded
    for forbidden in [
        "OPENAI_API_KEY",
        "GITHUB_TOKEN",
        "ANTHROPIC_API_KEY",
        "AWS_SECRET_ACCESS_KEY",
        "LC_",
        "UNRELATED_VAR",
    ] {
        assert!(
            !parsed.contains_key(forbidden),
            "non-allowlisted key {forbidden} must be discarded"
        );
    }

    // Debug output must NEVER leak raw env values (SEC-003)
    let mut raw_map = BTreeMap::new();
    raw_map.insert("PATH".to_string(), "/custom/secret-path".to_string());
    raw_map.insert("OPENAI_API_KEY".to_string(), "sk-never-leak".to_string());
    let resolver = EnvResolver::from_raw_map(raw_map, "/bin/zsh");
    let dbg_str = format!("{resolver:?}");
    assert!(!dbg_str.contains("sk-never-leak"));
    assert!(!dbg_str.contains("/custom/secret-path"));
    assert!(resolver.hints().path_present);
}

#[test]
fn env_resolver_real_login_shell_probe_succeeds_and_obeys_allowlist() {
    let resolver = EnvResolver::resolve();
    let hints = resolver.hints();

    assert!(!hints.shell.is_empty());
    assert!(hints.path_present, "resolved login shell must include PATH");
    assert!(!hints.probe_timed_out, "real login shell probe should complete well under 3s");
    assert!(hints.probe_duration_ms < 3_000);
    assert!(resolver.path().is_some_and(|p| !p.is_empty()));

    for key in resolver.vars().keys() {
        assert!(
            is_allowlisted_env_key(key),
            "probed env leaked non-allowlisted key: {key}"
        );
    }
}

#[test]
fn env_resolver_enforces_timeout_and_falls_back_cleanly() {
    let tmp = tempdir().expect("tempdir");
    let slow_shell = tmp.path().join("slow-shell.sh");
    fs::write(&slow_shell, "#!/bin/sh\nsleep 5\n").expect("write slow shell");
    fs::set_permissions(&slow_shell, fs::Permissions::from_mode(0o755)).expect("chmod");

    let start = Instant::now();
    let resolver = EnvResolver::resolve_with_shell(
        slow_shell.to_str().unwrap(),
        Duration::from_millis(120),
    );
    let elapsed = start.elapsed();

    assert!(resolver.hints().probe_timed_out, "expected probe timeout flag");
    assert!(
        elapsed < Duration::from_secs(2),
        "timed-out shell must be killed promptly, took {elapsed:?}"
    );
    assert!(
        resolver.hints().path_present,
        "fallback PATH must still be populated on timeout"
    );
}

// -----------------------------------------------------------------------------
// OsBridge tests: SEC-002 path canonicalization, condition #4 symlink Trash,
// BR-003 error abort, volume locality, editor detection & argv-only launcher, clipboard
// -----------------------------------------------------------------------------

#[test]
fn canonicalize_rejects_dotdot_traversal_prefix_spoof_and_out_of_root_symlinks() {
    let tmp = tempdir().expect("tempdir");
    let root = tmp.path().join("repo");
    let sibling_prefix = tmp.path().join("repo2");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&sibling_prefix).unwrap();
    fs::create_dir_all(&outside).unwrap();

    let inside_file = root.join("ok.rs");
    let sibling_file = sibling_prefix.join("spoof.rs");
    let outside_file = outside.join("secret.txt");
    fs::write(&inside_file, "ok").unwrap();
    fs::write(&sibling_file, "spoof").unwrap();
    fs::write(&outside_file, "secret").unwrap();

    let escape_symlink = root.join("escape_link");
    symlink(&outside_file, &escape_symlink).expect("create out-of-root symlink");

    let roots = vec![root.clone()];

    // Valid in-root file
    let canon = canonicalize_inside_roots(&inside_file, &roots).expect("in-root ok");
    assert_eq!(canon, fs::canonicalize(&inside_file).unwrap());

    // `..` traversal escaping root
    let dotdot = root.join("../outside/secret.txt");
    let err = canonicalize_inside_roots(&dotdot, &roots).expect_err("reject .. traversal");
    assert_eq!(err.code, AppErrorCode::InvalidPath);

    // Sibling directory sharing string prefix ("repo2" vs "repo")
    let err = canonicalize_inside_roots(&sibling_file, &roots).expect_err("reject prefix spoof");
    assert_eq!(err.code, AppErrorCode::InvalidPath);

    // Out-of-root symlink
    let err =
        canonicalize_inside_roots(&escape_symlink, &roots).expect_err("reject out-of-root symlink");
    assert_eq!(err.code, AppErrorCode::InvalidPath);
}

struct FailingTrashBackend;
impl TrashBackend for FailingTrashBackend {
    fn trash_path(&self, _validated_path: &Path) -> AppResult<()> {
        Err(AppError::new(
            AppErrorCode::TrashFailed,
            "simulated macOS Trash failure",
        ))
    }
}

#[test]
fn trash_validation_supports_broken_and_out_of_root_symlinks_via_lstat_and_aborts_on_error() {
    let tmp = tempdir().expect("tempdir");
    let root = tmp.path().join("repo");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();

    let outside_secret = outside.join("keep_me.txt");
    fs::write(&outside_secret, "precious data").unwrap();

    // 1. Untracked broken symlink inside repo (condition #4)
    let broken_link = root.join("wa-diff-test-broken-symlink");
    symlink("/nonexistent/wa-diff/target/does-not-exist", &broken_link)
        .expect("create broken symlink");

    // 2. Untracked out-of-root symlink inside repo (condition #4)
    let out_link = root.join("wa-diff-test-out-of-root-symlink");
    symlink(&outside_secret, &out_link).expect("create out-of-root symlink");

    // 3. Symlinked parent directory pointing outside root (MUST BE REJECTED)
    let dir_escape = root.join("dir_escape");
    symlink(&outside, &dir_escape).expect("create dir symlink");
    let via_escaped_parent = dir_escape.join("keep_me.txt");

    // 4. Regular untracked file inside repo
    let regular_file = root.join("wa-diff-test-regular.txt");
    fs::write(&regular_file, "untracked temp").unwrap();

    let roots = vec![root.clone()];
    let canon_root = fs::canonicalize(&root).unwrap();

    // Validate broken symlink -> accepted without dereferencing
    let validated_broken =
        validate_trash_target(&broken_link, &roots).expect("broken symlink valid for Trash");
    assert_eq!(validated_broken, canon_root.join("wa-diff-test-broken-symlink"));

    // Validate out-of-root symlink -> accepted as symlink itself
    let validated_out =
        validate_trash_target(&out_link, &roots).expect("out-of-root symlink valid for Trash");
    assert_eq!(validated_out, canon_root.join("wa-diff-test-out-of-root-symlink"));

    // Reject file inside out-of-root symlinked parent dir
    let err = validate_trash_target(&via_escaped_parent, &roots)
        .expect_err("must reject target through out-of-root symlink parent");
    assert_eq!(err.code, AppErrorCode::InvalidPath);

    // Reject `..` escape and trashing the root itself
    assert_eq!(
        validate_trash_target(&root.join("../outside/keep_me.txt"), &roots)
            .expect_err("reject ..")
            .code,
        AppErrorCode::InvalidPath
    );
    assert_eq!(
        validate_trash_target(&root, &roots)
            .expect_err("reject root itself")
            .code,
        AppErrorCode::InvalidPath
    );

    // BR-003: Failure in Trash backend must abort with TrashFailed and NEVER unlink file
    let abort_err = move_to_trash_with(&regular_file, &roots, &FailingTrashBackend)
        .expect_err("trash failure must abort");
    assert_eq!(abort_err.code, AppErrorCode::TrashFailed);
    assert!(
        regular_file.exists(),
        "BR-003: failed Trash must NEVER permanently unlink the file"
    );

    // Real macOS Trash smoke test on regular file, untracked directory, broken symlink, and out-of-root symlink
    let untracked_dir = root.join("wa-diff-test-untracked-dir");
    fs::create_dir_all(&untracked_dir).unwrap();
    fs::write(untracked_dir.join("nested.txt"), "nested").unwrap();
    move_to_trash(&untracked_dir, &roots).expect("move untracked directory to macOS Trash");
    assert!(fs::symlink_metadata(&untracked_dir).is_err());

    move_to_trash(&regular_file, &roots).expect("move regular file to macOS Trash");
    assert!(fs::symlink_metadata(&regular_file).is_err());

    move_to_trash(&broken_link, &roots).expect("move broken symlink to macOS Trash");
    assert!(fs::symlink_metadata(&broken_link).is_err());

    move_to_trash(&out_link, &roots).expect("move out-of-root symlink to macOS Trash");
    assert!(fs::symlink_metadata(&out_link).is_err());
    assert!(
        outside_secret.exists(),
        "trashing out-of-root symlink must leave external target completely untouched"
    );
    assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "precious data");
}

#[test]
fn volume_detector_identifies_local_apfs_and_cloud_synced_paths() {
    let tmp = tempdir().expect("tempdir");
    let info = probe_volume(tmp.path());

    assert!(is_local_volume(tmp.path()), "temp dir on macOS must be local volume");
    assert!(info.is_local);
    assert!(!info.is_cloud_synced);
    assert!(!info.fs_type.is_empty() && info.fs_type != "unknown");

    // Non-existent nested path under local volume falls back cleanly to ancestor volume
    assert!(is_local_volume(&tmp.path().join("nested/does-not-exist-yet")));

    // Cloud-synced paths (iCloud Drive / FileProvider CloudStorage) downgrade to non-local
    let icloud = Path::new("/Users/lim/Library/Mobile Documents/com~apple~CloudDocs/repo");
    let cloud_storage = Path::new("/Users/lim/Library/CloudStorage/Dropbox/repo");
    assert!(is_cloud_synced_path(icloud));
    assert!(is_cloud_synced_path(cloud_storage));
    assert!(!is_local_volume(icloud));
    assert!(!is_local_volume(cloud_storage));
}

#[test]
fn host_editor_detection_finds_all_required_macos_tools() {
    let editors = detect_external_editors();
    let cmd_editors =
        wa_diff_lib::commands::os::detect_external_editors().expect("command wrapper succeeds");
    assert_eq!(editors.len(), cmd_editors.len());

    let names: Vec<&str> = editors.iter().map(|e| e.name.as_str()).collect();
    for editor in &editors {
        println!(
            "detected editor: id={} name={:?} kind={} app_path={:?} cli_path={:?}",
            editor.id, editor.name, editor.kind, editor.app_path, editor.cli_path
        );
    }

    for expected in [
        "IntelliJ IDEA",
        "OpenIDEA",
        "Visual Studio Code",
        "Antigravity IDE",
        "iTerm 2",
        "Terminal",
        "Finder",
    ] {
        let found = editors
            .iter()
            .find(|e| e.name == expected && e.available)
            .unwrap_or_else(|| {
                panic!("expected host editor detection to find '{expected}', found: {names:?}")
            });
        assert!(
            !found.app_path.is_empty() || found.cli_path.is_some(),
            "detected tool '{expected}' must have app_path or cli_path"
        );
    }
}

#[test]
fn synthetic_editor_detection_handles_user_applications_iterm_and_antigravity_variants() {
    let tmp = tempdir().expect("tempdir");
    let sys_apps = tmp.path().join("Applications");
    let user_apps = tmp.path().join("UserApplications");
    let bin_dir = tmp.path().join("bin");
    fs::create_dir_all(user_apps.join("iTerm.app")).unwrap();
    fs::create_dir_all(sys_apps.join("Antigravity.app")).unwrap();
    fs::create_dir_all(&bin_dir).unwrap();

    let agy_cli = bin_dir.join("agy");
    fs::write(&agy_cli, "#!/bin/sh\n").unwrap();
    fs::set_permissions(&agy_cli, fs::Permissions::from_mode(0o755)).unwrap();

    let detected = detect_external_editors_in(
        &[sys_apps.clone(), user_apps.clone()],
        bin_dir.to_str(),
    );

    let iterm = detected
        .iter()
        .find(|e| e.id == "iterm2")
        .expect("should detect ~/Applications/iTerm.app");
    assert_eq!(iterm.name, "iTerm 2");
    assert!(iterm.app_path.ends_with("iTerm.app"));

    let antigravity = detected
        .iter()
        .find(|e| e.id == "antigravity")
        .expect("should detect Antigravity.app");
    assert_eq!(antigravity.name, "Antigravity IDE");
    assert_eq!(
        antigravity.cli_path.as_deref(),
        Some(agy_cli.to_str().unwrap())
    );
}

struct RecordingLauncher {
    calls: RefCell<Vec<LaunchInvocation>>,
}

impl RecordingLauncher {
    fn new() -> Self {
        Self {
            calls: RefCell::new(Vec::new()),
        }
    }
}

impl ProcessLauncher for RecordingLauncher {
    fn spawn_detached(&self, invocation: &LaunchInvocation) -> AppResult<()> {
        self.calls.borrow_mut().push(invocation.clone());
        Ok(())
    }
}

#[test]
fn open_in_external_tool_enforces_path_scope_and_argv_only_invocation() {
    let tmp = tempdir().expect("tempdir");
    let root = tmp.path().join("repo");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();

    // Filename with spaces and shell metacharacters (SEC-005)
    let tricky_file = root.join("file with spaces & $(echo evil).ts");
    let outside_file = outside.join("nope.ts");
    fs::write(&tricky_file, "export const x = 1;\n").unwrap();
    fs::write(&outside_file, "secret").unwrap();

    let canon_tricky = fs::canonicalize(&tricky_file).unwrap();
    let canon_root = fs::canonicalize(&root).unwrap();

    let editors = vec![
        ExternalEditor {
            id: "vscode".to_string(),
            name: "Visual Studio Code".to_string(),
            app_path: "/Applications/Visual Studio Code.app".to_string(),
            cli_path: Some("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code".to_string()),
            kind: "editor".to_string(),
            available: true,
        },
        ExternalEditor {
            id: "intellij-idea".to_string(),
            name: "IntelliJ IDEA".to_string(),
            app_path: "/Applications/IntelliJ IDEA.app".to_string(),
            cli_path: Some("/Applications/IntelliJ IDEA.app/Contents/MacOS/idea".to_string()),
            kind: "editor".to_string(),
            available: true,
        },
        ExternalEditor {
            id: "iterm2".to_string(),
            name: "iTerm 2".to_string(),
            app_path: "/Applications/iTerm 2.app".to_string(),
            cli_path: None,
            kind: "terminal".to_string(),
            available: true,
        },
        ExternalEditor {
            id: "finder".to_string(),
            name: "Finder".to_string(),
            app_path: "/System/Library/CoreServices/Finder.app".to_string(),
            cli_path: None,
            kind: "finder".to_string(),
            available: true,
        },
    ];

    let launcher = RecordingLauncher::new();
    let roots = vec![root.clone()];

    // VS Code with line number
    open_in_external_tool_with("vscode", &tricky_file, Some(42), &roots, &editors, &launcher)
        .expect("launch vscode");
    // IntelliJ IDEA with line number
    open_in_external_tool_with(
        "intellij-idea",
        &tricky_file,
        Some(17),
        &roots,
        &editors,
        &launcher,
    )
    .expect("launch idea");
    // iTerm 2 on file -> opens containing directory
    open_in_external_tool_with("iterm2", &tricky_file, None, &roots, &editors, &launcher)
        .expect("launch iterm2");
    // Finder on file -> reveals exact file with -R
    open_in_external_tool_with("finder", &tricky_file, None, &roots, &editors, &launcher)
        .expect("launch finder");

    // Out-of-root target MUST be rejected before launching
    let err = open_in_external_tool_with("vscode", &outside_file, Some(1), &roots, &editors, &launcher)
        .expect_err("reject out-of-root launch");
    assert_eq!(err.code, AppErrorCode::InvalidPath);

    // Unavailable editor returns clear error
    let missing_err =
        open_in_external_tool_with("nonexistent-ide", &tricky_file, None, &roots, &editors, &launcher)
            .expect_err("reject missing editor");
    assert_eq!(missing_err.code, AppErrorCode::IoError);

    let calls = launcher.calls.borrow();
    assert_eq!(calls.len(), 4);

    // Ensure no shell wrapper is ever invoked
    for call in calls.iter() {
        let prog = call.program.to_string_lossy();
        assert!(!prog.ends_with("/sh") && !prog.ends_with("/zsh") && !prog.ends_with("/bash"));
    }

    assert_eq!(
        calls[0].args,
        vec!["--goto".to_string(), format!("{}:42", canon_tricky.display())]
    );
    assert_eq!(
        calls[1].args,
        vec![
            "--line".to_string(),
            "17".to_string(),
            canon_tricky.display().to_string()
        ]
    );
    assert_eq!(calls[2].program, PathBuf::from("/usr/bin/open"));
    assert_eq!(
        calls[2].args,
        vec![
            "-a".to_string(),
            "/Applications/iTerm 2.app".to_string(),
            canon_root.display().to_string()
        ]
    );
    assert_eq!(calls[3].program, PathBuf::from("/usr/bin/open"));
    assert_eq!(
        calls[3].args,
        vec!["-R".to_string(), canon_tricky.display().to_string()]
    );
}

struct MockClipboard {
    captured: RefCell<Option<String>>,
}

impl ClipboardBackend for MockClipboard {
    fn set_text(&self, text: &str) -> AppResult<()> {
        *self.captured.borrow_mut() = Some(text.to_string());
        Ok(())
    }
}

#[test]
fn clipboard_bridge_passes_utf8_markdown_intact() {
    let mock = MockClipboard {
        captured: RefCell::new(None),
    };
    let sample = "## wa-diff (main @ wt-1)\n### src/lib.rs (L1-L4)\n```rust\n// 中文注释\n```";
    copy_to_clipboard_with(sample, &mock).expect("copy");
    assert_eq!(mock.captured.borrow().as_deref(), Some(sample));
}

#[test]
fn ux_v2_five_table_database_preserves_existing_data_and_accepts_updates() {
    // v2 of the app used SQLite user_version 1. Pin its migrations before seeding
    // via raw SQL so changes to ReviewStore's write methods cannot mask drift.
    let migrations = include_bytes!("../src/store/migrations.rs");
    assert_eq!(
        wa_diff_lib::store::compute_sha256_hex(migrations),
        "412629765179eb98102a07b04b349941e97fce0f9108789b042767030cb23080"
    );
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("wa-diff.db");
    {
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch(MIGRATIONS[0].sql).unwrap();
        db.execute_batch(
            "PRAGMA user_version = 1;
             INSERT INTO workspaces VALUES ('w', '/src', 'Workspace', '2026-11-01');
             INSERT INTO repos VALUES ('r', '/src/r/.git', 'Repo', '/src/r', 'w', 0, '2026-11-01', '[]');
             INSERT INTO viewed_states VALUES ('/src/r/.git', '/src/r', 'uncommitted', 'app.rs', 'digest', 'viewed', '2026-11-01');
             INSERT INTO annotations VALUES ('a', '/src/r/.git', 'Repo', '/src/r', 'main', 'main', 'uncommitted',
                 'app.rs', 'new', 1, 1, 'snippet', 'snippet-hash', 'Review note', 'open', '2026-11-01', '2026-11-01');
             INSERT INTO preferences VALUES ('legacy-key', 'preserved', '2026-11-01');",
        ).unwrap();
    }
    {
        let store = ReviewStore::open(&db_path).unwrap();
        assert_eq!(store.schema_version().unwrap(), 1);
        assert_eq!(store.journal_mode().unwrap().to_lowercase(), "wal");
        let mut workspace = store.list_workspaces().unwrap().remove(0);
        assert_eq!(workspace.label, "Workspace");
        workspace.label = "Updated".into();
        store.upsert_workspace(&workspace).unwrap();
        let mut repo = store.get_repo("r").unwrap().unwrap();
        assert_eq!(repo.root_id.as_deref(), Some("w"));
        repo.name = "Renamed".into();
        store.upsert_repo(&repo).unwrap();
        let viewed = store.get_viewed_state("/src/r/.git", "/src/r", "uncommitted", "app.rs").unwrap().unwrap();
        assert_eq!(viewed.diff_sha256, "digest");
        assert!(store.mark_viewed_stale("/src/r/.git", "/src/r", "uncommitted", "app.rs").unwrap());
        assert_eq!(store.get_annotation("a").unwrap().unwrap().body_markdown, "Review note");
        store.update_annotation("a", None, Some("resolved")).unwrap();
        assert_eq!(store.get_preference("legacy-key").unwrap().as_deref(), Some("preserved"));
        store.set_preference("new-key", "new").unwrap();
    }
    let store = ReviewStore::open(&db_path).unwrap();
    assert_eq!(store.list_workspaces().unwrap()[0].label, "Updated");
    assert_eq!(store.get_repo("r").unwrap().unwrap().name, "Renamed");
    let viewed = store.get_viewed_state("/src/r/.git", "/src/r", "uncommitted", "app.rs").unwrap().unwrap();
    assert_eq!(viewed.status, "stale");
    assert_eq!(viewed.diff_sha256, "digest");
    let note = store.get_annotation("a").unwrap().unwrap();
    assert_eq!(note.status, "resolved");
    assert_eq!(note.body_markdown, "Review note");
    assert_eq!(note.snippet_text, "snippet");
    assert_eq!(store.get_preference("legacy-key").unwrap().as_deref(), Some("preserved"));
    assert_eq!(store.get_preference("new-key").unwrap().as_deref(), Some("new"));
    assert!(list_migration_backups(&db_path).unwrap().is_empty());
}
