use crate::ipc::types::{AppError, AppResult, BlameLine, FileHistoryEntry};

#[tauri::command]
pub async fn list_repo_files(_worktree_path: String) -> AppResult<Vec<String>> {
    Err(AppError::not_implemented("list_repo_files"))
}

#[tauri::command]
pub async fn read_repo_file(_worktree_path: String, _file_path: String) -> AppResult<String> {
    Err(AppError::not_implemented("read_repo_file"))
}

#[tauri::command]
pub async fn get_file_blame(
    _worktree_path: String,
    _file_path: String,
    _rev: Option<String>,
) -> AppResult<Vec<BlameLine>> {
    Err(AppError::not_implemented("get_file_blame"))
}

#[tauri::command]
pub async fn get_file_history(
    _worktree_path: String,
    _file_path: String,
    _limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    Err(AppError::not_implemented("get_file_history"))
}

#[tauri::command]
pub async fn get_line_history(
    _worktree_path: String,
    _file_path: String,
    _start_line: usize,
    _end_line: usize,
    _limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    Err(AppError::not_implemented("get_line_history"))
}
