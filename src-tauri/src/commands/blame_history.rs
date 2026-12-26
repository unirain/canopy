use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tauri::State;

use crate::env::EnvResolver;
use crate::git::blame as git_blame;
use crate::git::executor::GitExecutor;
use crate::git::files as git_files;
use crate::git::history as git_history;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, BlameLine, FileHistoryEntry};
use crate::AppState;

static BLAME_HISTORY_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();

fn shared_blame_history_executor(state: &AppState) -> GitExecutor {
    let env = EnvResolver::global();
    state.set_env_hints(env.hints().clone());

    BLAME_HISTORY_EXECUTOR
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

#[tauri::command]
pub async fn list_repo_files(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<Vec<String>> {
    let executor = shared_blame_history_executor(&state);
    git_files::list_repo_files(&executor, Path::new(&worktree_path)).await
}

#[tauri::command]
pub async fn read_repo_file(
    _state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
) -> AppResult<String> {
    let wt = PathBuf::from(worktree_path);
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
    let executor = shared_blame_history_executor(&state);
    git_blame::get_file_blame(
        &executor,
        Path::new(&worktree_path),
        &file_path,
        rev.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn get_file_history(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let executor = shared_blame_history_executor(&state);
    git_history::get_file_history(&executor, Path::new(&worktree_path), &file_path, limit).await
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
    let executor = shared_blame_history_executor(&state);
    git_history::get_line_history(
        &executor,
        Path::new(&worktree_path),
        &file_path,
        start_line,
        end_line,
        limit,
    )
    .await
}
