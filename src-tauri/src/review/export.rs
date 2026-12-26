use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::ipc::types::{Annotation, AppResult, ExportAnnotationsResult};
use crate::os::{copy_to_clipboard_with, ClipboardBackend, MacOsClipboardBackend};
use crate::store::ReviewStore;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct ExportGroupKey {
    repo_name: String,
    worktree_name: String,
    branch_or_sha: String,
    worktree_path: String,
    repo_common_git_dir: String,
}

fn normalize_branch_or_short_sha(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "HEAD".to_string();
    }
    if let Some(sha) = trimmed.strip_prefix("detached@") {
        let clean = sha.trim();
        if !clean.is_empty() {
            return clean.to_string();
        }
    }
    trimmed.to_string()
}

fn resolve_repo_name(ann: &Annotation) -> String {
    let trimmed = ann.repo_name.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    let git_path = Path::new(&ann.repo_common_git_dir);
    let candidate = if git_path.file_name().and_then(|n| n.to_str()) == Some(".git") {
        git_path.parent().unwrap_or(git_path)
    } else {
        git_path
    };
    candidate
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("repository")
        .to_string()
}

fn resolve_worktree_name(ann: &Annotation) -> String {
    let trimmed = ann.worktree_name.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    Path::new(&ann.worktree_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string()
}

/// Maps a relative file path's extension to a standard fenced-code language hint.
pub fn infer_language_tag(file_path: &str) -> &'static str {
    let ext = Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("rs") => "rust",
        Some("ts") | Some("mts") | Some("cts") => "ts",
        Some("tsx") => "tsx",
        Some("js") | Some("mjs") | Some("cjs") => "js",
        Some("jsx") => "jsx",
        Some("py") => "python",
        Some("go") => "go",
        Some("json") => "json",
        Some("toml") => "toml",
        Some("yaml") | Some("yml") => "yaml",
        Some("md") | Some("markdown") => "markdown",
        Some("sh") | Some("bash") | Some("zsh") => "bash",
        Some("css") => "css",
        Some("scss") => "scss",
        Some("html") | Some("htm") => "html",
        Some("xml") => "xml",
        Some("sql") => "sql",
        Some("swift") => "swift",
        Some("java") => "java",
        Some("kt") | Some("kts") => "kotlin",
        Some("c") | Some("h") => "c",
        Some("cc") | Some("cpp") | Some("cxx") | Some("hpp") => "cpp",
        Some("rb") => "ruby",
        Some("dockerfile") => "dockerfile",
        _ => "",
    }
}

/// Computes a safe Markdown code fence strictly longer than any consecutive run of backticks
/// inside `snippet` (minimum 3 backticks).
pub fn safe_code_fence(snippet: &str) -> String {
    let mut max_run = 0usize;
    let mut current_run = 0usize;
    for ch in snippet.chars() {
        if ch == '`' {
            current_run += 1;
            if current_run > max_run {
                max_run = current_run;
            }
        } else {
            current_run = 0;
        }
    }
    "`".repeat(max_run.saturating_add(1).max(3))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormattedExport {
    pub markdown: String,
    pub repo_count: usize,
    pub file_count: usize,
    pub note_count: usize,
}

/// Deterministically formats `annotations` into grouped AI-ready Markdown (`FR-014`, `DEC-004`).
///
/// Format:
/// - Group heading: `## {repo_name} ({branch_or_short_sha} @ {worktree_name})`
/// - Per-note heading: `### {file_path} (L{start_line}, {side})` or `(L{start_line}-L{end_line}, {side})`,
///   suffixed with ` [OUTDATED]` when `status == "outdated"`.
/// - Fenced snippet block using a backtick-safe fence + inferred language tag.
/// - User Markdown comment body.
pub fn format_annotations_markdown(annotations: &[Annotation]) -> FormattedExport {
    if annotations.is_empty() {
        return FormattedExport {
            markdown: String::new(),
            repo_count: 0,
            file_count: 0,
            note_count: 0,
        };
    }

    let mut groups: BTreeMap<ExportGroupKey, Vec<&Annotation>> = BTreeMap::new();
    let mut distinct_repos: HashSet<&str> = HashSet::new();
    let mut distinct_files: HashSet<(&str, &str)> = HashSet::new();

    for ann in annotations {
        let key = ExportGroupKey {
            repo_name: resolve_repo_name(ann),
            worktree_name: resolve_worktree_name(ann),
            branch_or_sha: normalize_branch_or_short_sha(&ann.branch_or_sha),
            worktree_path: ann.worktree_path.clone(),
            repo_common_git_dir: ann.repo_common_git_dir.clone(),
        };
        distinct_repos.insert(ann.repo_common_git_dir.as_str());
        distinct_files.insert((ann.worktree_path.as_str(), ann.file_path.as_str()));
        groups.entry(key).or_default().push(ann);
    }

    let mut sections: Vec<String> = Vec::with_capacity(groups.len());

    for (group_key, mut notes) in groups {
        notes.sort_by(|a, b| {
            a.file_path
                .cmp(&b.file_path)
                .then_with(|| a.start_line.cmp(&b.start_line))
                .then_with(|| a.end_line.cmp(&b.end_line))
                .then_with(|| a.side.cmp(&b.side))
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });

        let mut group_buf = String::new();
        group_buf.push_str(&format!(
            "## {} ({} @ {})\n",
            group_key.repo_name, group_key.branch_or_sha, group_key.worktree_name
        ));

        for ann in notes {
            let min_line = ann.start_line.min(ann.end_line);
            let max_line = ann.start_line.max(ann.end_line);
            let line_span = if min_line == max_line {
                format!("L{min_line}")
            } else {
                format!("L{min_line}-L{max_line}")
            };
            let outdated_tag = if ann.status == "outdated" {
                " [OUTDATED]"
            } else {
                ""
            };

            group_buf.push_str(&format!(
                "\n### {} ({}, {}){}\n",
                ann.file_path, line_span, ann.side, outdated_tag
            ));

            let normalized_snippet = ann
                .snippet_text
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            let trimmed_snippet = normalized_snippet
                .strip_suffix('\n')
                .unwrap_or(&normalized_snippet);

            if !trimmed_snippet.is_empty() {
                let fence = safe_code_fence(trimmed_snippet);
                let lang = infer_language_tag(&ann.file_path);
                group_buf.push_str(&format!("\n{fence}{lang}\n{trimmed_snippet}\n{fence}\n"));
            }

            let body = ann.body_markdown.trim();
            if !body.is_empty() {
                group_buf.push_str(&format!("\n{body}\n"));
            }
        }

        sections.push(group_buf.trim_end().to_string());
    }

    let markdown = format!("{}\n", sections.join("\n\n"));

    FormattedExport {
        markdown,
        repo_count: distinct_repos.len(),
        file_count: distinct_files.len(),
        note_count: annotations.len(),
    }
}

/// Selects target annotations from `ReviewStore`, formats deterministic grouped Markdown,
/// writes UTF-8 text to the macOS Pasteboard via `clipboard`, and optionally marks exported
/// annotations as `resolved` (`FR-014`, `IR-005`).
pub fn export_annotations_with_clipboard<B: ClipboardBackend>(
    store: &ReviewStore,
    annotation_ids: Option<Vec<String>>,
    worktree_path: Option<&str>,
    mark_resolved: bool,
    clipboard: &B,
) -> AppResult<ExportAnnotationsResult> {
    let selected: Vec<Annotation> = if let Some(ids) = annotation_ids {
        let mut collected = Vec::with_capacity(ids.len());
        let mut seen: HashSet<String> = HashSet::with_capacity(ids.len());
        for id in ids {
            if !seen.insert(id.clone()) {
                continue;
            }
            if let Some(ann) = store.get_annotation(&id)? {
                if let Some(wt) = worktree_path {
                    if ann.worktree_path != wt {
                        continue;
                    }
                }
                collected.push(ann);
            }
        }
        collected
    } else {
        // Export all active unresolved feedback (`open` + `outdated`) in scope.
        store
            .list_annotations(worktree_path, None)?
            .into_iter()
            .filter(|a| a.status != "resolved")
            .collect()
    };

    let formatted = format_annotations_markdown(&selected);
    let mut copied_to_clipboard = false;

    if formatted.note_count > 0 {
        copy_to_clipboard_with(&formatted.markdown, clipboard)?;
        copied_to_clipboard = true;

        if mark_resolved {
            for ann in &selected {
                if ann.status != "resolved" {
                    let _ = store.update_annotation(&ann.id, None, Some("resolved"))?;
                }
            }
        }
    }

    Ok(ExportAnnotationsResult {
        markdown: formatted.markdown,
        repo_count: formatted.repo_count,
        file_count: formatted.file_count,
        note_count: formatted.note_count,
        copied_to_clipboard,
    })
}

/// Production entrypoint using `MacOsClipboardBackend` (`IR-005`).
pub fn export_annotations(
    store: &ReviewStore,
    annotation_ids: Option<Vec<String>>,
    worktree_path: Option<&str>,
    mark_resolved: bool,
) -> AppResult<ExportAnnotationsResult> {
    export_annotations_with_clipboard(
        store,
        annotation_ids,
        worktree_path,
        mark_resolved,
        &MacOsClipboardBackend,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_annotation(overrides: impl FnOnce(&mut Annotation)) -> Annotation {
        let mut ann = Annotation {
            id: "note-1".to_string(),
            repo_common_git_dir: "/tmp/repo-a/.git".to_string(),
            repo_name: "repo-a".to_string(),
            worktree_path: "/tmp/repo-a".to_string(),
            worktree_name: "main".to_string(),
            branch_or_sha: "feat/review".to_string(),
            scope_key: "uncommitted".to_string(),
            file_path: "src/lib.rs".to_string(),
            side: "new".to_string(),
            start_line: 10,
            end_line: 12,
            snippet_text: "fn demo() {\n    todo!()\n}".to_string(),
            snippet_hash: "abc".to_string(),
            body_markdown: "Please handle error cases here.".to_string(),
            status: "open".to_string(),
            created_at: "2026-12-26T00:00:00Z".to_string(),
            updated_at: "2026-12-26T00:00:00Z".to_string(),
        };
        overrides(&mut ann);
        ann
    }

    #[test]
    fn safe_code_fence_escapes_embedded_triple_backticks() {
        assert_eq!(safe_code_fence("let x = 1;"), "```");
        assert_eq!(safe_code_fence("```rust\nlet x = 1;\n```"), "````");
        assert_eq!(safe_code_fence("````md\n```"), "`````");
    }

    #[test]
    fn formats_detached_head_outdated_and_backtick_snippets_deterministically() {
        let a = sample_annotation(|ann| {
            ann.id = "n-detached".to_string();
            ann.repo_name = "alpha".to_string();
            ann.worktree_name = "wt-detached".to_string();
            ann.branch_or_sha = "detached@9f8e7d6".to_string();
            ann.file_path = "docs/guide.md".to_string();
            ann.side = "old".to_string();
            ann.start_line = 5;
            ann.end_line = 5;
            ann.status = "outdated".to_string();
            ann.snippet_text = "Example:\n```sh\necho hi\n```".to_string();
            ann.body_markdown = "Update this fenced example.".to_string();
        });

        let formatted = format_annotations_markdown(&[a]);
        assert_eq!(formatted.repo_count, 1);
        assert_eq!(formatted.file_count, 1);
        assert_eq!(formatted.note_count, 1);
        assert!(formatted.markdown.contains("## alpha (9f8e7d6 @ wt-detached)"));
        assert!(formatted
            .markdown
            .contains("### docs/guide.md (L5, old) [OUTDATED]"));
        assert!(formatted.markdown.contains("````markdown\nExample:\n```sh\necho hi\n```\n````"));
        assert!(formatted.markdown.contains("Update this fenced example."));
    }
}
