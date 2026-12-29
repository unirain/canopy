use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::task::{JoinHandle, JoinSet};
use uuid::Uuid;

use crate::diagnostics::DiagnosticsService;
use crate::env::EnvResolver;
use crate::git::conflicts as git_conflicts;
use crate::git::executor::{GitExecutor, EMPTY_TREE_SHA};
use crate::git::parser::{parse_diff_numstat_z, parse_status_porcelain_v2_z};
use crate::git::worktree::{discover_repos_under_root, is_git_worktree_root, list_worktrees};
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, ConflictState, RepoGroup, WorkspaceRoot,
    WorkspaceSnapshot, WorktreeSummary,
};
use crate::os::volume::is_local_volume as os_is_local_volume;
use crate::store::{ReviewStore, StoredRepo};
use crate::watcher::{FsWatcher, VolumeLocalityChecker, WorktreeWatchEvent, DEFAULT_DEBOUNCE_WINDOW};
use crate::AppState;

const PREF_EXCLUDED_REPO_COMMON_DIRS: &str = "excluded_repo_common_dirs";

/// Payload emitted on the Tauri `"worktree-changed"` event channel (`FR-009`, `NFR-002`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeChangedEvent {
    pub worktree_path: String,
    pub is_overflow_rescan: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeSummary>,
}

#[derive(Debug, Clone)]
struct RepoCandidate {
    id: String,
    common_git_dir: String,
    name: String,
    root_path: String,
    root_id: Option<String>,
    missing_on_disk: bool,
    cached_worktrees: Vec<WorktreeSummary>,
}

#[derive(Debug, Clone)]
struct WorktreeQueryTarget {
    repo_id: String,
    repo_common_git_dir: String,
    repo_name: String,
    worktree_id: String,
    worktree_name: String,
    path: PathBuf,
    is_main: bool,
    missing_on_disk: bool,
    branch_hint: Option<String>,
    head_short_hint: Option<String>,
    detached_hint: bool,
}

#[derive(Debug, Default, Clone, Copy)]
struct NoteCounts {
    open: usize,
    outdated: usize,
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true)
}

fn sha256_short_id(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(16);
    for byte in digest.iter().take(8) {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn canonicalize_best_effort(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn canonical_path_string(path: &Path) -> String {
    canonicalize_best_effort(path).display().to_string()
}

fn dir_basename(path: &Path, fallback: &str) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn default_env_map() -> HashMap<String, String> {
    EnvResolver::global()
        .vars()
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn default_volume_checker() -> VolumeLocalityChecker {
    Arc::new(|path: &Path| os_is_local_volume(path))
}

fn load_excluded_common_dirs(store: &ReviewStore) -> HashSet<String> {
    store
        .get_preference(PREF_EXCLUDED_REPO_COMMON_DIRS)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .map(|list| list.into_iter().collect())
        .unwrap_or_default()
}

fn save_excluded_common_dirs(store: &ReviewStore, set: &HashSet<String>) -> AppResult<()> {
    let mut sorted: Vec<&String> = set.iter().collect();
    sorted.sort();
    let json = serde_json::to_string(&sorted).map_err(|e| {
        AppError::new(
            AppErrorCode::StoreError,
            format!("failed to serialize excluded repo dirs: {e}"),
        )
    })?;
    store.set_preference(PREF_EXCLUDED_REPO_COMMON_DIRS, &json)
}

fn remove_from_excluded(store: &ReviewStore, common_git_dir: &str) -> AppResult<()> {
    let mut excluded = load_excluded_common_dirs(store);
    if excluded.remove(common_git_dir) {
        save_excluded_common_dirs(store, &excluded)?;
    }
    Ok(())
}

fn add_to_excluded(store: &ReviewStore, common_git_dir: &str) -> AppResult<()> {
    let mut excluded = load_excluded_common_dirs(store);
    if excluded.insert(common_git_dir.to_string()) {
        save_excluded_common_dirs(store, &excluded)?;
    }
    Ok(())
}

fn collect_note_counts(store: &ReviewStore) -> HashMap<(String, String), NoteCounts> {
    let mut counts: HashMap<(String, String), NoteCounts> = HashMap::new();
    let Ok(annotations) = store.list_annotations(None, None) else {
        return counts;
    };
    for note in annotations {
        let common_key = canonical_path_string(Path::new(&note.repo_common_git_dir));
        let wt_key = canonical_path_string(Path::new(&note.worktree_path));
        let entry = counts.entry((common_key, wt_key)).or_default();
        match note.status.as_str() {
            "open" => entry.open += 1,
            "outdated" => entry.outdated += 1,
            _ => {}
        }
    }
    counts
}

fn note_counts_for(
    counts: &HashMap<(String, String), NoteCounts>,
    common_git_dir: &str,
    worktree_path: &str,
) -> NoteCounts {
    let canonical_pair = (
        canonical_path_string(Path::new(common_git_dir)),
        canonical_path_string(Path::new(worktree_path)),
    );
    if let Some(hit) = counts.get(&canonical_pair) {
        return *hit;
    }
    counts
        .get(&(common_git_dir.to_string(), worktree_path.to_string()))
        .copied()
        .unwrap_or_default()
}

fn resolve_worktree_gitdir_fast(worktree_path: &Path) -> Option<PathBuf> {
    let dot_git = worktree_path.join(".git");
    let meta = fs::symlink_metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git);
    }
    if meta.is_file() {
        let mut file = fs::File::open(&dot_git).ok()?;
        let mut raw = String::new();
        file.read_to_string(&mut raw).ok()?;
        let target = raw.lines().next()?.trim().strip_prefix("gitdir:")?.trim();
        if target.is_empty() {
            return None;
        }
        let target_path = PathBuf::from(target);
        let abs = if target_path.is_absolute() {
            target_path
        } else {
            worktree_path.join(target_path)
        };
        return Some(canonicalize_best_effort(&abs));
    }
    None
}

async fn detect_conflict_state(
    executor: &GitExecutor,
    worktree_path: &Path,
    conflicted_files: &[String],
) -> ConflictState {
    // Fast stat pre-check avoids spawning extra git processes on clean repositories while
    // always delegating authoritative path resolution and `#`-comment stripping on `MERGE_MSG`
    // to `crate::git::conflicts::detect_conflict_state_with_files` (`FR-019`).
    let fast_gitdir = resolve_worktree_gitdir_fast(worktree_path);
    let maybe_pending = !conflicted_files.is_empty()
        || fast_gitdir
            .as_ref()
            .map(|gd| gd.join("MERGE_HEAD").exists() || gd.join("REVERT_HEAD").exists())
            .unwrap_or(true);

    if !maybe_pending {
        return ConflictState::default();
    }

    git_conflicts::detect_conflict_state_with_files(executor, worktree_path, conflicted_files)
        .await
        .unwrap_or_default()
}

struct MissingWorktreePlaceholder<'a> {
    repo_id: &'a str,
    common_git_dir: &'a str,
    repo_name: &'a str,
    wt_path: &'a str,
    wt_name: &'a str,
    is_main: bool,
    notes: NoteCounts,
    is_local: bool,
}

fn build_missing_worktree_placeholder(spec: MissingWorktreePlaceholder<'_>) -> WorktreeSummary {
    WorktreeSummary {
        id: sha256_short_id(spec.wt_path),
        repo_id: spec.repo_id.to_string(),
        repo_common_git_dir: spec.common_git_dir.to_string(),
        repo_name: spec.repo_name.to_string(),
        name: spec.wt_name.to_string(),
        path: spec.wt_path.to_string(),
        is_main: spec.is_main,
        branch: None,
        head_short_sha: None,
        detached: false,
        unborn: false,
        dirty_file_count: 0,
        staged_count: 0,
        unstaged_count: 0,
        untracked_count: 0,
        insertions: 0,
        deletions: 0,
        ahead: 0,
        behind: 0,
        open_note_count: spec.notes.open,
        outdated_note_count: spec.notes.outdated,
        conflict_state: ConflictState::default(),
        missing_on_disk: true,
        is_local_volume: spec.is_local,
        manual_refresh_only: !spec.is_local,
        has_submodules: false,
        last_refreshed_at: now_rfc3339(),
    }
}

async fn query_worktree_summary(
    executor: &GitExecutor,
    volume_checker: &VolumeLocalityChecker,
    target: &WorktreeQueryTarget,
    notes: NoteCounts,
) -> AppResult<WorktreeSummary> {
    let is_local = (volume_checker)(&target.path);
    let wt_path_str = target.path.display().to_string();

    if target.missing_on_disk || !target.path.exists() {
        return Ok(WorktreeSummary {
            id: target.worktree_id.clone(),
            repo_id: target.repo_id.clone(),
            repo_common_git_dir: target.repo_common_git_dir.clone(),
            repo_name: target.repo_name.clone(),
            name: target.worktree_name.clone(),
            path: wt_path_str,
            is_main: target.is_main,
            branch: target.branch_hint.clone(),
            head_short_sha: target.head_short_hint.clone(),
            detached: target.detached_hint,
            unborn: false,
            dirty_file_count: 0,
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
            insertions: 0,
            deletions: 0,
            ahead: 0,
            behind: 0,
            open_note_count: notes.open,
            outdated_note_count: notes.outdated,
            conflict_state: ConflictState::default(),
            missing_on_disk: true,
            is_local_volume: is_local,
            manual_refresh_only: !is_local,
            has_submodules: false,
            last_refreshed_at: now_rfc3339(),
        });
    }

    let status_out = executor
        .run_read(
            &target.path,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
            ],
        )
        .await?;
    let parsed = parse_status_porcelain_v2_z(&status_out.stdout);

    let (insertions, deletions) = if parsed.dirty_file_count > 0 {
        let base_ref = if parsed.unborn { EMPTY_TREE_SHA } else { "HEAD" };
        match executor
            .run_read(&target.path, &["diff", "--numstat", "-z", base_ref])
            .await
        {
            Ok(num_out) => {
                let num = parse_diff_numstat_z(&num_out.stdout);
                (num.total_insertions, num.total_deletions)
            }
            Err(_) => (0, 0),
        }
    } else {
        (0, 0)
    };

    let conflict_state =
        detect_conflict_state(executor, &target.path, &parsed.conflicted_files).await;
    let has_submodules = parsed.has_submodules || target.path.join(".gitmodules").is_file();

    Ok(WorktreeSummary {
        id: target.worktree_id.clone(),
        repo_id: target.repo_id.clone(),
        repo_common_git_dir: target.repo_common_git_dir.clone(),
        repo_name: target.repo_name.clone(),
        name: target.worktree_name.clone(),
        path: wt_path_str,
        is_main: target.is_main,
        branch: parsed.branch,
        head_short_sha: parsed.head_short_sha,
        detached: parsed.detached,
        unborn: parsed.unborn,
        dirty_file_count: parsed.dirty_file_count,
        staged_count: parsed.staged_count,
        unstaged_count: parsed.unstaged_count,
        untracked_count: parsed.untracked_count,
        insertions,
        deletions,
        ahead: parsed.ahead,
        behind: parsed.behind,
        open_note_count: notes.open,
        outdated_note_count: notes.outdated,
        conflict_state,
        missing_on_disk: false,
        is_local_volume: is_local,
        manual_refresh_only: !is_local,
        has_submodules,
        last_refreshed_at: now_rfc3339(),
    })
}

/// Core Workspace Registry service orchestrating SQLite snapshot hydration, workspace root
/// discovery, concurrent worktree status/numstat/conflict/note scanning, transactional `Relocate`,
/// and non-local volume detection (`FR-001`–`FR-004`, `FR-009`, `FR-021`, `DR-001`–`DR-004`).
#[derive(Clone)]
pub struct WorkspaceRegistry {
    db_path: PathBuf,
    pub(super) executor: GitExecutor,
    diagnostics: Option<Arc<DiagnosticsService>>,
    volume_checker: VolumeLocalityChecker,
}

impl WorkspaceRegistry {
    pub fn new(db_path: PathBuf, diagnostics: Option<Arc<DiagnosticsService>>) -> Self {
        let mut executor = GitExecutor::new().with_env(default_env_map());
        if let Some(ref diag) = diagnostics {
            executor = executor.with_diagnostics(Arc::clone(diag));
        }
        Self {
            db_path,
            executor,
            diagnostics,
            volume_checker: default_volume_checker(),
        }
    }

    pub fn with_volume_checker(mut self, checker: VolumeLocalityChecker) -> Self {
        self.volume_checker = checker;
        self
    }

    pub fn with_executor(mut self, executor: GitExecutor) -> Self {
        self.executor = executor;
        self
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn volume_checker(&self) -> VolumeLocalityChecker {
        Arc::clone(&self.volume_checker)
    }

    pub fn open_store(&self) -> AppResult<ReviewStore> {
        ReviewStore::open(&self.db_path)
    }

    /// Cold-start fast hydration strictly from SQLite cached repo snapshots without spawning Git.
    pub fn load_cached_snapshot(&self) -> AppResult<WorkspaceSnapshot> {
        let store = self.open_store()?;
        let roots = store.list_workspaces()?;
        let stored_repos = store.list_repos()?;
        let default_editor_id = store.get_default_editor_id()?;
        let note_counts = collect_note_counts(&store);

        let mut repos = Vec::with_capacity(stored_repos.len());
        for stored in stored_repos {
            let mut worktrees: Vec<WorktreeSummary> = stored
                .snapshot_json
                .as_deref()
                .and_then(|json| serde_json::from_str::<Vec<WorktreeSummary>>(json).ok())
                .unwrap_or_default();

            if worktrees.is_empty() {
                let is_local = (self.volume_checker)(Path::new(&stored.root_path));
                let notes = note_counts_for(&note_counts, &stored.common_git_dir, &stored.root_path);
                let mut placeholder = build_missing_worktree_placeholder(MissingWorktreePlaceholder {
                    repo_id: &stored.id,
                    common_git_dir: &stored.common_git_dir,
                    repo_name: &stored.name,
                    wt_path: &stored.root_path,
                    wt_name: &stored.name,
                    is_main: true,
                    notes,
                    is_local,
                });
                placeholder.missing_on_disk = stored.missing_on_disk;
                worktrees.push(placeholder);
            } else {
                for wt in &mut worktrees {
                    let notes = note_counts_for(&note_counts, &stored.common_git_dir, &wt.path);
                    wt.open_note_count = notes.open;
                    wt.outdated_note_count = notes.outdated;
                    if stored.missing_on_disk {
                        wt.missing_on_disk = true;
                    }
                }
            }

            worktrees.sort_by(|a, b| b.is_main.cmp(&a.is_main).then_with(|| a.name.cmp(&b.name)));

            repos.push(RepoGroup {
                id: stored.id,
                common_git_dir: stored.common_git_dir,
                name: stored.name,
                root_path: stored.root_path,
                root_id: stored.root_id,
                worktrees,
                missing_on_disk: stored.missing_on_disk,
            });
        }

        repos.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.root_path.cmp(&b.root_path)));

        Ok(WorkspaceSnapshot {
            roots,
            repos,
            default_editor_id,
            scanned_at: now_rfc3339(),
        })
    }

    /// Scans all registered workspace roots and explicitly added repositories, discovers linked
    /// worktrees, computes live status/numstat/conflict/volume/note metadata, persists cached
    /// snapshots to SQLite, and returns the live [`WorkspaceSnapshot`].
    pub async fn scan_workspace(&self) -> AppResult<WorkspaceSnapshot> {
        let store = self.open_store()?;
        let roots = store.list_workspaces()?;
        let existing_repos = store.list_repos()?;
        let default_editor_id = store.get_default_editor_id()?;
        let excluded_common_dirs = load_excluded_common_dirs(&store);
        let note_counts = collect_note_counts(&store);

        let mut existing_by_common: HashMap<String, StoredRepo> = HashMap::new();
        for repo in existing_repos {
            existing_by_common.insert(repo.common_git_dir.clone(), repo);
        }

        // Step 1: Discover repository/worktree paths under each existing WorkspaceRoot.
        let mut discovered_entries: Vec<(String, PathBuf)> = Vec::new();
        for root in &roots {
            let root_id = root.id.clone();
            let root_dir = PathBuf::from(&root.path);
            if !root_dir.is_dir() {
                if let Some(ref diag) = self.diagnostics {
                    diag.log_warn(
                        "workspace_scan",
                        &format!("Registered workspace root is missing: {}", root.path),
                    );
                }
                continue;
            }
            let scan_res =
                tokio::task::spawn_blocking(move || discover_repos_under_root(&root_dir))
                    .await
                    .map_err(|e| {
                        AppError::new(
                            AppErrorCode::IoError,
                            format!("Workspace root scan join error: {e}"),
                        )
                    })?;
            match scan_res {
                Ok(paths) => {
                    for p in paths {
                        discovered_entries.push((root_id.clone(), p));
                    }
                }
                Err(err) => {
                    if let Some(ref diag) = self.diagnostics {
                        diag.log_warn(
                            "workspace_scan",
                            &format!("Failed scanning root {}: {}", root.path, err.message),
                        );
                    }
                }
            }
        }

        // Step 2: Resolve canonical common_git_dir for every discovered repo/worktree and deduplicate.
        let mut candidates_by_common: BTreeMap<String, RepoCandidate> = BTreeMap::new();

        for (root_id, disc_path) in discovered_entries {
            let canon_disc = canonicalize_best_effort(&disc_path);
            let dot_git = canon_disc.join(".git");
            let is_main_dir = fs::symlink_metadata(&dot_git)
                .map(|m| m.is_dir())
                .unwrap_or(false);

            let (common_git_dir_str, repo_root_path) = if is_main_dir {
                let common = canonical_path_string(&dot_git);
                (common, canon_disc.clone())
            } else {
                match self.executor.resolve_common_git_dir(&canon_disc).await {
                    Ok(common_dir) => {
                        let common_str = canonical_path_string(&common_dir);
                        let main_root = match list_worktrees(&self.executor, &canon_disc).await {
                            Ok(wts) => wts
                                .into_iter()
                                .find(|w| w.is_main && !w.bare)
                                .map(|w| canonicalize_best_effort(&w.path))
                                .unwrap_or_else(|| {
                                    common_dir
                                        .parent()
                                        .map(canonicalize_best_effort)
                                        .unwrap_or_else(|| canon_disc.clone())
                                }),
                            Err(_) => common_dir
                                .parent()
                                .map(canonicalize_best_effort)
                                .unwrap_or_else(|| canon_disc.clone()),
                        };
                        (common_str, main_root)
                    }
                    Err(err) => {
                        if let Some(ref diag) = self.diagnostics {
                            diag.log_warn(
                                "workspace_scan",
                                &format!(
                                    "Skipping unreadable git worktree {}: {}",
                                    canon_disc.display(),
                                    err.message
                                ),
                            );
                        }
                        continue;
                    }
                }
            };

            if excluded_common_dirs.contains(&common_git_dir_str) {
                continue;
            }

            if candidates_by_common.contains_key(&common_git_dir_str) {
                continue;
            }

            let existing = existing_by_common.remove(&common_git_dir_str);
            let cached_worktrees = existing
                .as_ref()
                .and_then(|e| e.snapshot_json.as_deref())
                .and_then(|j| serde_json::from_str::<Vec<WorktreeSummary>>(j).ok())
                .unwrap_or_default();
            let repo_id = existing
                .as_ref()
                .map(|e| e.id.clone())
                .unwrap_or_else(|| sha256_short_id(&common_git_dir_str));
            let repo_name = dir_basename(&repo_root_path, "repo");

            candidates_by_common.insert(
                common_git_dir_str.clone(),
                RepoCandidate {
                    id: repo_id,
                    common_git_dir: common_git_dir_str,
                    name: repo_name,
                    root_path: repo_root_path.display().to_string(),
                    root_id: Some(root_id),
                    missing_on_disk: false,
                    cached_worktrees,
                },
            );
        }

        // Step 3: Reconcile previously persisted repos (explicit repos & missing-on-disk repos).
        for (common_git_dir, stored) in existing_by_common {
            if excluded_common_dirs.contains(&common_git_dir) {
                continue;
            }
            let cached_worktrees = stored
                .snapshot_json
                .as_deref()
                .and_then(|j| serde_json::from_str::<Vec<WorktreeSummary>>(j).ok())
                .unwrap_or_default();
            let root_path_buf = PathBuf::from(&stored.root_path);
            let exists_as_git = root_path_buf.exists() && is_git_worktree_root(&root_path_buf);

            candidates_by_common.insert(
                common_git_dir.clone(),
                RepoCandidate {
                    id: stored.id,
                    common_git_dir,
                    name: stored.name,
                    root_path: stored.root_path,
                    root_id: stored.root_id,
                    missing_on_disk: !exists_as_git,
                    cached_worktrees,
                },
            );
        }

        // Step 4: Enumerate worktrees for all present repos concurrently via GitExecutor read pool.
        let mut wt_list_join_set = JoinSet::new();
        for candidate in candidates_by_common.values() {
            if candidate.missing_on_disk {
                continue;
            }
            let exec = self.executor.clone();
            let common = candidate.common_git_dir.clone();
            let root_path = PathBuf::from(&candidate.root_path);
            wt_list_join_set.spawn(async move {
                let res = list_worktrees(&exec, &root_path).await;
                (common, res)
            });
        }

        let mut query_targets: Vec<WorktreeQueryTarget> = Vec::new();
        let mut worktrees_by_common: HashMap<String, Vec<WorktreeSummary>> = HashMap::new();

        while let Some(joined) = wt_list_join_set.join_next().await {
            let Ok((common_git_dir, listed_res)) = joined else {
                continue;
            };
            let Some(cand) = candidates_by_common.get(&common_git_dir) else {
                continue;
            };

            match listed_res {
                Ok(discovered_wts) if !discovered_wts.is_empty() => {
                    let mut seen_wt_paths = HashSet::new();
                    for wt in discovered_wts {
                        if wt.bare {
                            continue;
                        }
                        let canon_wt = canonicalize_best_effort(&wt.path);
                        if !seen_wt_paths.insert(canon_wt.clone()) {
                            continue;
                        }
                        let wt_path_str = canon_wt.display().to_string();
                        let wt_name = dir_basename(&canon_wt, "worktree");
                        let missing = wt.prunable || !canon_wt.exists();
                        let head_short_hint =
                            wt.head.as_deref().map(|h| h.chars().take(7).collect());
                        query_targets.push(WorktreeQueryTarget {
                            repo_id: cand.id.clone(),
                            repo_common_git_dir: cand.common_git_dir.clone(),
                            repo_name: cand.name.clone(),
                            worktree_id: sha256_short_id(&wt_path_str),
                            worktree_name: wt_name,
                            path: canon_wt,
                            is_main: wt.is_main,
                            missing_on_disk: missing,
                            branch_hint: wt.branch,
                            head_short_hint,
                            detached_hint: wt.detached,
                        });
                    }
                }
                Ok(_) | Err(_) => {
                    // Fallback to scanning main root_path directly so one error never drops the repo.
                    let main_path = canonicalize_best_effort(Path::new(&cand.root_path));
                    let wt_path_str = main_path.display().to_string();
                    query_targets.push(WorktreeQueryTarget {
                        repo_id: cand.id.clone(),
                        repo_common_git_dir: cand.common_git_dir.clone(),
                        repo_name: cand.name.clone(),
                        worktree_id: sha256_short_id(&wt_path_str),
                        worktree_name: cand.name.clone(),
                        path: main_path,
                        is_main: true,
                        missing_on_disk: false,
                        branch_hint: None,
                        head_short_hint: None,
                        detached_hint: false,
                    });
                }
            }
        }

        // Step 5: Query live status + numstat + conflict + volume locality across all worktrees concurrently.
        let mut status_join_set = JoinSet::new();
        for target in query_targets {
            let exec = self.executor.clone();
            let vol = Arc::clone(&self.volume_checker);
            let notes = note_counts_for(
                &note_counts,
                &target.repo_common_git_dir,
                &target.path.display().to_string(),
            );
            status_join_set.spawn(async move {
                let res = query_worktree_summary(&exec, &vol, &target, notes).await;
                (target, notes, res)
            });
        }

        while let Some(joined) = status_join_set.join_next().await {
            let Ok((target, notes, res)) = joined else {
                continue;
            };
            match res {
                Ok(summary) => {
                    worktrees_by_common
                        .entry(summary.repo_common_git_dir.clone())
                        .or_default()
                        .push(summary);
                }
                Err(err) => {
                    // Fault isolation (`NFR-005`): log error and preserve fallback worktree row.
                    if let Some(ref diag) = self.diagnostics {
                        diag.log_warn(
                            "workspace_scan",
                            &format!(
                                "Failed querying worktree {}: {}",
                                target.path.display(),
                                err.message
                            ),
                        );
                    }
                    let is_local = (self.volume_checker)(&target.path);
                    let cached_match = candidates_by_common
                        .get(&target.repo_common_git_dir)
                        .and_then(|c| {
                            c.cached_worktrees
                                .iter()
                                .find(|w| w.path == target.path.display().to_string())
                                .cloned()
                        });
                    let fallback = cached_match.unwrap_or_else(|| {
                        let wt_path_str = target.path.display().to_string();
                        let mut p = build_missing_worktree_placeholder(MissingWorktreePlaceholder {
                            repo_id: &target.repo_id,
                            common_git_dir: &target.repo_common_git_dir,
                            repo_name: &target.repo_name,
                            wt_path: &wt_path_str,
                            wt_name: &target.worktree_name,
                            is_main: target.is_main,
                            notes,
                            is_local,
                        });
                        p.missing_on_disk = !target.path.exists();
                        p
                    });
                    worktrees_by_common
                        .entry(target.repo_common_git_dir.clone())
                        .or_default()
                        .push(fallback);
                }
            }
        }

        // Step 6: Assemble RepoGroups (including Missing on Disk repos) and persist snapshots to SQLite.
        let scanned_at = now_rfc3339();
        let mut repos: Vec<RepoGroup> = Vec::with_capacity(candidates_by_common.len());

        for (common_git_dir, cand) in candidates_by_common {
            let mut worktrees = if cand.missing_on_disk {
                if !cand.cached_worktrees.is_empty() {
                    cand.cached_worktrees
                        .into_iter()
                        .map(|mut wt| {
                            let notes = note_counts_for(&note_counts, &common_git_dir, &wt.path);
                            wt.open_note_count = notes.open;
                            wt.outdated_note_count = notes.outdated;
                            wt.missing_on_disk = true;
                            wt
                        })
                        .collect()
                } else {
                    let is_local = (self.volume_checker)(Path::new(&cand.root_path));
                    let notes = note_counts_for(&note_counts, &common_git_dir, &cand.root_path);
                    vec![build_missing_worktree_placeholder(MissingWorktreePlaceholder {
                        repo_id: &cand.id,
                        common_git_dir: &common_git_dir,
                        repo_name: &cand.name,
                        wt_path: &cand.root_path,
                        wt_name: &cand.name,
                        is_main: true,
                        notes,
                        is_local,
                    })]
                }
            } else {
                worktrees_by_common.remove(&common_git_dir).unwrap_or_default()
            };

            worktrees.sort_by(|a, b| b.is_main.cmp(&a.is_main).then_with(|| a.name.cmp(&b.name)));

            let snapshot_json = serde_json::to_string(&worktrees).ok();
            store.upsert_repo(&StoredRepo {
                id: cand.id.clone(),
                common_git_dir: common_git_dir.clone(),
                name: cand.name.clone(),
                root_path: cand.root_path.clone(),
                root_id: cand.root_id.clone(),
                missing_on_disk: cand.missing_on_disk,
                last_scanned_at: scanned_at.clone(),
                snapshot_json,
            })?;

            repos.push(RepoGroup {
                id: cand.id,
                common_git_dir,
                name: cand.name,
                root_path: cand.root_path,
                root_id: cand.root_id,
                worktrees,
                missing_on_disk: cand.missing_on_disk,
            });
        }

        repos.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.root_path.cmp(&b.root_path)));

        Ok(WorkspaceSnapshot {
            roots,
            repos,
            default_editor_id,
            scanned_at,
        })
    }

    /// Re-queries a single worktree incrementally (used by live `FsWatcher` events per `NFR-002`)
    /// and updates its parent repository's cached `snapshot_json` in SQLite.
    pub async fn refresh_single_worktree(
        &self,
        worktree_path: &Path,
    ) -> AppResult<Option<WorktreeSummary>> {
        let store = self.open_store()?;
        let canon_wt = canonicalize_best_effort(worktree_path);
        let wt_str = canon_wt.display().to_string();
        let stored_repos = store.list_repos()?;
        let note_counts = collect_note_counts(&store);

        let mut matched_repo: Option<(StoredRepo, Vec<WorktreeSummary>, usize)> = None;
        for repo in stored_repos {
            let wts: Vec<WorktreeSummary> = repo
                .snapshot_json
                .as_deref()
                .and_then(|j| serde_json::from_str::<Vec<WorktreeSummary>>(j).ok())
                .unwrap_or_default();
            if let Some(idx) = wts
                .iter()
                .position(|w| canonical_path_string(Path::new(&w.path)) == wt_str)
            {
                matched_repo = Some((repo, wts, idx));
                break;
            }
            if canonical_path_string(Path::new(&repo.root_path)) == wt_str {
                matched_repo = Some((repo, wts, usize::MAX));
                break;
            }
        }

        let Some((mut repo, mut cached_wts, existing_idx)) = matched_repo else {
            return Ok(None);
        };

        let is_main = if existing_idx < cached_wts.len() {
            cached_wts[existing_idx].is_main
        } else {
            canonical_path_string(Path::new(&repo.root_path)) == wt_str
        };
        let wt_id = if existing_idx < cached_wts.len() {
            cached_wts[existing_idx].id.clone()
        } else {
            sha256_short_id(&wt_str)
        };
        let wt_name = dir_basename(&canon_wt, &repo.name);

        let target = WorktreeQueryTarget {
            repo_id: repo.id.clone(),
            repo_common_git_dir: repo.common_git_dir.clone(),
            repo_name: repo.name.clone(),
            worktree_id: wt_id,
            worktree_name: wt_name,
            path: canon_wt.clone(),
            is_main,
            missing_on_disk: !canon_wt.exists(),
            branch_hint: None,
            head_short_hint: None,
            detached_hint: false,
        };
        let notes = note_counts_for(&note_counts, &repo.common_git_dir, &wt_str);
        let updated = query_worktree_summary(&self.executor, &self.volume_checker, &target, notes).await?;

        if existing_idx < cached_wts.len() {
            cached_wts[existing_idx] = updated.clone();
        } else {
            cached_wts.push(updated.clone());
        }
        cached_wts.sort_by(|a, b| b.is_main.cmp(&a.is_main).then_with(|| a.name.cmp(&b.name)));

        repo.last_scanned_at = now_rfc3339();
        repo.missing_on_disk = !Path::new(&repo.root_path).exists();
        repo.snapshot_json = serde_json::to_string(&cached_wts).ok();
        store.upsert_repo(&repo)?;

        Ok(Some(updated))
    }

    pub async fn add_workspace_root(
        &self,
        raw_path: &str,
        label: Option<String>,
    ) -> AppResult<WorkspaceSnapshot> {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                "Workspace root path cannot be empty",
            ));
        }

        let input_path = PathBuf::from(trimmed);
        if !input_path.exists() {
            return Err(AppError::new(
                AppErrorCode::RepoMissing,
                format!("Workspace root path does not exist: {trimmed}"),
            ));
        }
        if !input_path.is_dir() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("Workspace root path is not a directory: {trimmed}"),
            ));
        }

        let canon = canonicalize_best_effort(&input_path);
        self.register_root(&canon, label)?;
        self.scan_workspace().await
    }

    pub(super) fn register_root(&self, canon: &Path, label: Option<String>) -> AppResult<String> {
        let canon_str = canon.display().to_string();
        let resolved_label = label
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .unwrap_or_else(|| dir_basename(canon, &canon_str));

        let store = self.open_store()?;
        let existing_id = store
            .list_workspaces()?
            .into_iter()
            .find(|w| canonical_path_string(Path::new(&w.path)) == canon_str)
            .map(|w| w.id);

        let root = WorkspaceRoot {
            id: existing_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            path: canon_str,
            label: resolved_label,
            added_at: now_rfc3339(),
        };
        store.upsert_workspace(&root)?;
        Ok(root.id)
    }

    pub async fn remove_workspace_root(&self, root_id: &str) -> AppResult<WorkspaceSnapshot> {
        let store = self.open_store()?;
        let repos = store.list_repos()?;
        for repo in repos {
            if repo.root_id.as_deref() == Some(root_id) {
                let _ = store.delete_repo(&repo.id);
            }
        }
        store.delete_workspace(root_id)?;
        self.scan_workspace().await
    }

    pub async fn add_repo_path(&self, raw_path: &str) -> AppResult<WorkspaceSnapshot> {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                "Repository path cannot be empty",
            ));
        }

        let input_path = PathBuf::from(trimmed);
        if !input_path.exists() {
            return Err(AppError::new(
                AppErrorCode::RepoMissing,
                format!("Repository path does not exist: {trimmed}"),
            ));
        }
        if !input_path.is_dir() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("Repository path is not a directory: {trimmed}"),
            ));
        }

        let canon = canonicalize_best_effort(&input_path);
        let (common_git_dir, main_root) = self.resolve_repo_identity(&canon).await?;
        self.register_identity(&common_git_dir, &main_root)?;
        self.scan_workspace().await
    }

    pub(super) fn register_identity(&self, common_git_dir: &Path, main_root: &Path) -> AppResult<String> {
        let common_str = common_git_dir.display().to_string();
        let main_root_str = main_root.display().to_string();
        let name = dir_basename(main_root, "repo");

        let store = self.open_store()?;
        remove_from_excluded(&store, &common_str)?;

        let existing = store.get_repo_by_common_git_dir(&common_str)?;
        let repo_id = existing
            .as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| sha256_short_id(&common_str));
        let root_id = existing.as_ref().and_then(|r| r.root_id.clone());

        store.upsert_repo(&StoredRepo {
            id: repo_id.clone(),
            common_git_dir: common_str,
            name,
            root_path: main_root_str,
            root_id,
            missing_on_disk: false,
            last_scanned_at: now_rfc3339(),
            snapshot_json: existing.and_then(|r| r.snapshot_json),
        })?;
        Ok(repo_id)
    }

    pub async fn remove_repo(&self, repo_id: &str) -> AppResult<WorkspaceSnapshot> {
        let store = self.open_store()?;
        if let Some(repo) = store.get_repo(repo_id)? {
            // If this repo lives under a registered workspace root and still exists on disk,
            // record an exclusion so subsequent scans do not immediately re-discover it.
            if repo.root_id.is_some() && !repo.missing_on_disk {
                add_to_excluded(&store, &repo.common_git_dir)?;
            }
            store.delete_repo(repo_id)?;
        }
        self.scan_workspace().await
    }

    /// Relocates a moved repository atomically in SQLite via `ReviewStore::relocate_repo`,
    /// preserving 100% of `viewed_states` and `annotations` (`DR-002`, `DR-003`).
    pub async fn relocate_repo(
        &self,
        repo_id: &str,
        new_path: &str,
    ) -> AppResult<WorkspaceSnapshot> {
        let trimmed = new_path.trim();
        if trimmed.is_empty() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                "New repository path cannot be empty",
            ));
        }
        let target_dir = PathBuf::from(trimmed);
        if !target_dir.exists() {
            return Err(AppError::new(
                AppErrorCode::RepoMissing,
                format!("New repository path does not exist: {trimmed}"),
            ));
        }
        if !target_dir.is_dir() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("New repository path is not a directory: {trimmed}"),
            ));
        }

        let store = self.open_store()?;
        let old_repo = store.get_repo(repo_id)?.ok_or_else(|| {
            AppError::new(
                AppErrorCode::RepoMissing,
                format!("Unknown repository id '{repo_id}'"),
            )
        })?;

        let canon_target = canonicalize_best_effort(&target_dir);
        let (new_common_git_dir, new_main_root) = self.resolve_repo_identity(&canon_target).await?;
        let new_common_str = new_common_git_dir.display().to_string();
        let new_root_str = new_main_root.display().to_string();
        let new_name = dir_basename(&new_main_root, &old_repo.name);

        remove_from_excluded(&store, &new_common_str)?;

        if old_repo.common_git_dir == new_common_str && old_repo.root_path == new_root_str {
            store.mark_repo_missing(&old_repo.common_git_dir, false)?;
        } else {
            store.relocate_repo(
                &old_repo.common_git_dir,
                &new_common_str,
                &old_repo.root_path,
                &new_root_str,
            )?;
        }

        // Keep repository display name synchronized with relocated directory name.
        if let Some(mut updated_repo) = store.get_repo(repo_id)? {
            if updated_repo.name != new_name {
                updated_repo.name = new_name;
                store.upsert_repo(&updated_repo)?;
            }
        }

        self.scan_workspace().await
    }

    pub fn set_default_editor(&self, editor_id: &str) -> AppResult<()> {
        let store = self.open_store()?;
        let trimmed = editor_id.trim();
        if trimmed.is_empty() {
            let _ = store.delete_preference(crate::store::PREF_DEFAULT_EDITOR_ID)?;
        } else {
            store.set_default_editor_id(trimmed)?;
        }
        Ok(())
    }

    pub(super) async fn resolve_repo_identity(&self, path: &Path) -> AppResult<(PathBuf, PathBuf)> {
        let toplevel_out = self
            .executor
            .run_read(path, &["rev-parse", "--show-toplevel"])
            .await
            .map_err(|e| {
                AppError::new(
                    AppErrorCode::InvalidPath,
                    format!(
                        "'{}' is not a valid Git repository: {}",
                        path.display(),
                        e.message
                    ),
                )
            })?;
        let toplevel_raw = toplevel_out.stdout_lossy().trim().to_string();
        if toplevel_raw.is_empty() {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("'{}' is not inside a Git working tree", path.display()),
            ));
        }
        let toplevel = canonicalize_best_effort(Path::new(&toplevel_raw));
        let common_git_dir = self.executor.resolve_common_git_dir(&toplevel).await?;
        let main_root = match list_worktrees(&self.executor, &toplevel).await {
            Ok(wts) => wts
                .into_iter()
                .find(|w| w.is_main && !w.bare)
                .map(|w| canonicalize_best_effort(&w.path))
                .unwrap_or_else(|| toplevel.clone()),
            Err(_) => toplevel,
        };
        Ok((common_git_dir, main_root))
    }
}

// -----------------------------------------------------------------------------
// Module-level shared FsWatcher coordinator emitting `"worktree-changed"` events
// -----------------------------------------------------------------------------

struct ActiveWorkspaceWatcher {
    db_path: PathBuf,
    watcher: Arc<FsWatcher>,
    registered_paths: HashSet<PathBuf>,
    listener_task: JoinHandle<()>,
}

static WORKSPACE_WATCHER: OnceLock<StdMutex<Option<ActiveWorkspaceWatcher>>> = OnceLock::new();

fn watcher_slot() -> &'static StdMutex<Option<ActiveWorkspaceWatcher>> {
    WORKSPACE_WATCHER.get_or_init(|| StdMutex::new(None))
}

/// Synchronizes the module-level shared `FsWatcher` registry with all existing worktrees in
/// `snapshot`, attaching local APFS worktrees, skipping non-local volumes, updating
/// `state.set_watched_count(...)`, and emitting `"worktree-changed"` events (`FR-009`, `NFR-002`).
pub fn sync_global_workspace_watcher(
    app: &AppHandle,
    state: &AppState,
    snapshot: &WorkspaceSnapshot,
) -> AppResult<usize> {
    let desired: HashSet<PathBuf> = snapshot
        .repos
        .iter()
        .flat_map(|repo| repo.worktrees.iter())
        .filter(|wt| !wt.missing_on_disk)
        .map(|wt| canonicalize_best_effort(Path::new(&wt.path)))
        .filter(|p| p.exists())
        .collect();

    let mut guard = watcher_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let needs_init = match guard.as_ref() {
        Some(active) => active.db_path != state.db_path || active.listener_task.is_finished(),
        None => true,
    };

    if needs_init {
        if let Some(prev) = guard.take() {
            prev.listener_task.abort();
        }
        let watcher = Arc::new(FsWatcher::with_config(
            DEFAULT_DEBOUNCE_WINDOW,
            default_volume_checker(),
            Some(Arc::clone(&state.diagnostics)),
        )?);
        let mut rx = watcher.subscribe();
        let app_handle = app.clone();
        let registry =
            WorkspaceRegistry::new(state.db_path.clone(), Some(Arc::clone(&state.diagnostics)))
                .with_executor(state.git_executor());

        let listener_task = tokio::spawn(async move {
            loop {
                let event = match rx.recv().await {
                    Ok(ev) => ev,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let payload = WorktreeChangedEvent {
                            worktree_path: String::new(),
                            is_overflow_rescan: true,
                            worktree: None,
                        };
                        let _ = app_handle.emit("worktree-changed", &payload);
                        continue;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };

                match event {
                    WorktreeWatchEvent::Changed { worktree_path, .. } => {
                        let updated = registry
                            .refresh_single_worktree(&worktree_path)
                            .await
                            .ok()
                            .flatten();
                        let payload = WorktreeChangedEvent {
                            worktree_path: worktree_path.display().to_string(),
                            is_overflow_rescan: false,
                            worktree: updated,
                        };
                        let _ = app_handle.emit("worktree-changed", &payload);
                    }
                    WorktreeWatchEvent::RescanWorktree { worktree_path, .. } => {
                        let updated = registry
                            .refresh_single_worktree(&worktree_path)
                            .await
                            .ok()
                            .flatten();
                        let payload = WorktreeChangedEvent {
                            worktree_path: worktree_path.display().to_string(),
                            is_overflow_rescan: true,
                            worktree: updated,
                        };
                        let _ = app_handle.emit("worktree-changed", &payload);
                    }
                    WorktreeWatchEvent::RescanAll { .. } => {
                        let payload = WorktreeChangedEvent {
                            worktree_path: String::new(),
                            is_overflow_rescan: true,
                            worktree: None,
                        };
                        let _ = app_handle.emit("worktree-changed", &payload);
                    }
                }
            }
        });

        *guard = Some(ActiveWorkspaceWatcher {
            db_path: state.db_path.clone(),
            watcher,
            registered_paths: HashSet::new(),
            listener_task,
        });
    }

    let active = guard.as_mut().expect("watcher initialized");

    let to_remove: Vec<PathBuf> = active
        .registered_paths
        .difference(&desired)
        .cloned()
        .collect();
    for path in to_remove {
        let _ = active.watcher.unregister_worktree(&path);
        active.registered_paths.remove(&path);
    }

    let to_add: Vec<PathBuf> = desired
        .difference(&active.registered_paths)
        .cloned()
        .collect();
    for path in to_add {
        match active.watcher.register_worktree(&path) {
            Ok(_) => {
                active.registered_paths.insert(path);
            }
            Err(err) => {
                state.diagnostics.log_warn(
                    "workspace_watcher",
                    &format!("Unable to register watcher for {}: {}", path.display(), err.message),
                );
            }
        }
    }

    let watched_count = active.watcher.watched_count();
    state.set_watched_count(watched_count);
    Ok(watched_count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::types::ConflictKind;
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    #[tokio::test]
    async fn detect_conflict_state_strips_hash_comment_lines_from_merge_msg_fr019() {
        let base = std::env::temp_dir().join(format!(
            "wa-diff-reg-merge-msg-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&base).expect("mkdir");
        let repo = base.join("repo");
        fs::create_dir_all(&repo).expect("mkdir repo");

        let run_git = |args: &[&str]| {
            let out = Command::new("git")
                .args(args)
                .current_dir(&repo)
                .output()
                .expect("git");
            assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
        };

        run_git(&["init", "-b", "main"]);
        run_git(&["config", "user.name", "Tester"]);
        run_git(&["config", "user.email", "tester@example.local"]);
        fs::write(repo.join("conflict.txt"), "base\n").unwrap();
        run_git(&["add", "."]);
        run_git(&["commit", "-m", "base"]);

        run_git(&["switch", "-c", "feature"]);
        fs::write(repo.join("conflict.txt"), "feature\n").unwrap();
        run_git(&["commit", "-am", "feature change"]);

        run_git(&["switch", "main"]);
        fs::write(repo.join("conflict.txt"), "main\n").unwrap();
        run_git(&["commit", "-am", "main change"]);

        // Produce a real Git merge conflict so Git writes MERGE_HEAD and MERGE_MSG with `# Conflicts:` lines.
        let merge_out = Command::new("git")
            .args(["merge", "feature"])
            .current_dir(&repo)
            .output()
            .expect("git merge");
        assert!(!merge_out.status.success(), "expected merge conflict");

        let raw_merge_msg = fs::read_to_string(repo.join(".git/MERGE_MSG")).expect("read MERGE_MSG");
        assert!(
            raw_merge_msg.contains("# Conflicts:"),
            "expected Git to write # Conflicts comment in raw MERGE_MSG: {raw_merge_msg}"
        );

        let executor = GitExecutor::new();
        let state = detect_conflict_state(&executor, &repo, &["conflict.txt".to_string()]).await;
        assert_eq!(state.kind, ConflictKind::Merge);
        let prepared = state.prepared_message.expect("prepared_message present");
        assert!(
            prepared.contains("Merge branch 'feature'"),
            "expected merge subject in prepared_message: {prepared}"
        );
        assert!(
            !prepared.lines().any(|line| line.trim_start().starts_with('#')),
            "prepared_message must strip Git '#' comment lines (FR-019): {prepared}"
        );

        let _ = fs::remove_dir_all(&base);
    }
}
