use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::git::executor::GitExecutor;
use crate::git::graph;
use crate::ipc::types::{AppResult, CommitGraphFilter, CommitGraphPage};
use crate::AppState;

fn shared_graph_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
}

#[tauri::command]
pub async fn get_commit_graph(
    state: State<'_, AppState>,
    worktree_path: String,
    mut filter: CommitGraphFilter,
) -> AppResult<CommitGraphPage> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    if let Some(ref fwt) = filter.worktree_path {
        if !fwt.trim().is_empty() {
            let validated = validate_registered_worktree_path(&state, fwt)?;
            filter.worktree_path = Some(validated.to_string_lossy().to_string());
        }
    }
    let executor = shared_graph_executor(&state);
    graph::get_commit_graph(&executor, &wt, &filter).await
}
