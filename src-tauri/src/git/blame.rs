use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use crate::diff::classifier::LARGE_FILE_BYTES;
use crate::diff::service::{resolve_commit_sha, validate_git_ref, validate_rel_file_path};
use crate::git::executor::GitExecutor;
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, BlameEmptyReason, BlameLine, DiffBlameOutcome,
};
use crate::os::trash::canonicalize_inside_roots;

/// Full 40-zero SHA emitted by Git for uncommitted working-tree lines in `git blame --porcelain`.
pub const UNCOMMITTED_SHA: &str = "0000000000000000000000000000000000000000";

/// Structured result returned by [`get_file_blame_report`] for callers/tests inspecting shallow or
/// untracked metadata alongside parsed blame lines.
#[derive(Debug, Clone)]
pub struct BlameReport {
    pub lines: Vec<BlameLine>,
    pub is_shallow: bool,
    pub is_untracked: bool,
    pub has_shallow_boundary: bool,
}

#[derive(Debug, Clone, Default)]
struct CommitMeta {
    author: String,
    timestamp: i64,
    summary: String,
    is_boundary: bool,
}

/// Checks whether `worktree_path` belongs to a shallow Git repository via
/// `git rev-parse --is-shallow-repository` (`GIT_OPTIONAL_LOCKS=0`).
pub async fn is_shallow_repository(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<bool> {
    let out = executor
        .run_read_raw(worktree_path, &["rev-parse", "--is-shallow-repository"])
        .await?;
    Ok(out.exit_code == 0 && out.stdout_lossy().trim() == "true")
}

fn is_hex_sha(token: &str) -> bool {
    (token.len() == 40 || token.len() == 64) && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn format_short_sha(sha: &str, is_uncommitted: bool, is_shallow_boundary: bool) -> String {
    let prefix = &sha[..7.min(sha.len())];
    if is_uncommitted {
        prefix.to_string()
    } else if is_shallow_boundary {
        format!("^{prefix}")
    } else {
        prefix.to_string()
    }
}

/// Parses `git blame --porcelain` output with commit-metadata deduplication caching.
///
/// Git omits `author`, `author-time`, `summary`, and `boundary` headers on subsequent lines
/// attributed to an already-emitted commit SHA. This parser caches commit metadata by SHA in a
/// [`HashMap`] so every [`BlameLine`] carries complete authorship, timestamp, and summary data.
///
/// When `is_shallow_repo` is `true`, commits carrying the porcelain `boundary` marker have their
/// `short_sha` prefixed with Git's canonical `^` boundary marker while keeping `sha` as the clean
/// full commit hash so commit inspection links always work.
pub fn parse_blame_porcelain(
    raw: &str,
    is_shallow_repo: bool,
) -> AppResult<(Vec<BlameLine>, bool)> {
    let mut cache: HashMap<String, CommitMeta> = HashMap::new();
    let mut lines = Vec::new();
    let mut has_shallow_boundary = false;

    let mut current_sha: Option<String> = None;
    let mut current_final_line: usize = 0;

    for raw_line in raw.split('\n') {
        if let Some(content_part) = raw_line.strip_prefix('\t') {
            let Some(sha) = current_sha.take() else {
                return Err(AppError::new(
                    AppErrorCode::GitError,
                    "Malformed git blame --porcelain output: content line without commit header",
                ));
            };

            let meta = cache.get(&sha).cloned().unwrap_or_default();
            let is_uncommitted = !sha.is_empty() && sha.bytes().all(|b| b == b'0');
            let is_shallow_boundary = is_shallow_repo && meta.is_boundary && !is_uncommitted;
            if is_shallow_boundary {
                has_shallow_boundary = true;
            }

            let author = if !meta.author.is_empty() {
                meta.author
            } else if is_uncommitted {
                "Not Committed Yet".to_string()
            } else {
                "Unknown".to_string()
            };

            let summary = if !meta.summary.is_empty() {
                meta.summary
            } else if is_uncommitted {
                "Not Committed Yet".to_string()
            } else {
                String::new()
            };

            let content = content_part
                .strip_suffix('\r')
                .unwrap_or(content_part)
                .to_string();

            lines.push(BlameLine {
                line_number: current_final_line,
                short_sha: format_short_sha(&sha, is_uncommitted, is_shallow_boundary),
                sha,
                author,
                timestamp: meta.timestamp,
                summary,
                is_uncommitted,
                content,
            });
            continue;
        }

        let trimmed_cr = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if trimmed_cr.is_empty() {
            continue;
        }

        if current_sha.is_none() {
            let mut parts = trimmed_cr.split_whitespace();
            let Some(sha_token) = parts.next() else {
                continue;
            };
            let Some(_orig_line) = parts.next() else {
                continue;
            };
            let Some(final_line_str) = parts.next() else {
                continue;
            };

            if is_hex_sha(sha_token) {
                let final_line = final_line_str.parse::<usize>().map_err(|_| {
                    AppError::new(
                        AppErrorCode::GitError,
                        format!("Malformed blame final line number: '{final_line_str}'"),
                    )
                })?;
                cache.entry(sha_token.to_string()).or_default();
                current_sha = Some(sha_token.to_string());
                current_final_line = final_line;
            }
            continue;
        }

        if let Some(ref sha) = current_sha {
            let meta = cache.entry(sha.clone()).or_default();
            if let Some(author) = trimmed_cr.strip_prefix("author ") {
                meta.author = author.to_string();
            } else if let Some(ts_str) = trimmed_cr.strip_prefix("author-time ") {
                if let Ok(ts) = ts_str.trim().parse::<i64>() {
                    meta.timestamp = ts;
                }
            } else if let Some(summary) = trimmed_cr.strip_prefix("summary ") {
                meta.summary = summary.to_string();
            } else if trimmed_cr == "boundary" {
                meta.is_boundary = true;
            }
        }
    }

    Ok((lines, has_shallow_boundary))
}

fn stderr_indicates_untracked_or_missing_in_head(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("no such path")
        || lower.contains("exists on disk, but not in")
        || lower.contains("does not exist in")
        || lower.contains("not in head")
        || lower.contains("has only 0 lines")
}

const AUTO_BLAME_LINES: usize = 5_000;
const MAX_BLAME_LINES: usize = 20_000;

fn validate_blame_path(file_path: &str) -> AppResult<()> {
    validate_rel_file_path(file_path)?;
    // APFS is commonly case-insensitive. Reject the component even for historical sides.
    if file_path
        .split('/')
        .any(|part| part.eq_ignore_ascii_case(".git"))
    {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Internal Git metadata path",
        ));
    }
    Ok(())
}

fn invalid_target() -> AppError {
    AppError::new(
        AppErrorCode::InvalidPath,
        "Blame requires a regular file inside the worktree",
    )
}

fn changed_target() -> AppError {
    AppError::new(AppErrorCode::IoError, "File changed while preparing blame")
}

fn disk_target(root: &PathBuf, file_path: &str) -> AppResult<Option<fs::Metadata>> {
    let path = root.join(file_path);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(invalid_target()),
    };
    let canonical = canonicalize_inside_roots(&path, std::slice::from_ref(root))?;
    if !meta.is_file() || canonical != path {
        // Includes symlinks to regular files, aliased parent directories and FIFOs.
        return Err(invalid_target());
    }
    Ok(Some(meta))
}

fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.len() == b.len()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
}

fn read_disk_side(path: &Path, expected: &fs::Metadata) -> AppResult<Vec<u8>> {
    #[cfg(target_os = "macos")]
    let flags = libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK;
    #[cfg(not(target_os = "macos"))]
    let flags = libc::O_NOFOLLOW | libc::O_NONBLOCK;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(flags)
        .open(path)
        .map_err(|_| changed_target())?;
    let actual = file.metadata().map_err(|_| changed_target())?;
    if !actual.is_file() || !same_file(expected, &actual) {
        return Err(changed_target());
    }
    let mut bytes = Vec::with_capacity(actual.len() as usize);
    file.take(actual.len())
        .read_to_end(&mut bytes)
        .map_err(|_| changed_target())?;
    Ok(bytes)
}

async fn blob_size(
    executor: &GitExecutor,
    root: &Path,
    commit: &str,
    file_path: &str,
) -> AppResult<Option<u64>> {
    // Git stores a symlink as a blob. Inspect its tree mode as well as the object type.
    let entry = executor
        .run_read(
            root,
            &[
                "--literal-pathspecs",
                "ls-tree",
                "-z",
                commit,
                "--",
                file_path,
            ],
        )
        .await?;
    if entry.stdout.is_empty() {
        return Ok(None);
    }
    if !entry.stdout.starts_with(b"100644 ") && !entry.stdout.starts_with(b"100755 ") {
        return Err(invalid_target());
    }
    let spec = format!("{commit}:{file_path}");
    let kind = executor.run_read(root, &["cat-file", "-t", &spec]).await?;
    if kind.stdout_lossy().trim() != "blob" {
        return Err(invalid_target());
    }
    let size = executor.run_read(root, &["cat-file", "-s", &spec]).await?;
    let size = size
        .stdout_lossy()
        .trim()
        .parse()
        .map_err(|_| AppError::new(AppErrorCode::GitError, "Invalid Git blob size"))?;
    Ok(Some(size))
}

/// Guard the exact diff side before invoking blame. Historical paths are independent of
/// the working tree, including deleted files and the old names of renames.
pub async fn get_diff_file_blame(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    rev: Option<&str>,
    allow_large: bool,
) -> AppResult<DiffBlameOutcome> {
    use BlameEmptyReason::*;
    use DiffBlameOutcome::*;

    validate_blame_path(file_path)?;
    let root = fs::canonicalize(worktree_path).map_err(|_| invalid_target())?;
    enum Side {
        Worktree(fs::Metadata),
        Commit(String),
    }
    let (side, byte_size) = if let Some(rev) = rev {
        let commit = resolve_commit_sha(executor, &root, rev).await?;
        let Some(size) = blob_size(executor, &root, &commit, file_path).await? else {
            return Ok(Empty { reason: Missing });
        };
        (Side::Commit(commit), size)
    } else {
        let Some(meta) = disk_target(&root, file_path)? else {
            return Ok(Empty { reason: Missing });
        };
        if executor.is_unborn_head(&root).await? {
            return Ok(Empty { reason: UnbornHead });
        }
        let size = meta.len();
        (Side::Worktree(meta), size)
    };

    if byte_size > LARGE_FILE_BYTES {
        return Ok(BlockedTooLarge {
            line_count: None,
            byte_size,
        });
    }
    let (bytes, commit, disk) = match &side {
        Side::Worktree(meta) => {
            let tracked = executor
                .run_read(
                    &root,
                    &["--literal-pathspecs", "ls-files", "-z", "--", file_path],
                )
                .await?;
            if tracked.stdout.is_empty() {
                return Ok(Empty { reason: Untracked });
            }
            (
                read_disk_side(&root.join(file_path), meta)?,
                None,
                Some(meta),
            )
        }
        Side::Commit(sha) => {
            let spec = format!("{sha}:{file_path}");
            let blob = executor
                .run_read(&root, &["cat-file", "blob", &spec])
                .await?;
            (blob.stdout, Some(sha.as_str()), None)
        }
    };
    if bytes.len() as u64 != byte_size {
        return Err(changed_target());
    }
    if bytes.is_empty() {
        return Ok(Empty { reason: EmptyFile });
    }
    let line_count =
        bytes.iter().filter(|&&b| b == b'\n').count() + usize::from(!bytes.ends_with(b"\n"));
    drop(bytes);
    if line_count > MAX_BLAME_LINES {
        return Ok(BlockedTooLarge {
            line_count: Some(line_count),
            byte_size,
        });
    }
    if !allow_large && line_count > AUTO_BLAME_LINES {
        return Ok(NeedsManualLoad {
            line_count,
            byte_size,
        });
    }

    let report = get_file_blame_report_checked(executor, &root, file_path, commit, disk).await?;
    if report.is_untracked {
        return Ok(Empty { reason: Untracked });
    }
    Ok(Loaded {
        lines: report.lines,
        is_shallow: report.is_shallow,
        has_shallow_boundary: report.has_shallow_boundary,
    })
}

/// Runs `git blame --porcelain [rev] -- <file_path>` (via `GIT_OPTIONAL_LOCKS=0`) and returns a
/// full [`BlameReport`] including shallow-clone and untracked-file detection (`FR-024`, `SEC-002`,
/// `SEC-005`).
pub async fn get_file_blame_report(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    rev: Option<&str>,
) -> AppResult<BlameReport> {
    get_file_blame_report_checked(executor, worktree_path, file_path, rev, None).await
}

async fn get_file_blame_report_checked(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    rev: Option<&str>,
    expected: Option<&fs::Metadata>,
) -> AppResult<BlameReport> {
    validate_blame_path(file_path)?;
    if let Some(r) = rev {
        validate_git_ref(r)?;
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
                "Failed to canonicalize worktree {}: {e}",
                worktree_path.display()
            ),
        )
    })?;

    let is_shallow = is_shallow_repository(executor, &canon_root).await?;

    if rev.is_none() && expected.is_none() && executor.is_unborn_head(&canon_root).await? {
        return Ok(BlameReport {
            lines: Vec::new(),
            is_shallow,
            is_untracked: true,
            has_shallow_boundary: false,
        });
    }

    // Recheck identity after the asynchronous Git probes, just before Git opens the file.
    let exists_on_disk = if rev.is_none() {
        let current = disk_target(&canon_root, file_path)?;
        if let Some(before) = expected {
            if !current.as_ref().is_some_and(|now| same_file(before, now)) {
                return Err(changed_target());
            }
        }
        current.is_some()
    } else {
        false
    };

    let mut args: Vec<&str> = vec!["blame", "--porcelain", "--no-textconv"];
    if let Some(r) = rev {
        args.push(r);
    }
    args.push("--");
    args.push(file_path);

    let out = executor.run_read_raw(&canon_root, &args).await?;
    if out.exit_code != 0 {
        let stderr = out.stderr_lossy();
        if rev.is_none() && exists_on_disk && stderr_indicates_untracked_or_missing_in_head(&stderr)
        {
            return Ok(BlameReport {
                lines: Vec::new(),
                is_shallow,
                is_untracked: true,
                has_shallow_boundary: false,
            });
        }
        if stderr_indicates_untracked_or_missing_in_head(&stderr)
            && !stderr.to_ascii_lowercase().contains("bad revision")
        {
            return Ok(BlameReport {
                lines: Vec::new(),
                is_shallow,
                is_untracked: exists_on_disk,
                has_shallow_boundary: false,
            });
        }
        return Err(AppError::new(
            AppErrorCode::GitError,
            format!("git blame failed for '{}': {}", file_path, stderr.trim()),
        ));
    }

    // A concurrent edit while Git was waiting for a permit or running must not
    // publish stale rows for the previously measured file.
    if let Some(before) = expected {
        let current = disk_target(&canon_root, file_path)?;
        if !current.as_ref().is_some_and(|now| same_file(before, now)) {
            return Err(changed_target());
        }
    }
    let raw = out.stdout_lossy();
    let (lines, has_shallow_boundary) = parse_blame_porcelain(&raw, is_shallow)?;

    Ok(BlameReport {
        lines,
        is_shallow,
        is_untracked: false,
        has_shallow_boundary,
    })
}

/// Returns line-by-line Git Blame entries for `file_path` at optional `rev` (`FR-024`).
/// Untracked files cleanly return an empty `Vec<BlameLine>`.
pub async fn get_file_blame(
    executor: &GitExecutor,
    worktree_path: &Path,
    file_path: &str,
    rev: Option<&str>,
) -> AppResult<Vec<BlameLine>> {
    let report = get_file_blame_report(executor, worktree_path, file_path, rev).await?;
    Ok(report.lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_a_replaced_file_before_reading_even_at_the_same_size() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("target");
        fs::write(&file, "old").unwrap();
        let before = fs::metadata(&file).unwrap();
        fs::rename(&file, tmp.path().join("old")).unwrap();
        fs::write(&file, "new").unwrap();
        assert_eq!(
            read_disk_side(&file, &before).unwrap_err().code,
            AppErrorCode::IoError
        );
    }

    #[test]
    fn parses_repeated_commit_porcelain_deduplication_and_uncommitted_lines() {
        let sample = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2
author Alice Dev
author-mail <alice@example.com>
author-time 1700000000
author-tz +0000
committer Alice Dev
committer-mail <alice@example.com>
committer-time 1700000000
committer-tz +0000
summary Initial commit
filename src/lib.rs
\tpub fn alpha() {
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2
\t    println!(\"hello\");
0000000000000000000000000000000000000000 3 3 1
author Not Committed Yet
author-mail <not.committed.yet>
author-time 1700000500
author-tz +0000
committer Not Committed Yet
committer-mail <not.committed.yet>
committer-time 1700000500
committer-tz +0000
summary Version of src/lib.rs from src/lib.rs
filename src/lib.rs
\t    // uncommitted edit
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 3 4 1
filename src/lib.rs
\t}
";

        let (lines, has_shallow_boundary) = parse_blame_porcelain(sample, false).expect("parse");
        assert!(!has_shallow_boundary);
        assert_eq!(lines.len(), 4);

        assert_eq!(lines[0].line_number, 1);
        assert_eq!(lines[0].short_sha, "aaaaaaa");
        assert_eq!(lines[0].author, "Alice Dev");
        assert_eq!(lines[0].timestamp, 1_700_000_000);
        assert_eq!(lines[0].summary, "Initial commit");
        assert!(!lines[0].is_uncommitted);
        assert_eq!(lines[0].content, "pub fn alpha() {");

        // Second line repeats SHA without headers -> must inherit cached metadata!
        assert_eq!(lines[1].line_number, 2);
        assert_eq!(lines[1].author, "Alice Dev");
        assert_eq!(lines[1].timestamp, 1_700_000_000);
        assert_eq!(lines[1].summary, "Initial commit");
        assert_eq!(lines[1].content, "    println!(\"hello\");");

        // Third line is uncommitted working-tree change.
        assert_eq!(lines[2].line_number, 3);
        assert!(lines[2].is_uncommitted);
        assert_eq!(lines[2].sha, UNCOMMITTED_SHA);
        assert_eq!(lines[2].author, "Not Committed Yet");
        assert_eq!(lines[2].content, "    // uncommitted edit");

        // Fourth line repeats first SHA after another commit intervened -> still inherits cached metadata!
        assert_eq!(lines[3].line_number, 4);
        assert_eq!(lines[3].sha, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(lines[3].author, "Alice Dev");
        assert_eq!(lines[3].summary, "Initial commit");
        assert!(!lines[3].is_uncommitted);
        assert_eq!(lines[3].content, "}");
    }

    #[test]
    fn marks_shallow_boundary_commit_with_caret_prefix_only_in_shallow_repos() {
        let sample = "\
1234567890abcdef1234567890abcdef12345678 1 1 2
author Bob
author-mail <bob@example.com>
author-time 1700001000
author-tz +0000
summary Shallow root
boundary
filename a.rs
\tline one
1234567890abcdef1234567890abcdef12345678 2 2
\tline two
";

        let (normal_lines, normal_shallow) = parse_blame_porcelain(sample, false).expect("normal");
        assert!(!normal_shallow);
        assert_eq!(normal_lines[0].short_sha, "1234567");
        assert_eq!(normal_lines[1].short_sha, "1234567");

        let (shallow_lines, is_shallow_boundary) =
            parse_blame_porcelain(sample, true).expect("shallow");
        assert!(is_shallow_boundary);
        assert_eq!(shallow_lines[0].short_sha, "^1234567");
        assert_eq!(shallow_lines[1].short_sha, "^1234567");
        // Full SHA remains clean 40-char hash for commit inspection.
        assert_eq!(
            shallow_lines[0].sha,
            "1234567890abcdef1234567890abcdef12345678"
        );
    }
}
