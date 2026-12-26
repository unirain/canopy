use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::diff::{
    compute_untracked_large_sha256, validate_rel_file_path, LARGE_CHANGED_LINES, LARGE_FILE_BYTES,
};
use crate::git::executor::{GitExecutor, EMPTY_TREE_SHA};
use crate::git::parser::{
    parse_diff_numstat_z, parse_status_porcelain_v2_z, StatusEntryKind, StatusFileEntry,
};
use crate::ipc::types::{
    Annotation, AppError, AppErrorCode, AppResult, DiffFileEntry, ViewedStatus,
};
use crate::store::{compute_sha256_hex, ReviewStore};

/// Byte-size cap (2 MB) above which untracked files are fingerprinted via `size + mtime_ns`
/// without reading file contents (`spec.md` approval condition #4, `DR-002`).
pub const UNTRACKED_FINGERPRINT_MAX_BYTES: u64 = LARGE_FILE_BYTES;

fn metadata_mtime_ns(meta: &fs::Metadata) -> i128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0)
}

/// Canonicalizes an existing path on disk or returns a normalized trimmed string when absent.
pub fn canonicalize_best_effort_str(path: &str) -> String {
    let trimmed = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    let p = Path::new(trimmed);
    if p.exists() {
        if let Ok(canon) = fs::canonicalize(p) {
            return canon.display().to_string();
        }
    }
    trimmed.to_string()
}

fn canonicalize_worktree_dir(path: &Path) -> AppResult<PathBuf> {
    if !path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Worktree path does not exist: {}", path.display()),
        ));
    }
    if !path.is_dir() {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!("Worktree path is not a directory: {}", path.display()),
        ));
    }
    fs::canonicalize(path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!(
                "Failed to canonicalize worktree path {}: {e}",
                path.display()
            ),
        )
    })
}

/// Ensures `worktree_path/rel_path` stays strictly inside `canon_worktree` (`SEC-002`).
fn resolve_contained_file(canon_worktree: &Path, rel_path: &str) -> AppResult<PathBuf> {
    validate_rel_file_path(rel_path)?;
    let candidate = canon_worktree.join(rel_path);
    if let Ok(sym_meta) = fs::symlink_metadata(&candidate) {
        if sym_meta.file_type().is_symlink() {
            // Verify the parent directory of the symlink itself is contained inside the worktree.
            if let Some(parent) = candidate.parent() {
                let canon_parent = fs::canonicalize(parent).map_err(|e| {
                    AppError::new(
                        AppErrorCode::InvalidPath,
                        format!("Failed to resolve symlink parent {}: {e}", parent.display()),
                    )
                })?;
                if !canon_parent.starts_with(canon_worktree) {
                    return Err(AppError::new(
                        AppErrorCode::InvalidPath,
                        format!("Path escapes worktree root: '{rel_path}'"),
                    ));
                }
            }
            return Ok(candidate);
        }
        let canon = fs::canonicalize(&candidate).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed to canonicalize '{}': {e}", candidate.display()),
            )
        })?;
        if !canon.starts_with(canon_worktree) {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("Path escapes worktree root: '{rel_path}'"),
            ));
        }
        return Ok(canon);
    }
    Ok(candidate)
}

/// Computes the deterministic fingerprint for an untracked file under `worktree_path`:
/// - Symlink -> `sha256("symlink:<rel_path>:<target>")`
/// - Regular file > 2 MB -> `sha256("untracked-large:<size>:<mtime_ns>")` without reading bytes
/// - Regular file <= 2 MB -> `sha256(<file bytes>)`
///
/// Matches `crate::diff::service` so `Viewed` states align across All Dirty & single-worktree views.
pub fn compute_untracked_file_fingerprint(worktree_path: &Path, rel_path: &str) -> AppResult<String> {
    let canon_wt = canonicalize_worktree_dir(worktree_path)?;
    let abs_path = resolve_contained_file(&canon_wt, rel_path)?;
    let sym_meta = fs::symlink_metadata(&abs_path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to inspect untracked file '{rel_path}': {e}"),
        )
    })?;

    if sym_meta.file_type().is_symlink() {
        let target = fs::read_link(&abs_path)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        return Ok(compute_sha256_hex(
            format!("symlink:{rel_path}:{target}").as_bytes(),
        ));
    }

    let byte_size = sym_meta.len();
    if byte_size > UNTRACKED_FINGERPRINT_MAX_BYTES {
        let mtime_ns = metadata_mtime_ns(&sym_meta);
        return Ok(compute_untracked_large_sha256(byte_size, mtime_ns));
    }

    let bytes = fs::read(&abs_path).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed to read untracked file '{rel_path}': {e}"),
        )
    })?;
    Ok(compute_sha256_hex(&bytes))
}

/// Computes the canonical working-tree-vs-`HEAD` `diff_sha256` for a file in `scope_key = "uncommitted"`:
/// - Uses `EMPTY_TREE_SHA` (`4b825dc642cb6eb9a060e54bf8d69288fbee4904`) when `HEAD` is unborn (`DR-002`).
/// - Compares the working tree directly against `HEAD` (or `EMPTY_TREE_SHA`) regardless of staged/unstaged
///   index split, so staging or unstaging hunks does NOT change `diff_sha256` or flip `Viewed` to `Stale`.
/// - For untracked files > 2 MB, hashes `"untracked-large:<size>:<mtime_ns>"` without reading full bytes.
pub async fn compute_uncommitted_file_diff_sha256(
    executor: &GitExecutor,
    worktree_path: &Path,
    rel_path: &str,
) -> AppResult<String> {
    validate_rel_file_path(rel_path)?;
    let canon_wt = canonicalize_worktree_dir(worktree_path)?;

    let status_out = executor
        .run_read(
            &canon_wt,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
                "--",
                rel_path,
            ],
        )
        .await?;
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);
    let base_ref = if parsed.unborn {
        EMPTY_TREE_SHA
    } else {
        "HEAD"
    };

    let matched_entry: Option<&StatusFileEntry> = parsed
        .file_entries
        .iter()
        .find(|e| e.kind != StatusEntryKind::Ignored && e.path == rel_path);

    if let Some(entry) = matched_entry {
        if entry.untracked {
            return compute_untracked_file_fingerprint(&canon_wt, rel_path);
        }

        let abs_path = resolve_contained_file(&canon_wt, rel_path)?;
        let sym_meta = fs::symlink_metadata(&abs_path).ok();

        if entry.submodule.is_submodule
            || entry.head_mode.as_deref() == Some("160000")
            || entry.index_mode.as_deref() == Some("160000")
            || entry.worktree_mode.as_deref() == Some("160000")
        {
            let sub_diff = executor
                .run_read_raw(
                    &canon_wt,
                    &[
                        "-c",
                        "core.quotepath=false",
                        "diff",
                        "--no-color",
                        base_ref,
                        "--",
                        rel_path,
                    ],
                )
                .await
                .ok()
                .map(|o| o.stdout_lossy())
                .unwrap_or_default();
            let sha_input = if sub_diff.is_empty() {
                format!(
                    "submodule:{}:{}:{}:{}",
                    entry.path,
                    entry.submodule.commit_changed,
                    entry.submodule.tracked_dirty,
                    entry.submodule.untracked_dirty
                )
            } else {
                sub_diff
            };
            return Ok(compute_sha256_hex(sha_input.as_bytes()));
        }

        let is_disk_symlink = sym_meta
            .as_ref()
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if is_disk_symlink
            || entry.head_mode.as_deref() == Some("120000")
            || entry.index_mode.as_deref() == Some("120000")
            || entry.worktree_mode.as_deref() == Some("120000")
        {
            let target = if is_disk_symlink {
                fs::read_link(&abs_path)
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default()
            } else {
                let spec = format!(
                    "{base_ref}:{}",
                    entry.orig_path.as_deref().unwrap_or(rel_path)
                );
                executor
                    .run_read_raw(&canon_wt, &["cat-file", "-p", &spec])
                    .await
                    .ok()
                    .filter(|o| o.exit_code == 0)
                    .map(|o| o.stdout_lossy().trim_end_matches('\n').to_string())
                    .unwrap_or_default()
            };
            let status_dbg = if entry.index_status == 'A' {
                "Added"
            } else if entry.index_status == 'D' || entry.worktree_status == 'D' {
                "Deleted"
            } else if entry.kind == StatusEntryKind::RenamedOrCopied {
                "Renamed"
            } else {
                "Modified"
            };
            return Ok(compute_sha256_hex(
                format!("symlink:{rel_path}:{status_dbg}:{target}").as_bytes(),
            ));
        }

        // Check numstat & byte size so > 2 MB / > 10,000-line tracked files match diff::service.rs
        // without pulling massive patches into RAM.
        let mut numstat_args = vec!["diff", "--numstat", "-z", "-M", base_ref, "--"];
        if let Some(ref orig) = entry.orig_path {
            numstat_args.push(orig.as_str());
        }
        numstat_args.push(rel_path);
        let numstat_out = executor.run_read(&canon_wt, &numstat_args).await?;
        let parsed_numstat = parse_diff_numstat_z(&numstat_out.stdout);
        let (num_ins, num_del, git_binary) = parsed_numstat
            .entries
            .iter()
            .find(|e| e.path == rel_path)
            .map(|e| (e.insertions, e.deletions, e.is_binary))
            .unwrap_or((0, 0, false));
        let changed_lines = num_ins + num_del;
        let byte_size = sym_meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime_ns = sym_meta.as_ref().map(metadata_mtime_ns).unwrap_or(0);

        if git_binary || byte_size > LARGE_FILE_BYTES || changed_lines > LARGE_CHANGED_LINES {
            return Ok(compute_sha256_hex(
                format!(
                    "tracked-meta:{rel_path}:{byte_size}:{mtime_ns}:{num_ins}:{num_del}"
                )
                .as_bytes(),
            ));
        }

        let mut diff_args = vec![
            "-c",
            "core.quotepath=false",
            "diff",
            "--no-color",
            "-M",
            base_ref,
            "--",
        ];
        if let Some(ref orig) = entry.orig_path {
            diff_args.push(orig.as_str());
        }
        diff_args.push(rel_path);
        let diff_out = executor.run_read(&canon_wt, &diff_args).await?;
        let patch = diff_out.stdout_lossy();
        if !patch.is_empty() {
            return Ok(compute_sha256_hex(patch.as_bytes()));
        }
        let status_dbg = if entry.index_status == 'A' {
            "Added"
        } else if entry.index_status == 'D' || entry.worktree_status == 'D' {
            "Deleted"
        } else {
            "Modified"
        };
        return Ok(compute_sha256_hex(
            format!("empty-diff:{rel_path}:{status_dbg}").as_bytes(),
        ));
    }

    // Fallback when path is not listed in status (e.g. clean tracked file or freshly checked-in).
    let diff_out = executor
        .run_read(
            &canon_wt,
            &[
                "-c",
                "core.quotepath=false",
                "diff",
                "--no-color",
                "-M",
                base_ref,
                "--",
                rel_path,
            ],
        )
        .await?;
    let patch = diff_out.stdout_lossy();
    if !patch.is_empty() {
        return Ok(compute_sha256_hex(patch.as_bytes()));
    }
    Ok(compute_sha256_hex(
        format!("clean-file:{rel_path}").as_bytes(),
    ))
}

/// Evaluates and updates the persisted `ViewedStatus` of a file given its current `diff_sha256`.
/// If the file was previously `viewed` under a different `diff_sha256`, transitions it to `stale`
/// in SQLite while leaving all other files untouched (`FR-011`, `DR-002`).
pub fn evaluate_and_sync_viewed_status(
    store: &ReviewStore,
    repo_common_git_dir: &str,
    worktree_path: &str,
    scope_key: &str,
    file_path: &str,
    current_diff_sha256: &str,
) -> AppResult<ViewedStatus> {
    let Some(record) =
        store.get_viewed_state(repo_common_git_dir, worktree_path, scope_key, file_path)?
    else {
        return Ok(ViewedStatus::Unviewed);
    };

    if record.status == "viewed" && record.diff_sha256 == current_diff_sha256 {
        return Ok(ViewedStatus::Viewed);
    }

    if record.status == "viewed" {
        store.mark_viewed_stale(repo_common_git_dir, worktree_path, scope_key, file_path)?;
    }
    Ok(ViewedStatus::Stale)
}

/// Reconciles all `viewed` records for `worktree_path` under `scope_key = "uncommitted"`,
/// flipping ONLY files whose working-tree-vs-`HEAD` `diff_sha256` changed to `stale` (`FR-011`).
/// Returns the relative file paths transitioned to `stale`.
pub async fn reconcile_uncommitted_viewed_states(
    executor: &GitExecutor,
    store: &ReviewStore,
    worktree_path: &Path,
) -> AppResult<Vec<String>> {
    let canon_wt = canonicalize_worktree_dir(worktree_path)?;
    let canon_wt_str = canon_wt.display().to_string();
    let common_git_dir = executor.resolve_common_git_dir(&canon_wt).await?;
    let common_str = common_git_dir.display().to_string();

    let records =
        store.list_viewed_states(Some(&common_str), Some(&canon_wt_str), Some("uncommitted"))?;

    let mut newly_stale = Vec::new();
    for rec in records {
        if rec.status != "viewed" {
            continue;
        }
        let current_sha =
            compute_uncommitted_file_diff_sha256(executor, &canon_wt, &rec.file_path).await?;
        if current_sha != rec.diff_sha256 {
            store.mark_viewed_stale(&common_str, &canon_wt_str, "uncommitted", &rec.file_path)?;
            newly_stale.push(rec.file_path);
        }
    }

    Ok(newly_stale)
}

/// Normalizes line endings (`\r\n` / `\r` -> `\n`) and strips a single trailing newline so
/// snippet hashes match consistently across disk files, Git blobs, and UI selections.
pub fn normalize_snippet(snippet: &str) -> String {
    let unified = snippet.replace("\r\n", "\n").replace('\r', "\n");
    unified
        .strip_suffix('\n')
        .unwrap_or(&unified)
        .to_string()
}

/// Computes the deterministic SHA-256 hash of a normalized code snippet (`DR-003`).
pub fn compute_snippet_hash(snippet: &str) -> String {
    let normalized = normalize_snippet(snippet);
    compute_sha256_hex(normalized.as_bytes())
}

/// Extracts a 1-based inclusive line range `[start_line..=end_line]` from text content.
/// Returns `None` if bounds are invalid or exceed the file's line count.
pub fn extract_lines_1based(content: &str, start_line: usize, end_line: usize) -> Option<String> {
    if start_line == 0 || end_line < start_line {
        return None;
    }
    let unified = content.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<&str> = unified.split('\n').collect();
    if unified.ends_with('\n') {
        lines.pop();
    }
    if end_line > lines.len() {
        return None;
    }
    Some(lines[(start_line - 1)..end_line].join("\n"))
}

/// Extracts an anchored 1-based line snippet from an in-memory `DiffFileEntry` when available.
pub fn extract_snippet_from_diff_entry(
    file: &DiffFileEntry,
    side: &str,
    start_line: usize,
    end_line: usize,
) -> Option<String> {
    if start_line == 0 || end_line < start_line {
        return None;
    }
    let full = if side == "old" {
        file.old_content.as_deref()
    } else {
        file.new_content.as_deref()
    };
    if let Some(text) = full {
        return extract_lines_1based(text, start_line, end_line);
    }

    let expected_len = end_line - start_line + 1;
    let mut by_line: HashMap<usize, &str> = HashMap::with_capacity(expected_len);
    for hunk in &file.hunks {
        for line in &hunk.lines {
            let num = if side == "old" {
                line.old_line
            } else {
                line.new_line
            };
            if let Some(n) = num {
                if n >= start_line && n <= end_line {
                    by_line.insert(n, line.content.as_str());
                }
            }
        }
    }
    if by_line.len() == expected_len {
        let mut out = Vec::with_capacity(expected_len);
        for n in start_line..=end_line {
            out.push(*by_line.get(&n)?);
        }
        return Some(out.join("\n"));
    }
    None
}

fn snippet_matches_hash(expected_hash: &str, current_snippet: &str) -> bool {
    if compute_snippet_hash(current_snippet) == expected_hash {
        return true;
    }
    // Also accept raw unnormalized hash for backwards compatibility with directly-inserted rows.
    compute_sha256_hex(current_snippet.as_bytes()) == expected_hash
}

/// Reconciles `open` annotations against a caller-supplied content lookup closure.
/// Any `open` annotation whose anchored snippet hash no longer matches is marked `outdated`
/// in `ReviewStore` while strictly preserving `body_markdown` and `snippet_text` (`FR-013`, `DR-003`).
/// NEVER deletes any annotation.
pub fn reconcile_annotations_with_lookup<F>(
    store: &ReviewStore,
    annotations: &[Annotation],
    mut lookup_current_snippet: F,
) -> AppResult<Vec<String>>
where
    F: FnMut(&Annotation) -> Option<Option<String>>,
{
    let mut newly_outdated = Vec::new();
    for ann in annotations {
        if ann.status != "open" {
            continue;
        }
        // Outer Option::None means target source couldn't be probed (e.g. offline/missing worktree);
        // Inner Option::None means the worktree is live, but the file or line range no longer exists.
        let Some(probed_snippet) = lookup_current_snippet(ann) else {
            continue;
        };
        let is_valid = match probed_snippet {
            Some(ref current) => snippet_matches_hash(&ann.snippet_hash, current),
            None => false,
        };
        if !is_valid {
            store.mark_annotation_outdated(&ann.id)?;
            newly_outdated.push(ann.id.clone());
        }
    }
    Ok(newly_outdated)
}

async fn load_file_content_for_annotation(
    executor: &GitExecutor,
    canon_wt: &Path,
    scope_key: &str,
    file_path: &str,
    side: &str,
) -> Option<Option<String>> {
    if validate_rel_file_path(file_path).is_err() {
        return None;
    }

    if scope_key == "uncommitted" {
        if side == "new" {
            let abs = resolve_contained_file(canon_wt, file_path).ok()?;
            let Ok(meta) = fs::symlink_metadata(&abs) else {
                // File removed from working tree -> anchored snippet is outdated.
                return Some(None);
            };
            if !meta.is_file() || meta.len() > LARGE_FILE_BYTES {
                return None;
            }
            let bytes = fs::read(&abs).ok()?;
            return Some(Some(String::from_utf8_lossy(&bytes).into_owned()));
        }
        // `side == "old"` in uncommitted scope -> compare against `HEAD:<file_path>`.
        let is_unborn = executor.is_unborn_head(canon_wt).await.ok()?;
        if is_unborn {
            return Some(None);
        }
        let spec = format!("HEAD:{file_path}");
        let out = executor
            .run_read_raw(canon_wt, &["show", &spec])
            .await
            .ok()?;
        if out.exit_code != 0 {
            return Some(None);
        }
        return Some(Some(out.stdout_lossy()));
    }

    if let Some(base_ref) = scope_key.strip_prefix("branch_base:") {
        let target_ref = if side == "new" {
            "HEAD".to_string()
        } else {
            let mb = executor
                .run_read_raw(canon_wt, &["merge-base", base_ref, "HEAD"])
                .await
                .ok()?;
            if mb.exit_code == 0 {
                mb.stdout_lossy().trim().to_string()
            } else {
                base_ref.to_string()
            }
        };
        let spec = format!("{target_ref}:{file_path}");
        let out = executor
            .run_read_raw(canon_wt, &["show", &spec])
            .await
            .ok()?;
        if out.exit_code != 0 {
            return Some(None);
        }
        return Some(Some(out.stdout_lossy()));
    }

    if let Some(refs_spec) = scope_key.strip_prefix("refs:") {
        if let Some((ref_a, ref_b)) = refs_spec.split_once("..") {
            let chosen = if side == "old" { ref_a } else { ref_b };
            let spec = format!("{chosen}:{file_path}");
            let out = executor
                .run_read_raw(canon_wt, &["show", &spec])
                .await
                .ok()?;
            if out.exit_code != 0 {
                return Some(None);
            }
            return Some(Some(out.stdout_lossy()));
        }
    }

    // Immutable `commit:{sha}` / `range:{a}..{b}` scopes do not drift on disk edits.
    None
}

/// Reconciles all `open` annotations in `store` (optionally filtered by `worktree_path` / `scope_key`
/// / `file_path`) against live working-tree / Git content.
///
/// Marks any annotation whose anchored `[start_line..=end_line]` snippet hash no longer matches as
/// `outdated` while preserving `body_markdown` and `snippet_text` intact (`FR-013`, `DR-003`).
/// Never deletes annotations and safely skips missing/non-Git worktree directories.
pub async fn reconcile_annotations(
    executor: &GitExecutor,
    store: &ReviewStore,
    worktree_path: Option<&Path>,
    scope_key: Option<&str>,
    file_path: Option<&str>,
) -> AppResult<Vec<String>> {
    let wt_filter = worktree_path.map(|p| {
        if p.exists() {
            fs::canonicalize(p)
                .unwrap_or_else(|_| p.to_path_buf())
                .display()
                .to_string()
        } else {
            p.display().to_string()
        }
    });

    let mut annotations = store.list_annotations(wt_filter.as_deref(), scope_key)?;
    if let Some(fp) = file_path {
        annotations.retain(|a| a.file_path == fp);
    }
    annotations.retain(|a| a.status == "open");

    if annotations.is_empty() {
        return Ok(Vec::new());
    }

    // Cache file contents per `(canon_wt, scope_key, file_path, side)` within this pass.
    let mut content_cache: HashMap<(PathBuf, String, String, String), Option<Option<String>>> =
        HashMap::new();
    let mut valid_wt_cache: HashMap<String, Option<PathBuf>> = HashMap::new();
    let mut newly_outdated = Vec::new();

    for ann in &annotations {
        let canon_wt_opt = if let Some(cached) = valid_wt_cache.get(&ann.worktree_path) {
            cached.clone()
        } else {
            let p = Path::new(&ann.worktree_path);
            let resolved = if p.is_dir() {
                if let Ok(canon) = fs::canonicalize(p) {
                    // Verify it is actually a live Git worktree before flagging notes outdated.
                    let check = executor
                        .run_read_raw(&canon, &["rev-parse", "--git-dir"])
                        .await
                        .ok()
                        .map(|o| o.exit_code == 0)
                        .unwrap_or(false);
                    if check {
                        Some(canon)
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            };
            valid_wt_cache.insert(ann.worktree_path.clone(), resolved.clone());
            resolved
        };

        let Some(canon_wt) = canon_wt_opt else {
            continue;
        };

        let cache_key = (
            canon_wt.clone(),
            ann.scope_key.clone(),
            ann.file_path.clone(),
            ann.side.clone(),
        );
        let loaded = if let Some(cached) = content_cache.get(&cache_key) {
            cached.clone()
        } else {
            let fetched = load_file_content_for_annotation(
                executor,
                &canon_wt,
                &ann.scope_key,
                &ann.file_path,
                &ann.side,
            )
            .await;
            content_cache.insert(cache_key, fetched.clone());
            fetched
        };

        let Some(file_text_opt) = loaded else {
            continue;
        };

        let current_snippet = file_text_opt
            .as_deref()
            .and_then(|text| extract_lines_1based(text, ann.start_line, ann.end_line));

        let matches = match current_snippet {
            Some(ref snippet) => snippet_matches_hash(&ann.snippet_hash, snippet),
            None => false,
        };

        if !matches {
            store.mark_annotation_outdated(&ann.id)?;
            newly_outdated.push(ann.id.clone());
        }
    }

    Ok(newly_outdated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_hash_normalizes_crlf_and_trailing_newline() {
        let lf = "fn main() {\n    println!(\"hi\");\n}";
        let crlf_with_nl = "fn main() {\r\n    println!(\"hi\");\r\n}\r\n";
        assert_eq!(compute_snippet_hash(lf), compute_snippet_hash(crlf_with_nl));
        assert_ne!(
            compute_snippet_hash(lf),
            compute_snippet_hash("fn main() {\n    println!(\"bye\");\n}")
        );
    }

    #[test]
    fn extract_lines_1based_handles_single_and_multi_line_bounds() {
        let src = "line1\nline2\nline3\nline4\n";
        assert_eq!(extract_lines_1based(src, 2, 2).as_deref(), Some("line2"));
        assert_eq!(
            extract_lines_1based(src, 2, 4).as_deref(),
            Some("line2\nline3\nline4")
        );
        assert_eq!(extract_lines_1based(src, 0, 1), None);
        assert_eq!(extract_lines_1based(src, 3, 2), None);
        assert_eq!(extract_lines_1based(src, 3, 5), None);
    }
}
