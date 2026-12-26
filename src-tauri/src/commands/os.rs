use std::path::{Path, PathBuf};

use tauri::State;

use crate::ipc::types::{AppResult, ExternalEditor, WorktreeSummary};
use crate::os;
use crate::store::ReviewStore;
use crate::AppState;

fn collect_allowed_roots(state: &AppState) -> Vec<PathBuf> {
    let mut roots = Vec::new();

    if state.log_dir.exists() {
        roots.push(state.log_dir.clone());
    }
    if let Some(app_support) = state.db_path.parent() {
        if app_support.exists() {
            roots.push(app_support.to_path_buf());
        }
    }

    if state.db_path.exists() {
        if let Ok(store) = ReviewStore::open(&state.db_path) {
            if let Ok(workspaces) = store.list_workspaces() {
                for ws in workspaces {
                    roots.push(PathBuf::from(ws.path));
                }
            }
            if let Ok(repos) = store.list_repos() {
                for repo in repos {
                    roots.push(PathBuf::from(repo.root_path));
                    if let Some(ref snapshot_json) = repo.snapshot_json {
                        if let Ok(worktrees) =
                            serde_json::from_str::<Vec<WorktreeSummary>>(snapshot_json)
                        {
                            for wt in worktrees {
                                roots.push(PathBuf::from(wt.path));
                            }
                        }
                    }
                }
            }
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
