use tauri::State;

use crate::diagnostics::footprint;
use crate::env::EnvResolver;
use crate::ipc::types::{AppResult, DiagnosticsSnapshot, MemoryFootprintReport};
use crate::AppState;

#[tauri::command]
pub fn get_diagnostics_snapshot(state: State<'_, AppState>) -> AppResult<DiagnosticsSnapshot> {
    let mut hints = state.current_env_hints();
    if hints.shell.is_empty() {
        let resolved = EnvResolver::global().hints().clone();
        state.set_env_hints(resolved.clone());
        hints = resolved;
    }
    Ok(state.diagnostics.snapshot(state.watched_count(), hints))
}

#[tauri::command]
pub fn get_memory_footprint() -> AppResult<MemoryFootprintReport> {
    Ok(footprint::measure_wa_diff_footprint())
}
