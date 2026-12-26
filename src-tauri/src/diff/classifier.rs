use std::fs;
use std::io::Read;
use std::path::Path;

use crate::git::parser::SubmoduleFlags;
use crate::ipc::types::{DiffChangeStatus, DiffFileKind};

/// File byte-size threshold above which diffs degrade to a safe `Large` summary card (`FR-007`).
pub const LARGE_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// Changed-line threshold (`insertions + deletions`) above which diffs degrade to `Large` (`FR-007`).
pub const LARGE_CHANGED_LINES: usize = 10_000;

/// Single-line character-count threshold above which a text file degrades to `Minified` (`FR-007`).
pub const MINIFIED_LINE_CHARS: usize = 2_000;

/// Maximum header bytes probed from disk for oversized or binary detection without loading full files.
pub const BINARY_PROBE_BYTES: usize = 8 * 1024;

/// Maximum byte length of a valid Git LFS pointer file (`version https://git-lfs.github.com/spec/v1`).
pub const MAX_LFS_POINTER_BYTES: usize = 1024;

pub const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif",
];

/// Input signals collected for classifying a single diff file entry.
#[derive(Debug, Clone, Default)]
pub struct ClassificationInput<'a> {
    pub path: &'a str,
    pub status: Option<DiffChangeStatus>,
    pub modes: &'a [&'a str],
    pub submodule: SubmoduleFlags,
    pub is_uncommitted_scope: bool,
    pub disk_path: Option<&'a Path>,
    pub byte_size: u64,
    pub changed_lines: usize,
    pub git_reported_binary: bool,
    pub sample_bytes: Option<&'a [u8]>,
    pub patch_text: Option<&'a str>,
    pub symlink_target_hint: Option<String>,
    pub submodule_status_hint: Option<String>,
}

/// Classification outcome determining renderer behavior, read-only guards, and fallback metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassificationResult {
    pub kind: DiffFileKind,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub symlink_target: Option<String>,
    pub submodule_status: Option<String>,
    pub is_oversized: bool,
}

/// Returns `true` if the path has a known image file extension (case-insensitive).
pub fn is_image_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&lower.as_str())
}

/// Returns `true` if `bytes` contain a NUL (`0x00`) byte within the probed window.
pub fn has_nul_byte(bytes: &[u8]) -> bool {
    let probe_len = bytes.len().min(BINARY_PROBE_BYTES);
    bytes[..probe_len].contains(&0)
}

/// Returns `true` if `patch` contains Git's binary diff marker.
pub fn patch_has_binary_marker(patch: &str) -> bool {
    patch.lines().any(|line| {
        (line.starts_with("Binary files ") && line.ends_with(" differ"))
            || line == "GIT binary patch"
    })
}

/// Checks whether a sequence of content lines represents a Git LFS pointer specification v1.
/// Strictly requires the canonical header as the first non-empty line and an `oid sha256:<hash>`
/// line, preventing false positives on normal source files that merely mention LFS strings.
pub fn is_lfs_pointer_lines<'a, I>(lines: I) -> bool
where
    I: IntoIterator<Item = &'a str>,
{
    let mut non_empty: Vec<&str> = Vec::new();
    for raw in lines {
        let trimmed = raw.trim_end_matches('\r').trim();
        if trimmed.is_empty() {
            continue;
        }
        non_empty.push(trimmed);
        if non_empty.len() > 16 {
            return false;
        }
    }

    if non_empty.len() < 2 {
        return false;
    }
    if non_empty[0] != "version https://git-lfs.github.com/spec/v1" {
        return false;
    }

    let mut has_oid = false;
    for line in &non_empty[1..] {
        if let Some(hash) = line.strip_prefix("oid sha256:") {
            let hash_trimmed = hash.trim();
            if !hash_trimmed.is_empty()
                && hash_trimmed.bytes().all(|b| b.is_ascii_hexdigit())
            {
                has_oid = true;
            }
        }
        // Reject code-like punctuation that never appears in LFS pointer key-value lines.
        if line.contains('{') || line.contains('}') || line.contains(';') {
            return false;
        }
    }

    has_oid
}

/// Returns `true` if raw file bytes match a Git LFS pointer file.
pub fn is_lfs_pointer_bytes(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_LFS_POINTER_BYTES {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    is_lfs_pointer_lines(text.lines())
}

/// Returns `true` if either side of a unified diff patch is a Git LFS pointer.
pub fn is_lfs_pointer_patch(patch: &str) -> bool {
    let mut old_lines: Vec<&str> = Vec::new();
    let mut new_lines: Vec<&str> = Vec::new();
    let mut in_hunk = false;

    for line in patch.lines() {
        if line.starts_with("@@ ") {
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        if let Some(rest) = line.strip_prefix('+') {
            new_lines.push(rest);
        } else if let Some(rest) = line.strip_prefix('-') {
            old_lines.push(rest);
        } else if let Some(rest) = line.strip_prefix(' ') {
            old_lines.push(rest);
            new_lines.push(rest);
        }
    }

    (!new_lines.is_empty() && is_lfs_pointer_lines(new_lines))
        || (!old_lines.is_empty() && is_lfs_pointer_lines(old_lines))
}

/// Returns `true` if any line in raw text exceeds `MINIFIED_LINE_CHARS` characters.
pub fn has_minified_line_in_text(text: &str) -> bool {
    text.lines()
        .any(|line| line.trim_end_matches('\r').chars().count() > MINIFIED_LINE_CHARS)
}

/// Returns `true` if any content line inside unified diff hunks exceeds `MINIFIED_LINE_CHARS`.
pub fn has_minified_line_in_patch(patch: &str) -> bool {
    let mut in_hunk = false;
    for line in patch.lines() {
        if line.starts_with("@@ ") {
            in_hunk = true;
            continue;
        }
        if !in_hunk || line.starts_with('\\') {
            continue;
        }
        let content = line
            .strip_prefix('+')
            .or_else(|| line.strip_prefix('-'))
            .or_else(|| line.strip_prefix(' '))
            .unwrap_or(line);
        if content.trim_end_matches('\r').chars().count() > MINIFIED_LINE_CHARS {
            return true;
        }
    }
    false
}

/// Reads up to `max_bytes` from `path` without following symlinks (caller should check
/// `symlink_metadata` beforehand).
pub fn read_file_probe(path: &Path, max_bytes: usize) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(max_bytes.min(meta.len() as usize));
    let mut handle = file.take(max_bytes as u64);
    handle.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// Formats a human-readable submodule status summary from `SubmoduleFlags` and optional diff details.
pub fn format_submodule_status(flags: SubmoduleFlags, pointer_summary: Option<&str>) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(summary) = pointer_summary {
        let trimmed = summary.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
    } else if flags.commit_changed {
        parts.push("Pointer changed".to_string());
    }
    if flags.tracked_dirty {
        parts.push("Modified content".to_string());
    }
    if flags.untracked_dirty {
        parts.push("Untracked content".to_string());
    }
    if parts.is_empty() {
        "Submodule pointer changed".to_string()
    } else {
        parts.join(" · ")
    }
}

/// Classifies a diff file entry into its `DiffFileKind` and enforces all `FR-007` / `FR-026` / `BR-006`
/// read-only and oversized rules.
pub fn classify_diff_file(input: &ClassificationInput<'_>) -> ClassificationResult {
    // 1. Submodule (`BR-006`): mode 160000 or porcelain submodule marker. Strictly read-only.
    let is_submodule = input.submodule.is_submodule || input.modes.contains(&"160000");
    if is_submodule {
        let sub_status = format_submodule_status(
            input.submodule,
            input.submodule_status_hint.as_deref(),
        );
        return ClassificationResult {
            kind: DiffFileKind::Submodule,
            editable: false,
            read_only_reason: Some("Submodule pointer is read-only".to_string()),
            symlink_target: None,
            submodule_status: Some(sub_status),
            is_oversized: false,
        };
    }

    // 2. Symlink (`FR-007`, `FR-026`, `BR-005`): mode 120000 or filesystem `symlink_metadata().is_symlink()`.
    let disk_symlink_meta = input
        .disk_path
        .and_then(|p| fs::symlink_metadata(p).ok());
    let is_disk_symlink = disk_symlink_meta
        .as_ref()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    let is_symlink = is_disk_symlink || input.modes.contains(&"120000");
    if is_symlink {
        let symlink_target = if is_disk_symlink {
            input
                .disk_path
                .and_then(|p| fs::read_link(p).ok())
                .map(|target| target.to_string_lossy().into_owned())
                .or_else(|| input.symlink_target_hint.clone())
        } else {
            input.symlink_target_hint.clone()
        };
        return ClassificationResult {
            kind: DiffFileKind::Symlink,
            editable: false,
            read_only_reason: Some("Symlink is read-only".to_string()),
            symlink_target,
            submodule_status: None,
            is_oversized: false,
        };
    }

    // 3. Git LFS pointer (`FR-007`, approval condition #4: non-LFS predicate in FR-026).
    // Checked BEFORE Image so LFS-tracked images classify as `Lfs` rather than broken raster images.
    let is_lfs = input
        .sample_bytes
        .map(is_lfs_pointer_bytes)
        .unwrap_or(false)
        || input
            .patch_text
            .map(is_lfs_pointer_patch)
            .unwrap_or(false);
    if is_lfs {
        return ClassificationResult {
            kind: DiffFileKind::Lfs,
            editable: false,
            read_only_reason: Some("Git LFS pointer is read-only".to_string()),
            symlink_target: None,
            submodule_status: None,
            is_oversized: false,
        };
    }

    // 4. Image (`FR-007`).
    if is_image_path(input.path) {
        return ClassificationResult {
            kind: DiffFileKind::Image,
            editable: false,
            read_only_reason: Some("Image file is read-only".to_string()),
            symlink_target: None,
            submodule_status: None,
            is_oversized: false,
        };
    }

    // 5. Binary (`FR-007`): NUL byte in sample or Git binary marker.
    let is_binary = input.git_reported_binary
        || input.sample_bytes.map(has_nul_byte).unwrap_or(false)
        || input
            .patch_text
            .map(patch_has_binary_marker)
            .unwrap_or(false);
    if is_binary {
        return ClassificationResult {
            kind: DiffFileKind::Binary,
            editable: false,
            read_only_reason: Some("Binary file is read-only".to_string()),
            symlink_target: None,
            submodule_status: None,
            is_oversized: false,
        };
    }

    // 6. Large (`FR-007`, `NFR-004`): > 2 MB OR > 10,000 changed lines.
    if input.byte_size > LARGE_FILE_BYTES || input.changed_lines > LARGE_CHANGED_LINES {
        return ClassificationResult {
            kind: DiffFileKind::Large,
            editable: false,
            read_only_reason: Some(
                "Large file (> 2 MB or > 10,000 changed lines) is read-only".to_string(),
            ),
            symlink_target: None,
            submodule_status: None,
            is_oversized: true,
        };
    }

    // 7. Minified (`FR-007`, `NFR-004`): any line > 2,000 characters.
    let is_minified = input
        .sample_bytes
        .and_then(|b| std::str::from_utf8(b).ok())
        .map(has_minified_line_in_text)
        .unwrap_or(false)
        || input
            .patch_text
            .map(has_minified_line_in_patch)
            .unwrap_or(false);
    if is_minified {
        return ClassificationResult {
            kind: DiffFileKind::Minified,
            editable: false,
            read_only_reason: Some("Minified file (line > 2,000 chars) is read-only".to_string()),
            symlink_target: None,
            submodule_status: None,
            is_oversized: true,
        };
    }

    // 8. Normal Text: evaluate `FR-026` editability & non-UTF-8 guard.
    let is_non_utf8 = input
        .sample_bytes
        .map(|b| std::str::from_utf8(b).is_err())
        .unwrap_or(false);

    let (editable, read_only_reason) = if !input.is_uncommitted_scope {
        (
            false,
            Some("Only working-tree files in Uncommitted scope can be edited inline".to_string()),
        )
    } else if matches!(input.status, Some(DiffChangeStatus::Deleted)) {
        (
            false,
            Some("Deleted file cannot be edited inline".to_string()),
        )
    } else if matches!(input.status, Some(DiffChangeStatus::Conflicted)) {
        (
            false,
            Some("Conflicted file must be resolved in an external editor".to_string()),
        )
    } else if is_non_utf8 {
        (
            false,
            Some("Non-UTF-8 file is read-only".to_string()),
        )
    } else if let Some(ref meta) = disk_symlink_meta {
        if meta.permissions().readonly() {
            (
                false,
                Some("File is read-only on disk".to_string()),
            )
        } else {
            (true, None)
        }
    } else {
        (true, None)
    };

    ClassificationResult {
        kind: DiffFileKind::Text,
        editable,
        read_only_reason,
        symlink_target: None,
        submodule_status: None,
        is_oversized: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_submodule_strictly_read_only() {
        let res = classify_diff_file(&ClassificationInput {
            path: "vendor/sub",
            modes: &["160000"],
            submodule: SubmoduleFlags {
                is_submodule: true,
                commit_changed: true,
                tracked_dirty: false,
                untracked_dirty: false,
            },
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(res.kind, DiffFileKind::Submodule);
        assert!(!res.editable);
        assert_eq!(
            res.read_only_reason.as_deref(),
            Some("Submodule pointer is read-only")
        );
        assert!(res.submodule_status.is_some());
    }

    #[test]
    fn classifies_symlink_read_only_with_target() {
        let res = classify_diff_file(&ClassificationInput {
            path: "link.txt",
            modes: &["120000"],
            is_uncommitted_scope: true,
            symlink_target_hint: Some("target.txt".to_string()),
            ..Default::default()
        });
        assert_eq!(res.kind, DiffFileKind::Symlink);
        assert!(!res.editable);
        assert_eq!(res.read_only_reason.as_deref(), Some("Symlink is read-only"));
        assert_eq!(res.symlink_target.as_deref(), Some("target.txt"));
    }

    #[test]
    fn classifies_lfs_pointer_before_image_and_ignores_code_mentions() {
        let lfs_bytes = b"version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";
        let res = classify_diff_file(&ClassificationInput {
            path: "assets/hero.png",
            sample_bytes: Some(lfs_bytes),
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(res.kind, DiffFileKind::Lfs);
        assert!(!res.editable);

        let rust_code = b"const X: &str = \"version https://git-lfs.github.com/spec/v1\";\nconst Y: &str = \"oid sha256:abc\";\n";
        let code_res = classify_diff_file(&ClassificationInput {
            path: "src/check.rs",
            sample_bytes: Some(rust_code),
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(code_res.kind, DiffFileKind::Text);
        assert!(code_res.editable);
    }

    #[test]
    fn classifies_image_binary_large_minified_and_text() {
        let img = classify_diff_file(&ClassificationInput {
            path: "icons/logo.WEBP",
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(img.kind, DiffFileKind::Image);
        assert!(!img.editable);

        let bin = classify_diff_file(&ClassificationInput {
            path: "data.dat",
            sample_bytes: Some(&[0x7f, b'E', b'L', b'F', 0x00, 0x02]),
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(bin.kind, DiffFileKind::Binary);
        assert!(!bin.editable);

        let large_bytes = classify_diff_file(&ClassificationInput {
            path: "big.log",
            byte_size: LARGE_FILE_BYTES + 1,
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(large_bytes.kind, DiffFileKind::Large);
        assert!(large_bytes.is_oversized);
        assert!(!large_bytes.editable);

        let large_lines = classify_diff_file(&ClassificationInput {
            path: "many_lines.txt",
            byte_size: 100_000,
            changed_lines: LARGE_CHANGED_LINES + 1,
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(large_lines.kind, DiffFileKind::Large);
        assert!(large_lines.is_oversized);

        let long_line = "a".repeat(MINIFIED_LINE_CHARS + 1);
        let minified = classify_diff_file(&ClassificationInput {
            path: "dist/bundle.min.js",
            sample_bytes: Some(long_line.as_bytes()),
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(minified.kind, DiffFileKind::Minified);
        assert!(minified.is_oversized);
        assert!(!minified.editable);

        let non_utf8 = classify_diff_file(&ClassificationInput {
            path: "latin1.txt",
            sample_bytes: Some(&[b'h', b'e', b'l', b'l', b'o', 0xe9, b'\n']),
            is_uncommitted_scope: true,
            ..Default::default()
        });
        assert_eq!(non_utf8.kind, DiffFileKind::Text);
        assert!(!non_utf8.editable);
        assert_eq!(
            non_utf8.read_only_reason.as_deref(),
            Some("Non-UTF-8 file is read-only")
        );
    }
}
