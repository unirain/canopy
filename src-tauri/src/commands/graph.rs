use crate::ipc::types::{AppError, AppResult, CommitGraphFilter, CommitGraphPage};

#[tauri::command]
pub async fn get_commit_graph(
    _worktree_path: String,
    _filter: CommitGraphFilter,
) -> AppResult<CommitGraphPage> {
    Err(AppError::not_implemented("get_commit_graph"))
}
