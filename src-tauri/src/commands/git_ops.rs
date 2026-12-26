use crate::ipc::types::{AppError, AppResult, BranchInfo, StashEntry};

#[tauri::command]
pub async fn discard_tracked_file(_worktree_path: String, _file_path: String) -> AppResult<()> {
    Err(AppError::not_implemented("discard_tracked_file"))
}

#[tauri::command]
pub async fn discard_tracked_hunk(_worktree_path: String, _patch: String) -> AppResult<()> {
    Err(AppError::not_implemented("discard_tracked_hunk"))
}

#[tauri::command]
pub async fn discard_untracked_path(_worktree_path: String, _rel_path: String) -> AppResult<()> {
    Err(AppError::not_implemented("discard_untracked_path"))
}

#[tauri::command]
pub async fn revert_commit(_worktree_path: String, _sha: String) -> AppResult<()> {
    Err(AppError::not_implemented("revert_commit"))
}

#[tauri::command]
pub async fn list_stashes(_worktree_path: String) -> AppResult<Vec<StashEntry>> {
    Err(AppError::not_implemented("list_stashes"))
}

#[tauri::command]
pub async fn stash_save(
    _worktree_path: String,
    _message: Option<String>,
    _include_untracked: bool,
) -> AppResult<()> {
    Err(AppError::not_implemented("stash_save"))
}

#[tauri::command]
pub async fn stash_apply(_worktree_path: String, _index: usize) -> AppResult<()> {
    Err(AppError::not_implemented("stash_apply"))
}

#[tauri::command]
pub async fn stash_pop(_worktree_path: String, _index: usize) -> AppResult<()> {
    Err(AppError::not_implemented("stash_pop"))
}

#[tauri::command]
pub async fn stash_drop(_worktree_path: String, _index: usize) -> AppResult<()> {
    Err(AppError::not_implemented("stash_drop"))
}

#[tauri::command]
pub async fn git_fetch(_worktree_path: String) -> AppResult<()> {
    Err(AppError::not_implemented("git_fetch"))
}

#[tauri::command]
pub async fn git_pull(_worktree_path: String) -> AppResult<()> {
    Err(AppError::not_implemented("git_pull"))
}

#[tauri::command]
pub async fn git_push(_worktree_path: String, _force_with_lease: bool) -> AppResult<()> {
    Err(AppError::not_implemented("git_push"))
}

#[tauri::command]
pub async fn list_branches(_worktree_path: String) -> AppResult<Vec<BranchInfo>> {
    Err(AppError::not_implemented("list_branches"))
}

#[tauri::command]
pub async fn create_branch(
    _worktree_path: String,
    _name: String,
    _start_point: Option<String>,
) -> AppResult<()> {
    Err(AppError::not_implemented("create_branch"))
}

#[tauri::command]
pub async fn switch_branch(_worktree_path: String, _name: String) -> AppResult<()> {
    Err(AppError::not_implemented("switch_branch"))
}

#[tauri::command]
pub async fn delete_branch(_worktree_path: String, _name: String, _force: bool) -> AppResult<()> {
    Err(AppError::not_implemented("delete_branch"))
}

#[tauri::command]
pub async fn create_worktree(
    _repo_path: String,
    _new_path: String,
    _branch: String,
    _create_branch: bool,
) -> AppResult<()> {
    Err(AppError::not_implemented("create_worktree"))
}

#[tauri::command]
pub async fn remove_worktree(
    _repo_path: String,
    _worktree_path: String,
    _force_confirmed: bool,
) -> AppResult<()> {
    Err(AppError::not_implemented("remove_worktree"))
}

#[tauri::command]
pub async fn abort_conflict(_worktree_path: String) -> AppResult<()> {
    Err(AppError::not_implemented("abort_conflict"))
}
