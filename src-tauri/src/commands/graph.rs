use std::path::Path;

use tauri::State;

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
    filter: CommitGraphFilter,
) -> AppResult<CommitGraphPage> {
    let executor = shared_graph_executor(&state);
    graph::get_commit_graph(&executor, Path::new(&worktree_path), &filter).await
}
