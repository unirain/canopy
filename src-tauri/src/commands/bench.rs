use crate::ipc::types::{AppError, AppResult, BenchResult};

#[tauri::command]
pub async fn run_bench_scan(_root_path: String) -> AppResult<BenchResult> {
    Err(AppError::not_implemented("run_bench_scan"))
}
