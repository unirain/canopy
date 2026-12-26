use std::ffi::{CStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};

use crate::diff::classifier::{has_nul_byte, is_lfs_pointer_bytes, LARGE_FILE_BYTES};
use crate::diff::service::validate_rel_file_path;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{
    AppError, AppErrorCode, AppErrorExtra, AppResult, InlineEditSaveRequest, InlineEditSession,
};
use crate::store::compute_sha256_hex;

/// Maximum working-tree file size permitted for inline editing (`FR-026`, `NFR-004`).
pub const MAX_INLINE_EDIT_BYTES: u64 = LARGE_FILE_BYTES;

/// Exact file identity captured from an already-open file descriptor (`FR-027`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileIdentity {
    pub dev: u64,
    pub ino: u64,
    pub mtime_ns: i128,
    pub byte_size: u64,
    pub content_sha256: String,
}

#[derive(Debug, Clone)]
struct ValidatedRelativePath {
    segments: Vec<OsString>,
    git_rel_path: String,
}

#[derive(Debug)]
struct OpenedRegularFile {
    file: File,
    identity: FileIdentity,
    content: String,
    line_ending: String,
}

#[derive(Debug)]
struct SavedFileOutcome {
    identity: FileIdentity,
    normalized_content: String,
    line_ending: String,
}

/// Extracts nanosecond-precision mtime from Unix `stat`/`fstat` metadata.
pub fn metadata_mtime_ns(meta: &fs::Metadata) -> i128 {
    (meta.mtime() as i128) * 1_000_000_000i128 + (meta.mtime_nsec() as i128)
}

/// Detects the dominant line-ending convention (`"crlf"` vs `"lf"`) for `spec.md` approval condition #4.
pub fn detect_line_ending(text: &str) -> &'static str {
    let bytes = text.as_bytes();
    let mut crlf_count = 0usize;
    let mut lf_only_count = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            crlf_count += 1;
            i += 2;
            continue;
        }
        if bytes[i] == b'\n' {
            lf_only_count += 1;
        }
        i += 1;
    }

    if crlf_count > 0 && crlf_count >= lf_only_count {
        "crlf"
    } else {
        "lf"
    }
}

/// Normalizes text to `\n` line endings for in-memory editor buffers.
pub fn normalize_to_lf(text: &str) -> String {
    if text.contains("\r\n") {
        text.replace("\r\n", "\n")
    } else {
        text.to_string()
    }
}

/// Encodes normalized editor text back into the requested line-ending format (`"lf"` or `"crlf"`).
pub fn encode_line_endings(content: &str, line_ending: &str) -> AppResult<Vec<u8>> {
    let normalized = normalize_to_lf(content);
    match line_ending {
        "lf" => Ok(normalized.into_bytes()),
        "crlf" => Ok(normalized.replace('\n', "\r\n").into_bytes()),
        other => Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Invalid line ending '{other}'; expected 'lf' or 'crlf'"),
        )),
    }
}

fn validate_worktree_root(worktree_path: &Path) -> AppResult<PathBuf> {
    if worktree_path.as_os_str().is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Worktree path must not be empty",
        ));
    }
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
    fs::canonicalize(worktree_path).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Failed to canonicalize worktree root {}: {e}",
                worktree_path.display()
            ),
        )
    })
}

fn validate_edit_rel_path(file_path: &str) -> AppResult<ValidatedRelativePath> {
    validate_rel_file_path(file_path)?;

    let mut segments = Vec::new();
    let mut git_parts = Vec::new();

    for comp in Path::new(file_path).components() {
        match comp {
            Component::Normal(seg) => {
                if seg == ".git" {
                    return Err(AppError::new(
                        AppErrorCode::InvalidPath,
                        format!("Refusing to edit internal .git metadata path: '{file_path}'"),
                    ));
                }
                let seg_str = seg.to_str().ok_or_else(|| {
                    AppError::new(
                        AppErrorCode::InvalidPath,
                        format!("File path contains non-UTF-8 segment: '{file_path}'"),
                    )
                })?;
                segments.push(seg.to_os_string());
                git_parts.push(seg_str.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::new(
                    AppErrorCode::InvalidPath,
                    format!("File path contains forbidden traversal component: '{file_path}'"),
                ));
            }
        }
    }

    if segments.is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("File path must name a file inside the worktree: '{file_path}'"),
        ));
    }

    Ok(ValidatedRelativePath {
        segments,
        git_rel_path: git_parts.join("/"),
    })
}

/// Walks every path segment from `canon_root` using `symlink_metadata` (`lstat`) FIRST
/// and validates parent containment via `realpath` (`SEC-002`, `BR-005`).
///
/// Any symlink in the target OR any intermediate directory immediately fails with
/// [`AppErrorCode::SymlinkReadOnly`].
fn resolve_safe_target_no_symlinks(
    canon_root: &Path,
    validated: &ValidatedRelativePath,
    file_path: &str,
    missing_final_is_conflict: bool,
    allow_missing_final: bool,
) -> AppResult<PathBuf> {
    let mut cursor = canon_root.to_path_buf();
    let last_idx = validated.segments.len() - 1;

    for (idx, seg) in validated.segments.iter().enumerate() {
        cursor.push(seg);
        let is_final = idx == last_idx;

        match fs::symlink_metadata(&cursor) {
            Ok(lmeta) => {
                if lmeta.file_type().is_symlink() {
                    return Err(AppError::new(
                        AppErrorCode::SymlinkReadOnly,
                        if is_final {
                            format!(
                                "Symlink '{file_path}' is read-only and cannot be edited inline"
                            )
                        } else {
                            format!(
                                "Path '{file_path}' traverses a symlink directory and is read-only"
                            )
                        },
                    ));
                }
                if !is_final && !lmeta.is_dir() {
                    return Err(AppError::new(
                        AppErrorCode::InvalidPath,
                        format!(
                            "Intermediate path component in '{file_path}' is not a directory"
                        ),
                    ));
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if is_final && allow_missing_final {
                    break;
                }
                if missing_final_is_conflict {
                    return Err(AppError::new(
                        AppErrorCode::ExternalEditConflict,
                        format!(
                            "Target file '{file_path}' was removed or moved on disk while editing"
                        ),
                    )
                    .with_extra(AppErrorExtra {
                        details: Some("File no longer exists at its original path on disk.".to_string()),
                        ..Default::default()
                    }));
                }
                return Err(AppError::new(
                    AppErrorCode::InvalidPath,
                    format!("Target file '{file_path}' does not exist in worktree: {e}"),
                ));
            }
            Err(e) => {
                return Err(AppError::new(
                    AppErrorCode::IoError,
                    format!("Failed to inspect '{file_path}' via lstat: {e}"),
                ));
            }
        }
    }

    // Verify canonicalized parent directory remains strictly within `canon_root` (`SEC-002`).
    let parent = cursor.parent().ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("Unable to resolve parent directory for '{file_path}'"),
        )
    })?;
    let canon_parent = fs::canonicalize(parent).map_err(|e| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Failed to canonicalize parent directory for '{file_path}': {e}"
            ),
        )
    })?;

    if !canon_parent.starts_with(canon_root) {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Target path '{file_path}' resolves outside worktree root {}",
                canon_root.display()
            ),
        ));
    }

    let file_name = validated.segments.last().ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("Invalid target filename for '{file_path}'"),
        )
    })?;
    let safe_path = canon_parent.join(file_name);

    if !safe_path.starts_with(canon_root) || safe_path == canon_root {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Target path '{file_path}' escapes worktree root {}",
                canon_root.display()
            ),
        ));
    }

    Ok(safe_path)
}

/// macOS defense-in-depth: verifies the kernel-resolved path of an ALREADY-OPEN fd
/// via `fcntl(fd, F_GETPATH, ...)` remains strictly nested within `canon_root` (`SEC-002`).
#[cfg(target_os = "macos")]
fn verify_open_fd_inside_root(file: &File, canon_root: &Path, file_path: &str) -> AppResult<()> {
    let mut buf = [0u8; libc::MAXPATHLEN as usize];
    // SAFETY: `buf` is a stack buffer of exact length `MAXPATHLEN` as required by macOS `F_GETPATH`.
    let rc = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) };
    if rc == -1 {
        let err = std::io::Error::last_os_error();
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("Failed to verify kernel path of open fd for '{file_path}': {err}"),
        ));
    }
    let nul_pos = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let cstr = CStr::from_bytes_with_nul(&buf[..=nul_pos]).map_err(|_| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("Kernel path for '{file_path}' was malformed"),
        )
    })?;
    let fd_path = PathBuf::from(cstr.to_string_lossy().into_owned());
    let resolved_fd = fs::canonicalize(&fd_path).unwrap_or(fd_path);
    if !resolved_fd.starts_with(canon_root) || resolved_fd == canon_root {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Opened file descriptor for '{file_path}' resolved outside worktree root"
            ),
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn verify_open_fd_inside_root(_file: &File, _canon_root: &Path, _file_path: &str) -> AppResult<()> {
    Ok(())
}

fn map_open_error(
    err: std::io::Error,
    file_path: &str,
    not_found_as_conflict: bool,
) -> AppError {
    if err.raw_os_error() == Some(libc::ELOOP) {
        return AppError::new(
            AppErrorCode::SymlinkReadOnly,
            format!(
                "Symlink '{file_path}' blocked by O_NOFOLLOW — symlinks are strictly read-only"
            ),
        );
    }
    if not_found_as_conflict && err.kind() == ErrorKind::NotFound {
        return AppError::new(
            AppErrorCode::ExternalEditConflict,
            format!("Target file '{file_path}' disappeared on disk before save"),
        )
        .with_extra(AppErrorExtra {
            details: Some("File was deleted or moved externally before write.".to_string()),
            ..Default::default()
        });
    }
    if err.kind() == ErrorKind::PermissionDenied {
        return AppError::new(
            AppErrorCode::IoError,
            format!("Permission denied opening '{file_path}' for inline editing: {err}"),
        );
    }
    AppError::new(
        AppErrorCode::IoError,
        format!("Failed to open '{file_path}' with O_NOFOLLOW: {err}"),
    )
}

fn open_and_inspect_blocking(
    canon_root: &Path,
    validated: &ValidatedRelativePath,
    file_path: &str,
) -> AppResult<OpenedRegularFile> {
    let safe_path =
        resolve_safe_target_no_symlinks(canon_root, validated, file_path, false, false)?;

    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&safe_path)
        .map_err(|e| map_open_error(e, file_path, false))?;

    verify_open_fd_inside_root(&file, canon_root, file_path)?;

    let meta = file.metadata().map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to fstat '{file_path}': {e}"),
        )
    })?;

    if !meta.file_type().is_file() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Target '{file_path}' is not a regular file and cannot be edited inline"),
        ));
    }

    if meta.permissions().readonly() {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("File '{file_path}' is read-only on disk and cannot be edited inline"),
        ));
    }

    if meta.size() > MAX_INLINE_EDIT_BYTES {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!(
                "File '{file_path}' is {} bytes, exceeding the 2 MB inline editing limit (read-only)",
                meta.size()
            ),
        ));
    }

    let mut raw_bytes = Vec::with_capacity((meta.size() as usize).min(MAX_INLINE_EDIT_BYTES as usize));
    let mut limited = (&file).take(MAX_INLINE_EDIT_BYTES + 1);
    limited.read_to_end(&mut raw_bytes).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to read '{file_path}': {e}"),
        )
    })?;

    if raw_bytes.len() as u64 > MAX_INLINE_EDIT_BYTES {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("File '{file_path}' exceeds the 2 MB inline editing limit (read-only)"),
        ));
    }

    if has_nul_byte(&raw_bytes) || raw_bytes.contains(&0) {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("Binary file '{file_path}' is read-only and cannot be edited inline"),
        ));
    }

    if is_lfs_pointer_bytes(&raw_bytes) {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("Git LFS pointer '{file_path}' is read-only and cannot be edited inline"),
        ));
    }

    let text = std::str::from_utf8(&raw_bytes).map_err(|_| {
        AppError::new(
            AppErrorCode::IoError,
            format!(
                "Non-UTF-8 file '{file_path}' is read-only and cannot be edited inline"
            ),
        )
    })?;

    let line_ending = detect_line_ending(text).to_string();
    let normalized_content = normalize_to_lf(text);
    let content_sha256 = compute_sha256_hex(&raw_bytes);

    let identity = FileIdentity {
        dev: meta.dev(),
        ino: meta.ino(),
        mtime_ns: metadata_mtime_ns(&meta),
        byte_size: meta.size(),
        content_sha256,
    };

    Ok(OpenedRegularFile {
        file,
        identity,
        content: normalized_content,
        line_ending,
    })
}

fn verify_and_write_in_place_blocking(
    canon_root: &Path,
    validated: &ValidatedRelativePath,
    request: &InlineEditSaveRequest,
    encoded_bytes: &[u8],
) -> AppResult<SavedFileOutcome> {
    let safe_path = resolve_safe_target_no_symlinks(
        canon_root,
        validated,
        &request.file_path,
        !request.force_overwrite,
        request.force_overwrite,
    )?;

    let mut open_opts = OpenOptions::new();
    open_opts.read(true).write(true).custom_flags(libc::O_NOFOLLOW);
    if request.force_overwrite {
        open_opts.create(true);
    }

    let mut file = open_opts
        .open(&safe_path)
        .map_err(|e| map_open_error(e, &request.file_path, !request.force_overwrite))?;

    verify_open_fd_inside_root(&file, canon_root, &request.file_path)?;

    let meta = file.metadata().map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to fstat '{}' prior to save: {e}", request.file_path),
        )
    })?;

    if !meta.file_type().is_file() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Target '{}' is not a regular file", request.file_path),
        ));
    }

    if !request.force_overwrite {
        // Read current disk bytes from the ALREADY-OPEN fd so verification is strictly bound
        // to the exact open inode we are about to write (`FR-027`).
        file.seek(SeekFrom::Start(0)).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed to seek '{}' before verification: {e}", request.file_path),
            )
        })?;

        let mut current_bytes = Vec::with_capacity(meta.size().min(MAX_INLINE_EDIT_BYTES) as usize);
        file.read_to_end(&mut current_bytes).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed to read '{}' for conflict verification: {e}", request.file_path),
            )
        })?;

        let current_dev = meta.dev();
        let current_ino = meta.ino();
        let current_mtime_ns = metadata_mtime_ns(&meta);
        let current_byte_size = meta.size();
        let current_sha256 = compute_sha256_hex(&current_bytes);

        let mut diffs = Vec::new();
        if current_dev != request.expected_dev {
            diffs.push(format!(
                "device changed (expected {}, found {})",
                request.expected_dev, current_dev
            ));
        }
        if current_ino != request.expected_ino {
            diffs.push(format!(
                "inode replaced (expected {}, found {})",
                request.expected_ino, current_ino
            ));
        }
        if current_mtime_ns != request.expected_mtime_ns {
            diffs.push("modification time changed".to_string());
        }
        if current_byte_size != request.expected_byte_size {
            diffs.push(format!(
                "size changed (expected {} B, found {} B)",
                request.expected_byte_size, current_byte_size
            ));
        }
        if current_sha256 != request.expected_content_sha256 {
            diffs.push("content SHA-256 changed".to_string());
        }

        if !diffs.is_empty() {
            return Err(AppError::new(
                AppErrorCode::ExternalEditConflict,
                format!(
                    "External modification detected on '{}'; save blocked to prevent clobbering disk changes",
                    request.file_path
                ),
            )
            .with_extra(AppErrorExtra {
                details: Some(format!("Detected changes: {}.", diffs.join(", "))),
                ..Default::default()
            }));
        }
    }

    // Zero-temp-file verified in-place write (`BR-005`, `DEC-005`):
    // Preserves POSIX file mode, inode, and extended attributes without ever creating
    // temporary swap files inside the target repository directory.
    file.seek(SeekFrom::Start(0)).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to seek '{}' for in-place write: {e}", request.file_path),
        )
    })?;
    file.write_all(encoded_bytes).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to write updated content to '{}': {e}", request.file_path),
        )
    })?;
    file.set_len(encoded_bytes.len() as u64).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to ftruncate '{}' to {} bytes: {e}", request.file_path, encoded_bytes.len()),
        )
    })?;
    file.sync_all().map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to fsync '{}': {e}", request.file_path),
        )
    })?;

    let after_meta = file.metadata().map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to re-stat '{}' after save: {e}", request.file_path),
        )
    })?;

    let new_sha256 = compute_sha256_hex(encoded_bytes);
    let identity = FileIdentity {
        dev: after_meta.dev(),
        ino: after_meta.ino(),
        mtime_ns: metadata_mtime_ns(&after_meta),
        byte_size: after_meta.size(),
        content_sha256: new_sha256,
    };

    Ok(SavedFileOutcome {
        identity,
        normalized_content: normalize_to_lf(&request.content),
        line_ending: request.line_ending.clone(),
    })
}

async fn check_has_staged_hunks(
    executor: &GitExecutor,
    canon_root: &Path,
    git_rel_path: &str,
) -> bool {
    let Ok(out) = executor
        .run_read_raw(
            canon_root,
            &["diff", "--cached", "--name-only", "-z", "--", git_rel_path],
        )
        .await
    else {
        return false;
    };
    if out.exit_code != 0 {
        return false;
    }
    out.stdout
        .split(|&b| b == 0)
        .filter(|slice| !slice.is_empty())
        .any(|slice| String::from_utf8_lossy(slice) == git_rel_path)
}

async fn read_head_base_content(
    executor: &GitExecutor,
    canon_root: &Path,
    git_rel_path: &str,
) -> Option<String> {
    if executor.is_unborn_head(canon_root).await.unwrap_or(true) {
        return None;
    }
    let spec = format!("HEAD:{git_rel_path}");
    let out = executor.run_read_raw(canon_root, &["show", &spec]).await.ok()?;
    if out.exit_code != 0 {
        return None;
    }
    if out.stdout.len() as u64 > MAX_INLINE_EDIT_BYTES {
        return None;
    }
    if has_nul_byte(&out.stdout) || out.stdout.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(&out.stdout).ok()?;
    Some(normalize_to_lf(text))
}

/// Opens a working-tree file for safe on-demand inline editing (`FR-026`, `SEC-002`, `BR-005`).
///
/// Enforces:
/// - Worktree containment and rejection of `..`, absolute paths, and `.git` internals
/// - `lstat` + `O_NOFOLLOW` rejection of symlinks (direct or intermediate) with `SYMLINK_READ_ONLY`
/// - Regular-file, writable, `<= 2 MB`, non-binary, non-Git-LFS-pointer, valid-UTF-8 eligibility
/// - Exact `(dev, ino, mtime_ns, byte_size, content_sha256)` capture on the open fd
/// - Dominant LF/CRLF line-ending detection + LF buffer normalization for CodeMirror 6
/// - `has_staged_hunks` detection and `HEAD` `base_content` retrieval for Split/Preview reference
pub async fn open_inline_edit(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
) -> AppResult<InlineEditSession> {
    let canon_root = validate_worktree_root(worktree_path)?;
    let validated = validate_edit_rel_path(file_path)?;

    let root_for_task = canon_root.clone();
    let validated_for_task = validated.clone();
    let file_path_owned = file_path.to_string();

    let opened = tokio::task::spawn_blocking(move || {
        open_and_inspect_blocking(&root_for_task, &validated_for_task, &file_path_owned)
    })
    .await
    .map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Inline edit open task failed: {e}"),
        )
    })??;

    // Close the read-only fd now that exact identity and bytes have been captured.
    drop(opened.file);

    let (has_staged_hunks, base_content) = tokio::join!(
        check_has_staged_hunks(executor, &canon_root, &validated.git_rel_path),
        read_head_base_content(executor, &canon_root, &validated.git_rel_path),
    );

    Ok(InlineEditSession {
        worktree_path: worktree_path.to_string_lossy().into_owned(),
        file_path: validated.git_rel_path,
        content: opened.content,
        line_ending: opened.line_ending,
        dev: opened.identity.dev,
        ino: opened.identity.ino,
        mtime_ns: opened.identity.mtime_ns,
        byte_size: opened.identity.byte_size,
        content_sha256: opened.identity.content_sha256,
        has_staged_hunks,
        base_content,
    })
}

/// Saves inline edits with `O_NOFOLLOW`, per-common-git-dir write mutex serialization,
/// exact `(dev, ino, mtime_ns, byte_size, content_sha256)` fd verification, CRLF preservation,
/// and zero-temp-file in-place `seek(0)` + `write_all` + `ftruncate` + `fsync` (`FR-027`, `BR-005`).
pub async fn save_inline_edit(
    executor: &GitExecutor,
    request: InlineEditSaveRequest,
) -> AppResult<InlineEditSession> {
    let worktree_path = PathBuf::from(&request.worktree_path);
    let canon_root = validate_worktree_root(&worktree_path)?;
    let validated = validate_edit_rel_path(&request.file_path)?;
    let encoded_bytes = encode_line_endings(&request.content, &request.line_ending)?;

    // Serialize against concurrent Git mutations and peer worktree writes sharing the same common `.git` dir.
    let write_guard = executor.acquire_write_guard(&canon_root).await?;

    let root_for_task = canon_root.clone();
    let validated_for_task = validated.clone();
    let req_for_task = request.clone();

    let saved = tokio::task::spawn_blocking(move || {
        verify_and_write_in_place_blocking(
            &root_for_task,
            &validated_for_task,
            &req_for_task,
            &encoded_bytes,
        )
    })
    .await
    .map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Inline edit save task failed: {e}"),
        )
    })??;

    // Release write mutex before read-only Git queries.
    drop(write_guard);

    let (has_staged_hunks, base_content) = tokio::join!(
        check_has_staged_hunks(executor, &canon_root, &validated.git_rel_path),
        read_head_base_content(executor, &canon_root, &validated.git_rel_path),
    );

    Ok(InlineEditSession {
        worktree_path: request.worktree_path,
        file_path: validated.git_rel_path,
        content: saved.normalized_content,
        line_ending: saved.line_ending,
        dev: saved.identity.dev,
        ino: saved.identity.ino,
        mtime_ns: saved.identity.mtime_ns,
        byte_size: saved.identity.byte_size,
        content_sha256: saved.identity.content_sha256,
        has_staged_hunks,
        base_content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_and_encodes_lf_and_crlf_cleanly() {
        assert_eq!(detect_line_ending("a\nb\nc\n"), "lf");
        assert_eq!(detect_line_ending("single line"), "lf");
        assert_eq!(detect_line_ending("a\r\nb\r\nc\r\n"), "crlf");
        assert_eq!(detect_line_ending("a\r\nb\r\nc\n"), "crlf");
        assert_eq!(detect_line_ending("a\nb\nc\r\n"), "lf");

        assert_eq!(normalize_to_lf("a\r\nb\r\n"), "a\nb\n");
        assert_eq!(
            encode_line_endings("a\nb\n", "crlf").expect("encode crlf"),
            b"a\r\nb\r\n"
        );
        // Never double-encodes already CRLF input
        assert_eq!(
            encode_line_endings("a\r\nb\r\n", "crlf").expect("encode crlf idempotent"),
            b"a\r\nb\r\n"
        );
        assert_eq!(
            encode_line_endings("a\r\nb\r\n", "lf").expect("encode lf"),
            b"a\nb\n"
        );
        assert!(encode_line_endings("a\n", "cr").is_err());
    }

    #[test]
    fn rejects_traversal_absolute_and_dot_git_paths() {
        assert_eq!(
            validate_edit_rel_path("../secret.txt").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        assert_eq!(
            validate_edit_rel_path("/etc/passwd").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        assert_eq!(
            validate_edit_rel_path(".git/config").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        assert_eq!(
            validate_edit_rel_path("sub/.git/HEAD").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        assert_eq!(
            validate_edit_rel_path("").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
        assert_eq!(
            validate_edit_rel_path("a\0b.txt").unwrap_err().code,
            AppErrorCode::InvalidPath
        );
    }
}
