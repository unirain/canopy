use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::diff::service;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppResult, DiffBundle, DiffFileEntry, DiffScope};
use crate::store::ReviewStore;
use crate::AppState;

fn shared_diff_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
}

#[tauri::command]
pub async fn get_all_dirty_diff(
    state: State<'_, AppState>,
    worktree_ids: Option<Vec<String>>,
) -> AppResult<DiffBundle> {
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    service::get_all_dirty_diff(&executor, &store, worktree_ids).await
}

#[tauri::command]
pub async fn get_worktree_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
) -> AppResult<DiffBundle> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::get_worktree_diff(&executor, store.as_ref(), &wt, &scope).await
}

#[tauri::command]
pub async fn load_oversized_file_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
    file_path: String,
) -> AppResult<DiffFileEntry> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::load_oversized_file_diff(&executor, store.as_ref(), &wt, &scope, &file_path).await
}
