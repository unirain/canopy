use std::collections::HashMap;

/// Submodule status flags parsed from the 4-character `<sub>` field in
/// `git status --porcelain=v2 -z` (`N...` or `S<c><m><u>`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SubmoduleFlags {
    pub is_submodule: bool,
    pub commit_changed: bool,
    pub tracked_dirty: bool,
    pub untracked_dirty: bool,
}

impl SubmoduleFlags {
    pub fn parse(raw: &str, modes: &[&str]) -> Self {
        let mut bytes = raw.bytes();
        let first = bytes.next();
        let is_gitlink_mode = modes.contains(&"160000");

        if first == Some(b'S') {
            Self {
                is_submodule: true,
                commit_changed: bytes.next() == Some(b'C'),
                tracked_dirty: bytes.next() == Some(b'M'),
                untracked_dirty: bytes.next() == Some(b'U'),
            }
        } else {
            Self {
                is_submodule: is_gitlink_mode,
                commit_changed: false,
                tracked_dirty: false,
                untracked_dirty: false,
            }
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.commit_changed || self.tracked_dirty || self.untracked_dirty
    }
}

/// Entry record type in `git status --porcelain=v2 -z`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusEntryKind {
    Ordinary,
    RenamedOrCopied,
    Unmerged,
    Untracked,
    Ignored,
}

/// Single file entry parsed from `git status --porcelain=v2 -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusFileEntry {
    pub path: String,
    pub orig_path: Option<String>,
    pub kind: StatusEntryKind,
    pub index_status: char,
    pub worktree_status: char,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub submodule: SubmoduleFlags,
    pub rename_score: Option<String>,
    pub head_mode: Option<String>,
    pub index_mode: Option<String>,
    pub worktree_mode: Option<String>,
}

/// Structured result of `git status --porcelain=v2 -z --branch --untracked-files=all`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedWorktreeStatus {
    pub branch: Option<String>,
    pub head_oid: Option<String>,
    pub head_short_sha: Option<String>,
    pub upstream: Option<String>,
    pub detached: bool,
    pub unborn: bool,
    pub ahead: usize,
    pub behind: usize,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub dirty_file_count: usize,
    pub conflicted_files: Vec<String>,
    pub has_submodules: bool,
    pub file_entries: Vec<StatusFileEntry>,
}

/// Parses raw NUL-delimited bytes from `git status --porcelain=v2 -z --branch --untracked-files=all`.
///
/// NUL-delimited `-z` output guarantees lossless parsing of special filenames
/// (leading `-`, spaces, quotes, Unicode, tabs, newlines) without shell/quoting ambiguity.
pub fn parse_status_porcelain_v2_z(bytes: &[u8]) -> ParsedWorktreeStatus {
    let mut status = ParsedWorktreeStatus::default();
    let tokens: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();

    let mut idx = 0;
    while idx < tokens.len() {
        let token = tokens[idx];
        idx += 1;
        if token.is_empty() {
            continue;
        }

        let line = String::from_utf8_lossy(token);

        if let Some(rest) = line.strip_prefix("# ") {
            parse_branch_header(rest, &mut status);
            continue;
        }

        if let Some(rest) = line.strip_prefix("1 ") {
            // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
            let parts: Vec<&str> = rest.splitn(8, ' ').collect();
            if parts.len() == 8 {
                let (index_status, worktree_status) = parse_xy(parts[0]);
                let staged = index_status != '.';
                let unstaged = worktree_status != '.';
                let submodule = SubmoduleFlags::parse(parts[1], &[parts[2], parts[3], parts[4]]);

                if staged {
                    status.staged_count += 1;
                }
                if unstaged {
                    status.unstaged_count += 1;
                }
                if submodule.is_submodule {
                    status.has_submodules = true;
                }
                status.dirty_file_count += 1;

                status.file_entries.push(StatusFileEntry {
                    path: parts[7].to_string(),
                    orig_path: None,
                    kind: StatusEntryKind::Ordinary,
                    index_status,
                    worktree_status,
                    staged,
                    unstaged,
                    untracked: false,
                    conflicted: false,
                    submodule,
                    rename_score: None,
                    head_mode: Some(parts[2].to_string()),
                    index_mode: Some(parts[3].to_string()),
                    worktree_mode: Some(parts[4].to_string()),
                });
            }
            continue;
        }

        if let Some(rest) = line.strip_prefix("2 ") {
            // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>\0
            let parts: Vec<&str> = rest.splitn(9, ' ').collect();
            let orig_path = if idx < tokens.len() {
                let orig = String::from_utf8_lossy(tokens[idx]).into_owned();
                idx += 1;
                Some(orig)
            } else {
                None
            };

            if parts.len() == 9 {
                let (index_status, worktree_status) = parse_xy(parts[0]);
                let staged = index_status != '.';
                let unstaged = worktree_status != '.';
                let submodule = SubmoduleFlags::parse(parts[1], &[parts[2], parts[3], parts[4]]);

                if staged {
                    status.staged_count += 1;
                }
                if unstaged {
                    status.unstaged_count += 1;
                }
                if submodule.is_submodule {
                    status.has_submodules = true;
                }
                status.dirty_file_count += 1;

                status.file_entries.push(StatusFileEntry {
                    path: parts[8].to_string(),
                    orig_path,
                    kind: StatusEntryKind::RenamedOrCopied,
                    index_status,
                    worktree_status,
                    staged,
                    unstaged,
                    untracked: false,
                    conflicted: false,
                    submodule,
                    rename_score: Some(parts[7].to_string()),
                    head_mode: Some(parts[2].to_string()),
                    index_mode: Some(parts[3].to_string()),
                    worktree_mode: Some(parts[4].to_string()),
                });
            }
            continue;
        }

        if let Some(rest) = line.strip_prefix("u ") {
            // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let (index_status, worktree_status) = parse_xy(parts[0]);
                let submodule =
                    SubmoduleFlags::parse(parts[1], &[parts[2], parts[3], parts[4], parts[5]]);
                let path = parts[9].to_string();

                if submodule.is_submodule {
                    status.has_submodules = true;
                }
                status.conflicted_files.push(path.clone());
                status.dirty_file_count += 1;

                status.file_entries.push(StatusFileEntry {
                    path,
                    orig_path: None,
                    kind: StatusEntryKind::Unmerged,
                    index_status,
                    worktree_status,
                    staged: false,
                    unstaged: false,
                    untracked: false,
                    conflicted: true,
                    submodule,
                    rename_score: None,
                    head_mode: Some(parts[2].to_string()),
                    index_mode: Some(parts[3].to_string()),
                    worktree_mode: Some(parts[5].to_string()),
                });
            }
            continue;
        }

        if let Some(path) = line.strip_prefix("? ") {
            status.untracked_count += 1;
            status.dirty_file_count += 1;
            status.file_entries.push(StatusFileEntry {
                path: path.to_string(),
                orig_path: None,
                kind: StatusEntryKind::Untracked,
                index_status: '.',
                worktree_status: '?',
                staged: false,
                unstaged: false,
                untracked: true,
                conflicted: false,
                submodule: SubmoduleFlags::default(),
                rename_score: None,
                head_mode: None,
                index_mode: None,
                worktree_mode: None,
            });
            continue;
        }

        if let Some(path) = line.strip_prefix("! ") {
            status.file_entries.push(StatusFileEntry {
                path: path.to_string(),
                orig_path: None,
                kind: StatusEntryKind::Ignored,
                index_status: '.',
                worktree_status: '!',
                staged: false,
                unstaged: false,
                untracked: false,
                conflicted: false,
                submodule: SubmoduleFlags::default(),
                rename_score: None,
                head_mode: None,
                index_mode: None,
                worktree_mode: None,
            });
        }
    }

    status
}

fn parse_branch_header(header: &str, status: &mut ParsedWorktreeStatus) {
    if let Some(oid) = header.strip_prefix("branch.oid ") {
        if oid == "(initial)" {
            status.unborn = true;
            status.head_oid = None;
            status.head_short_sha = None;
        } else {
            status.unborn = false;
            status.head_oid = Some(oid.to_string());
            status.head_short_sha = Some(oid.chars().take(7).collect());
        }
    } else if let Some(head) = header.strip_prefix("branch.head ") {
        if head == "(detached)" {
            status.detached = true;
            status.branch = None;
        } else {
            status.detached = false;
            status.branch = Some(head.to_string());
        }
    } else if let Some(upstream) = header.strip_prefix("branch.upstream ") {
        status.upstream = Some(upstream.to_string());
    } else if let Some(ab) = header.strip_prefix("branch.ab ") {
        let mut parts = ab.split_whitespace();
        if let Some(ahead_str) = parts.next() {
            if let Some(num) = ahead_str.strip_prefix('+') {
                status.ahead = num.parse::<usize>().unwrap_or(0);
            }
        }
        if let Some(behind_str) = parts.next() {
            if let Some(num) = behind_str.strip_prefix('-') {
                status.behind = num.parse::<usize>().unwrap_or(0);
            }
        }
    }
}

fn parse_xy(xy: &str) -> (char, char) {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    (x, y)
}

/// Per-file insertion/deletion statistics parsed from `git diff --numstat -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NumstatEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub insertions: usize,
    pub deletions: usize,
    pub is_binary: bool,
}

/// Aggregated result of `git diff --numstat -z`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedNumstat {
    pub entries: Vec<NumstatEntry>,
    pub by_path: HashMap<String, (usize, usize)>,
    pub total_insertions: usize,
    pub total_deletions: usize,
}

/// Parses raw NUL-delimited bytes from `git diff --numstat -z`.
///
/// Handles:
/// - Regular entries: `<ins>\t<del>\t<path>\0`
/// - Binary entries: `-\t-\t<path>\0`
/// - Rename/copy entries: `<ins>\t<del>\t\0<old_path>\0<new_path>\0`
pub fn parse_diff_numstat_z(bytes: &[u8]) -> ParsedNumstat {
    let mut result = ParsedNumstat::default();
    let tokens: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();

    let mut idx = 0;
    while idx < tokens.len() {
        let token = tokens[idx];
        idx += 1;
        if token.is_empty() {
            continue;
        }

        let record = String::from_utf8_lossy(token);
        let parts: Vec<&str> = record.splitn(3, '\t').collect();
        if parts.len() != 3 {
            continue;
        }

        let is_binary = parts[0] == "-" && parts[1] == "-";
        let insertions = parts[0].parse::<usize>().unwrap_or(0);
        let deletions = parts[1].parse::<usize>().unwrap_or(0);

        let (path, old_path) = if parts[2].is_empty() {
            // `-z` rename/copy format: empty path after second tab, followed by old_path\0new_path\0
            if idx + 1 >= tokens.len() {
                break;
            }
            let old = String::from_utf8_lossy(tokens[idx]).into_owned();
            let new = String::from_utf8_lossy(tokens[idx + 1]).into_owned();
            idx += 2;
            (new, Some(old))
        } else {
            (parts[2].to_string(), None)
        };

        result.total_insertions += insertions;
        result.total_deletions += deletions;
        let agg = result.by_path.entry(path.clone()).or_insert((0, 0));
        agg.0 += insertions;
        agg.1 += deletions;

        result.entries.push(NumstatEntry {
            path,
            old_path,
            insertions,
            deletions,
            is_binary,
        });
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_ahead_behind_renames_conflicts_submodules_and_special_names() {
        let mut raw = Vec::new();
        for rec in [
            "# branch.oid 70706d42e0629dc1831167728ca7d85ec9ec8bfe",
            "# branch.head feat/review-mode",
            "# branch.upstream origin/feat/review-mode",
            "# branch.ab +3 -2",
            "1 M. N... 100644 100644 100644 aaaaaaa bbbbbbb -evil.txt",
            "1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb spaces & quotes 中文.ts",
            "1 MM S.M. 160000 160000 160000 aaaaaaa bbbbbbb libs/submod",
            "2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 new name.rs",
            "old name.rs",
            "u UU N... 100644 100644 100644 100644 111 222 333 src/conflict file.rs",
            "? untracked \"quoted\" dir/file.txt",
        ] {
            raw.extend_from_slice(rec.as_bytes());
            raw.push(0);
        }

        let parsed = parse_status_porcelain_v2_z(&raw);
        assert_eq!(parsed.branch.as_deref(), Some("feat/review-mode"));
        assert_eq!(parsed.head_short_sha.as_deref(), Some("70706d4"));
        assert!(!parsed.detached);
        assert!(!parsed.unborn);
        assert_eq!(parsed.ahead, 3);
        assert_eq!(parsed.behind, 2);
        assert_eq!(parsed.staged_count, 3); // -evil.txt, libs/submod, new name.rs
        assert_eq!(parsed.unstaged_count, 2); // spaces & quotes 中文.ts, libs/submod
        assert_eq!(parsed.untracked_count, 1);
        assert_eq!(parsed.dirty_file_count, 6);
        assert_eq!(parsed.conflicted_files, vec!["src/conflict file.rs"]);
        assert!(parsed.has_submodules);

        let renamed = parsed
            .file_entries
            .iter()
            .find(|e| e.kind == StatusEntryKind::RenamedOrCopied)
            .expect("renamed entry");
        assert_eq!(renamed.path, "new name.rs");
        assert_eq!(renamed.orig_path.as_deref(), Some("old name.rs"));
        assert_eq!(renamed.rename_score.as_deref(), Some("R100"));

        let sub = parsed
            .file_entries
            .iter()
            .find(|e| e.path == "libs/submod")
            .expect("submodule entry");
        assert!(sub.submodule.is_submodule);
        assert!(!sub.submodule.commit_changed);
        assert!(sub.submodule.tracked_dirty);
        assert!(!sub.submodule.untracked_dirty);
    }

    #[test]
    fn parses_unborn_and_detached_headers() {
        let unborn_raw = b"# branch.oid (initial)\0# branch.head main\0? README.md\0";
        let unborn = parse_status_porcelain_v2_z(unborn_raw);
        assert!(unborn.unborn);
        assert!(!unborn.detached);
        assert_eq!(unborn.branch.as_deref(), Some("main"));
        assert_eq!(unborn.head_short_sha, None);
        assert_eq!(unborn.untracked_count, 1);

        let detached_raw =
            b"# branch.oid 1234567890abcdef1234567890abcdef12345678\0# branch.head (detached)\0";
        let detached = parse_status_porcelain_v2_z(detached_raw);
        assert!(!detached.unborn);
        assert!(detached.detached);
        assert_eq!(detached.branch, None);
        assert_eq!(detached.head_short_sha.as_deref(), Some("1234567"));
    }

    #[test]
    fn parses_diff_numstat_z_including_renames_binary_and_special_paths() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"12\t4\t-evil.txt\0");
        raw.extend_from_slice("7\t2\tspaces & quotes 中文.ts\0".as_bytes());
        raw.extend_from_slice(b"-\t-\tassets/logo.png\0");
        raw.extend_from_slice(b"3\t1\t\0old/dir file.rs\0new/dir file.rs\0");

        let parsed = parse_diff_numstat_z(&raw);
        assert_eq!(parsed.total_insertions, 22);
        assert_eq!(parsed.total_deletions, 7);
        assert_eq!(parsed.by_path.get("-evil.txt"), Some(&(12, 4)));
        assert_eq!(
            parsed.by_path.get("spaces & quotes 中文.ts"),
            Some(&(7, 2))
        );
        assert_eq!(parsed.by_path.get("assets/logo.png"), Some(&(0, 0)));
        assert_eq!(parsed.by_path.get("new/dir file.rs"), Some(&(3, 1)));

        let binary = parsed
            .entries
            .iter()
            .find(|e| e.path == "assets/logo.png")
            .expect("binary");
        assert!(binary.is_binary);

        let renamed = parsed
            .entries
            .iter()
            .find(|e| e.path == "new/dir file.rs")
            .expect("rename");
        assert_eq!(renamed.old_path.as_deref(), Some("old/dir file.rs"));
    }
}
