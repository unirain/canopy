use crate::ipc::types::{
    Annotation, AppError, AppResult, CreateAnnotationInput, ExportAnnotationsResult, ViewedRecord,
};

#[tauri::command]
pub async fn set_file_viewed(
    _repo_common_git_dir: String,
    _worktree_path: String,
    _scope_key: String,
    _file_path: String,
    _diff_sha256: String,
    _viewed: bool,
) -> AppResult<Option<ViewedRecord>> {
    Err(AppError::not_implemented("set_file_viewed"))
}

#[tauri::command]
pub async fn list_annotations(
    _worktree_path: Option<String>,
    _scope_key: Option<String>,
) -> AppResult<Vec<Annotation>> {
    Err(AppError::not_implemented("list_annotations"))
}

#[tauri::command]
pub async fn create_annotation(_input: CreateAnnotationInput) -> AppResult<Annotation> {
    Err(AppError::not_implemented("create_annotation"))
}

#[tauri::command]
pub async fn update_annotation(
    _id: String,
    _body_markdown: Option<String>,
    _status: Option<String>,
) -> AppResult<Annotation> {
    Err(AppError::not_implemented("update_annotation"))
}

#[tauri::command]
pub async fn delete_annotation(_id: String) -> AppResult<()> {
    Err(AppError::not_implemented("delete_annotation"))
}

#[tauri::command]
pub async fn export_annotations_markdown(
    _annotation_ids: Option<Vec<String>>,
    _worktree_path: Option<String>,
    _mark_resolved: bool,
) -> AppResult<ExportAnnotationsResult> {
    Err(AppError::not_implemented("export_annotations_markdown"))
}

#[tauri::command]
pub async fn run_review_housekeeping() -> AppResult<usize> {
    Err(AppError::not_implemented("run_review_housekeeping"))
}
