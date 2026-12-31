use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;

use crate::diff::service::{validate_git_ref, validate_rel_file_path};
use crate::git::executor::{validate_no_nul, GitExecutor};
use crate::git::parser::{parse_status_porcelain_v2_z, ParsedWorktreeStatus, StatusEntryKind};
use crate::git::worktree::{list_worktrees, DiscoveredWorktree};
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, CommitGraphFilter, CommitGraphNode, CommitGraphPage,
    GraphChanges,
};

/// Default commit graph page size (`FR-022`, `TASK-010`).
pub const DEFAULT_GRAPH_PAGE_LIMIT: usize = 200;

/// Hard upper bound on a single commit graph page (`NFR-003`).
pub const MAX_GRAPH_PAGE_LIMIT: usize = 500;

/// Machine-parseable `git log` format using ASCII Record Separator (`0x1e`) and Unit Separator (`0x1f`).
const GRAPH_LOG_FORMAT: &str = "%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1f%ct";

/// Normalizes a requested page limit (`0` -> `200`, otherwise clamped to `1..=500`).
pub fn normalize_graph_limit(limit: usize) -> usize {
    if limit == 0 {
        DEFAULT_GRAPH_PAGE_LIMIT
    } else {
        limit.clamp(1, MAX_GRAPH_PAGE_LIMIT)
    }
}

fn trim_non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn canonicalize_best_effort(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn worktree_display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("worktree")
        .to_string()
}

fn resolve_effective_worktree(
    worktree_path: &Path,
    scoped_worktree: Option<&str>,
    discovered: &[DiscoveredWorktree],
) -> AppResult<PathBuf> {
    let base_canon = canonicalize_best_effort(worktree_path);
    let Some(raw_scoped) = scoped_worktree else {
        return Ok(base_canon);
    };

    validate_no_nul(raw_scoped)?;
    let scoped_path = Path::new(raw_scoped);
    if !scoped_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Scoped worktree does not exist: {raw_scoped}"),
        ));
    }
    let scoped_canon = canonicalize_best_effort(scoped_path);

    let belongs = discovered
        .iter()
        .filter(|wt| !wt.bare)
        .any(|wt| canonicalize_best_effort(&wt.path) == scoped_canon);

    if !belongs {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            format!(
                "Scoped worktree '{raw_scoped}' is not a registered worktree of '{}'",
                worktree_path.display()
            ),
        ));
    }

    Ok(scoped_canon)
}

/// Maps each non-bare, non-prunable worktree's `HEAD` commit SHA to its display name(s).
pub fn build_worktree_head_map(discovered: &[DiscoveredWorktree]) -> HashMap<String, Vec<String>> {
    let mut grouped: HashMap<String, Vec<(bool, String)>> = HashMap::new();
    for wt in discovered {
        if wt.bare || wt.prunable {
            continue;
        }
        let Some(ref head_sha) = wt.head else {
            continue;
        };
        let name = worktree_display_name(&wt.path);
        grouped
            .entry(head_sha.clone())
            .or_default()
            .push((wt.is_main, name));
    }

    let mut result = HashMap::with_capacity(grouped.len());
    for (sha, mut entries) in grouped {
        entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let mut names = Vec::with_capacity(entries.len());
        for (_, name) in entries {
            if !names.contains(&name) {
                names.push(name);
            }
        }
        result.insert(sha, names);
    }
    result
}

/// Parses Git `%D` short decorations (`"HEAD -> main, tag: v1.0, origin/main"`) into normalized labels.
pub fn parse_decorations(raw: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for token in raw.split(", ") {
        let item = token.trim();
        if item.is_empty() {
            continue;
        }
        if let Some(target) = item.strip_prefix("HEAD -> ") {
            if !refs.iter().any(|r| r == "HEAD") {
                refs.push("HEAD".to_string());
            }
            let branch = target.trim();
            if !branch.is_empty() && !refs.iter().any(|r| r == branch) {
                refs.push(branch.to_string());
            }
        } else if !refs.iter().any(|r| r == item) {
            refs.push(item.to_string());
        }
    }
    refs
}

// Numstat uses one NUL-terminated record per file, with two extra path
// tokens for renames. Never interpret either path as a commit or as counts.
fn read_changes<'a>(
    tokens: &mut std::iter::Peekable<impl Iterator<Item = &'a [u8]>>,
) -> GraphChanges {
    let mut stats = GraphChanges {
        insertions: 0,
        deletions: 0,
        files: 0,
    };
    while let Some(record) = tokens.next_if(|t| !t.starts_with(b"\x1e")) {
        let mut fields = record.splitn(3, |&b| b == b'\t');
        let (Some(added), Some(deleted), Some(path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if path.is_empty() {
            tokens.next();
            tokens.next();
        }
        let count = |raw: &[u8]| {
            std::str::from_utf8(raw)
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0)
        };
        stats.insertions += count(added);
        stats.deletions += count(deleted);
        stats.files += 1;
    }
    stats
}

/// Parses machine-delimited `git log` output (`GRAPH_LOG_FORMAT`) into structured [`CommitGraphNode`]s.
pub fn parse_graph_log_records(
    bytes: &[u8],
    head_sha: Option<&str>,
    worktree_heads: &HashMap<String, Vec<String>>,
) -> Vec<CommitGraphNode> {
    let mut nodes = Vec::new();

    // Accept metadata-only records as well as the NUL-delimited log stream.
    let with_stats = bytes.contains(&0);
    let delimiter = if with_stats { 0 } else { 0x1e };
    let mut tokens = bytes.split(|&b| b == delimiter).peekable();
    while let Some(record) = tokens.next() {
        let raw_record = record.strip_prefix(b"\x1e").unwrap_or(record);
        if raw_record.is_empty() {
            continue;
        }
        let rec_str = String::from_utf8_lossy(raw_record);
        let cleaned = rec_str.trim_end_matches(['\n', '\r']);
        if cleaned.is_empty() {
            continue;
        }

        let fields: Vec<&str> = cleaned.split('\x1f').collect();
        if fields.len() < 8 {
            continue;
        }

        let sha = fields[0].trim().to_string();
        if sha.is_empty() {
            continue;
        }
        let short_raw = fields[1].trim();
        let short_sha = if short_raw.is_empty() {
            sha.chars().take(7).collect()
        } else {
            short_raw.to_string()
        };
        let parents: Vec<String> = fields[2]
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        let author_name = fields[3].to_string();
        let author_email = fields[4].to_string();
        let timestamp = fields[5].trim().parse::<i64>().unwrap_or(0);
        let subject = fields[6].to_string();
        let refs = parse_decorations(fields[7]);
        let worktree_names = worktree_heads.get(&sha).cloned().unwrap_or_default();
        let is_head = head_sha.is_some_and(|h| h == sha);

        nodes.push(CommitGraphNode {
            committed_at: fields.get(8).and_then(|v| v.trim().parse().ok()),
            changes: with_stats.then(|| read_changes(&mut tokens)),
            sha,
            short_sha,
            parents,
            author_name,
            author_email,
            timestamp,
            subject,
            refs,
            worktree_names,
            is_head,
            is_wip: false,
        });
    }

    nodes
}

fn wip_matches_path_filter(status: &ParsedWorktreeStatus, raw_path: &str) -> bool {
    let norm = raw_path
        .trim()
        .trim_start_matches("./")
        .trim_end_matches('/');
    if norm.is_empty() {
        return true;
    }
    let dir_prefix = format!("{norm}/");
    status.file_entries.iter().any(|entry| {
        if entry.kind == StatusEntryKind::Ignored {
            return false;
        }
        let matches_path = entry.path == norm || entry.path.starts_with(&dir_prefix);
        let matches_orig = entry
            .orig_path
            .as_deref()
            .is_some_and(|orig| orig == norm || orig.starts_with(&dir_prefix));
        matches_path || matches_orig
    })
}

fn build_wip_node(status: &ParsedWorktreeStatus, worktree_name: &str) -> CommitGraphNode {
    let mut parts = Vec::new();
    if status.staged_count > 0 {
        parts.push(format!("{} staged", status.staged_count));
    }
    if status.unstaged_count > 0 {
        parts.push(format!("{} unstaged", status.unstaged_count));
    }
    if status.untracked_count > 0 {
        parts.push(format!("{} untracked", status.untracked_count));
    }
    if !status.conflicted_files.is_empty() {
        parts.push(format!("{} conflicted", status.conflicted_files.len()));
    }

    let subject = if parts.is_empty() {
        format!("Uncommitted changes ({} files)", status.dirty_file_count)
    } else {
        format!("Uncommitted changes ({})", parts.join(", "))
    };

    let parents = match status.head_oid {
        Some(ref oid) => vec![oid.clone()],
        None => Vec::new(),
    };

    CommitGraphNode {
        // WIP uses the active worktree's already scanned totals in the UI.
        committed_at: None,
        changes: None,
        sha: "WIP".to_string(),
        short_sha: "WIP".to_string(),
        parents,
        author_name: "Working Tree".to_string(),
        author_email: String::new(),
        timestamp: Utc::now().timestamp(),
        subject,
        refs: vec!["WIP".to_string()],
        worktree_names: vec![worktree_name.to_string()],
        is_head: false,
        is_wip: true,
    }
}

/// The branch sidebar must include tags outside the loaded history page.
async fn list_graph_tags(
    executor: &GitExecutor,
    worktree_path: &Path,
) -> AppResult<Vec<String>> {
    let out = executor
        .run_read(
            worktree_path,
            &[
                "for-each-ref",
                "--sort=-version:refname",
                "--format=%(refname:strip=2)%00",
                "refs/tags",
            ],
        )
        .await?;
    Ok(out
        .stdout
        .split(|byte| *byte == 0)
        .filter_map(|record| std::str::from_utf8(record).ok())
        .map(|name| name.trim_start_matches('\n'))
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect())
}

async fn resolve_branch_filter_revs(
    executor: &GitExecutor,
    worktree_path: &Path,
    branch_filter: &str,
) -> AppResult<(Vec<String>, Option<String>)> {
    validate_git_ref(branch_filter)?;

    let verify_spec = format!("{branch_filter}^{{commit}}");
    let exact = executor
        .run_read_raw(worktree_path, &["rev-parse", "--verify", "--quiet", &verify_spec])
        .await?;
    if exact.exit_code == 0 {
        let resolved_oid = exact.stdout_lossy().trim().to_string();
        let oid = if resolved_oid.is_empty() {
            None
        } else {
            Some(resolved_oid)
        };
        return Ok((vec![branch_filter.to_string()], oid));
    }

    // Fallback: case-insensitive substring match over local/remote branches and tags
    // so incremental branch filter typing narrows cleanly without throwing Git errors.
    let needle = branch_filter.to_ascii_lowercase();
    let refs_out = executor
        .run_read_raw(
            worktree_path,
            &[
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )
        .await?;

    if refs_out.exit_code != 0 {
        return Ok((Vec::new(), None));
    }

    let mut matched = Vec::new();
    for line in refs_out.stdout_lossy().lines() {
        let short_name = line.trim();
        if short_name.is_empty() || short_name.starts_with('-') || short_name.ends_with("/HEAD") {
            continue;
        }
        if short_name.to_ascii_lowercase().contains(&needle) {
            matched.push(short_name.to_string());
        }
    }

    Ok((matched, None))
}

async fn repo_has_any_refs(executor: &GitExecutor, worktree_path: &Path) -> bool {
    executor
        .run_read_raw(
            worktree_path,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )
        .await
        .map(|o| o.exit_code == 0 && !o.stdout_lossy().trim().is_empty())
        .unwrap_or(false)
}

/// Fetches a paginated Commit Graph DAG page (`FR-022`, `FR-023`, `DEC-007`) via read-only
/// `GitExecutor` subprocesses (`GIT_OPTIONAL_LOCKS=0`).
///
/// - Requests `limit + 1` commits (`default = 200`, `clamped = 1..=500`) so `has_more` and
///   `next_skip` are exact without needing a separate total-count query.
/// - Annotates nodes with local/remote branches, tags, `HEAD`, and linked worktree pointers.
/// - Prepends a synthetic `WIP` node on page 1 (`skip == 0`) whenever the effective worktree has
///   uncommitted changes not excluded by active filters.
/// - Handles unborn-`HEAD` repositories gracefully without error.
pub async fn get_commit_graph(
    executor: &GitExecutor,
    worktree_path: &Path,
    filter: &CommitGraphFilter,
) -> AppResult<CommitGraphPage> {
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

    let effective_limit = normalize_graph_limit(filter.limit);
    let branch_filter = trim_non_empty(filter.branch.as_deref());
    let author_filter = trim_non_empty(filter.author.as_deref());
    let message_filter = trim_non_empty(filter.message.as_deref());
    let path_filter = trim_non_empty(filter.path.as_deref());
    let scoped_wt_filter = trim_non_empty(filter.worktree_path.as_deref());

    if let Some(b) = branch_filter {
        validate_git_ref(b)?;
    }
    if let Some(a) = author_filter {
        validate_no_nul(a)?;
    }
    if let Some(m) = message_filter {
        validate_no_nul(m)?;
    }
    if let Some(p) = path_filter {
        validate_rel_file_path(p)?;
    }

    let discovered_worktrees = list_worktrees(executor, worktree_path).await?;
    let effective_wt =
        resolve_effective_worktree(worktree_path, scoped_wt_filter, &discovered_worktrees)?;
    let effective_wt_name = worktree_display_name(&effective_wt);
    let worktree_heads = build_worktree_head_map(&discovered_worktrees);

    let status_read = executor.run_read(
        &effective_wt,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
    );
    // Labels belong to the repository, independent of filtering and paging. A
    // tag listing failure must not prevent users from browsing commit history.
    let tags_read = async {
        if filter.skip == 0 {
            list_graph_tags(executor, &effective_wt).await.ok()
        } else {
            None
        }
    };
    let (status_out, tags) = tokio::join!(status_read, tags_read);
    let status_out = status_out?;
    let status = parse_status_porcelain_v2_z(&status_out.stdout);

    // Resolve revision specifiers for `git log`.
    let mut exact_branch_oid: Option<String> = None;
    let rev_args: Vec<String> = if let Some(branch) = branch_filter {
        let (revs, resolved_oid) =
            resolve_branch_filter_revs(executor, &effective_wt, branch).await?;
        exact_branch_oid = resolved_oid;
        if revs.is_empty() {
            return Ok(CommitGraphPage {
                tags,
                nodes: Vec::new(),
                has_more: false,
                next_skip: filter.skip,
            });
        }
        revs
    } else if scoped_wt_filter.is_some() {
        if status.unborn {
            Vec::new()
        } else {
            vec!["HEAD".to_string()]
        }
    } else if !status.unborn || repo_has_any_refs(executor, &effective_wt).await {
        let mut revs = vec!["--all".to_string()];
        let mut seen = HashSet::new();
        if !status.unborn {
            revs.push("HEAD".to_string());
            if let Some(ref oid) = status.head_oid {
                seen.insert(oid.clone());
            }
        }
        // Include detached linked worktree HEADs so they always appear in `--all` mode.
        for wt in &discovered_worktrees {
            if wt.detached && !wt.bare && !wt.prunable {
                if let Some(ref oid) = wt.head {
                    if seen.insert(oid.clone()) {
                        revs.push(oid.clone());
                    }
                }
            }
        }
        revs
    } else {
        Vec::new()
    };

    let branch_allows_wip = match branch_filter {
        None => true,
        Some(b) => {
            b == "HEAD"
                || status.branch.as_deref() == Some(b)
                || (status.detached
                    && status.head_oid.is_some()
                    && status.head_oid == exact_branch_oid)
        }
    };

    let path_allows_wip = match path_filter {
        None => true,
        Some(p) => wip_matches_path_filter(&status, p),
    };

    let include_wip = filter.skip == 0
        && status.dirty_file_count > 0
        && author_filter.is_none()
        && message_filter.is_none()
        && filter.since.is_none()
        && filter.until.is_none()
        && branch_allows_wip
        && path_allows_wip;

    let mut nodes: Vec<CommitGraphNode> = Vec::new();
    let mut has_more = false;
    let mut next_skip = filter.skip;

    if !rev_args.is_empty() {
        let max_count_arg = format!("--max-count={}", effective_limit + 1);
        let skip_arg = format!("--skip={}", filter.skip);
        let format_arg = format!("--format={GRAPH_LOG_FORMAT}");
        let author_arg = author_filter.map(|a| format!("--author={a}"));
        let grep_arg = message_filter.map(|m| format!("--grep={m}"));
        // Apply bounds before pagination, even for histories with non-monotonic commit dates.
        let since_arg = filter
            .since
            .map(|start| format!("--since-as-filter=@{start}"));
        let until_arg = filter.until.map(|end| format!("--until=@{end}"));

        let mut args: Vec<&str> = vec![
            "log",
            "--topo-order",
            "--parents",
            "--decorate=short",
            "--numstat",
            "--full-diff",
            "-z",
            "--diff-merges=first-parent",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--fixed-strings",
            "-i",
            "--all-match",
            &max_count_arg,
            &skip_arg,
            &format_arg,
        ];
        if let Some(ref a) = author_arg {
            args.push(a.as_str());
        }
        if let Some(ref g) = grep_arg {
            args.push(g.as_str());
        }
        args.extend(since_arg.as_deref());
        args.extend(until_arg.as_deref());
        for rev in &rev_args {
            args.push(rev.as_str());
        }
        args.push("--");
        if let Some(p) = path_filter {
            args.push(p);
        }

        let log_out = executor.run_read_raw(&effective_wt, &args).await?;
        if log_out.exit_code != 0 {
            let stderr = log_out.stderr_lossy();
            let lower = stderr.to_ascii_lowercase();
            let is_empty_history = lower.contains("does not have any commits yet")
                || lower.contains("bad default revision 'head'");
            if !is_empty_history {
                return Err(AppError::new(
                    AppErrorCode::GitError,
                    format!("git log failed: {}", stderr.trim()),
                ));
            }
        } else {
            nodes = parse_graph_log_records(
                &log_out.stdout,
                status.head_oid.as_deref(),
                &worktree_heads,
            );
            if nodes.len() > effective_limit {
                has_more = true;
                nodes.truncate(effective_limit);
            }
            next_skip = filter.skip + nodes.len();
        }
    }

    if include_wip {
        nodes.insert(0, build_wip_node(&status, &effective_wt_name));
    }

    Ok(CommitGraphPage {
        tags,
        nodes,
        has_more,
        next_skip,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_graph_page_limit() {
        assert_eq!(normalize_graph_limit(0), DEFAULT_GRAPH_PAGE_LIMIT);
        assert_eq!(normalize_graph_limit(1), 1);
        assert_eq!(normalize_graph_limit(200), 200);
        assert_eq!(normalize_graph_limit(500), 500);
        assert_eq!(normalize_graph_limit(9999), MAX_GRAPH_PAGE_LIMIT);
    }

    #[test]
    fn parses_decorations_head_branches_remotes_and_tags() {
        assert_eq!(
            parse_decorations("HEAD -> main, tag: v1.0.0, origin/main, feat/graph"),
            vec!["HEAD", "main", "tag: v1.0.0", "origin/main", "feat/graph"]
        );
        assert_eq!(parse_decorations("HEAD, tag: rc-1"), vec!["HEAD", "tag: rc-1"]);
        assert!(parse_decorations("   ").is_empty());
    }

    #[test]
    fn parses_graph_log_records_with_octopus_parents_and_worktrees() {
        let mut wt_heads = HashMap::new();
        wt_heads.insert(
            "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111".to_string(),
            vec!["repo-main".to_string(), "wt-alpha".to_string()],
        );

        let raw = concat!(
            "\x1e",
            "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111\x1f",
            "aaaa111\x1f",
            "bbbb2222 cccc3333 dddd4444\x1f",
            "Alice Dev\x1f",
            "alice@example.com\x1f",
            "1700000000\x1f",
            "merge: octopus three branches\x1f",
            "HEAD -> main, tag: v2.0\n",
            "\x1e",
            "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222\x1f",
            "bbbb222\x1f",
            "\x1f",
            "Bob\x1f",
            "bob@example.com\x1f",
            "1699999000\x1f",
            "chore: initial root commit\x1f",
            "\n"
        );

        let nodes = parse_graph_log_records(
            raw.as_bytes(),
            Some("aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111"),
            &wt_heads,
        );
        assert_eq!(nodes.len(), 2);

        assert_eq!(nodes[0].short_sha, "aaaa111");
        assert_eq!(nodes[0].parents, vec!["bbbb2222", "cccc3333", "dddd4444"]);
        assert_eq!(nodes[0].refs, vec!["HEAD", "main", "tag: v2.0"]);
        assert_eq!(nodes[0].worktree_names, vec!["repo-main", "wt-alpha"]);
        assert!(nodes[0].is_head);
        assert!(!nodes[0].is_wip);

        assert_eq!(nodes[1].short_sha, "bbbb222");
        assert!(nodes[1].parents.is_empty());
        assert!(!nodes[1].is_head);
        assert!(nodes[1].worktree_names.is_empty());
    }
}
