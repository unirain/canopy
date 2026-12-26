use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::env::EnvResolver;
use crate::git::commit as git_commit;
use crate::git::executor::GitExecutor;
use crate::git::staging as git_staging;
use crate::ipc::types::{AppError, AppErrorCode, AppResult};
use crate::AppState;

fn shared_commit_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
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
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_staging::stage_files(&executor, &wt, &paths)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn unstage_files(
    state: State<'_, AppState>,
    worktree_path: String,
    paths: Vec<String>,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_staging::unstage_files(&executor, &wt, &paths)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stage_hunk(
    state: State<'_, AppState>,
    worktree_path: String,
    patch: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_staging::stage_hunk(&executor, &wt, &patch)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn unstage_hunk(
    state: State<'_, AppState>,
    worktree_path: String,
    patch: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_staging::unstage_hunk(&executor, &wt, &patch)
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
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_commit::commit_changes(&executor, &wt, &message, amend)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn check_head_pushed(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<bool> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_commit_executor(&state);
    git_commit::check_head_pushed(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)
}
