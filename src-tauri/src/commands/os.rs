use std::path::{Path, PathBuf};

use tauri::State;

use crate::commands::collect_registered_repo_roots;
use crate::ipc::types::{AppResult, ExternalEditor};
use crate::os;
use crate::AppState;

fn collect_allowed_roots(state: &AppState) -> Vec<PathBuf> {
    let (mut roots, _) = collect_registered_repo_roots(state);

    if state.log_dir.exists() {
        roots.push(state.log_dir.clone());
    }
    if let Some(app_support) = state.db_path.parent() {
        if app_support.exists() {
            roots.push(app_support.to_path_buf());
        }
    }

    roots
}

#[tauri::command]
pub fn detect_external_editors() -> AppResult<Vec<ExternalEditor>> {
    Ok(os::detect_external_editors())
}

#[tauri::command]
pub fn open_in_external_tool(
    state: State<'_, AppState>,
    editor_id: String,
    target_path: String,
    line: Option<usize>,
) -> AppResult<()> {
    let allowed_roots = collect_allowed_roots(&state);
    os::open_in_external_tool_in_roots(&editor_id, Path::new(&target_path), line, &allowed_roots)
}

#[tauri::command]
pub fn copy_to_clipboard(text: String) -> AppResult<()> {
    os::copy_to_clipboard(&text)
}
