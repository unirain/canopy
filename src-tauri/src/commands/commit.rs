use crate::ipc::types::{AppError, AppResult};

#[tauri::command]
pub async fn stage_files(_worktree_path: String, _paths: Vec<String>) -> AppResult<()> {
    Err(AppError::not_implemented("stage_files"))
}

#[tauri::command]
pub async fn unstage_files(_worktree_path: String, _paths: Vec<String>) -> AppResult<()> {
    Err(AppError::not_implemented("unstage_files"))
}

#[tauri::command]
pub async fn stage_hunk(_worktree_path: String, _patch: String) -> AppResult<()> {
    Err(AppError::not_implemented("stage_hunk"))
}

#[tauri::command]
pub async fn unstage_hunk(_worktree_path: String, _patch: String) -> AppResult<()> {
    Err(AppError::not_implemented("unstage_hunk"))
}

#[tauri::command]
pub async fn commit_changes(
    _worktree_path: String,
    _message: String,
    _amend: bool,
) -> AppResult<String> {
    Err(AppError::not_implemented("commit_changes"))
}

#[tauri::command]
pub async fn check_head_pushed(_worktree_path: String) -> AppResult<bool> {
    Err(AppError::not_implemented("check_head_pushed"))
}
