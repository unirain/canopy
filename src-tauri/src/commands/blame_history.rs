use std::path::PathBuf;

use tauri::State;

use crate::commands::validate_registered_worktree_path;
use crate::git::blame as git_blame;
use crate::git::executor::GitExecutor;
use crate::git::files as git_files;
use crate::git::history as git_history;
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, BlameLine, DiffBlameOutcome, FileHistoryEntry,
};
use crate::AppState;

fn shared_blame_history_executor(state: &AppState) -> GitExecutor {
    state.git_executor()
}

#[tauri::command]
pub async fn list_repo_files(
    state: State<'_, AppState>,
    worktree_path: String,
) -> AppResult<Vec<String>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_files::list_repo_files(&executor, &wt).await
}

#[tauri::command]
pub async fn read_repo_file(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
) -> AppResult<String> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    tokio::task::spawn_blocking(move || git_files::read_repo_file(&wt, &file_path))
        .await
        .map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Background file read task failed: {e}"),
            )
        })?
}

// Both WebView blame entry points require registration, including in benchmark builds.
fn registered_blame_context(
    state: &AppState,
    worktree_path: &str,
) -> AppResult<(GitExecutor, PathBuf)> {
    let wt = validate_registered_worktree_path(state, worktree_path).inspect_err(|err| {
        state.diagnostics.log_warn(
            "blame_rejected",
            &serde_json::json!({"code": err.code}).to_string(),
        );
    })?;
    Ok((shared_blame_history_executor(state), wt))
}

#[tauri::command]
pub async fn get_diff_file_blame(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    rev: Option<String>,
    allow_large: bool,
) -> AppResult<DiffBlameOutcome> {
    let (executor, wt) = registered_blame_context(&state, &worktree_path)?;
    let result =
        git_blame::get_diff_file_blame(&executor, &wt, &file_path, rev.as_deref(), allow_large)
            .await;
    let code = match &result {
        Ok(DiffBlameOutcome::NeedsManualLoad { .. }) => "needs_manual_load",
        Ok(DiffBlameOutcome::BlockedTooLarge { .. }) => "blocked_too_large",
        Ok(_) => return result,
        Err(err) => {
            log_blame_error(&state, &wt, &file_path, err);
            return result;
        }
    };
    state.diagnostics.log_info(
        "diff_blame_skipped",
        &serde_json::json!({
            "code": code, "repo": wt.file_name().and_then(|name| name.to_str()), "file": file_path,
        })
        .to_string(),
    );
    result
}

fn log_blame_error(state: &AppState, wt: &std::path::Path, file_path: &str, err: &AppError) {
    let relative = (err.code != AppErrorCode::InvalidPath).then_some(file_path);
    state.diagnostics.log_warn("blame_failed", &serde_json::json!({
        "code": err.code, "repo": wt.file_name().and_then(|name| name.to_str()), "file": relative,
    }).to_string());
}

#[tauri::command]
pub async fn get_file_blame(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    rev: Option<String>,
) -> AppResult<Vec<BlameLine>> {
    let (executor, wt) = registered_blame_context(&state, &worktree_path)?;
    git_blame::get_file_blame(&executor, &wt, &file_path, rev.as_deref())
        .await
        .inspect_err(|err| log_blame_error(&state, &wt, &file_path, err))
}

#[tauri::command]
pub async fn get_file_history(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_history::get_file_history(&executor, &wt, &file_path, limit).await
}

#[tauri::command]
pub async fn get_line_history(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
    start_line: usize,
    end_line: usize,
    limit: Option<usize>,
) -> AppResult<Vec<FileHistoryEntry>> {
    let wt = validate_registered_worktree_path(&state, &worktree_path)?;
    let executor = shared_blame_history_executor(&state);
    git_history::get_line_history(&executor, &wt, &file_path, start_line, end_line, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_blame_commands_reject_unregistered_worktrees_before_git() {
        let tmp = tempfile::tempdir().unwrap();
        let mut state = AppState::new_default();
        state.db_path = tmp.path().join("support/wa-diff.db");
        state.log_dir = tmp.path().join("logs");
        state.diagnostics = std::sync::Arc::new(crate::diagnostics::DiagnosticsService::new(
            state.log_dir.clone(),
            state.db_path.clone(),
        ));
        crate::store::ReviewStore::open(&state.db_path).unwrap();
        let repo = tmp.path().join("repo-01");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let error = registered_blame_context(&state, repo.to_str().unwrap())
            .err()
            .expect("registration is mandatory even for a benchmark-style path");
        assert_eq!(error.code, AppErrorCode::InvalidPath);
        let log = std::fs::read_to_string(state.log_dir.join("wa-diff.log")).unwrap();
        assert!(log.contains("INVALID_PATH"));
        assert!(!log.contains("repo-01"));
    }
}
