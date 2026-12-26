use crate::ipc::types::{AppError, AppResult, DiffBundle, DiffFileEntry, DiffScope};

#[tauri::command]
pub async fn get_all_dirty_diff(_worktree_ids: Option<Vec<String>>) -> AppResult<DiffBundle> {
    Err(AppError::not_implemented("get_all_dirty_diff"))
}

#[tauri::command]
pub async fn get_worktree_diff(_worktree_path: String, _scope: DiffScope) -> AppResult<DiffBundle> {
    Err(AppError::not_implemented("get_worktree_diff"))
}

#[tauri::command]
pub async fn load_oversized_file_diff(
    _worktree_path: String,
    _scope: DiffScope,
    _file_path: String,
) -> AppResult<DiffFileEntry> {
    Err(AppError::not_implemented("load_oversized_file_diff"))
}
