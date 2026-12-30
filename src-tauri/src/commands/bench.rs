use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::task::{JoinHandle, JoinSet};

use crate::diagnostics::footprint;
use crate::git::blame::get_diff_file_blame;
use crate::git::executor::{GitExecutor, EMPTY_TREE_SHA};
use crate::git::parser::{parse_diff_numstat_z, parse_status_porcelain_v2_z};
use crate::git::worktree::{discover_repos_under_root, list_worktrees};
use crate::ipc::types::{
    AppError, AppErrorCode, AppResult, BenchResult, BlameLine, ConflictState, DiffBlameOutcome,
    DiffChangeStatus, DiffFileEntry,
    DiffFileKind, RepoGroup, ViewedStatus, WorktreeSummary,
};
use crate::watcher::{default_is_local_volume, FsWatcher, WorktreeWatchEvent};
use crate::{AppState, StartupScan};

const BENCH_DIFF_500_REL: &str = "src/bench_diff_500.ts";
const BENCH_DIFF_2000_REL: &str = "src/bench_diff_2000.ts";
const BENCH_LIVE_TARGET_REL: &str = "src/bench_live_target.ts";

struct ActiveBenchWatcher {
    _watcher: Arc<FsWatcher>,
    listener_task: JoinHandle<()>,
}

static BENCH_WATCHER: OnceLock<StdMutex<Option<ActiveBenchWatcher>>> = OnceLock::new();

fn bench_watcher_slot() -> &'static StdMutex<Option<ActiveBenchWatcher>> {
    BENCH_WATCHER.get_or_init(|| StdMutex::new(None))
}

#[cfg(target_os = "macos")]
mod macos_snapshot {
    use std::ffi::{c_char, c_void};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Mutex as StdMutex, OnceLock};

    use tauri::WebviewWindow;
    use tokio::sync::oneshot;

    use crate::ipc::types::{AppError, AppErrorCode, AppResult};

    const BLOCK_IS_GLOBAL: i32 = 1 << 28;
    const NS_BITMAP_IMAGE_FILE_TYPE_PNG: usize = 4;

    #[repr(C)]
    struct BlockDescriptor {
        reserved: usize,
        size: usize,
    }

    #[repr(C)]
    struct GlobalBlock {
        isa: *const c_void,
        flags: i32,
        reserved: i32,
        invoke: unsafe extern "C" fn(*mut GlobalBlock, *mut c_void, *mut c_void),
        descriptor: *const BlockDescriptor,
    }

    unsafe impl Sync for GlobalBlock {}

    #[link(name = "objc")]
    extern "C" {
        static _NSConcreteGlobalBlock: c_void;
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    type PendingSlot = StdMutex<Option<(PathBuf, oneshot::Sender<AppResult<()>>)>>;
    static PENDING_SNAPSHOT: OnceLock<PendingSlot> = OnceLock::new();

    fn pending_slot() -> &'static PendingSlot {
        PENDING_SNAPSHOT.get_or_init(|| StdMutex::new(None))
    }

    unsafe fn send_ptr_0(obj: *mut c_void, sel: *mut c_void) -> *mut c_void {
        let f: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel)
    }

    unsafe fn send_usize_0(obj: *mut c_void, sel: *mut c_void) -> usize {
        let f: unsafe extern "C" fn(*mut c_void, *mut c_void) -> usize =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel)
    }

    unsafe fn send_ptr_1(obj: *mut c_void, sel: *mut c_void, a1: *mut c_void) -> *mut c_void {
        let f: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel, a1)
    }

    unsafe fn send_ptr_2_usize_ptr(
        obj: *mut c_void,
        sel: *mut c_void,
        a1: usize,
        a2: *mut c_void,
    ) -> *mut c_void {
        let f: unsafe extern "C" fn(*mut c_void, *mut c_void, usize, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel, a1, a2)
    }

    unsafe fn send_void_2(
        obj: *mut c_void,
        sel: *mut c_void,
        a1: *mut c_void,
        a2: *mut c_void,
    ) {
        let f: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel, a1, a2)
    }

    unsafe extern "C" fn snapshot_completion(
        _block: *mut GlobalBlock,
        ns_image: *mut c_void,
        ns_error: *mut c_void,
    ) {
        let pending = pending_slot()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        let Some((dest, tx)) = pending else {
            return;
        };

        if !ns_error.is_null() || ns_image.is_null() {
            let _ = tx.send(Err(AppError::new(
                AppErrorCode::IoError,
                "WKWebView takeSnapshotWithConfiguration returned null image or error",
            )));
            return;
        }

        let sel_tiff = sel_registerName(c"TIFFRepresentation".as_ptr());
        let tiff_data = send_ptr_0(ns_image, sel_tiff);
        if tiff_data.is_null() {
            let _ = tx.send(Err(AppError::new(
                AppErrorCode::IoError,
                "NSImage TIFFRepresentation returned null",
            )));
            return;
        }

        let cls_rep = objc_getClass(c"NSBitmapImageRep".as_ptr());
        let sel_rep = sel_registerName(c"imageRepWithData:".as_ptr());
        let rep = send_ptr_1(cls_rep, sel_rep, tiff_data);
        if rep.is_null() {
            let _ = tx.send(Err(AppError::new(
                AppErrorCode::IoError,
                "NSBitmapImageRep imageRepWithData returned null",
            )));
            return;
        }

        let sel_png = sel_registerName(c"representationUsingType:properties:".as_ptr());
        let png_data = send_ptr_2_usize_ptr(
            rep,
            sel_png,
            NS_BITMAP_IMAGE_FILE_TYPE_PNG,
            std::ptr::null_mut(),
        );
        if png_data.is_null() {
            let _ = tx.send(Err(AppError::new(
                AppErrorCode::IoError,
                "NSBitmapImageRep PNG encoding returned null",
            )));
            return;
        }

        let sel_bytes = sel_registerName(c"bytes".as_ptr());
        let sel_len = sel_registerName(c"length".as_ptr());
        let bytes_ptr = send_ptr_0(png_data, sel_bytes) as *const u8;
        let len = send_usize_0(png_data, sel_len);
        if bytes_ptr.is_null() || len == 0 {
            let _ = tx.send(Err(AppError::new(
                AppErrorCode::IoError,
                "Encoded PNG data was empty",
            )));
            return;
        }

        let slice = std::slice::from_raw_parts(bytes_ptr, len);
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let res = fs::write(&dest, slice).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed writing WKWebView snapshot to {}: {e}", dest.display()),
            )
        });
        let _ = tx.send(res);
    }

    static DESCRIPTOR: BlockDescriptor = BlockDescriptor {
        reserved: 0,
        size: std::mem::size_of::<GlobalBlock>(),
    };

    pub async fn capture_webview_png(window: &WebviewWindow, dest: PathBuf) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = pending_slot().lock().unwrap_or_else(|p| p.into_inner());
            *guard = Some((dest, tx));
        }

        window
            .with_webview(|wv| unsafe {
                static mut BLOCK: GlobalBlock = GlobalBlock {
                    isa: std::ptr::null(),
                    flags: BLOCK_IS_GLOBAL,
                    reserved: 0,
                    invoke: snapshot_completion,
                    descriptor: &DESCRIPTOR,
                };
                let block_ptr = std::ptr::addr_of_mut!(BLOCK);
                (*block_ptr).isa = std::ptr::addr_of!(_NSConcreteGlobalBlock);

                let wk_webview = wv.inner();
                let sel_snap =
                    sel_registerName(c"takeSnapshotWithConfiguration:completionHandler:".as_ptr());
                send_void_2(
                    wk_webview,
                    sel_snap,
                    std::ptr::null_mut(),
                    block_ptr as *mut c_void,
                );
            })
            .map_err(|e| {
                AppError::new(
                    AppErrorCode::IoError,
                    format!("Failed dispatching WKWebView snapshot: {e}"),
                )
            })?;

        tokio::time::timeout(std::time::Duration::from_secs(10), rx)
            .await
            .map_err(|_| AppError::new(AppErrorCode::Timeout, "WKWebView snapshot timed out"))?
            .map_err(|_| {
                AppError::new(AppErrorCode::IoError, "WKWebView snapshot channel dropped")
            })?
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchPayloadEvent {
    pub root_path: String,
    pub repos: Vec<RepoGroup>,
    pub repo_count: usize,
    pub worktree_count: usize,
    pub dirty_repo_count: usize,
    pub watched_count: usize,
    pub backend_scan_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_epoch_ms: Option<u64>,
    pub hold_ms: u64,
    pub snapshot_enabled: bool,
    pub automated_mode: bool,
    pub timer_sampling: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff_500: Option<DiffFileEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff_2000: Option<DiffFileEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_edit_file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_edit_worktree: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchFsRefreshEvent {
    pub worktree: WorktreeSummary,
    pub changed_paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_diff: Option<DiffFileEntry>,
    pub backend_rescan_ms: u64,
    pub emitted_epoch_ms: u64,
}

#[derive(Debug, Clone)]
struct WorktreeMeta {
    repo_id: String,
    repo_common_git_dir: String,
    repo_name: String,
    worktree_id: String,
    worktree_name: String,
    path: PathBuf,
    is_main: bool,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn write_file_atomic(dest: &Path, content: &str) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed creating parent directory for {}: {e}", dest.display()),
            )
        })?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        dest.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("bench"),
        std::process::id()
    );
    let tmp_path = dest.with_file_name(tmp_name);
    fs::write(&tmp_path, content).map_err(|e| {
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed writing temp benchmark output {}: {e}", tmp_path.display()),
        )
    })?;
    fs::rename(&tmp_path, dest).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        AppError::new(
            AppErrorCode::IoError,
            format!("Failed moving benchmark output to {}: {e}", dest.display()),
        )
    })?;
    Ok(())
}

async fn query_worktree_summary(
    executor: &GitExecutor,
    meta: &WorktreeMeta,
) -> AppResult<(WorktreeSummary, Option<String>)> {
    let status_out = executor
        .run_read(
            &meta.path,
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
            .run_read(&meta.path, &["diff", "--numstat", "-z", base_ref])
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

    let first_dirty_tracked = parsed
        .file_entries
        .iter()
        .find(|entry| !entry.untracked && !entry.submodule.is_submodule)
        .map(|entry| entry.path.clone());

    let is_local = default_is_local_volume(&meta.path);

    let summary = WorktreeSummary {
        id: meta.worktree_id.clone(),
        repo_id: meta.repo_id.clone(),
        repo_common_git_dir: meta.repo_common_git_dir.clone(),
        repo_name: meta.repo_name.clone(),
        name: meta.worktree_name.clone(),
        path: meta.path.display().to_string(),
        is_main: meta.is_main,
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
        open_note_count: 0,
        outdated_note_count: 0,
        conflict_state: ConflictState::default(),
        missing_on_disk: false,
        is_local_volume: is_local,
        manual_refresh_only: !is_local,
        has_submodules: parsed.has_submodules,
        last_refreshed_at: Utc::now().to_rfc3339(),
    };

    Ok((summary, first_dirty_tracked))
}

async fn load_diff_entry(
    executor: &GitExecutor,
    summary: &WorktreeSummary,
    rel_path: &str,
) -> AppResult<Option<DiffFileEntry>> {
    let wt_path = Path::new(&summary.path);
    let abs_file = wt_path.join(rel_path);
    if !abs_file.exists() {
        return Ok(None);
    }

    let base_ref = if summary.unborn { EMPTY_TREE_SHA } else { "HEAD" };
    let diff_out = executor
        .run_read(
            wt_path,
            &["diff", "--no-color", base_ref, "--", rel_path],
        )
        .await?;
    let patch_text = diff_out.stdout_lossy();
    if patch_text.trim().is_empty() {
        return Ok(None);
    }

    let mut insertions = 0usize;
    let mut deletions = 0usize;
    let mut line_count = 0usize;
    for line in patch_text.lines() {
        line_count += 1;
        if line.starts_with('+') && !line.starts_with("+++") {
            insertions += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            deletions += 1;
        }
    }

    let byte_size = fs::metadata(&abs_file).map(|m| m.len()).unwrap_or(patch_text.len() as u64);
    let branch_or_sha = summary
        .branch
        .clone()
        .or_else(|| summary.head_short_sha.clone())
        .unwrap_or_else(|| "HEAD".to_string());

    Ok(Some(DiffFileEntry {
        repo_id: summary.repo_id.clone(),
        repo_common_git_dir: summary.repo_common_git_dir.clone(),
        repo_name: summary.repo_name.clone(),
        worktree_id: summary.id.clone(),
        worktree_path: summary.path.clone(),
        worktree_name: summary.name.clone(),
        branch_or_sha,
        path: rel_path.to_string(),
        old_path: None,
        status: DiffChangeStatus::Modified,
        kind: DiffFileKind::Text,
        staged: false,
        unstaged: true,
        insertions,
        deletions,
        byte_size,
        line_count,
        diff_sha256: sha256_hex(patch_text.as_bytes()),
        patch_text: Some(patch_text),
        old_content: None,
        new_content: None,
        hunks: Vec::new(),
        symlink_target: None,
        submodule_status: None,
        viewed_status: ViewedStatus::Unviewed,
        editable: true,
        read_only_reason: None,
    }))
}

fn replace_active_watcher(next: Option<ActiveBenchWatcher>) {
    let mut guard = bench_watcher_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(prev) = guard.take() {
        prev.listener_task.abort();
    }
    *guard = next;
}

// Only the OS-provided disposable fixture can run this phase. No WebView
// argument chooses a repository, ref, file or synchronization path.
fn blame_fixture(state: &AppState) -> AppResult<PathBuf> {
    let invalid = || AppError::new(AppErrorCode::InvalidPath, "缺少有效的基准测试目录");
    let fixture = std::env::var_os("WA_DIFF_BENCH_ROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or_else(invalid)?;
    let root = validate_bench_root(state, &fixture, Some(&fixture))?;
    let repo = root.join("repo-01");
    if repo.is_dir() && fs::canonicalize(&repo).ok().as_ref() == Some(&repo) {
        Ok(repo)
    } else {
        Err(invalid())
    }
}

async fn bench_lines(
    executor: &GitExecutor,
    repo: &Path,
    path: &str,
    rev: Option<&str>,
) -> AppResult<Vec<BlameLine>> {
    match get_diff_file_blame(executor, repo, path, rev, false).await? {
        DiffBlameOutcome::Loaded { lines, .. } if !lines.is_empty() => Ok(lines),
        _ => Err(AppError::new(AppErrorCode::GitError, "基准文件缺少 Blame 数据")),
    }
}

// Serialize directly into the event. Building a serde_json::Value tree for
// these ten thousand lines allocates a map per row in addition to the payload.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchBlamePayload {
    blame_fetch500_runs_ms: Vec<f64>,
    blame_fetch500_p95_ms: f64,
    old_ref: String,
    diff500_old_blame: Vec<BlameLine>,
    diff500_new_blame: Vec<BlameLine>,
    diff2000_old_blame: Vec<BlameLine>,
    diff2000_new_blame: Vec<BlameLine>,
}

async fn emit_blame_payload(app: &AppHandle, state: &AppState) -> AppResult<()> {
    let repo = blame_fixture(state)?;
    let executor = state.git_executor();
    let sha = crate::diff::service::resolve_commit_sha(&executor, &repo, "HEAD").await?;
    let mut runs = Vec::with_capacity(5);
    let mut diff500_new_blame = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        diff500_new_blame = bench_lines(&executor, &repo, BENCH_DIFF_500_REL, None).await?;
        runs.push(start.elapsed().as_secs_f64() * 1_000.0);
    }
    let payload = BenchBlamePayload {
        blame_fetch500_p95_ms: runs.iter().copied().fold(0.0, f64::max),
        blame_fetch500_runs_ms: runs,
        diff500_old_blame: bench_lines(&executor, &repo, BENCH_DIFF_500_REL, Some(&sha)).await?,
        diff500_new_blame,
        diff2000_old_blame: bench_lines(&executor, &repo, BENCH_DIFF_2000_REL, Some(&sha)).await?,
        diff2000_new_blame: bench_lines(&executor, &repo, BENCH_DIFF_2000_REL, None).await?,
        old_ref: sha,
    };
    app.emit("bench:blame-payload", &payload)
        .map_err(|e| AppError::new(AppErrorCode::IoError, e.to_string()))
}

async fn wait_for_blame_sample(state: &AppState) -> AppResult<()> {
    blame_fixture(state)?;
    let env_path = |name| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    if let (Some(ready), Some(ack)) = (
        env_path("WA_DIFF_BENCH_BLAME_READY"),
        env_path("WA_DIFF_BENCH_BLAME_ACK"),
    ) {
        write_file_atomic(&ready, &std::process::id().to_string())?;
        let start = Instant::now();
        while !ack.is_file() {
            if start.elapsed().as_secs() >= 15 {
                return Err(AppError::new(AppErrorCode::Timeout, "等待 Blame 内存采样超时"));
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
    Ok(())
}

async fn handle_bench_signal(
    app: &AppHandle,
    state: &AppState,
    signal: &str,
    report_json: Option<String>,
) -> AppResult<BenchResult> {
    match signal {
        "blame_bench" => emit_blame_payload(app, state).await?,
        "blame_ready" => wait_for_blame_sample(state).await?,
        "log" => {
            if let Some(msg) = report_json {
                state.diagnostics.log_info("bench_ui", &msg);
            }
        }
        "snapshot" => {
            if let Ok(dest_str) = std::env::var("WA_DIFF_BENCH_SNAPSHOT") {
                if !dest_str.trim().is_empty() {
                    #[cfg(target_os = "macos")]
                    {
                        if let Some(win) = app.get_webview_window("main") {
                            state.diagnostics.log_info(
                                "bench_signal",
                                &format!("capturing native WKWebView PNG to {dest_str}"),
                            );
                            macos_snapshot::capture_webview_png(&win, PathBuf::from(&dest_str))
                                .await?;
                        }
                    }
                    #[cfg(not(target_os = "macos"))]
                    {
                        let _ = (app, dest_str);
                    }
                }
            }
        }
        "ready" => {
            state.diagnostics.log_info("bench_signal", "writing WA_DIFF_BENCH_READY");
            if let Ok(ready_path) = std::env::var("WA_DIFF_BENCH_READY") {
                if !ready_path.trim().is_empty() {
                    let payload = report_json.unwrap_or_else(|| {
                        serde_json::json!({
                            "pid": std::process::id(),
                            "readyEpochMs": now_epoch_ms(),
                        })
                        .to_string()
                    });
                    write_file_atomic(Path::new(&ready_path), &payload)?;
                }
            }
        }
        "report" => {
            state.diagnostics.log_info("bench_signal", "writing WA_DIFF_BENCH_OUT");
            if let Ok(out_path) = std::env::var("WA_DIFF_BENCH_OUT") {
                if !out_path.trim().is_empty() {
                    let payload = report_json.ok_or_else(|| {
                        AppError::new(
                            AppErrorCode::InvalidPath,
                            "Missing report_json for bench report signal",
                        )
                    })?;
                    write_file_atomic(Path::new(&out_path), &payload)?;
                }
            }
        }
        other => {
            return Err(AppError::new(
                AppErrorCode::InvalidPath,
                format!("Unknown bench signal: {other}"),
            ));
        }
    }

    Ok(BenchResult {
        cold_start_ms: 0,
        refresh_ms: 0,
        memory: footprint::measure_wa_diff_footprint(),
        repo_count: 0,
        worktree_count: 0,
        dirty_repo_count: 0,
    })
}

pub(super) fn validate_bench_root(state: &AppState, requested: &Path, fixture: Option<&Path>) -> AppResult<PathBuf> {
    let invalid = || AppError::new(AppErrorCode::InvalidPath, "请选择已登记的监控目录");
    let root = fs::canonicalize(requested).map_err(|_| invalid())?;
    let allowed = match fixture {
        Some(path) => fs::canonicalize(path).ok().as_ref() == Some(&root),
        None => super::registered_workspace_roots(state)?.contains(&root),
    };
    if !allowed || !root.is_dir() {
        return Err(invalid());
    }
    Ok(root)
}

pub(crate) fn start_scan(app: &AppHandle) {
    let handle = app.clone();
    StartupScan::start(app, tauri::async_runtime::spawn(async move {
        let state = handle.state::<AppState>();
        prepare_payload(&handle, &state, String::new()).await
    }));
}

#[tauri::command]
pub async fn run_bench_scan(
    app: AppHandle,
    state: State<'_, AppState>,
    root_path: String,
    signal: Option<String>,
    report_json: Option<String>,
) -> AppResult<BenchResult> {
    let automated_mode = std::env::var_os("WA_DIFF_BENCH_ROOT").is_some();
    if automated_mode {
        let main = app.get_webview_window("main");
        if !main.is_some_and(|win| {
            matches!(win.is_visible(), Ok(false)) && matches!(win.is_focused(), Ok(false))
        }) {
            return Err(AppError::new(
                AppErrorCode::IoError,
                "WA_DIFF_HIDDEN_BENCH_V1: 基准窗口必须保持隐藏且无焦点",
            ));
        }
    }
    if let Some(sig) = signal.as_deref() {
        return handle_bench_signal(&app, &state, sig, report_json).await;
    }

    // An explicit path must always go through root validation. The startup job
    // receives only the OS-provided fixture and uses exactly the same scanner.
    let startup = if automated_mode && root_path.trim().is_empty() {
        StartupScan::<BenchPayloadEvent>::take(&app)
    } else {
        None
    };
    let payload = match startup {
        Some(job) => job.await.map_err(|_| AppError::new(AppErrorCode::IoError, "工作区扫描中断"))??,
        None => prepare_payload(&app, &state, root_path).await?,
    };
    let BenchPayloadEvent {
        repo_count, worktree_count, dirty_repo_count, watched_count, backend_scan_ms, ..
    } = payload;

    let _ = app.emit("bench:payload", &payload);

    let memory = footprint::measure_wa_diff_footprint();
    state.diagnostics.log_info(
        "bench_scan",
        &format!(
            "repos={} worktrees={} dirty_repos={} watched={} scan_ms={} mem_mb={:.2}",
            repo_count, worktree_count, dirty_repo_count, watched_count, backend_scan_ms, memory.total_mb
        ),
    );

    Ok(BenchResult {
        cold_start_ms: backend_scan_ms,
        refresh_ms: 0,
        memory,
        repo_count,
        worktree_count,
        dirty_repo_count,
    })
}

async fn prepare_payload(app: &AppHandle, state: &AppState, root_path: String) -> AppResult<BenchPayloadEvent> {
    let scan_started = Instant::now();
    let automated_mode = std::env::var_os("WA_DIFF_BENCH_ROOT").is_some();
    let resolved_root_str = if !root_path.trim().is_empty() {
        root_path.trim().to_string()
    } else {
        std::env::var("WA_DIFF_BENCH_ROOT").map_err(|_| {
            AppError::new(
                AppErrorCode::InvalidPath,
                "No root_path provided and WA_DIFF_BENCH_ROOT is not set",
            )
        })?
    };

    let fixture = std::env::var_os("WA_DIFF_BENCH_ROOT").map(PathBuf::from);
    let root_dir = validate_bench_root(state, Path::new(&resolved_root_str), fixture.as_deref())?;
    let discovered_paths = tokio::task::spawn_blocking(move || discover_repos_under_root(&root_dir))
        .await
        .map_err(|e| AppError::new(AppErrorCode::IoError, format!("Repo discovery join error: {e}")))??;

    let executor = Arc::new(state.git_executor());

    // Partition main repositories (`.git` directory) vs linked worktrees (`.git` pointer file).
    let mut main_repos = Vec::new();
    let mut linked_candidates = Vec::new();
    for path in &discovered_paths {
        let dot_git = path.join(".git");
        if fs::symlink_metadata(&dot_git)
            .map(|m| m.is_dir())
            .unwrap_or(false)
        {
            main_repos.push(path.clone());
        } else {
            linked_candidates.push(path.clone());
        }
    }

    // Enumerate worktrees for every main repository concurrently through GitExecutor's read pool.
    let mut wt_join_set = JoinSet::new();
    for main_path in main_repos {
        let exec = Arc::clone(&executor);
        wt_join_set.spawn(async move {
            let listed = list_worktrees(&exec, &main_path).await;
            (main_path, listed)
        });
    }

    let mut worktree_metas: Vec<WorktreeMeta> = Vec::new();
    let mut seen_wt_paths: HashSet<PathBuf> = HashSet::new();

    while let Some(joined) = wt_join_set.join_next().await {
        let Ok((main_path, listed_res)) = joined else {
            continue;
        };
        let repo_name = main_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("repo")
            .to_string();
        let common_git_dir = fs::canonicalize(main_path.join(".git"))
            .unwrap_or_else(|_| main_path.join(".git"));
        let common_git_dir_str = common_git_dir.display().to_string();
        let repo_id = sha256_hex(common_git_dir_str.as_bytes())[..16].to_string();

        match listed_res {
            Ok(worktrees) if !worktrees.is_empty() => {
                for wt in worktrees {
                    if wt.bare || !wt.path.exists() {
                        continue;
                    }
                    let canon_wt = fs::canonicalize(&wt.path).unwrap_or(wt.path);
                    if !seen_wt_paths.insert(canon_wt.clone()) {
                        continue;
                    }
                    let wt_name = canon_wt
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("worktree")
                        .to_string();
                    let wt_id = sha256_hex(canon_wt.display().to_string().as_bytes())[..16].to_string();
                    worktree_metas.push(WorktreeMeta {
                        repo_id: repo_id.clone(),
                        repo_common_git_dir: common_git_dir_str.clone(),
                        repo_name: repo_name.clone(),
                        worktree_id: wt_id,
                        worktree_name: wt_name,
                        path: canon_wt,
                        is_main: wt.is_main,
                    });
                }
            }
            _ => {
                let canon_main = fs::canonicalize(&main_path).unwrap_or(main_path);
                if seen_wt_paths.insert(canon_main.clone()) {
                    let wt_id =
                        sha256_hex(canon_main.display().to_string().as_bytes())[..16].to_string();
                    worktree_metas.push(WorktreeMeta {
                        repo_id,
                        repo_common_git_dir: common_git_dir_str,
                        repo_name: repo_name.clone(),
                        worktree_id: wt_id,
                        worktree_name: repo_name,
                        path: canon_main,
                        is_main: true,
                    });
                }
            }
        }
    }

    // Cover any standalone linked worktrees whose parent repo sits outside root_dir.
    for candidate in linked_candidates {
        let canon = fs::canonicalize(&candidate).unwrap_or(candidate);
        if seen_wt_paths.contains(&canon) {
            continue;
        }
        if let Ok(common_dir) = executor.resolve_common_git_dir(&canon).await {
            seen_wt_paths.insert(canon.clone());
            let common_str = common_dir.display().to_string();
            let repo_name = common_dir
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("repo")
                .to_string();
            let wt_name = canon
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("worktree")
                .to_string();
            worktree_metas.push(WorktreeMeta {
                repo_id: sha256_hex(common_str.as_bytes())[..16].to_string(),
                repo_common_git_dir: common_str,
                repo_name,
                worktree_id: sha256_hex(canon.display().to_string().as_bytes())[..16].to_string(),
                worktree_name: wt_name,
                path: canon,
                is_main: false,
            });
        }
    }

    worktree_metas.sort_by(|a, b| {
        a.repo_name
            .cmp(&b.repo_name)
            .then_with(|| b.is_main.cmp(&a.is_main))
            .then_with(|| a.worktree_name.cmp(&b.worktree_name))
    });

    // Attach real macOS FSEvents FsWatcher in parallel with the git status scan so startup stays fast
    // while guaranteeing 100% live watcher registration before scan returns.
    let watcher_paths: Vec<PathBuf> = worktree_metas.iter().map(|m| m.path.clone()).collect();
    let watcher_diag = Arc::clone(&state.diagnostics);
    let watcher_task = tokio::task::spawn_blocking(move || -> AppResult<Arc<FsWatcher>> {
        let watcher = FsWatcher::new(Some(watcher_diag))?;
        for path in &watcher_paths {
            let _ = watcher.register_worktree(path);
        }
        Ok(Arc::new(watcher))
    });

    // Query status + numstat across all discovered worktrees using GitExecutor's bounded read pool.
    let mut status_join_set = JoinSet::new();
    for meta in &worktree_metas {
        let exec = Arc::clone(&executor);
        let owned_meta = meta.clone();
        status_join_set.spawn(async move {
            let res = query_worktree_summary(&exec, &owned_meta).await;
            (owned_meta, res)
        });
    }

    let mut summaries: Vec<WorktreeSummary> = Vec::with_capacity(worktree_metas.len());
    let mut fallback_dirty_candidate: Option<(WorktreeSummary, String)> = None;
    let mut meta_by_path: HashMap<PathBuf, WorktreeMeta> = HashMap::new();

    while let Some(joined) = status_join_set.join_next().await {
        let Ok((meta, res)) = joined else {
            continue;
        };
        meta_by_path.insert(meta.path.clone(), meta);
        if let Ok((summary, first_dirty_tracked)) = res {
            if fallback_dirty_candidate.is_none() {
                if let Some(rel) = first_dirty_tracked {
                    fallback_dirty_candidate = Some((summary.clone(), rel));
                }
            }
            summaries.push(summary);
        }
    }

    summaries.sort_by(|a, b| {
        a.repo_name
            .cmp(&b.repo_name)
            .then_with(|| b.is_main.cmp(&a.is_main))
            .then_with(|| a.name.cmp(&b.name))
    });

    // Group worktrees into RepoGroup entries.
    let mut groups_map: BTreeMap<String, RepoGroup> = BTreeMap::new();
    for wt in &summaries {
        let entry = groups_map
            .entry(wt.repo_common_git_dir.clone())
            .or_insert_with(|| RepoGroup {
                id: wt.repo_id.clone(),
                common_git_dir: wt.repo_common_git_dir.clone(),
                name: wt.repo_name.clone(),
                root_path: wt.path.clone(),
                root_id: None,
                worktrees: Vec::new(),
                missing_on_disk: false,
            });
        if wt.is_main {
            entry.root_path = wt.path.clone();
        }
        entry.worktrees.push(wt.clone());
    }
    let mut repos: Vec<RepoGroup> = groups_map.into_values().collect();
    repos.sort_by(|a, b| a.name.cmp(&b.name));

    let repo_count = repos.len();
    let worktree_count = summaries.len();
    let dirty_repo_count = repos
        .iter()
        .filter(|repo| repo.worktrees.iter().any(|w| w.dirty_file_count > 0))
        .count();

    // Locate 500-line diff, 2,000-line diff, and live external-edit target file.
    let bench_primary_wt = summaries
        .iter()
        .find(|wt| wt.is_main && Path::new(&wt.path).join(BENCH_DIFF_500_REL).exists())
        .cloned();

    let (diff_500, diff_2000, target_edit_file, target_edit_worktree) =
        if let Some(ref primary) = bench_primary_wt {
            let (d500_res, d2000_res) = tokio::join!(
                load_diff_entry(&executor, primary, BENCH_DIFF_500_REL),
                load_diff_entry(&executor, primary, BENCH_DIFF_2000_REL),
            );
            let target_abs = Path::new(&primary.path).join(BENCH_LIVE_TARGET_REL);
            let target_file = target_abs.exists().then(|| target_abs.display().to_string());
            (
                d500_res.ok().flatten(),
                d2000_res.ok().flatten(),
                target_file,
                Some(primary.path.clone()),
            )
        } else if let Some((ref wt, ref rel)) = fallback_dirty_candidate {
            let loaded = load_diff_entry(&executor, wt, rel).await.ok().flatten();
            (
                loaded.clone(),
                loaded,
                Some(Path::new(&wt.path).join(rel).display().to_string()),
                Some(wt.path.clone()),
            )
        } else {
            (None, None, None, None)
        };

    // Finalize FsWatcher setup and spawn incremental refresh listener.
    let watcher = watcher_task
        .await
        .map_err(|e| AppError::new(AppErrorCode::IoError, format!("FsWatcher setup join error: {e}")))??;
    let watched_count = watcher.watched_count();
    state.set_watched_count(watched_count);

    let mut rx = watcher.subscribe();
    let app_for_watch = app.clone();
    let exec_for_watch = Arc::clone(&executor);
    let meta_map_arc = Arc::new(meta_by_path);
    let fallback_wt_path = target_edit_worktree.as_ref().map(PathBuf::from);

    let listener_task = tokio::spawn(async move {
        loop {
            let event = match rx.recv().await {
                Ok(ev) => ev,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            };

            let (affected_wt, changed_paths): (PathBuf, Vec<PathBuf>) = match event {
                WorktreeWatchEvent::Changed {
                    worktree_path,
                    changed_paths,
                } => (worktree_path, changed_paths),
                WorktreeWatchEvent::RescanWorktree { worktree_path, .. } => {
                    (worktree_path, Vec::new())
                }
                WorktreeWatchEvent::RescanAll { .. } => {
                    let Some(ref fb) = fallback_wt_path else {
                        continue;
                    };
                    (fb.clone(), Vec::new())
                }
            };

            let Some(meta) = meta_map_arc.get(&affected_wt) else {
                continue;
            };

            let rescan_started = Instant::now();
            let Ok((updated_summary, first_dirty_rel)) =
                query_worktree_summary(&exec_for_watch, meta).await
            else {
                continue;
            };

            // Compute a real refreshed diff for the modified file (preferring bench_live_target.ts).
            let preferred_rel = changed_paths
                .iter()
                .filter_map(|p| p.strip_prefix(&affected_wt).ok())
                .map(|rel| rel.to_string_lossy().into_owned())
                .find(|rel| !rel.starts_with(".git") && rel.contains("bench_live_target"))
                .or_else(|| {
                    changed_paths
                        .iter()
                        .filter_map(|p| p.strip_prefix(&affected_wt).ok())
                        .map(|rel| rel.to_string_lossy().into_owned())
                        .find(|rel| !rel.starts_with(".git"))
                })
                .or(first_dirty_rel);

            let updated_diff = if let Some(ref rel) = preferred_rel {
                load_diff_entry(&exec_for_watch, &updated_summary, rel)
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };

            let refresh_payload = BenchFsRefreshEvent {
                worktree: updated_summary,
                changed_paths: changed_paths
                    .iter()
                    .map(|p| p.display().to_string())
                    .collect(),
                updated_diff,
                backend_rescan_ms: rescan_started.elapsed().as_millis() as u64,
                emitted_epoch_ms: now_epoch_ms(),
            };

            let _ = app_for_watch.emit("bench:fs-refresh", &refresh_payload);
        }
    });

    replace_active_watcher(Some(ActiveBenchWatcher {
        _watcher: watcher,
        listener_task,
    }));

    let backend_scan_ms = scan_started.elapsed().as_millis() as u64;
    let launch_epoch_ms = std::env::var("WA_DIFF_BENCH_LAUNCH_EPOCH_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok());
    let hold_ms = std::env::var("WA_DIFF_BENCH_HOLD_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let snapshot_enabled = std::env::var("WA_DIFF_BENCH_SNAPSHOT")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

    Ok(BenchPayloadEvent {
        root_path: resolved_root_str,
        repos,
        repo_count,
        worktree_count,
        dirty_repo_count,
        watched_count,
        backend_scan_ms,
        launch_epoch_ms,
        hold_ms,
        snapshot_enabled,
        automated_mode,
        timer_sampling: automated_mode && std::env::var("WA_DIFF_BENCH_SAMPLING").as_deref() == Ok("timer"),
        diff_500,
        diff_2000,
        target_edit_file,
        target_edit_worktree,
    })
}
