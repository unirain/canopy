use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

use tauri::State;

use crate::env::EnvResolver;
use crate::git::commit as git_commit;
use crate::git::executor::GitExecutor;
use crate::git::staging as git_staging;
use crate::ipc::types::{AppError, AppErrorCode, AppResult};
use crate::AppState;

static COMMIT_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();

fn shared_commit_executor(state: &AppState) -> GitExecutor {
    let env = EnvResolver::global();
    state.set_env_hints(env.hints().clone());

    COMMIT_EXECUTOR
        .get_or_init(|| {
            let env_map: HashMap<String, String> = env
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

fn enrich_diagnostic_error(mut err: AppError) -> AppError {
    if matches!(
        err.code,
        AppErrorCode::IndexLocked | AppErrorCode::AuthRequired
    ) && err
        .extra
        .as_ref()
        .and_then(|e| e.env_hints.as_ref())
        .is_none()
    {
        err.extra_mut().env_hints = Some(EnvResolver::global().hints().clone());
    }
    err
}

#[tauri::command]
pub async fn stage_files(
    state: State<'_, AppState>,
    worktree_path: String,
    paths: Vec<String>,
) -> AppResult<()> {
    let executor = shared_commit_executor(&state);
    git_staging::stage_files(&executor, Path::new(&worktree_path), &paths)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn unstage_files(
    state: State<'_, AppState>,
    worktree_path: String,
    paths: Vec<String>,
) -> AppResult<()> {
    let executor = shared_commit_executor(&state);
    git_staging::unstage_files(&executor, Path::new(&worktree_path), &paths)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stage_hunk(
    state: State<'_, AppState>,
    worktree_path: String,
    patch: String,
) -> AppResult<()> {
    let executor = shared_commit_executor(&state);
    git_staging::stage_hunk(&executor, Path::new(&worktree_path), &patch)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn unstage_hunk(
    state: State<'_, AppState>,
    worktree_path: String,
    patch: String,
) -> AppResult<()> {
    let executor = shared_commit_executor(&state);
    git_staging::unstage_hunk(&executor, Path::new(&worktree_path), &patch)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn commit_changes(
    state: State<'_, AppState>,
    worktree_path: String,
    message: String,
    amend: bool,
) -> AppResult<String> {
    let executor = shared_commit_executor(&state);
    git_commit::commit_changes(&executor, Path::new(&worktree_path), &message, amend)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn check_head_pushed(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<bool> {
    let executor = shared_commit_executor(&state);
    git_commit::check_head_pushed(&executor, Path::new(&worktree_path))
        .await
        .map_err(enrich_diagnostic_error)
}
