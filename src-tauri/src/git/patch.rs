use std::collections::HashSet;

use crate::diff::service::validate_rel_file_path;
use crate::git::executor::validate_no_nul;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, DiffHunk};

/// Unified diff line category within a hunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PatchLineKind {
    Context,
    Add,
    Del,
}

/// Single line within a unified diff hunk, preserving EOF no-newline metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchLine {
    pub kind: PatchLineKind,
    pub content: String,
    pub no_newline_at_eof: bool,
}

/// Parsed or synthesized unified diff hunk with lossless EOF no-newline tracking.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchHunk {
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub lines: Vec<PatchLine>,
}

/// Options describing file-level headers and EOF no-newline markers when building a patch
/// from a [`DiffHunk`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PatchBuildOptions {
    pub new_file: bool,
    pub deleted_file: bool,
    pub file_mode: Option<String>,
    pub old_eof_no_newline: bool,
    pub new_eof_no_newline: bool,
}

/// File-level metadata extracted from a raw unified diff patch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFilePatch {
    pub old_path: String,
    pub new_path: String,
    pub new_file: bool,
    pub deleted_file: bool,
    pub file_mode: Option<String>,
    pub hunks: Vec<PatchHunk>,
}

impl ParsedFilePatch {
    pub fn build_options(&self) -> PatchBuildOptions {
        PatchBuildOptions {
            new_file: self.new_file,
            deleted_file: self.deleted_file,
            file_mode: self.file_mode.clone(),
            old_eof_no_newline: false,
            new_eof_no_newline: false,
        }
    }
}

/// Validates that a raw patch string is non-empty and free of embedded NUL bytes (`SEC-005`).
pub fn validate_patch_text(patch: &str) -> AppResult<()> {
    validate_no_nul(patch)?;
    if patch.trim().is_empty() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Unified diff patch must not be empty",
        ));
    }
    Ok(())
}

/// Parses raw unified diff output into per-file patches, preserving `\ No newline at end of file`,
/// file creation/deletion headers, and exact hunk line ranges.
pub fn parse_unified_patch_hunks(raw_patch: &str) -> Vec<ParsedFilePatch> {
    let mut files: Vec<ParsedFilePatch> = Vec::new();
    let mut current_file: Option<ParsedFilePatch> = None;
    let mut current_hunk: Option<PatchHunk> = None;
    let mut rem_old = 0usize;
    let mut rem_new = 0usize;

    for raw_line in raw_patch.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);

        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(h) = current_hunk.take() {
                if let Some(ref mut f) = current_file {
                    f.hunks.push(h);
                }
            }
            if let Some(f) = current_file.take() {
                files.push(f);
            }
            let (old_p, new_p) = parse_diff_git_header_paths(rest);
            current_file = Some(ParsedFilePatch {
                old_path: old_p,
                new_path: new_p,
                new_file: false,
                deleted_file: false,
                file_mode: None,
                hunks: Vec::new(),
            });
            rem_old = 0;
            rem_new = 0;
            continue;
        }

        if let Some(ref mut f) = current_file {
            if current_hunk.is_none() {
                if let Some(mode) = line.strip_prefix("new file mode ") {
                    f.new_file = true;
                    f.file_mode = Some(mode.trim().to_string());
                    continue;
                }
                if let Some(mode) = line.strip_prefix("deleted file mode ") {
                    f.deleted_file = true;
                    f.file_mode = Some(mode.trim().to_string());
                    continue;
                }
                if let Some(p) = line.strip_prefix("--- ") {
                    let parsed = unquote_diff_header_path(p, "a/");
                    if parsed == "/dev/null" {
                        f.new_file = true;
                    } else if !parsed.is_empty() {
                        f.old_path = parsed;
                    }
                    continue;
                }
                if let Some(p) = line.strip_prefix("+++ ") {
                    let parsed = unquote_diff_header_path(p, "b/");
                    if parsed == "/dev/null" {
                        f.deleted_file = true;
                    } else if !parsed.is_empty() {
                        f.new_path = parsed;
                    }
                    continue;
                }
            }
        }

        if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(line) {
            if let Some(h) = current_hunk.take() {
                if let Some(ref mut f) = current_file {
                    f.hunks.push(h);
                }
            }
            if current_file.is_none() {
                current_file = Some(ParsedFilePatch {
                    old_path: String::new(),
                    new_path: String::new(),
                    new_file: false,
                    deleted_file: false,
                    file_mode: None,
                    hunks: Vec::new(),
                });
            }
            rem_old = old_lines;
            rem_new = new_lines;
            current_hunk = Some(PatchHunk {
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines: Vec::with_capacity(old_lines + new_lines),
            });
            continue;
        }

        let Some(ref mut hunk) = current_hunk else {
            continue;
        };

        if line.starts_with('\\') {
            if let Some(last) = hunk.lines.last_mut() {
                last.no_newline_at_eof = true;
            }
            continue;
        }

        if rem_old == 0 && rem_new == 0 {
            continue;
        }

        if let Some(content) = line.strip_prefix('+') {
            hunk.lines.push(PatchLine {
                kind: PatchLineKind::Add,
                content: content.to_string(),
                no_newline_at_eof: false,
            });
            rem_new = rem_new.saturating_sub(1);
        } else if let Some(content) = line.strip_prefix('-') {
            hunk.lines.push(PatchLine {
                kind: PatchLineKind::Del,
                content: content.to_string(),
                no_newline_at_eof: false,
            });
            rem_old = rem_old.saturating_sub(1);
        } else if let Some(content) = line.strip_prefix(' ') {
            hunk.lines.push(PatchLine {
                kind: PatchLineKind::Context,
                content: content.to_string(),
                no_newline_at_eof: false,
            });
            rem_old = rem_old.saturating_sub(1);
            rem_new = rem_new.saturating_sub(1);
        } else if line.is_empty() && rem_old > 0 && rem_new > 0 {
            hunk.lines.push(PatchLine {
                kind: PatchLineKind::Context,
                content: String::new(),
                no_newline_at_eof: false,
            });
            rem_old = rem_old.saturating_sub(1);
            rem_new = rem_new.saturating_sub(1);
        }
    }

    if let Some(h) = current_hunk.take() {
        if let Some(ref mut f) = current_file {
            f.hunks.push(h);
        }
    }
    if let Some(f) = current_file.take() {
        files.push(f);
    }

    files
}

/// Converts a [`DiffHunk`] + [`PatchBuildOptions`] into a [`PatchHunk`].
pub fn diff_hunk_to_patch_hunk(hunk: &DiffHunk, opts: &PatchBuildOptions) -> PatchHunk {
    let mut lines: Vec<PatchLine> = hunk
        .lines
        .iter()
        .map(|l| PatchLine {
            kind: match l.kind.as_str() {
                "add" => PatchLineKind::Add,
                "del" => PatchLineKind::Del,
                _ => PatchLineKind::Context,
            },
            content: l.content.clone(),
            no_newline_at_eof: false,
        })
        .collect();

    if opts.old_eof_no_newline {
        if let Some(last_old) = lines
            .iter_mut()
            .rev()
            .find(|l| matches!(l.kind, PatchLineKind::Context | PatchLineKind::Del))
        {
            last_old.no_newline_at_eof = true;
        }
    }
    if opts.new_eof_no_newline {
        if let Some(last_new) = lines
            .iter_mut()
            .rev()
            .find(|l| matches!(l.kind, PatchLineKind::Context | PatchLineKind::Add))
        {
            last_new.no_newline_at_eof = true;
        }
    }

    PatchHunk {
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        lines,
    }
}

/// Builds a minimal valid unified diff patch for an entire [`DiffHunk`] suitable for
/// `git apply --cached --unidiff-zero` (when `reverse == false`) or
/// `git apply --cached --reverse --unidiff-zero` (when `reverse == true`).
pub fn build_hunk_patch(
    old_path: &str,
    new_path: &str,
    hunk: &DiffHunk,
    reverse: bool,
    opts: &PatchBuildOptions,
) -> AppResult<String> {
    let patch_hunk = diff_hunk_to_patch_hunk(hunk, opts);
    build_patch_from_hunk(old_path, new_path, &patch_hunk, None, reverse, opts)
}

/// Builds a minimal valid unified diff patch for an entire [`PatchHunk`] parsed directly
/// from raw unified diff output (preserving all `\ No newline at end of file` markers).
pub fn build_parsed_hunk_patch(
    file: &ParsedFilePatch,
    hunk_index: usize,
    reverse: bool,
) -> AppResult<String> {
    let hunk = file.hunks.get(hunk_index).ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("Hunk index {hunk_index} out of range ({} hunks)", file.hunks.len()),
        )
    })?;
    build_patch_from_hunk(
        &file.old_path,
        &file.new_path,
        hunk,
        None,
        reverse,
        &file.build_options(),
    )
}

/// Builds a minimal valid unified diff patch containing only the selected line indices within
/// `hunk` (0-based indices into `hunk.lines`).
///
/// - When `reverse == false` (staging into index with `git apply --cached --unidiff-zero`):
///   unselected deletions become context lines and unselected additions are omitted.
/// - When `reverse == true` (unstaging from index with `git apply --cached --reverse --unidiff-zero`):
///   unselected additions become context lines and unselected deletions are omitted.
pub fn build_line_selection_patch(
    old_path: &str,
    new_path: &str,
    hunk: &DiffHunk,
    selected_line_indices: &[usize],
    reverse: bool,
    opts: &PatchBuildOptions,
) -> AppResult<String> {
    let patch_hunk = diff_hunk_to_patch_hunk(hunk, opts);
    let selected: HashSet<usize> = selected_line_indices.iter().copied().collect();
    build_patch_from_hunk(old_path, new_path, &patch_hunk, Some(&selected), reverse, opts)
}

/// Builds a minimal valid line-selection unified diff patch from a [`ParsedFilePatch`] hunk,
/// preserving exact EOF no-newline semantics.
pub fn build_parsed_line_selection_patch(
    file: &ParsedFilePatch,
    hunk_index: usize,
    selected_line_indices: &[usize],
    reverse: bool,
) -> AppResult<String> {
    let hunk = file.hunks.get(hunk_index).ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("Hunk index {hunk_index} out of range ({} hunks)", file.hunks.len()),
        )
    })?;
    let selected: HashSet<usize> = selected_line_indices.iter().copied().collect();
    build_patch_from_hunk(
        &file.old_path,
        &file.new_path,
        hunk,
        Some(&selected),
        reverse,
        &file.build_options(),
    )
}

fn build_patch_from_hunk(
    old_path: &str,
    new_path: &str,
    hunk: &PatchHunk,
    selected: Option<&HashSet<usize>>,
    reverse: bool,
    opts: &PatchBuildOptions,
) -> AppResult<String> {
    let eff_old = if old_path.is_empty() { new_path } else { old_path };
    let eff_new = if new_path.is_empty() { old_path } else { new_path };
    validate_rel_file_path(eff_old)?;
    validate_rel_file_path(eff_new)?;

    // Pass 1: Filter/rewrite lines according to staging (forward) vs unstaging (reverse) semantics.
    let mut transformed: Vec<PatchLine> = Vec::with_capacity(hunk.lines.len());
    for (idx, line) in hunk.lines.iter().enumerate() {
        let is_selected = selected.map(|set| set.contains(&idx)).unwrap_or(true);
        match line.kind {
            PatchLineKind::Context => {
                transformed.push(line.clone());
            }
            PatchLineKind::Del => {
                if !reverse {
                    if is_selected {
                        transformed.push(line.clone());
                    } else {
                        // Unselected deletion remains present in both index and result -> context.
                        transformed.push(PatchLine {
                            kind: PatchLineKind::Context,
                            content: line.content.clone(),
                            no_newline_at_eof: line.no_newline_at_eof,
                        });
                    }
                } else if is_selected {
                    // Selected deletion in reverse patch -> `--reverse` restores this line into index.
                    transformed.push(line.clone());
                }
                // Unselected deletion in reverse patch is absent from index and stays absent -> drop.
            }
            PatchLineKind::Add => {
                if !reverse {
                    if is_selected {
                        transformed.push(line.clone());
                    }
                    // Unselected addition in forward patch is absent from index and stays absent -> drop.
                } else if is_selected {
                    // Selected addition in reverse patch -> `--reverse` removes this line from index.
                    transformed.push(line.clone());
                } else {
                    // Unselected addition stays staged in index -> context.
                    transformed.push(PatchLine {
                        kind: PatchLineKind::Context,
                        content: line.content.clone(),
                        no_newline_at_eof: line.no_newline_at_eof,
                    });
                }
            }
        }
    }

    // Pass 2: Enforce EOF no-newline consistency when a no-newline Context line has trailing edits.
    let emitted = repair_eof_no_newline_context(transformed, reverse);

    let has_change = emitted
        .iter()
        .any(|l| matches!(l.kind, PatchLineKind::Add | PatchLineKind::Del));
    if !has_change {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "No changed lines selected to build a patch",
        ));
    }

    let out_old_lines = emitted
        .iter()
        .filter(|l| matches!(l.kind, PatchLineKind::Context | PatchLineKind::Del))
        .count();
    let out_new_lines = emitted
        .iter()
        .filter(|l| matches!(l.kind, PatchLineKind::Context | PatchLineKind::Add))
        .count();

    let (out_old_start, out_new_start) = if !reverse {
        let old_start = if out_old_lines == 0 {
            hunk.old_start
        } else {
            hunk.old_start.max(1)
        };
        let new_start = if out_new_lines == 0 {
            old_start.saturating_sub(1)
        } else if out_old_lines == 0 {
            old_start + 1
        } else {
            old_start
        };
        (old_start, new_start)
    } else {
        let new_start = if out_new_lines == 0 {
            hunk.new_start
        } else {
            hunk.new_start.max(1)
        };
        let old_start = if out_old_lines == 0 {
            new_start.saturating_sub(1)
        } else if out_new_lines == 0 {
            new_start + 1
        } else {
            new_start
        };
        (old_start, new_start)
    };

    // Only keep `new file mode` / `--- /dev/null` when old side truly has 0 lines.
    let emit_new_file = opts.new_file && out_old_lines == 0;
    // Only keep `deleted file mode` / `+++ /dev/null` when new side truly has 0 lines.
    let emit_deleted_file = opts.deleted_file && out_new_lines == 0;
    let mode = opts.file_mode.as_deref().unwrap_or("100644");

    let a_path = format_diff_path("a", eff_old);
    let b_path = format_diff_path("b", eff_new);

    let mut out = String::with_capacity(256 + emitted.len() * 48);
    out.push_str(&format!("diff --git {a_path} {b_path}\n"));
    if emit_new_file {
        out.push_str(&format!("new file mode {mode}\n"));
        out.push_str("--- /dev/null\n");
        out.push_str(&format!("+++ {b_path}\n"));
    } else if emit_deleted_file {
        out.push_str(&format!("deleted file mode {mode}\n"));
        out.push_str(&format!("--- {a_path}\n"));
        out.push_str("+++ /dev/null\n");
    } else {
        out.push_str(&format!("--- {a_path}\n"));
        out.push_str(&format!("+++ {b_path}\n"));
    }

    out.push_str(&format!(
        "@@ -{out_old_start},{out_old_lines} +{out_new_start},{out_new_lines} @@\n"
    ));

    for line in &emitted {
        let prefix = match line.kind {
            PatchLineKind::Context => ' ',
            PatchLineKind::Add => '+',
            PatchLineKind::Del => '-',
        };
        out.push(prefix);
        out.push_str(&line.content);
        out.push('\n');
        if line.no_newline_at_eof {
            out.push_str("\\ No newline at end of file\n");
        }
    }

    Ok(out)
}

/// Ensures that no `Context` line marked `no_newline_at_eof` is followed by lines on the side
/// that would require a trailing newline.
fn repair_eof_no_newline_context(lines: Vec<PatchLine>, reverse: bool) -> Vec<PatchLine> {
    let mut out = Vec::with_capacity(lines.len() + 2);
    let len = lines.len();
    let mut idx = 0;

    while idx < len {
        let line = &lines[idx];
        if line.kind == PatchLineKind::Context && line.no_newline_at_eof {
            if !reverse {
                let has_following_new = lines[idx + 1..]
                    .iter()
                    .any(|next| matches!(next.kind, PatchLineKind::Add | PatchLineKind::Context));
                if has_following_new {
                    // `old` lacked a trailing newline on this line, while `new` appends lines after it.
                    out.push(PatchLine {
                        kind: PatchLineKind::Del,
                        content: line.content.clone(),
                        no_newline_at_eof: true,
                    });
                    out.push(PatchLine {
                        kind: PatchLineKind::Add,
                        content: line.content.clone(),
                        no_newline_at_eof: false,
                    });
                    idx += 1;
                    continue;
                }
            } else {
                let has_following_old = lines[idx + 1..]
                    .iter()
                    .any(|next| matches!(next.kind, PatchLineKind::Del | PatchLineKind::Context));
                if has_following_old {
                    // In `--reverse`, `new` (index) lacked a trailing newline on this line, while
                    // `old` (target after unstage) restores lines after it. Keep `-` block before `+`.
                    out.push(PatchLine {
                        kind: PatchLineKind::Del,
                        content: line.content.clone(),
                        no_newline_at_eof: false,
                    });
                    let mut j = idx + 1;
                    while j < len && lines[j].kind == PatchLineKind::Del {
                        out.push(lines[j].clone());
                        j += 1;
                    }
                    out.push(PatchLine {
                        kind: PatchLineKind::Add,
                        content: line.content.clone(),
                        no_newline_at_eof: true,
                    });
                    idx = j;
                    continue;
                }
            }
        }
        out.push(line.clone());
        idx += 1;
    }

    out
}

fn parse_hunk_header(line: &str) -> Option<(usize, usize, usize, usize)> {
    let rest = line.strip_prefix("@@ -")?;
    let end_idx = rest.find(" @@")?;
    let range_spec = &rest[..end_idx];
    let (old_part, new_part) = range_spec.split_once(" +")?;

    let (old_start, old_lines) = match old_part.split_once(',') {
        Some((s, l)) => (s.parse::<usize>().ok()?, l.parse::<usize>().ok()?),
        None => (old_part.parse::<usize>().ok()?, 1),
    };
    let (new_start, new_lines) = match new_part.split_once(',') {
        Some((s, l)) => (s.parse::<usize>().ok()?, l.parse::<usize>().ok()?),
        None => (new_part.parse::<usize>().ok()?, 1),
    };
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_diff_git_header_paths(rest: &str) -> (String, String) {
    // Handles both unquoted `a/path b/path` and quoted `"a/path" "b/path"`.
    if let Some(after_open) = rest.strip_prefix('"') {
        if let Some((first, rem)) = take_c_quoted(after_open) {
            let rem_trimmed = rem.trim_start();
            let second = if let Some(after_second) = rem_trimmed.strip_prefix('"') {
                take_c_quoted(after_second)
                    .map(|(s, _)| s)
                    .unwrap_or_default()
            } else {
                rem_trimmed.to_string()
            };
            return (
                first.strip_prefix("a/").unwrap_or(&first).to_string(),
                second.strip_prefix("b/").unwrap_or(&second).to_string(),
            );
        }
    }
    if let Some((left, right)) = rest.split_once(" b/") {
        let old_p = left.strip_prefix("a/").unwrap_or(left).to_string();
        return (old_p, right.to_string());
    }
    (String::new(), String::new())
}

fn unquote_diff_header_path(raw: &str, prefix: &str) -> String {
    let trimmed = raw.split('\t').next().unwrap_or(raw).trim_end();
    if trimmed == "/dev/null" {
        return "/dev/null".to_string();
    }
    let unquoted = if let Some(after_quote) = trimmed.strip_prefix('"') {
        take_c_quoted(after_quote)
            .map(|(s, _)| s)
            .unwrap_or_else(|| trimmed.to_string())
    } else {
        trimmed.to_string()
    };
    unquoted
        .strip_prefix(prefix)
        .unwrap_or(&unquoted)
        .to_string()
}

fn take_c_quoted(input: &str) -> Option<(String, &str)> {
    let mut out = String::new();
    let mut chars = input.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if ch == '"' {
            return Some((out, &input[idx + 1..]));
        }
        if ch == '\\' {
            if let Some((_, esc)) = chars.next() {
                match esc {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    '\\' => out.push('\\'),
                    '"' => out.push('"'),
                    other => out.push(other),
                }
                continue;
            }
        }
        out.push(ch);
    }
    None
}

fn needs_git_quoting(path: &str) -> bool {
    path.bytes()
        .any(|b| b == b'"' || b == b'\\' || b == b'\t' || b < 0x20 || b == 0x7f)
        || path.ends_with(' ')
}

fn format_diff_path(prefix: &str, path: &str) -> String {
    let full = format!("{prefix}/{path}");
    if !needs_git_quoting(&full) {
        return full;
    }
    let mut quoted = String::with_capacity(full.len() + 8);
    quoted.push('"');
    for ch in full.chars() {
        match ch {
            '"' => quoted.push_str("\\\""),
            '\\' => quoted.push_str("\\\\"),
            '\t' => quoted.push_str("\\t"),
            '\n' => quoted.push_str("\\n"),
            '\r' => quoted.push_str("\\r"),
            other => quoted.push(other),
        }
    }
    quoted.push('"');
    quoted
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::types::DiffLine;

    #[test]
    fn builds_partial_line_stage_and_unstage_patches_with_exact_counts() {
        let hunk = DiffHunk {
            index: 0,
            header: "@@ -10,4 +12,5 @@".to_string(),
            old_start: 10,
            old_lines: 4,
            new_start: 12,
            new_lines: 5,
            staged: false,
            lines: vec![
                DiffLine {
                    kind: "context".into(),
                    old_line: Some(10),
                    new_line: Some(12),
                    content: "fn alpha() {".into(),
                },
                DiffLine {
                    kind: "del".into(),
                    old_line: Some(11),
                    new_line: None,
                    content: "    let x = 1;".into(),
                },
                DiffLine {
                    kind: "add".into(),
                    old_line: None,
                    new_line: Some(13),
                    content: "    let x = 2;".into(),
                },
                DiffLine {
                    kind: "add".into(),
                    old_line: None,
                    new_line: Some(14),
                    content: "    let y = 3;".into(),
                },
                DiffLine {
                    kind: "del".into(),
                    old_line: Some(12),
                    new_line: None,
                    content: "    println!(\"old\");".into(),
                },
                DiffLine {
                    kind: "context".into(),
                    old_line: Some(13),
                    new_line: Some(15),
                    content: "}".into(),
                },
            ],
        };

        // Stage only lines 1 (del x=1) and 2 (add x=2); leave add y=3 dropped and del println as context.
        let stage_patch = build_line_selection_patch(
            "src/lib.rs",
            "src/lib.rs",
            &hunk,
            &[1, 2],
            false,
            &PatchBuildOptions::default(),
        )
        .expect("stage patch");
        assert!(stage_patch.contains("@@ -10,4 +10,4 @@\n"));
        assert!(stage_patch.contains("-    let x = 1;\n"));
        assert!(stage_patch.contains("+    let x = 2;\n"));
        assert!(stage_patch.contains("     println!(\"old\");\n"));
        assert!(!stage_patch.contains("let y = 3;"));

        // Unstage only line 3 (add y=3) from staged hunk; add x=2 becomes context, unselected dels dropped.
        let unstage_patch = build_line_selection_patch(
            "src/lib.rs",
            "src/lib.rs",
            &hunk,
            &[3],
            true,
            &PatchBuildOptions::default(),
        )
        .expect("unstage patch");
        assert!(unstage_patch.contains("@@ -12,3 +12,4 @@\n"));
        assert!(unstage_patch.contains("     let x = 2;\n"));
        assert!(unstage_patch.contains("+    let y = 3;\n"));
        assert!(!unstage_patch.contains("let x = 1;"));
        assert!(!unstage_patch.contains("println!(\"old\")"));
    }

    #[test]
    fn repairs_eof_no_newline_when_staging_appended_line_only() {
        let raw = concat!(
            "diff --git a/eof.txt b/eof.txt\n",
            "--- a/eof.txt\n",
            "+++ b/eof.txt\n",
            "@@ -1,2 +1,3 @@\n",
            " line1\n",
            "-line2\n",
            "\\ No newline at end of file\n",
            "+line2\n",
            "+line3\n",
        );
        let parsed = parse_unified_patch_hunks(raw);
        assert_eq!(parsed.len(), 1);
        assert!(parsed[0].hunks[0].lines[1].no_newline_at_eof);

        // User selects ONLY `+line3` (index 3). `line2` must be upgraded from no-newline to newline.
        let patch = build_parsed_line_selection_patch(&parsed[0], 0, &[3], false)
            .expect("eof line patch");
        assert!(patch.contains("@@ -1,2 +1,3 @@\n"));
        assert!(patch.contains("-line2\n\\ No newline at end of file\n+line2\n+line3\n"));
    }

    #[test]
    fn omits_dev_null_header_when_partially_unstaging_new_file() {
        let raw = concat!(
            "diff --git a/brand_new.txt b/brand_new.txt\n",
            "new file mode 100644\n",
            "--- /dev/null\n",
            "+++ b/brand_new.txt\n",
            "@@ -0,0 +1,3 @@\n",
            "+first\n",
            "+second\n",
            "+third\n",
        );
        let parsed = parse_unified_patch_hunks(raw);
        let partial_unstage = build_parsed_line_selection_patch(&parsed[0], 0, &[1], true)
            .expect("partial unstage of new file");
        assert!(!partial_unstage.contains("--- /dev/null"));
        assert!(partial_unstage.contains("--- a/brand_new.txt\n+++ b/brand_new.txt\n"));
        assert!(partial_unstage.contains("@@ -1,2 +1,3 @@\n first\n+second\n third\n"));

        let whole_unstage = build_parsed_hunk_patch(&parsed[0], 0, true)
            .expect("whole unstage of new file");
        assert!(whole_unstage.contains("new file mode 100644\n--- /dev/null\n"));
        assert!(whole_unstage.contains("@@ -0,0 +1,3 @@\n"));
    }

    #[test]
    fn rejects_empty_selection_and_traversal_paths() {
        let hunk = DiffHunk {
            index: 0,
            header: "@@ -1,1 +1,1 @@".into(),
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            staged: false,
            lines: vec![DiffLine {
                kind: "context".into(),
                old_line: Some(1),
                new_line: Some(1),
                content: "same".into(),
            }],
        };
        assert!(build_hunk_patch("a.txt", "a.txt", &hunk, false, &PatchBuildOptions::default()).is_err());
        assert!(build_hunk_patch("../evil.txt", "../evil.txt", &hunk, false, &PatchBuildOptions::default()).is_err());
    }
}
