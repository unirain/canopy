use crate::ipc::types::{AppError, AppResult, InlineEditSaveRequest, InlineEditSession};

#[tauri::command]
pub async fn open_inline_edit(
    _worktree_path: String,
    _file_path: String,
) -> AppResult<InlineEditSession> {
    Err(AppError::not_implemented("open_inline_edit"))
}

#[tauri::command]
pub async fn save_inline_edit(_request: InlineEditSaveRequest) -> AppResult<InlineEditSession> {
    Err(AppError::not_implemented("save_inline_edit"))
}
