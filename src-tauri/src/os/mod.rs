pub mod editors;
pub mod trash;
pub mod volume;

use crate::ipc::types::{AppError, AppErrorCode, AppResult};

pub use editors::{
    build_launch_invocation, default_app_search_dirs, detect_external_editors,
    detect_external_editors_in, open_in_external_tool_in_roots, open_in_external_tool_with,
    LaunchInvocation, ProcessLauncher, SystemProcessLauncher,
};
pub use trash::{
    canonicalize_inside_roots, move_to_trash, move_to_trash_with, validate_trash_target,
    MacOsTrashBackend, TrashBackend,
};
pub use volume::{is_cloud_synced_path, is_local_volume, probe_volume, VolumeInfo};

pub trait ClipboardBackend {
    fn set_text(&self, text: &str) -> AppResult<()>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct MacOsClipboardBackend;

impl ClipboardBackend for MacOsClipboardBackend {
    fn set_text(&self, text: &str) -> AppResult<()> {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("failed to initialize macOS clipboard: {e}"),
            )
        })?;
        clipboard.set_text(text.to_owned()).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("failed to write UTF-8 text to macOS clipboard: {e}"),
            )
        })
    }
}

/// Writes UTF-8 `text` to the macOS general Pasteboard (`IR-005`).
pub fn copy_to_clipboard(text: &str) -> AppResult<()> {
    copy_to_clipboard_with(text, &MacOsClipboardBackend)
}

pub fn copy_to_clipboard_with<B: ClipboardBackend>(text: &str, backend: &B) -> AppResult<()> {
    backend.set_text(text)
}
