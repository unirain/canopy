use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::ipc::types::{
    Annotation, AppError, AppErrorCode, AppResult, CreateAnnotationInput, ViewedRecord,
    WorkspaceRoot,
};
use crate::store::migrations::{
    enforce_secure_db_file_perms, ensure_secure_db_dir, read_user_version, run_migrations_with,
    SchemaMigration, MIGRATIONS,
};

pub const PREF_DEFAULT_EDITOR_ID: &str = "default_editor_id";
pub const RESOLVED_ANNOTATION_RETENTION_DAYS: i64 = 90;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredRepo {
    pub id: String,
    pub common_git_dir: String,
    pub name: String,
    pub root_path: String,
    pub root_id: Option<String>,
    pub missing_on_disk: bool,
    pub last_scanned_at: String,
    pub snapshot_json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PresentViewedKey {
    pub repo_common_git_dir: String,
    pub worktree_path: String,
    pub scope_key: String,
    pub file_path: String,
}

impl PresentViewedKey {
    pub fn new(
        repo_common_git_dir: impl Into<String>,
        worktree_path: impl Into<String>,
        scope_key: impl Into<String>,
        file_path: impl Into<String>,
    ) -> Self {
        Self {
            repo_common_git_dir: repo_common_git_dir.into(),
            worktree_path: worktree_path.into(),
            scope_key: scope_key.into(),
            file_path: file_path.into(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RelocateStats {
    pub repos_updated: usize,
    pub viewed_updated: usize,
    pub annotations_updated: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HousekeepingReport {
    pub pruned_viewed_count: usize,
    pub pruned_resolved_annotations_count: usize,
}

impl HousekeepingReport {
    pub fn total_pruned(&self) -> usize {
        self.pruned_viewed_count + self.pruned_resolved_annotations_count
    }
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true)
}

fn map_sql_err(context: &str, err: rusqlite::Error) -> AppError {
    AppError::new(AppErrorCode::StoreError, format!("{context}: {err}"))
}

fn strip_trailing_slash(path: &str) -> &str {
    if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    }
}

fn validate_viewed_status(status: &str) -> AppResult<()> {
    match status {
        "viewed" | "stale" => Ok(()),
        other => Err(AppError::new(
            AppErrorCode::StoreError,
            format!("invalid viewed status '{other}'; expected 'viewed' or 'stale'"),
        )),
    }
}

fn validate_annotation_side(side: &str) -> AppResult<()> {
    match side {
        "old" | "new" => Ok(()),
        other => Err(AppError::new(
            AppErrorCode::StoreError,
            format!("invalid annotation side '{other}'; expected 'old' or 'new'"),
        )),
    }
}

fn validate_annotation_status(status: &str) -> AppResult<()> {
    match status {
        "open" | "outdated" | "resolved" => Ok(()),
        other => Err(AppError::new(
            AppErrorCode::StoreError,
            format!(
                "invalid annotation status '{other}'; expected 'open', 'outdated', or 'resolved'"
            ),
        )),
    }
}

fn row_to_workspace(row: &Row<'_>) -> rusqlite::Result<WorkspaceRoot> {
    Ok(WorkspaceRoot {
        id: row.get(0)?,
        path: row.get(1)?,
        label: row.get(2)?,
        added_at: row.get(3)?,
    })
}

fn row_to_repo(row: &Row<'_>) -> rusqlite::Result<StoredRepo> {
    let missing_int: i64 = row.get(5)?;
    Ok(StoredRepo {
        id: row.get(0)?,
        common_git_dir: row.get(1)?,
        name: row.get(2)?,
        root_path: row.get(3)?,
        root_id: row.get(4)?,
        missing_on_disk: missing_int != 0,
        last_scanned_at: row.get(6)?,
        snapshot_json: row.get(7)?,
    })
}

fn row_to_viewed(row: &Row<'_>) -> rusqlite::Result<ViewedRecord> {
    Ok(ViewedRecord {
        repo_common_git_dir: row.get(0)?,
        worktree_path: row.get(1)?,
        scope_key: row.get(2)?,
        file_path: row.get(3)?,
        diff_sha256: row.get(4)?,
        status: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn row_to_annotation(row: &Row<'_>) -> rusqlite::Result<Annotation> {
    let start_line: i64 = row.get(9)?;
    let end_line: i64 = row.get(10)?;
    Ok(Annotation {
        id: row.get(0)?,
        repo_common_git_dir: row.get(1)?,
        repo_name: row.get(2)?,
        worktree_path: row.get(3)?,
        worktree_name: row.get(4)?,
        branch_or_sha: row.get(5)?,
        scope_key: row.get(6)?,
        file_path: row.get(7)?,
        side: row.get(8)?,
        start_line: usize::try_from(start_line).unwrap_or(0),
        end_line: usize::try_from(end_line).unwrap_or(0),
        snippet_text: row.get(11)?,
        snippet_hash: row.get(12)?,
        body_markdown: row.get(13)?,
        status: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

pub struct ReviewStore {
    db_path: PathBuf,
    conn: Mutex<Connection>,
}

impl ReviewStore {
    pub fn default_db_path() -> PathBuf {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        home.join("Library/Application Support/wa-diff/wa-diff.db")
    }

    pub fn open_default() -> AppResult<Self> {
        Self::open(Self::default_db_path())
    }

    pub fn open(db_path: impl AsRef<Path>) -> AppResult<Self> {
        Self::open_with_migrations(db_path, MIGRATIONS)
    }

    pub fn open_with_migrations(
        db_path: impl AsRef<Path>,
        migrations: &[SchemaMigration],
    ) -> AppResult<Self> {
        let db_path = db_path.as_ref().to_path_buf();
        ensure_secure_db_dir(&db_path)?;

        let existed_with_data = fs::metadata(&db_path)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);

        let mut conn = Connection::open(&db_path)
            .map_err(|e| map_sql_err("failed to open SQLite database", e))?;

        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode = WAL;", [], |row| row.get(0))
            .map_err(|e| map_sql_err("failed to enable SQLite WAL journal mode", e))?;
        if !journal_mode.eq_ignore_ascii_case("wal") {
            return Err(AppError::new(
                AppErrorCode::StoreError,
                format!("expected SQLite WAL mode, got '{journal_mode}'"),
            ));
        }

        conn.execute_batch(
            "PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| map_sql_err("failed to configure SQLite PRAGMAs", e))?;

        run_migrations_with(&mut conn, &db_path, existed_with_data, migrations)?;
        enforce_secure_db_file_perms(&db_path)?;

        Ok(Self {
            db_path,
            conn: Mutex::new(conn),
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn lock_conn(&self) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| {
            AppError::new(
                AppErrorCode::StoreError,
                "ReviewStore SQLite mutex was poisoned",
            )
        })
    }

    pub fn schema_version(&self) -> AppResult<u32> {
        let conn = self.lock_conn()?;
        read_user_version(&conn)
    }

    pub fn journal_mode(&self) -> AppResult<String> {
        let conn = self.lock_conn()?;
        conn.query_row("PRAGMA journal_mode;", [], |row| row.get(0))
            .map_err(|e| map_sql_err("failed to query PRAGMA journal_mode", e))
    }

    // -------------------------------------------------------------------------
    // Workspaces CRUD
    // -------------------------------------------------------------------------

    pub fn upsert_workspace(&self, root: &WorkspaceRoot) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO workspaces (id, path, label, added_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 path = excluded.path,
                 label = excluded.label,
                 added_at = excluded.added_at",
            params![root.id, root.path, root.label, root.added_at],
        )
        .map_err(|e| map_sql_err("failed to upsert workspace", e))?;
        Ok(())
    }

    pub fn list_workspaces(&self) -> AppResult<Vec<WorkspaceRoot>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT id, path, label, added_at FROM workspaces ORDER BY added_at ASC, id ASC")
            .map_err(|e| map_sql_err("failed to prepare list_workspaces", e))?;
        let rows = stmt
            .query_map([], row_to_workspace)
            .map_err(|e| map_sql_err("failed to query workspaces", e))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| map_sql_err("failed to decode workspace row", e))?);
        }
        Ok(out)
    }

    pub fn delete_workspace(&self, id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute("DELETE FROM workspaces WHERE id = ?1", params![id])
            .map_err(|e| map_sql_err("failed to delete workspace", e))?;
        Ok(changed > 0)
    }

    // -------------------------------------------------------------------------
    // Repos CRUD & Transactional Relocate Cascade (DR-002, DR-003)
    // -------------------------------------------------------------------------

    pub fn upsert_repo(&self, repo: &StoredRepo) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO repos (id, common_git_dir, name, root_path, root_id, missing_on_disk, last_scanned_at, snapshot_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                 common_git_dir = excluded.common_git_dir,
                 name = excluded.name,
                 root_path = excluded.root_path,
                 root_id = excluded.root_id,
                 missing_on_disk = excluded.missing_on_disk,
                 last_scanned_at = excluded.last_scanned_at,
                 snapshot_json = excluded.snapshot_json",
            params![
                repo.id,
                repo.common_git_dir,
                repo.name,
                repo.root_path,
                repo.root_id,
                i64::from(repo.missing_on_disk),
                repo.last_scanned_at,
                repo.snapshot_json,
            ],
        )
        .map_err(|e| map_sql_err("failed to upsert repo", e))?;
        Ok(())
    }

    pub fn get_repo(&self, id: &str) -> AppResult<Option<StoredRepo>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, common_git_dir, name, root_path, root_id, missing_on_disk, last_scanned_at, snapshot_json
             FROM repos WHERE id = ?1",
            params![id],
            row_to_repo,
        )
        .optional()
        .map_err(|e| map_sql_err("failed to fetch repo by id", e))
    }

    pub fn get_repo_by_common_git_dir(&self, common_git_dir: &str) -> AppResult<Option<StoredRepo>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, common_git_dir, name, root_path, root_id, missing_on_disk, last_scanned_at, snapshot_json
             FROM repos WHERE common_git_dir = ?1",
            params![common_git_dir],
            row_to_repo,
        )
        .optional()
        .map_err(|e| map_sql_err("failed to fetch repo by common_git_dir", e))
    }

    pub fn list_repos(&self) -> AppResult<Vec<StoredRepo>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, common_git_dir, name, root_path, root_id, missing_on_disk, last_scanned_at, snapshot_json
                 FROM repos ORDER BY name ASC, id ASC",
            )
            .map_err(|e| map_sql_err("failed to prepare list_repos", e))?;
        let rows = stmt
            .query_map([], row_to_repo)
            .map_err(|e| map_sql_err("failed to query repos", e))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| map_sql_err("failed to decode repo row", e))?);
        }
        Ok(out)
    }

    pub fn mark_repo_missing(&self, common_git_dir: &str, missing: bool) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute(
                "UPDATE repos SET missing_on_disk = ?1 WHERE common_git_dir = ?2",
                params![i64::from(missing), common_git_dir],
            )
            .map_err(|e| map_sql_err("failed to update missing_on_disk", e))?;
        Ok(changed > 0)
    }

    pub fn delete_repo(&self, id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute("DELETE FROM repos WHERE id = ?1", params![id])
            .map_err(|e| map_sql_err("failed to delete repo", e))?;
        Ok(changed > 0)
    }

    /// Transactionally relocates a repository across `repos`, `viewed_states`, and `annotations` (`DR-002`, `DR-003`).
    /// Rewrites `repo_common_git_dir` and any `worktree_path` equal to or nested under `old_root`.
    /// Any SQL constraint failure or missing repo rolls back the entire transaction atomically.
    pub fn relocate_repo(
        &self,
        old_common_git_dir: &str,
        new_common_git_dir: &str,
        old_root: &str,
        new_root: &str,
    ) -> AppResult<RelocateStats> {
        let old_git = strip_trailing_slash(old_common_git_dir);
        let new_git = strip_trailing_slash(new_common_git_dir);
        let old_r = strip_trailing_slash(old_root);
        let new_r = strip_trailing_slash(new_root);
        let old_prefix = format!("{old_r}/");
        let now = now_rfc3339();

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| map_sql_err("failed to begin relocate_repo transaction", e))?;

        let viewed_updated = tx
            .execute(
                "UPDATE viewed_states
                 SET repo_common_git_dir = ?1,
                     worktree_path = CASE
                         WHEN worktree_path = ?2 THEN ?3
                         WHEN substr(worktree_path, 1, length(?4)) = ?4 THEN ?3 || substr(worktree_path, length(?2) + 1)
                         ELSE worktree_path
                     END
                 WHERE repo_common_git_dir = ?5",
                params![new_git, old_r, new_r, old_prefix, old_git],
            )
            .map_err(|e| map_sql_err("failed to cascade relocate_repo to viewed_states", e))?;

        let annotations_updated = tx
            .execute(
                "UPDATE annotations
                 SET repo_common_git_dir = ?1,
                     worktree_path = CASE
                         WHEN worktree_path = ?2 THEN ?3
                         WHEN substr(worktree_path, 1, length(?4)) = ?4 THEN ?3 || substr(worktree_path, length(?2) + 1)
                         ELSE worktree_path
                     END
                 WHERE repo_common_git_dir = ?5",
                params![new_git, old_r, new_r, old_prefix, old_git],
            )
            .map_err(|e| map_sql_err("failed to cascade relocate_repo to annotations", e))?;

        let repos_updated = tx
            .execute(
                "UPDATE repos
                 SET common_git_dir = ?1,
                     root_path = ?2,
                     missing_on_disk = 0,
                     last_scanned_at = ?3,
                     snapshot_json = NULL
                 WHERE common_git_dir = ?4",
                params![new_git, new_r, now, old_git],
            )
            .map_err(|e| map_sql_err("failed to update repos during relocate_repo", e))?;

        if repos_updated == 0 {
            return Err(AppError::new(
                AppErrorCode::RepoMissing,
                format!("cannot relocate unknown repository '{old_git}'"),
            ));
        }

        tx.commit()
            .map_err(|e| map_sql_err("failed to commit relocate_repo transaction", e))?;

        Ok(RelocateStats {
            repos_updated,
            viewed_updated,
            annotations_updated,
        })
    }

    // -------------------------------------------------------------------------
    // Viewed States CRUD (DR-002)
    // -------------------------------------------------------------------------

    pub fn upsert_viewed_state(&self, record: &ViewedRecord) -> AppResult<()> {
        validate_viewed_status(&record.status)?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO viewed_states (repo_common_git_dir, worktree_path, scope_key, file_path, diff_sha256, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(repo_common_git_dir, worktree_path, scope_key, file_path) DO UPDATE SET
                 diff_sha256 = excluded.diff_sha256,
                 status = excluded.status,
                 updated_at = excluded.updated_at",
            params![
                record.repo_common_git_dir,
                record.worktree_path,
                record.scope_key,
                record.file_path,
                record.diff_sha256,
                record.status,
                record.updated_at,
            ],
        )
        .map_err(|e| map_sql_err("failed to upsert viewed_state", e))?;
        Ok(())
    }

    pub fn get_viewed_state(
        &self,
        repo_common_git_dir: &str,
        worktree_path: &str,
        scope_key: &str,
        file_path: &str,
    ) -> AppResult<Option<ViewedRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT repo_common_git_dir, worktree_path, scope_key, file_path, diff_sha256, status, updated_at
             FROM viewed_states
             WHERE repo_common_git_dir = ?1 AND worktree_path = ?2 AND scope_key = ?3 AND file_path = ?4",
            params![repo_common_git_dir, worktree_path, scope_key, file_path],
            row_to_viewed,
        )
        .optional()
        .map_err(|e| map_sql_err("failed to get viewed_state", e))
    }

    pub fn list_viewed_states(
        &self,
        repo_common_git_dir: Option<&str>,
        worktree_path: Option<&str>,
        scope_key: Option<&str>,
    ) -> AppResult<Vec<ViewedRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT repo_common_git_dir, worktree_path, scope_key, file_path, diff_sha256, status, updated_at
                 FROM viewed_states
                 WHERE (?1 IS NULL OR repo_common_git_dir = ?1)
                   AND (?2 IS NULL OR worktree_path = ?2)
                   AND (?3 IS NULL OR scope_key = ?3)
                 ORDER BY repo_common_git_dir ASC, worktree_path ASC, scope_key ASC, file_path ASC",
            )
            .map_err(|e| map_sql_err("failed to prepare list_viewed_states", e))?;
        let rows = stmt
            .query_map(params![repo_common_git_dir, worktree_path, scope_key], row_to_viewed)
            .map_err(|e| map_sql_err("failed to query viewed_states", e))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| map_sql_err("failed to decode viewed_state row", e))?);
        }
        Ok(out)
    }

    pub fn mark_viewed_stale(
        &self,
        repo_common_git_dir: &str,
        worktree_path: &str,
        scope_key: &str,
        file_path: &str,
    ) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute(
                "UPDATE viewed_states
                 SET status = 'stale', updated_at = ?5
                 WHERE repo_common_git_dir = ?1 AND worktree_path = ?2 AND scope_key = ?3 AND file_path = ?4",
                params![
                    repo_common_git_dir,
                    worktree_path,
                    scope_key,
                    file_path,
                    now_rfc3339()
                ],
            )
            .map_err(|e| map_sql_err("failed to mark viewed_state stale", e))?;
        Ok(changed > 0)
    }

    pub fn delete_viewed_state(
        &self,
        repo_common_git_dir: &str,
        worktree_path: &str,
        scope_key: &str,
        file_path: &str,
    ) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute(
                "DELETE FROM viewed_states
                 WHERE repo_common_git_dir = ?1 AND worktree_path = ?2 AND scope_key = ?3 AND file_path = ?4",
                params![repo_common_git_dir, worktree_path, scope_key, file_path],
            )
            .map_err(|e| map_sql_err("failed to delete viewed_state", e))?;
        Ok(changed > 0)
    }

    // -------------------------------------------------------------------------
    // Annotations CRUD (DR-003)
    // -------------------------------------------------------------------------

    pub fn insert_annotation(&self, annotation: &Annotation) -> AppResult<()> {
        validate_annotation_side(&annotation.side)?;
        validate_annotation_status(&annotation.status)?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO annotations (
                id, repo_common_git_dir, repo_name, worktree_path, worktree_name, branch_or_sha,
                scope_key, file_path, side, start_line, end_line, snippet_text, snippet_hash,
                body_markdown, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                annotation.id,
                annotation.repo_common_git_dir,
                annotation.repo_name,
                annotation.worktree_path,
                annotation.worktree_name,
                annotation.branch_or_sha,
                annotation.scope_key,
                annotation.file_path,
                annotation.side,
                annotation.start_line as i64,
                annotation.end_line as i64,
                annotation.snippet_text,
                annotation.snippet_hash,
                annotation.body_markdown,
                annotation.status,
                annotation.created_at,
                annotation.updated_at,
            ],
        )
        .map_err(|e| map_sql_err("failed to insert annotation", e))?;
        Ok(())
    }

    pub fn create_annotation(
        &self,
        input: &CreateAnnotationInput,
        snippet_hash: Option<String>,
    ) -> AppResult<Annotation> {
        let now = now_rfc3339();
        let hash = snippet_hash.unwrap_or_else(|| compute_sha256_hex(input.snippet_text.as_bytes()));
        let annotation = Annotation {
            id: Uuid::new_v4().to_string(),
            repo_common_git_dir: input.repo_common_git_dir.clone(),
            repo_name: input.repo_name.clone(),
            worktree_path: input.worktree_path.clone(),
            worktree_name: input.worktree_name.clone(),
            branch_or_sha: input.branch_or_sha.clone(),
            scope_key: input.scope_key.clone(),
            file_path: input.file_path.clone(),
            side: input.side.clone(),
            start_line: input.start_line,
            end_line: input.end_line,
            snippet_text: input.snippet_text.clone(),
            snippet_hash: hash,
            body_markdown: input.body_markdown.clone(),
            status: "open".to_string(),
            created_at: now.clone(),
            updated_at: now,
        };
        self.insert_annotation(&annotation)?;
        Ok(annotation)
    }

    pub fn get_annotation(&self, id: &str) -> AppResult<Option<Annotation>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, repo_common_git_dir, repo_name, worktree_path, worktree_name, branch_or_sha,
                    scope_key, file_path, side, start_line, end_line, snippet_text, snippet_hash,
                    body_markdown, status, created_at, updated_at
             FROM annotations WHERE id = ?1",
            params![id],
            row_to_annotation,
        )
        .optional()
        .map_err(|e| map_sql_err("failed to fetch annotation", e))
    }

    pub fn list_annotations(
        &self,
        worktree_path: Option<&str>,
        scope_key: Option<&str>,
    ) -> AppResult<Vec<Annotation>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, repo_common_git_dir, repo_name, worktree_path, worktree_name, branch_or_sha,
                        scope_key, file_path, side, start_line, end_line, snippet_text, snippet_hash,
                        body_markdown, status, created_at, updated_at
                 FROM annotations
                 WHERE (?1 IS NULL OR worktree_path = ?1)
                   AND (?2 IS NULL OR scope_key = ?2)
                 ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| map_sql_err("failed to prepare list_annotations", e))?;
        let rows = stmt
            .query_map(params![worktree_path, scope_key], row_to_annotation)
            .map_err(|e| map_sql_err("failed to query annotations", e))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| map_sql_err("failed to decode annotation row", e))?);
        }
        Ok(out)
    }

    pub fn list_annotations_for_repo(&self, repo_common_git_dir: &str) -> AppResult<Vec<Annotation>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, repo_common_git_dir, repo_name, worktree_path, worktree_name, branch_or_sha,
                        scope_key, file_path, side, start_line, end_line, snippet_text, snippet_hash,
                        body_markdown, status, created_at, updated_at
                 FROM annotations
                 WHERE repo_common_git_dir = ?1
                 ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| map_sql_err("failed to prepare list_annotations_for_repo", e))?;
        let rows = stmt
            .query_map(params![repo_common_git_dir], row_to_annotation)
            .map_err(|e| map_sql_err("failed to query repo annotations", e))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| map_sql_err("failed to decode annotation row", e))?);
        }
        Ok(out)
    }

    pub fn update_annotation(
        &self,
        id: &str,
        body_markdown: Option<&str>,
        status: Option<&str>,
    ) -> AppResult<Annotation> {
        if let Some(st) = status {
            validate_annotation_status(st)?;
        }
        let now = now_rfc3339();
        {
            let conn = self.lock_conn()?;
            let changed = conn
                .execute(
                    "UPDATE annotations
                     SET body_markdown = COALESCE(?1, body_markdown),
                         status = COALESCE(?2, status),
                         updated_at = ?3
                     WHERE id = ?4",
                    params![body_markdown, status, now, id],
                )
                .map_err(|e| map_sql_err("failed to update annotation", e))?;
            if changed == 0 {
                return Err(AppError::new(
                    AppErrorCode::StoreError,
                    format!("annotation not found: {id}"),
                ));
            }
        }
        self.get_annotation(id)?.ok_or_else(|| {
            AppError::new(
                AppErrorCode::StoreError,
                format!("annotation disappeared after update: {id}"),
            )
        })
    }

    pub fn mark_annotation_outdated(&self, id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute(
                "UPDATE annotations SET status = 'outdated', updated_at = ?1 WHERE id = ?2",
                params![now_rfc3339(), id],
            )
            .map_err(|e| map_sql_err("failed to mark annotation outdated", e))?;
        Ok(changed > 0)
    }

    pub fn delete_annotation(&self, id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute("DELETE FROM annotations WHERE id = ?1", params![id])
            .map_err(|e| map_sql_err("failed to delete annotation", e))?;
        Ok(changed > 0)
    }

    // -------------------------------------------------------------------------
    // Preferences CRUD (including default_editor_id)
    // -------------------------------------------------------------------------

    pub fn get_preference(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT value FROM preferences WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| map_sql_err("failed to read preference", e))
    }

    pub fn set_preference(&self, key: &str, value: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO preferences (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                 value = excluded.value,
                 updated_at = excluded.updated_at",
            params![key, value, now_rfc3339()],
        )
        .map_err(|e| map_sql_err("failed to set preference", e))?;
        Ok(())
    }

    pub fn delete_preference(&self, key: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let changed = conn
            .execute("DELETE FROM preferences WHERE key = ?1", params![key])
            .map_err(|e| map_sql_err("failed to delete preference", e))?;
        Ok(changed > 0)
    }

    pub fn get_default_editor_id(&self) -> AppResult<Option<String>> {
        self.get_preference(PREF_DEFAULT_EDITOR_ID)
    }

    pub fn set_default_editor_id(&self, editor_id: &str) -> AppResult<()> {
        self.set_preference(PREF_DEFAULT_EDITOR_ID, editor_id)
    }

    // -------------------------------------------------------------------------
    // Housekeeping (DR-005)
    // -------------------------------------------------------------------------

    /// Prunes `viewed_states` not present in `present_keys` and `resolved` annotations
    /// strictly older than 90 days. NEVER deletes `open` or `outdated` annotations (`DR-005`).
    pub fn run_housekeeping(
        &self,
        present_keys: &[PresentViewedKey],
    ) -> AppResult<HousekeepingReport> {
        self.run_housekeeping_at(present_keys, Utc::now())
    }

    pub fn run_housekeeping_at(
        &self,
        present_keys: &[PresentViewedKey],
        now: DateTime<Utc>,
    ) -> AppResult<HousekeepingReport> {
        let present_set: HashSet<&PresentViewedKey> = present_keys.iter().collect();
        let cutoff = now - Duration::days(RESOLVED_ANNOTATION_RETENTION_DAYS);

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| map_sql_err("failed to start housekeeping transaction", e))?;

        let stale_viewed_keys: Vec<PresentViewedKey> = {
            let mut stmt = tx
                .prepare(
                    "SELECT repo_common_git_dir, worktree_path, scope_key, file_path FROM viewed_states",
                )
                .map_err(|e| map_sql_err("failed to query viewed_states for housekeeping", e))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(PresentViewedKey {
                        repo_common_git_dir: row.get(0)?,
                        worktree_path: row.get(1)?,
                        scope_key: row.get(2)?,
                        file_path: row.get(3)?,
                    })
                })
                .map_err(|e| map_sql_err("failed to iterate viewed_states", e))?;
            let mut to_delete = Vec::new();
            for row in rows {
                let key = row.map_err(|e| map_sql_err("failed to decode viewed key", e))?;
                if !present_set.contains(&key) {
                    to_delete.push(key);
                }
            }
            to_delete
        };

        let mut pruned_viewed_count = 0usize;
        for key in &stale_viewed_keys {
            pruned_viewed_count += tx
                .execute(
                    "DELETE FROM viewed_states
                     WHERE repo_common_git_dir = ?1 AND worktree_path = ?2 AND scope_key = ?3 AND file_path = ?4",
                    params![
                        key.repo_common_git_dir,
                        key.worktree_path,
                        key.scope_key,
                        key.file_path
                    ],
                )
                .map_err(|e| map_sql_err("failed to prune stale viewed_state", e))?;
        }

        // Only inspect rows with status = 'resolved'; 'open' and 'outdated' are never eligible.
        let expired_resolved_ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id, updated_at FROM annotations WHERE status = 'resolved'")
                .map_err(|e| map_sql_err("failed to query resolved annotations", e))?;
            let rows = stmt
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
                .map_err(|e| map_sql_err("failed to iterate resolved annotations", e))?;
            let mut to_delete = Vec::new();
            for row in rows {
                let (id, updated_at) =
                    row.map_err(|e| map_sql_err("failed to decode resolved annotation", e))?;
                if let Ok(parsed) = DateTime::parse_from_rfc3339(&updated_at) {
                    if parsed.with_timezone(&Utc) < cutoff {
                        to_delete.push(id);
                    }
                }
            }
            to_delete
        };

        let mut pruned_resolved_annotations_count = 0usize;
        for id in &expired_resolved_ids {
            pruned_resolved_annotations_count += tx
                .execute(
                    "DELETE FROM annotations WHERE id = ?1 AND status = 'resolved'",
                    params![id],
                )
                .map_err(|e| map_sql_err("failed to prune expired resolved annotation", e))?;
        }

        tx.commit()
            .map_err(|e| map_sql_err("failed to commit housekeeping transaction", e))?;

        Ok(HousekeepingReport {
            pruned_viewed_count,
            pruned_resolved_annotations_count,
        })
    }
}
