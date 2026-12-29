use crate::ipc::types::{AppError, AppErrorCode};
use crate::workspace::intake::{IntakeCommitResult, IntakeOutcome, IntakeParentChoice};
use std::path::PathBuf;
use std::sync::Arc;
use tauri_plugin_dialog::DialogExt;

use tauri::{AppHandle, Manager, State};

use crate::ipc::types::{AppResult, WorkspaceSnapshot};
use crate::workspace::{sync_global_workspace_watcher, WorkspaceRegistry};
use crate::{AppState, StartupScan};

fn build_registry(state: &AppState) -> WorkspaceRegistry {
    WorkspaceRegistry::new(state.db_path.clone(), Some(Arc::clone(&state.diagnostics)))
        .with_executor(state.git_executor())
}

fn attach_watchers_best_effort(app: &AppHandle, state: &AppState, snapshot: &WorkspaceSnapshot) {
    if let Err(err) = sync_global_workspace_watcher(app, state, snapshot) {
        state.diagnostics.log_warn(
            "workspace_watcher",
            &format!("Failed synchronizing FSEvents watcher: {}", err.message),
        );
    }
}

pub(crate) fn start_scan(app: &AppHandle) {
    let handle = app.clone();
    StartupScan::start(
        app,
        tauri::async_runtime::spawn(async move {
            let state = handle.state::<AppState>();
            build_registry(&state).scan_workspace().await
        }),
    );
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
    let snapshot = match StartupScan::<WorkspaceSnapshot>::take(&app) {
        Some(job) => job
            .await
            .map_err(|_| AppError::new(AppErrorCode::IoError, "工作区扫描中断"))??,
        None => registry.scan_workspace().await?,
    };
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
pub async fn set_default_editor(state: State<'_, AppState>, editor_id: String) -> AppResult<()> {
    let registry = build_registry(&state);
    registry.set_default_editor(&editor_id)
}

fn picker_error() -> AppError {
    AppError::new(AppErrorCode::InvalidPath, "无法打开所选目录")
}

pub(crate) async fn intake_paths(
    app: &AppHandle,
    state: &AppState,
    paths: Vec<PathBuf>,
) -> AppResult<IntakeOutcome> {
    let result = state.intake.intake(&build_registry(state), paths).await?;
    match &result {
        IntakeOutcome::Committed { result, .. } => {
            attach_watchers_best_effort(app, state, &result.snapshot)
        }
        IntakeOutcome::NeedsConfirmation {
            auto_committed_snapshot: Some(snapshot),
            ..
        } => attach_watchers_best_effort(app, state, snapshot),
        _ => {}
    }
    Ok(result)
}

#[tauri::command]
pub async fn pick_folders_for_intake(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<IntakeOutcome>> {
    let picker = app.dialog().file().set_title("选择文件夹或仓库");
    let Some(folders) = tokio::task::spawn_blocking(move || picker.blocking_pick_folders())
        .await
        .map_err(|_| picker_error())?
    else {
        return Ok(None);
    };
    let paths = folders
        .into_iter()
        .map(|file| file.into_path().map_err(|_| picker_error()))
        .collect::<AppResult<_>>()?;
    intake_paths(&app, &state, paths).await.map(Some)
}

#[tauri::command]
pub async fn confirm_workspace_intake(
    app: AppHandle,
    state: State<'_, AppState>,
    intake_token: String,
    choices: Vec<IntakeParentChoice>,
) -> AppResult<IntakeCommitResult> {
    let result = state
        .intake
        .confirm(&build_registry(&state), &intake_token, choices)
        .await?;
    attach_watchers_best_effort(&app, &state, &result.snapshot);
    Ok(result)
}

#[tauri::command]
pub fn cancel_workspace_intake(state: State<'_, AppState>, intake_token: String) -> AppResult<()> {
    state.intake.cancel(&intake_token)
}

#[tauri::command]
pub async fn pick_folder_for_relocate(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: String,
) -> AppResult<Option<WorkspaceSnapshot>> {
    let registry = build_registry(&state);
    if !registry
        .open_store()?
        .get_repo(&repo_id)?
        .is_some_and(|repo| repo.missing_on_disk)
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "仅可重新定位找不到的仓库",
        ));
    }
    let picker = app.dialog().file().set_title("重新定位仓库");
    let Some(folder) = tokio::task::spawn_blocking(move || picker.blocking_pick_folder())
        .await
        .map_err(|_| picker_error())?
    else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|_| picker_error())?;
    let snapshot = registry
        .relocate_repo(&repo_id, path.to_str().ok_or_else(picker_error)?)
        .await?;
    attach_watchers_best_effort(&app, &state, &snapshot);
    Ok(Some(snapshot))
}
