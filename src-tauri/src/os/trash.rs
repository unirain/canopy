use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::ipc::types::{AppError, AppErrorCode, AppResult};

fn canonicalize_roots(allowed_roots: &[PathBuf]) -> AppResult<Vec<PathBuf>> {
    let mut canon_roots = Vec::with_capacity(allowed_roots.len());
    for root in allowed_roots {
        if let Ok(canon) = fs::canonicalize(root) {
            canon_roots.push(canon);
        }
    }
    if canon_roots.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "no valid registered root directories available for path scope enforcement",
        ));
    }
    Ok(canon_roots)
}

fn reject_nul_or_empty(path: &Path) -> AppResult<()> {
    let raw = path.as_os_str();
    if raw.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "target path must not be empty",
        ));
    }
    if raw.as_encoded_bytes().contains(&0) {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "target path contains invalid NUL byte",
        ));
    }
    Ok(())
}

/// Canonicalizes `target` via `realpath` and verifies it resolves strictly within at least one
/// canonicalized root in `allowed_roots` (`SEC-002`). Rejects `..` traversal and out-of-root symlinks.
pub fn canonicalize_inside_roots(target: &Path, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    reject_nul_or_empty(target)?;
    let canon_roots = canonicalize_roots(allowed_roots)?;

    let canon_target = fs::canonicalize(target).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("failed to canonicalize path {}: {e}", target.display()),
        )
    })?;

    if canon_roots
        .iter()
        .any(|root| canon_target.starts_with(root))
    {
        Ok(canon_target)
    } else {
        Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "path {} resolves outside registered workspace/repository roots",
                target.display()
            ),
        ))
    }
}

/// Validates a path to be moved to macOS Trash using `lstat` (`symlink_metadata`) + parent `realpath`
/// (`spec.md` approval condition #4, `SEC-002`, `BR-003`).
///
/// Unlike `canonicalize_inside_roots`, this validates the parent directory via `realpath` and inspects
/// the final entry via `lstat` WITHOUT dereferencing the final symlink target—allowing untracked broken
/// or out-of-root symlinks inside a repository to be safely moved to Trash without touching their target,
/// while rejecting `..` escapes, out-of-root symlinked parent directories, and deleting a root itself.
pub fn validate_trash_target(target: &Path, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    reject_nul_or_empty(target)?;
    let canon_roots = canonicalize_roots(allowed_roots)?;

    let file_name = match target.components().next_back() {
        Some(Component::Normal(name)) if !name.is_empty() => name.to_os_string(),
        _ => {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!(
                    "trash target {} must end with a normal file or directory name",
                    target.display()
                ),
            ));
        }
    };

    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };

    let canon_parent = fs::canonicalize(parent).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "failed to canonicalize parent directory of {}: {e}",
                target.display()
            ),
        )
    })?;

    if !canon_roots
        .iter()
        .any(|root| canon_parent.starts_with(root))
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "trash target parent {} resolves outside registered workspace/repository roots",
                parent.display()
            ),
        ));
    }

    let safe_path = canon_parent.join(&file_name);

    // Ensure the target is strictly nested inside an allowed root and never a root directory itself.
    if !canon_roots
        .iter()
        .any(|root| safe_path.starts_with(root) && safe_path != *root)
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "refusing to trash registered root directory itself: {}",
                safe_path.display()
            ),
        ));
    }

    let meta = fs::symlink_metadata(&safe_path).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("trash target {} does not exist (lstat): {e}", safe_path.display()),
        )
    })?;

    if meta.file_type().is_symlink() {
        // Do NOT dereference the symlink target; the symlink itself resides inside canon_parent.
        return Ok(safe_path);
    }

    // Defense-in-depth for non-symlink entries: verify canonical path also remains strictly in-root.
    let canon_entry = fs::canonicalize(&safe_path).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("failed to canonicalize trash target {}: {e}", safe_path.display()),
        )
    })?;
    if !canon_roots
        .iter()
        .any(|root| canon_entry.starts_with(root) && canon_entry != *root)
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "trash target {} resolves outside registered roots",
                target.display()
            ),
        ));
    }

    Ok(safe_path)
}

pub trait TrashBackend {
    fn trash_path(&self, validated_path: &Path) -> AppResult<()>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct MacOsTrashBackend;

impl TrashBackend for MacOsTrashBackend {
    fn trash_path(&self, validated_path: &Path) -> AppResult<()> {
        #[cfg(target_os = "macos")]
        let res = {
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            let mut ctx = trash::TrashContext::new();
            ctx.set_delete_method(DeleteMethod::NsFileManager);
            ctx.delete(validated_path)
        };
        #[cfg(not(target_os = "macos"))]
        let res = trash::delete(validated_path);

        res.map_err(|e| {
            AppError::new(
                AppErrorCode::TrashFailed,
                format!(
                    "failed to move {} to macOS Trash (aborted without permanent deletion): {e}",
                    validated_path.display()
                ),
            )
        })
    }
}

/// Validates `target` via `validate_trash_target` and moves it to macOS Trash (`BR-003`, `IR-005`).
/// Aborts with `AppErrorCode::TrashFailed` on failure and NEVER permanently unlinks the path.
pub fn move_to_trash(target: &Path, allowed_roots: &[PathBuf]) -> AppResult<PathBuf> {
    move_to_trash_with(target, allowed_roots, &MacOsTrashBackend)
}

pub fn move_to_trash_with<B: TrashBackend>(
    target: &Path,
    allowed_roots: &[PathBuf],
    backend: &B,
) -> AppResult<PathBuf> {
    let validated = validate_trash_target(target, allowed_roots)?;
    backend.trash_path(&validated)?;
    Ok(validated)
}
