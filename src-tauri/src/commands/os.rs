use crate::ipc::types::{AppError, AppResult, ExternalEditor};

#[tauri::command]
pub fn detect_external_editors() -> AppResult<Vec<ExternalEditor>> {
    Err(AppError::not_implemented("detect_external_editors"))
}

#[tauri::command]
pub fn open_in_external_tool(
    _editor_id: String,
    _target_path: String,
    _line: Option<usize>,
) -> AppResult<()> {
    Err(AppError::not_implemented("open_in_external_tool"))
}

#[tauri::command]
pub fn copy_to_clipboard(_text: String) -> AppResult<()> {
    Err(AppError::not_implemented("copy_to_clipboard"))
}
