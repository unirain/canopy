use crate::ipc::types::{AppError, AppResult, WorkspaceSnapshot};

#[tauri::command]
pub async fn get_workspace_snapshot() -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("get_workspace_snapshot"))
}

#[tauri::command]
pub async fn add_workspace_root(_path: String, _label: Option<String>) -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("add_workspace_root"))
}

#[tauri::command]
pub async fn remove_workspace_root(_root_id: String) -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("remove_workspace_root"))
}

#[tauri::command]
pub async fn add_repo_path(_path: String) -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("add_repo_path"))
}

#[tauri::command]
pub async fn remove_repo(_repo_id: String) -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("remove_repo"))
}

#[tauri::command]
pub async fn relocate_repo(_repo_id: String, _new_path: String) -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("relocate_repo"))
}

#[tauri::command]
pub async fn refresh_workspace() -> AppResult<WorkspaceSnapshot> {
    Err(AppError::not_implemented("refresh_workspace"))
}

#[tauri::command]
pub async fn set_default_editor(_editor_id: String) -> AppResult<()> {
    Err(AppError::not_implemented("set_default_editor"))
}
