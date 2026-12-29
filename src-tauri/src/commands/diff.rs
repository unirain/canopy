use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::diff::service;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppResult, DiffBundle, DiffFileEntry, DiffScope};
use crate::store::ReviewStore;
use crate::AppState;

fn shared_diff_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
}

#[tauri::command]
pub async fn get_worktree_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
) -> AppResult<DiffBundle> {
    let wt = validate_registered_worktree_path(&state, &worktree_path).inspect_err(|err| {
        state.diagnostics.log_warn(
            "diff_rejected",
            &serde_json::json!({"code": err.code}).to_string(),
        );
    })?;
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::get_worktree_diff(&executor, store.as_ref(), &wt, &scope)
        .await
        .inspect_err(|err| {
            let event = if matches!(scope, DiffScope::Commit { .. }) {
                "commit_detail_failed"
            } else {
                "diff_failed"
            };
            state.diagnostics.log_warn(
                event,
                &serde_json::json!({
                    "code": err.code, "repo": wt.file_name().and_then(|name| name.to_str()),
                })
                .to_string(),
            );
        })
}

#[tauri::command]
pub async fn load_oversized_file_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
    file_path: String,
) -> AppResult<DiffFileEntry> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::load_oversized_file_diff(&executor, store.as_ref(), &wt, &scope, &file_path).await
}
