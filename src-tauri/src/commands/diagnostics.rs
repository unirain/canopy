use tauri::State;

use crate::diagnostics::footprint;
use crate::ipc::types::{AppResult, DiagnosticsSnapshot, MemoryFootprintReport};
use crate::AppState;

#[tauri::command]
pub fn get_diagnostics_snapshot(state: State<'_, AppState>) -> AppResult<DiagnosticsSnapshot> {
    Ok(state
        .diagnostics
        .snapshot(state.watched_count(), state.current_env_hints()))
}

#[tauri::command]
pub fn get_memory_footprint() -> AppResult<MemoryFootprintReport> {
    Ok(footprint::measure_wa_diff_footprint())
}
