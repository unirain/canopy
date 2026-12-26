pub mod export;
pub mod fingerprint;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::{DateTime, SecondsFormat, Utc};

use crate::diff::validate_rel_file_path;
use crate::git::executor::{GitExecutor, EMPTY_TREE_SHA};
use crate::git::parser::{parse_status_porcelain_v2_z, StatusEntryKind};
use crate::ipc::types::{
    Annotation, AppError, AppErrorCode, AppResult, CreateAnnotationInput,
    ExportAnnotationsResult, ViewedRecord,
};
use crate::os::{ClipboardBackend, MacOsClipboardBackend};
use crate::store::{HousekeepingReport, PresentViewedKey, ReviewStore};

pub use export::{
    export_annotations, export_annotations_with_clipboard, format_annotations_markdown,
    infer_language_tag, safe_code_fence, FormattedExport,
};
pub use fingerprint::{
    canonicalize_best_effort_str, compute_snippet_hash, compute_uncommitted_file_diff_sha256,
    compute_untracked_file_fingerprint, evaluate_and_sync_viewed_status, extract_lines_1based,
    extract_snippet_from_diff_entry, normalize_snippet, reconcile_annotations,
    reconcile_annotations_with_lookup, reconcile_uncommitted_viewed_states,
    UNTRACKED_FINGERPRINT_MAX_BYTES,
};

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true)
}

/// Marks or unmarks a file as `Viewed` for `(repo_common_git_dir, worktree_path, scope_key, file_path)`.
/// When `viewed == true` and `diff_sha256` is empty under `scope_key == "uncommitted"`, computes the
/// canonical working-tree-vs-`HEAD` fingerprint automatically (`DR-002`).
#[allow(clippy::too_many_arguments)]
pub async fn set_file_viewed_service(
    executor: &GitExecutor,
    store: &ReviewStore,
    repo_common_git_dir: &str,
    worktree_path: &str,
    scope_key: &str,
    file_path: &str,
    diff_sha256: &str,
    viewed: bool,
) -> AppResult<Option<ViewedRecord>> {
    validate_rel_file_path(file_path)?;
    if scope_key.trim().is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "scope_key must not be empty",
        ));
    }

    let canon_git_dir = canonicalize_best_effort_str(repo_common_git_dir);
    let canon_wt = canonicalize_best_effort_str(worktree_path);

    if !viewed {
        store.delete_viewed_state(&canon_git_dir, &canon_wt, scope_key, file_path)?;
        return Ok(None);
    }

    let effective_sha = if !diff_sha256.trim().is_empty() {
        diff_sha256.trim().to_string()
    } else if scope_key == "uncommitted" && Path::new(&canon_wt).is_dir() {
        compute_uncommitted_file_diff_sha256(executor, Path::new(&canon_wt), file_path).await?
    } else {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "diff_sha256 is required to mark a file viewed",
        ));
    };

    let record = ViewedRecord {
        repo_common_git_dir: canon_git_dir,
        worktree_path: canon_wt,
        scope_key: scope_key.to_string(),
        file_path: file_path.to_string(),
        diff_sha256: effective_sha,
        status: "viewed".to_string(),
        updated_at: now_rfc3339(),
    };

    store.upsert_viewed_state(&record)?;
    Ok(Some(record))
}

/// Lists annotations (optionally filtered by `worktree_path` and `scope_key`), first reconciling
/// `open` annotations against live disk/Git content so externally modified anchors automatically
/// transition to `outdated` without losing text (`FR-013`, `DR-003`).
pub async fn list_annotations_service(
    executor: &GitExecutor,
    store: &ReviewStore,
    worktree_path: Option<&str>,
    scope_key: Option<&str>,
) -> AppResult<Vec<Annotation>> {
    let canon_wt = worktree_path.map(canonicalize_best_effort_str);
    let wt_path = canon_wt.as_deref().map(Path::new);
    // Fault isolation: reconciliation failures must never prevent reading persisted notes.
    let _ = reconcile_annotations(executor, store, wt_path, scope_key, None).await;
    store.list_annotations(canon_wt.as_deref(), scope_key)
}

/// Validates and creates a new Markdown review annotation anchored to a single line or line range.
pub fn create_annotation_service(
    store: &ReviewStore,
    input: CreateAnnotationInput,
) -> AppResult<Annotation> {
    validate_rel_file_path(&input.file_path)?;
    if input.scope_key.trim().is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "annotation scope_key must not be empty",
        ));
    }
    if input.body_markdown.trim().is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "annotation body_markdown must not be empty",
        ));
    }
    if input.start_line == 0 || input.end_line == 0 {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "annotation line numbers must be 1-based (>= 1)",
        ));
    }
    let start_line = input.start_line.min(input.end_line);
    let end_line = input.start_line.max(input.end_line);

    let normalized = CreateAnnotationInput {
        repo_common_git_dir: canonicalize_best_effort_str(&input.repo_common_git_dir),
        repo_name: input.repo_name.trim().to_string(),
        worktree_path: canonicalize_best_effort_str(&input.worktree_path),
        worktree_name: input.worktree_name.trim().to_string(),
        branch_or_sha: input.branch_or_sha.trim().to_string(),
        scope_key: input.scope_key.trim().to_string(),
        file_path: input.file_path,
        side: input.side,
        start_line,
        end_line,
        snippet_text: input.snippet_text,
        body_markdown: input.body_markdown,
    };

    let snippet_hash = compute_snippet_hash(&normalized.snippet_text);
    store.create_annotation(&normalized, Some(snippet_hash))
}

/// Updates an existing annotation's Markdown body and/or status (`open`, `outdated`, `resolved`).
pub fn update_annotation_service(
    store: &ReviewStore,
    id: &str,
    body_markdown: Option<&str>,
    status: Option<&str>,
) -> AppResult<Annotation> {
    if let Some(body) = body_markdown {
        if body.trim().is_empty() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                "annotation body_markdown must not be empty",
            ));
        }
    }
    store.update_annotation(id, body_markdown, status)
}

/// Deletes an annotation by ID.
pub fn delete_annotation_service(store: &ReviewStore, id: &str) -> AppResult<()> {
    store.delete_annotation(id)?;
    Ok(())
}

/// Reconciles open annotations first so recently drifted snippets carry `[OUTDATED]`,
/// then exports grouped Markdown to the clipboard and optionally marks exported notes `resolved`.
pub async fn export_annotations_with_reconcile<B: ClipboardBackend>(
    executor: &GitExecutor,
    store: &ReviewStore,
    annotation_ids: Option<Vec<String>>,
    worktree_path: Option<&str>,
    mark_resolved: bool,
    clipboard: &B,
) -> AppResult<ExportAnnotationsResult> {
    let canon_wt = worktree_path.map(canonicalize_best_effort_str);
    let wt_path = canon_wt.as_deref().map(Path::new);
    let _ = reconcile_annotations(executor, store, wt_path, None, None).await;
    export_annotations_with_clipboard(
        store,
        annotation_ids,
        canon_wt.as_deref(),
        mark_resolved,
        clipboard,
    )
}

/// Production export entrypoint using `MacOsClipboardBackend`.
pub async fn export_annotations_service(
    executor: &GitExecutor,
    store: &ReviewStore,
    annotation_ids: Option<Vec<String>>,
    worktree_path: Option<&str>,
    mark_resolved: bool,
) -> AppResult<ExportAnnotationsResult> {
    export_annotations_with_reconcile(
        executor,
        store,
        annotation_ids,
        worktree_path,
        mark_resolved,
        &MacOsClipboardBackend,
    )
    .await
}

async fn list_present_files_for_scope(
    executor: &GitExecutor,
    worktree_path: &Path,
    scope_key: &str,
) -> HashSet<String> {
    if !worktree_path.is_dir() {
        return HashSet::new();
    }

    if scope_key == "uncommitted" {
        let Ok(out) = executor
            .run_read_raw(
                worktree_path,
                &["status", "--porcelain=v2", "-z", "--untracked-files=all"],
            )
            .await
        else {
            return HashSet::new();
        };
        if out.exit_code != 0 {
            return HashSet::new();
        }
        let parsed = parse_status_porcelain_v2_z(&out.stdout);
        return parsed
            .file_entries
            .into_iter()
            .filter(|e| e.kind != StatusEntryKind::Ignored)
            .map(|e| e.path)
            .collect();
    }

    let range_refs: Option<(String, String)> = if let Some(base_ref) =
        scope_key.strip_prefix("branch_base:")
    {
        if executor.is_unborn_head(worktree_path).await.unwrap_or(true) {
            None
        } else {
            let mb = executor
                .run_read_raw(worktree_path, &["merge-base", base_ref, "HEAD"])
                .await
                .ok()
                .filter(|o| o.exit_code == 0)
                .map(|o| o.stdout_lossy().trim().to_string())
                .filter(|s| !s.is_empty());
            mb.map(|left| (left, "HEAD".to_string()))
        }
    } else if let Some(sha) = scope_key.strip_prefix("commit:") {
        let parent_spec = format!("{sha}^");
        let left = executor
            .run_read_raw(
                worktree_path,
                &["rev-parse", "--verify", "--quiet", &parent_spec],
            )
            .await
            .ok()
            .filter(|o| o.exit_code == 0)
            .map(|o| o.stdout_lossy().trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| EMPTY_TREE_SHA.to_string());
        Some((left, sha.to_string()))
    } else if let Some(range) = scope_key
        .strip_prefix("range:")
        .or_else(|| scope_key.strip_prefix("refs:"))
    {
        range
            .split_once("..")
            .map(|(a, b)| (a.to_string(), b.to_string()))
    } else {
        None
    };

    let Some((left, right)) = range_refs else {
        return HashSet::new();
    };

    let Ok(out) = executor
        .run_read_raw(
            worktree_path,
            &["diff", "--name-only", "-z", "-M", &left, &right],
        )
        .await
    else {
        return HashSet::new();
    };
    if out.exit_code != 0 {
        return HashSet::new();
    }
    out.stdout
        .split(|&b| b == 0)
        .filter(|tok| !tok.is_empty())
        .map(|tok| String::from_utf8_lossy(tok).into_owned())
        .collect()
}

/// Runs explicit review housekeeping (`DR-005`):
/// - Prunes `viewed_states` for files no longer present in their worktree/scope.
/// - Prunes `resolved` annotations strictly older than 90 days.
/// - Structurally preserves 100% of `open` and `outdated` annotations regardless of age.
pub async fn run_review_housekeeping_at_service(
    executor: &GitExecutor,
    store: &ReviewStore,
    now: DateTime<Utc>,
) -> AppResult<HousekeepingReport> {
    let all_viewed = store.list_viewed_states(None, None, None)?;

    let mut present_cache: HashMap<(String, String), HashSet<String>> = HashMap::new();
    let mut present_keys: Vec<PresentViewedKey> = Vec::new();

    for rec in all_viewed {
        let scope_bucket = (rec.worktree_path.clone(), rec.scope_key.clone());
        let present_files = if let Some(existing) = present_cache.get(&scope_bucket) {
            existing
        } else {
            let discovered = list_present_files_for_scope(
                executor,
                Path::new(&rec.worktree_path),
                &rec.scope_key,
            )
            .await;
            present_cache.insert(scope_bucket.clone(), discovered);
            present_cache
                .get(&scope_bucket)
                .expect("just inserted scope bucket")
        };

        if present_files.contains(&rec.file_path) {
            present_keys.push(PresentViewedKey::new(
                rec.repo_common_git_dir,
                rec.worktree_path,
                rec.scope_key,
                rec.file_path,
            ));
        }
    }

    store.run_housekeeping_at(&present_keys, now)
}

/// Production housekeeping entrypoint using `Utc::now()`.
pub async fn run_review_housekeeping_service(
    executor: &GitExecutor,
    store: &ReviewStore,
) -> AppResult<HousekeepingReport> {
    run_review_housekeeping_at_service(executor, store, Utc::now()).await
}
