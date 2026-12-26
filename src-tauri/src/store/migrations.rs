use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::Utc;
use rusqlite::{Connection, TransactionBehavior};

use crate::ipc::types::{AppError, AppErrorCode, AppResult};

pub const LATEST_SCHEMA_VERSION: u32 = 1;
pub const MAX_MIGRATION_BACKUPS: usize = 5;

static BACKUP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy)]
pub struct SchemaMigration {
    pub version: u32,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[SchemaMigration] = &[SchemaMigration {
    version: 1,
    sql: r#"
        CREATE TABLE IF NOT EXISTS workspaces (
            id TEXT PRIMARY KEY,
            path TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL,
            added_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS repos (
            id TEXT PRIMARY KEY,
            common_git_dir TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            root_path TEXT NOT NULL,
            root_id TEXT,
            missing_on_disk INTEGER NOT NULL DEFAULT 0,
            last_scanned_at TEXT NOT NULL,
            snapshot_json TEXT,
            FOREIGN KEY (root_id) REFERENCES workspaces(id) ON DELETE SET NULL
        );

        CREATE INDEX IF NOT EXISTS idx_repos_root_id ON repos(root_id);

        CREATE TABLE IF NOT EXISTS viewed_states (
            repo_common_git_dir TEXT NOT NULL,
            worktree_path TEXT NOT NULL,
            scope_key TEXT NOT NULL,
            file_path TEXT NOT NULL,
            diff_sha256 TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('viewed', 'stale')),
            updated_at TEXT NOT NULL,
            PRIMARY KEY (repo_common_git_dir, worktree_path, scope_key, file_path)
        );

        CREATE INDEX IF NOT EXISTS idx_viewed_scope
            ON viewed_states(repo_common_git_dir, worktree_path, scope_key);

        CREATE TABLE IF NOT EXISTS annotations (
            id TEXT PRIMARY KEY,
            repo_common_git_dir TEXT NOT NULL,
            repo_name TEXT NOT NULL DEFAULT '',
            worktree_path TEXT NOT NULL,
            worktree_name TEXT NOT NULL DEFAULT '',
            branch_or_sha TEXT NOT NULL DEFAULT '',
            scope_key TEXT NOT NULL,
            file_path TEXT NOT NULL,
            side TEXT NOT NULL CHECK (side IN ('old', 'new')),
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            snippet_text TEXT NOT NULL,
            snippet_hash TEXT NOT NULL,
            body_markdown TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('open', 'outdated', 'resolved')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_annotations_scope
            ON annotations(repo_common_git_dir, worktree_path, scope_key);

        CREATE INDEX IF NOT EXISTS idx_annotations_status_updated
            ON annotations(status, updated_at);

        CREATE TABLE IF NOT EXISTS preferences (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
    "#,
}];

pub fn set_posix_mode(path: &Path, mode: u32) -> AppResult<()> {
    let perms = fs::Permissions::from_mode(mode);
    fs::set_permissions(path, perms).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!(
                "failed to set POSIX permissions {:o} on {}: {e}",
                mode,
                path.display()
            ),
        )
    })
}

pub fn ensure_secure_db_dir(db_path: &Path) -> AppResult<PathBuf> {
    let parent = db_path.parent().ok_or_else(|| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("database path has no parent directory: {}", db_path.display()),
        )
    })?;
    fs::create_dir_all(parent).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("failed to create database directory {}: {e}", parent.display()),
        )
    })?;
    set_posix_mode(parent, 0o700)?;
    Ok(parent.to_path_buf())
}

pub fn enforce_secure_db_file_perms(db_path: &Path) -> AppResult<()> {
    if db_path.exists() {
        set_posix_mode(db_path, 0o600)?;
    }
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = db_path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let sidecar_path = PathBuf::from(sidecar);
        if sidecar_path.exists() {
            let _ = set_posix_mode(&sidecar_path, 0o600);
        }
    }
    Ok(())
}

pub fn read_user_version(conn: &Connection) -> AppResult<u32> {
    let version: i64 = conn
        .query_row("PRAGMA user_version;", [], |row| row.get(0))
        .map_err(|e| {
            AppError::new(
                AppErrorCode::StoreError,
                format!("failed to read SQLite user_version: {e}"),
            )
        })?;
    u32::try_from(version).map_err(|_| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("invalid negative SQLite user_version: {version}"),
        )
    })
}

pub fn backups_dir_for(db_path: &Path) -> AppResult<PathBuf> {
    let parent = db_path.parent().ok_or_else(|| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("database path has no parent directory: {}", db_path.display()),
        )
    })?;
    Ok(parent.join("backups"))
}

/// Lists existing backup files in `backups/` sorted oldest-to-newest by filename.
pub fn list_migration_backups(db_path: &Path) -> AppResult<Vec<PathBuf>> {
    let dir = backups_dir_for(db_path)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut backups = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("failed to read backup directory {}: {e}", dir.display()),
        )
    })?;
    for entry in entries {
        let entry = entry.map_err(|e| {
            AppError::new(
                AppErrorCode::StoreError,
                format!("failed to read backup directory entry: {e}"),
            )
        })?;
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("wa-diff-") && name.ends_with(".db") {
                    backups.push(path);
                }
            }
        }
    }
    backups.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    Ok(backups)
}

/// Creates a timestamped pre-migration backup under `<db_dir>/backups/` and retains at most `MAX_MIGRATION_BACKUPS` (`DR-004`).
pub fn create_pre_migration_backup(
    conn: &Connection,
    db_path: &Path,
    from_version: u32,
) -> AppResult<PathBuf> {
    // Flush WAL frames into the main DB file before copying so the backup is self-contained.
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

    let backups_dir = backups_dir_for(db_path)?;
    fs::create_dir_all(&backups_dir).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!(
                "failed to create backup directory {}: {e}",
                backups_dir.display()
            ),
        )
    })?;
    set_posix_mode(&backups_dir, 0o700)?;

    let ts = Utc::now().format("%Y%m%dT%H%M%S%.6fZ");
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let backup_name = format!("wa-diff-v{from_version}-{ts}-{seq:04}.db");
    let backup_path = backups_dir.join(backup_name);

    fs::copy(db_path, &backup_path).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!(
                "failed to copy database backup from {} to {}: {e}",
                db_path.display(),
                backup_path.display()
            ),
        )
    })?;
    set_posix_mode(&backup_path, 0o600)?;

    prune_old_backups(db_path, MAX_MIGRATION_BACKUPS)?;
    Ok(backup_path)
}

fn prune_old_backups(db_path: &Path, max_keep: usize) -> AppResult<()> {
    let backups = list_migration_backups(db_path)?;
    if backups.len() <= max_keep {
        return Ok(());
    }
    let remove_count = backups.len() - max_keep;
    for old_path in backups.into_iter().take(remove_count) {
        fs::remove_file(&old_path).map_err(|e| {
            AppError::new(
                AppErrorCode::StoreError,
                format!(
                    "failed to prune old migration backup {}: {e}",
                    old_path.display()
                ),
            )
        })?;
    }
    Ok(())
}

/// Applies pending forward migrations using the default `MIGRATIONS` set.
pub fn run_migrations(
    conn: &mut Connection,
    db_path: &Path,
    existed_with_data_before_open: bool,
) -> AppResult<u32> {
    run_migrations_with(conn, db_path, existed_with_data_before_open, MIGRATIONS)
}

/// Applies pending forward migrations from `migrations` in ascending version order,
/// creating a pre-migration backup whenever an existing database needs a forward upgrade (`DR-004`).
pub fn run_migrations_with(
    conn: &mut Connection,
    db_path: &Path,
    existed_with_data_before_open: bool,
    migrations: &[SchemaMigration],
) -> AppResult<u32> {
    let mut sorted: Vec<SchemaMigration> = migrations.to_vec();
    sorted.sort_by_key(|m| m.version);

    let target_version = sorted.last().map(|m| m.version).unwrap_or(0);
    let current_version = read_user_version(conn)?;

    if current_version > target_version {
        return Err(AppError::new(
            AppErrorCode::StoreError,
            format!(
                "database schema version {current_version} is newer than supported version {target_version}"
            ),
        ));
    }

    if current_version == target_version {
        return Ok(current_version);
    }

    if existed_with_data_before_open {
        create_pre_migration_backup(conn, db_path, current_version)?;
    }

    for migration in sorted
        .into_iter()
        .filter(|m| m.version > current_version)
    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| {
                AppError::new(
                    AppErrorCode::StoreError,
                    format!(
                        "failed to start migration transaction for v{}: {e}",
                        migration.version
                    ),
                )
            })?;

        tx.execute_batch(migration.sql).map_err(|e| {
            AppError::new(
                AppErrorCode::StoreError,
                format!("failed to apply schema migration v{}: {e}", migration.version),
            )
        })?;

        tx.pragma_update(None, "user_version", migration.version)
            .map_err(|e| {
                AppError::new(
                    AppErrorCode::StoreError,
                    format!(
                        "failed to update PRAGMA user_version to {}: {e}",
                        migration.version
                    ),
                )
            })?;

        tx.commit().map_err(|e| {
            AppError::new(
                AppErrorCode::StoreError,
                format!(
                    "failed to commit schema migration v{}: {e}",
                    migration.version
                ),
            )
        })?;
    }

    enforce_secure_db_file_perms(db_path)?;
    read_user_version(conn)
}
