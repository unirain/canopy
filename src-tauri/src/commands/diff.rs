use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

use tauri::State;

use crate::diff::service;
use crate::env::EnvResolver;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppResult, DiffBundle, DiffFileEntry, DiffScope};
use crate::store::ReviewStore;
use crate::AppState;

static DIFF_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();

fn shared_diff_executor(state: &AppState) -> GitExecutor {
    DIFF_EXECUTOR
        .get_or_init(|| {
            let env_map: HashMap<String, String> = EnvResolver::global()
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
pub async fn get_all_dirty_diff(
    state: State<'_, AppState>,
    worktree_ids: Option<Vec<String>>,
) -> AppResult<DiffBundle> {
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path)?;
    service::get_all_dirty_diff(&executor, &store, worktree_ids).await
}

#[tauri::command]
pub async fn get_worktree_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
) -> AppResult<DiffBundle> {
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::get_worktree_diff(&executor, store.as_ref(), Path::new(&worktree_path), &scope).await
}

#[tauri::command]
pub async fn load_oversized_file_diff(
    state: State<'_, AppState>,
    worktree_path: String,
    scope: DiffScope,
    file_path: String,
) -> AppResult<DiffFileEntry> {
    let executor = shared_diff_executor(&state);
    let store = ReviewStore::open(&state.db_path).ok();
    service::load_oversized_file_diff(
        &executor,
        store.as_ref(),
        Path::new(&worktree_path),
        &scope,
        &file_path,
    )
    .await
}
