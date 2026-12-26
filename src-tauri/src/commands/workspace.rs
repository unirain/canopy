use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::env::EnvResolver;
use crate::ipc::types::{AppResult, WorkspaceSnapshot};
use crate::workspace::{sync_global_workspace_watcher, WorkspaceRegistry};
use crate::AppState;

fn build_registry(state: &AppState) -> WorkspaceRegistry {
    state.set_env_hints(EnvResolver::global().hints().clone());
    WorkspaceRegistry::new(state.db_path.clone(), Some(Arc::clone(&state.diagnostics)))
}

fn attach_watchers_best_effort(app: &AppHandle, state: &AppState, snapshot: &WorkspaceSnapshot) {
    if let Err(err) = sync_global_workspace_watcher(app, state, snapshot) {
        state.diagnostics.log_warn(
            "workspace_watcher",
            &format!("Failed synchronizing FSEvents watcher: {}", err.message),
        );
    }
}

#[tauri::command]
pub async fn get_workspace_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    cached_only: Option<bool>,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    if cached_only.unwrap_or(false) {
        return registry.load_cached_snapshot();
    }
    let snapshot = registry.scan_workspace().await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn add_workspace_root(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    label: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.add_workspace_root(&path, label).await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn remove_workspace_root(
    app: AppHandle,
    state: State<'_, AppState>,
    root_id: String,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.remove_workspace_root(&root_id).await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn add_repo_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.add_repo_path(&path).await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn remove_repo(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: String,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.remove_repo(&repo_id).await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn relocate_repo(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: String,
    new_path: String,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.relocate_repo(&repo_id, &new_path).await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn refresh_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<WorkspaceSnapshot> {
    let registry = build_registry(&state);
    let snapshot = registry.scan_workspace().await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn set_default_editor(
    state: State<'_, AppState>,
    editor_id: String,
) -> AppResult<()> {
    let registry = build_registry(&state);
    registry.set_default_editor(&editor_id)
}
