use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

use tauri::State;

use crate::env::EnvResolver;
use crate::git::executor::GitExecutor;
use crate::git::graph;
use crate::ipc::types::{AppResult, CommitGraphFilter, CommitGraphPage};
use crate::AppState;

static GRAPH_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();

fn shared_graph_executor(state: &AppState) -> GitExecutor {
    let env = EnvResolver::global();
    state.set_env_hints(env.hints().clone());

    GRAPH_EXECUTOR
        .get_or_init(|| {
            let env_map: HashMap<String, String> = env
                .vars()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            GitExecutor::new()
                .with_diagnostics(state.diagnostics.clone())
                .with_env(env_map)
        })
        .clone()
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
