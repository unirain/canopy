use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path};

use crate::diff::classifier::{has_nul_byte, LARGE_FILE_BYTES};
use crate::diff::service::validate_rel_file_path;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppError, AppErrorCode, AppResult};
use crate::os::trash::canonicalize_inside_roots;

/// Maximum readable file size for the lightweight repository `Files` viewer (`FR-008`, `NFR-004`).
pub const MAX_READABLE_FILE_BYTES: u64 = LARGE_FILE_BYTES;

/// Parses NUL-delimited (`-z`) Git path output into a deduplicated, lexicographically sorted list.
pub fn parse_nul_delimited_paths(raw: &[u8]) -> Vec<String> {
    let mut unique = BTreeSet::new();
    for slice in raw.split(|&b| b == 0) {
        if slice.is_empty() {
            continue;
        }
        let path = String::from_utf8_lossy(slice).into_owned();
        if !path.is_empty() {
            unique.insert(path);
        }
    }
    unique.into_iter().collect()
}

/// Lists all tracked working-tree/`HEAD` files (including unchanged files per `DEC-003`, `FR-008`).
///
/// Uses `git ls-files -z` with `GIT_OPTIONAL_LOCKS=0` via [`GitExecutor::run_read`], falling back
/// to `git ls-tree -r --name-only -z HEAD` when the index is empty on a valid commit, and handles
/// unborn `HEAD` repositories gracefully without error.
pub async fn list_repo_files(executor: &GitExecutor, worktree_path: &Path) -> AppResult<Vec<String>> {
    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", worktree_path.display()),
        ));
    }
    if !worktree_path.is_dir() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Worktree path is not a directory: {}", worktree_path.display()),
        ));
    }

    let ls_files = executor.run_read_raw(worktree_path, &["ls-files", "-z"]).await?;
    if ls_files.exit_code == 0 {
        let paths = parse_nul_delimited_paths(&ls_files.stdout);
        if !paths.is_empty() {
            return Ok(paths);
        }
    }

    // Fallback to HEAD tree if index was empty or ls-files failed (e.g. bare/sparse edge case).
    if executor.is_unborn_head(worktree_path).await? {
        return Ok(Vec::new());
    }

    let ls_tree = executor
        .run_read(worktree_path, &["ls-tree", "-r", "--name-only", "-z", "HEAD"])
        .await?;
    Ok(parse_nul_delimited_paths(&ls_tree.stdout))
}

/// Safely reads a UTF-8 text file inside `worktree_path` for the `Files` viewer (`FR-008`, `SEC-002`).
///
/// Security and stability guards:
/// - Rejects empty paths, NUL bytes, absolute paths, `..` traversal, and `.git` internals.
/// - Canonicalizes via [`canonicalize_inside_roots`], rejecting out-of-root symlink escapes with
///   [`AppErrorCode::InvalidPath`].
/// - Caps readable file size at 2 MB ([`MAX_READABLE_FILE_BYTES`]) to prevent memory bloat.
/// - Rejects binary files (NUL bytes) and non-UTF-8 content with descriptive errors.
pub fn read_repo_file(worktree_path: &Path, file_path: &str) -> AppResult<String> {
    validate_rel_file_path(file_path)?;

    let rel_path = Path::new(file_path);
    for comp in rel_path.components() {
        if let Component::Normal(seg) = comp {
            if seg == ".git" {
                return Err(AppError::new(
                    AppErrorCode::InvalidPath,
                    format!("Refusing to read internal .git metadata path: '{file_path}'"),
                ));
            }
        }
    }

    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", worktree_path.display()),
        ));
    }

    let canon_root = fs::canonicalize(worktree_path).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Failed to canonicalize worktree root {}: {e}",
                worktree_path.display()
            ),
        )
    })?;

    let candidate = canon_root.join(rel_path);
    let safe_path = canonicalize_inside_roots(&candidate, &[canon_root])?;

    let meta = fs::metadata(&safe_path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to stat file '{file_path}': {e}"),
        )
    })?;

    if !meta.is_file() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Path '{file_path}' is not a regular file"),
        ));
    }

    if meta.len() > MAX_READABLE_FILE_BYTES {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!(
                "File '{file_path}' is {} bytes, exceeding the 2 MB viewer limit; open it in an external editor instead",
                meta.len()
            ),
        ));
    }

    let file = fs::File::open(&safe_path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to open file '{file_path}': {e}"),
        )
    })?;

    let mut bytes = Vec::with_capacity((meta.len() as usize).min(MAX_READABLE_FILE_BYTES as usize));
    let mut handle = file.take(MAX_READABLE_FILE_BYTES + 1);
    handle.read_to_end(&mut bytes).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to read file '{file_path}': {e}"),
        )
    })?;

    if bytes.len() as u64 > MAX_READABLE_FILE_BYTES {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!(
                "File '{file_path}' exceeds the 2 MB viewer limit; open it in an external editor instead"
            ),
        ));
    }

    if has_nul_byte(&bytes) || bytes.contains(&0) {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!(
                "File '{file_path}' appears to be a binary file and cannot be rendered in the text viewer"
            ),
        ));
    }

    String::from_utf8(bytes).map_err(|_| {
        AppError::new(
            AppErrorCode::IoError,
            format!(
                "File '{file_path}' is not valid UTF-8 text and cannot be rendered in the text viewer"
            ),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_deduplicates_nul_delimited_paths() {
        let raw = b"src/z.rs\0src/a.rs\0src/a.rs\0-dash file.txt\0";
        let paths = parse_nul_delimited_paths(raw);
        assert_eq!(paths, vec!["-dash file.txt", "src/a.rs", "src/z.rs"]);
    }
}
