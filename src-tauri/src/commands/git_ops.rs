use tauri::State;

use crate::commands::{
    push_confirmed, unknown_target, validate_new_worktree_target, validate_registered_worktree_path,
    PushLease,
};
use crate::env::EnvResolver;
use crate::git::branch_worktree;
use crate::git::conflicts;
use crate::git::executor::GitExecutor;
use crate::git::ops;
use crate::git::remote;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, BranchInfo, StashEntry};
use crate::AppState;

fn shared_git_ops_executor(state: &AppState) -> GitExecutor {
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
pub async fn discard_tracked_file(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::discard_tracked_file(&executor, &wt, &file_path)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn discard_tracked_hunk(
    state: State<'_, AppState>,
    worktree_path: String,
    patch: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::discard_tracked_hunk(&executor, &wt, &patch)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn discard_untracked_path(
    state: State<'_, AppState>,
    worktree_path: String,
    rel_path: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::discard_untracked_path(&executor, &wt, &rel_path)
        .await
        .map(|_| ())
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn revert_commit(
    state: State<'_, AppState>,
    worktree_path: String,
    sha: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::revert_commit(&executor, &wt, &sha)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn list_stashes(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<Vec<StashEntry>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::list_stashes(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stash_save(
    state: State<'_, AppState>,
    worktree_path: String,
    message: Option<String>,
    include_untracked: bool,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::stash_save(&executor, &wt, message.as_deref(), include_untracked)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stash_apply(
    state: State<'_, AppState>,
    worktree_path: String,
    index: usize,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::stash_apply(&executor, &wt, index)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stash_pop(
    state: State<'_, AppState>,
    worktree_path: String,
    index: usize,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::stash_pop(&executor, &wt, index)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn stash_drop(
    state: State<'_, AppState>,
    worktree_path: String,
    index: usize,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    ops::stash_drop(&executor, &wt, index)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn git_fetch(state: State<'_, AppState>, worktree_path: String) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    remote::git_fetch(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn git_pull(state: State<'_, AppState>, worktree_path: String) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    remote::git_pull(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn git_push(
    state: State<'_, AppState>,
    worktree_path: String,
    force_with_lease: bool,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    if force_with_lease {
        let lease = state
            .push_lease
            .lock()
            .map_err(|_| unknown_target())?
            .take()
            .ok_or_else(unknown_target)?;
        let current = branch_worktree::list_branches(&executor, &wt).await?;
        if PushLease::from_branches(wt, &current).as_ref() != Some(&lease) {
            return Err(unknown_target());
        }
        return push_confirmed(&executor, &lease)
            .await
            .map_err(enrich_diagnostic_error);
    }
    remote::git_push(&executor, &wt, false)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn list_branches(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<Vec<BranchInfo>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    let branches = branch_worktree::list_branches(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)?;
    *state.push_lease.lock().map_err(|_| unknown_target())? =
        PushLease::from_branches(wt, &branches);
    Ok(branches)
}

#[tauri::command]
pub async fn create_branch(
    state: State<'_, AppState>,
    worktree_path: String,
    name: String,
    start_point: Option<String>,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    branch_worktree::create_branch(&executor, &wt, &name, start_point.as_deref())
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn switch_branch(
    state: State<'_, AppState>,
    worktree_path: String,
    name: String,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    branch_worktree::switch_branch(&executor, &wt, &name)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn delete_branch(
    state: State<'_, AppState>,
    worktree_path: String,
    name: String,
    force: bool,
) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    branch_worktree::delete_branch(&executor, &wt, &name, force)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn create_worktree(
    state: State<'_, AppState>,
    repo_path: String,
    new_path: String,
    branch: String,
    create_branch: bool,
) -> AppResult<()> {
    let validated_repo = validate_registered_worktree_path(&state, &repo_path)?;
    let validated_target = validate_new_worktree_target(&state, &validated_repo, &new_path)?;
    let executor = shared_git_ops_executor(&state);
    branch_worktree::create_worktree(
        &executor,
        &validated_repo,
        &validated_target.to_string_lossy(),
        &branch,
        create_branch,
    )
    .await
    .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn remove_worktree(
    state: State<'_, AppState>,
    repo_path: String,
    worktree_path: String,
    force_confirmed: bool,
) -> AppResult<()> {
    let validated_repo = validate_registered_worktree_path(&state, &repo_path)?;
    let validated_wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    branch_worktree::remove_worktree(&executor, &validated_repo, &validated_wt, force_confirmed)
        .await
        .map_err(enrich_diagnostic_error)
}

#[tauri::command]
pub async fn abort_conflict(state: State<'_, AppState>, worktree_path: String) -> AppResult<()> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_git_ops_executor(&state);
    conflicts::abort_conflict(&executor, &wt)
        .await
        .map_err(enrich_diagnostic_error)
}
