use std::collections::HashMap;
use std::sync::OnceLock;

use tauri::State;

use crate::env::EnvResolver;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{
    Annotation, AppResult, CreateAnnotationInput, ExportAnnotationsResult, ViewedRecord,
};
use crate::review;
use crate::store::ReviewStore;
use crate::AppState;

static REVIEW_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();

fn shared_review_executor(state: &AppState) -> GitExecutor {
    REVIEW_EXECUTOR
        .get_or_init(|| {
            let env_map: HashMap<String, String> = EnvResolver::global()
                .vars()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            GitExecutor::new()
                .with_diagnostics(state.diagnostics.clone())
                .with_env(env_map)
        })
        .clone()
}

#[tauri::command]
pub async fn set_file_viewed(
    state: State<'_, AppState>,
    repo_common_git_dir: String,
    worktree_path: String,
    scope_key: String,
    file_path: String,
    diff_sha256: String,
    viewed: bool,
) -> AppResult<Option<ViewedRecord>> {
    let executor = shared_review_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    review::set_file_viewed_service(
        &executor,
        &store,
        &repo_common_git_dir,
        &worktree_path,
        &scope_key,
        &file_path,
        &diff_sha256,
        viewed,
    )
    .await
}

#[tauri::command]
pub async fn list_annotations(
    state: State<'_, AppState>,
    worktree_path: Option<String>,
    scope_key: Option<String>,
) -> AppResult<Vec<Annotation>> {
    let executor = shared_review_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    review::list_annotations_service(
        &executor,
        &store,
        worktree_path.as_deref(),
        scope_key.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn create_annotation(
    state: State<'_, AppState>,
    input: CreateAnnotationInput,
) -> AppResult<Annotation> {
    let store = ReviewStore::open(&state.db_path)?;
    review::create_annotation_service(&store, input)
}

#[tauri::command]
pub async fn update_annotation(
    state: State<'_, AppState>,
    id: String,
    body_markdown: Option<String>,
    status: Option<String>,
) -> AppResult<Annotation> {
    let store = ReviewStore::open(&state.db_path)?;
    review::update_annotation_service(&store, &id, body_markdown.as_deref(), status.as_deref())
}

#[tauri::command]
pub async fn delete_annotation(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let store = ReviewStore::open(&state.db_path)?;
    review::delete_annotation_service(&store, &id)
}

#[tauri::command]
pub async fn export_annotations_markdown(
    state: State<'_, AppState>,
    annotation_ids: Option<Vec<String>>,
    worktree_path: Option<String>,
    mark_resolved: bool,
) -> AppResult<ExportAnnotationsResult> {
    let executor = shared_review_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    review::export_annotations_service(
        &executor,
        &store,
        annotation_ids,
        worktree_path.as_deref(),
        mark_resolved,
    )
    .await
}

#[tauri::command]
pub async fn run_review_housekeeping(state: State<'_, AppState>) -> AppResult<usize> {
    let executor = shared_review_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    let report = review::run_review_housekeeping_service(&executor, &store).await?;
    Ok(report.total_pruned())
}
