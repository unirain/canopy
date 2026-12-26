use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::git::blame as git_blame;
use crate::git::executor::GitExecutor;
use crate::git::files as git_files;
use crate::git::history as git_history;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, BlameLine, FileHistoryEntry};
use crate::AppState;

fn shared_blame_history_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
}

#[tauri::command]
pub async fn list_repo_files(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<Vec<String>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_files::list_repo_files(&executor, &wt).await
}

#[tauri::command]
pub async fn read_repo_file(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
) -> AppResult<String> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    tokio::task::spawn_blocking(move || git_files::read_repo_file(&wt, &file_path))
        .await
        .map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Background file read task failed: {e}"),
            )
        })?
}

#[tauri::command]
pub async fn get_file_blame(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    rev: Option<String>,
) -> AppResult<Vec<BlameLine>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_blame::get_file_blame(&executor, &wt, &file_path, rev.as_deref()).await
}

#[tauri::command]
pub async fn get_file_history(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_history::get_file_history(&executor, &wt, &file_path, limit).await
}

#[tauri::command]
pub async fn get_line_history(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    start_line: usize,
    end_line: usize,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_history::get_line_history(&executor, &wt, &file_path, start_line, end_line, limit).await
}
