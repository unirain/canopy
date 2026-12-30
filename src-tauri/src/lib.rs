pub mod ipc {
    pub mod types;
}

pub mod commands;
pub mod diagnostics;
pub mod diff;
pub mod edit;
pub mod env;
pub mod git;
pub mod os;
pub mod review;
pub mod store;
pub mod watcher;
pub mod workspace;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use diagnostics::DiagnosticsService;
use git::executor::GitExecutor;
use ipc::types::EnvDiagnosticHints;
use tauri::{Emitter, Manager};

pub struct AppState {
    pub diagnostics: Arc<DiagnosticsService>,
    pub db_path: PathBuf,
    pub log_dir: PathBuf,
    pub env_hints: Mutex<EnvDiagnosticHints>,
    pub watched_repo_count: Mutex<usize>,
    git_executor: OnceLock<GitExecutor>,
    intake: workspace::intake::IntakeRegistry,
    push_lease: Mutex<Option<commands::PushLease>>,
}

impl AppState {
    pub fn new_default() -> Self {
        // Only the native fixture launcher can redirect benchmark app data.
        // Leave the user's Git and WebKit environment intact for the cold scan.
        let home = std::env::var_os("WA_DIFF_BENCH_ROOT")
            .and_then(|_| std::env::var_os("WA_DIFF_BENCH_HOME"))
            .filter(|path| !path.is_empty() && std::path::Path::new(path).is_absolute())
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        let app_support = home.join("Library/Application Support/wa-diff");
        let db_path = app_support.join("wa-diff.db");
        let log_dir = home.join("Library/Logs/wa-diff");
        let diagnostics = Arc::new(DiagnosticsService::new(log_dir.clone(), db_path.clone()));
        Self {
            diagnostics,
            db_path,
            log_dir,
            env_hints: Mutex::new(EnvDiagnosticHints::default()),
            watched_repo_count: Mutex::new(0),
            git_executor: OnceLock::new(),
            intake: Default::default(),
            push_lease: Mutex::new(None),
        }
    }

    /// Returns the single process-wide `GitExecutor` shared across all Tauri commands so
    /// the bounded read semaphore (6) and per-`CanonicalCommonGitDir` write mutex serialize
    /// operations consistently across `workspace`, `diff`, `review`, `commit`, `git_ops`,
    /// `graph`, `blame_history`, and `edit` (`IR-001`, `NFR-005`).
    pub fn git_executor(&self) -> GitExecutor {
        self.git_executor
            .get_or_init(|| {
                let env = crate::env::EnvResolver::global();
                self.set_env_hints(env.hints().clone());
                let env_map: HashMap<String, String> = env
                    .vars()
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                // Leave capacity for WebKit and FSEvents when Git also fans out
                // index reads on several linked Worktrees at once.
                GitExecutor::new()
                    .with_max_read_concurrency(6)
                    .with_diagnostics(Arc::clone(&self.diagnostics))
                    .with_env(env_map)
            })
            .clone()
    }

    pub fn watched_count(&self) -> usize {
        self.watched_repo_count.lock().map(|g| *g).unwrap_or(0)
    }

    pub fn set_watched_count(&self, count: usize) {
        if let Ok(mut g) = self.watched_repo_count.lock() {
            *g = count;
        }
    }

    pub fn current_env_hints(&self) -> EnvDiagnosticHints {
        self.env_hints.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn set_env_hints(&self, hints: EnvDiagnosticHints) {
        if let Ok(mut g) = self.env_hints.lock() {
            *g = hints;
        }
    }
}

// Start the first real workspace scan while WebKit loads. Hand off its result once,
// after the webview has subscribed to events. Explicit refreshes always scan anew.
type ScanJob<T> = tauri::async_runtime::JoinHandle<ipc::types::AppResult<T>>;

struct StartupScan<T>(Mutex<Option<ScanJob<T>>>);

impl<T: Send + 'static> StartupScan<T> {
    fn start(app: &tauri::AppHandle, job: ScanJob<T>) {
        app.manage(Self(Mutex::new(Some(job))));
    }

    fn take(app: &tauri::AppHandle) -> Option<ScanJob<T>> {
        app.try_state::<Self>()?.0.lock().ok()?.take()
    }
}

/// Enforces `SEC-004`: blocks arbitrary external URL navigation inside the Tauri WKWebView window.
pub fn is_navigation_allowed(url_str: &str) -> bool {
    let lower = url_str.to_ascii_lowercase();
    if lower.starts_with("tauri://localhost") || lower.starts_with("https://tauri.localhost") {
        return true;
    }
    if cfg!(debug_assertions)
        && (lower.starts_with("http://127.0.0.1:1420")
            || lower.starts_with("http://localhost:1420"))
    {
        return true;
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Resolve the allowlisted login environment while the native window loads.
    // Commands share this OnceLock and still resolve lazily if the thread cannot start.
    let _ = std::thread::Builder::new()
        .name("environment-probe".into())
        .spawn(crate::env::EnvResolver::global);
    let state = AppState::new_default();
    state
        .diagnostics
        .log_info("startup", "wa-diff initializing Tauri v2 runtime");

    let automated = std::env::var_os("WA_DIFF_BENCH_ROOT").is_some();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!automated);
    let application = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .menu(build_menu)
        .on_menu_event(|app, event| {
            let action = event.id().as_ref();
            if matches!(
                action,
                "open_intake"
                    | "open_preferences"
                    | "open_diagnostics"
                    | "refresh_workspace"
                    | "toggle_dirty_filter"
                    | "browse_repo_files"
                    | "toggle_notes"
                    | "create_annotation"
            ) {
                let _ = app.emit("app-menu-action", action);
            }
        })
        .on_window_event(|window, event| {
            use tauri::{DragDropEvent, WindowEvent};
            let WindowEvent::DragDrop(drag) = event else {
                return;
            };
            if window.label() != "main" {
                return;
            }
            let active = match drag {
                DragDropEvent::Enter { paths, .. } => !paths.is_empty(),
                DragDropEvent::Leave | DragDropEvent::Drop { .. } => false,
                _ => return,
            };
            let _ = window.emit(
                "workspace-drag-state",
                serde_json::json!({"active": active}),
            );
            if let DragDropEvent::Drop { paths, .. } = drag {
                let app = window.app_handle().clone();
                let paths = paths.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match commands::workspace::intake_paths(&app, &state, paths).await {
                        Ok(result) => {
                            let _ = app.emit("workspace-drop-intake", result);
                        }
                        Err(error) => {
                            let _ = app.emit("workspace-intake-error", error);
                        }
                    }
                });
            }
        })
        .on_page_load(|window, payload| {
            let url = payload.url().as_str();
            if !is_navigation_allowed(url) {
                let _ = window.close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::diagnostics::get_diagnostics_snapshot,
            commands::diagnostics::get_memory_footprint,
            commands::os::detect_external_editors,
            commands::os::open_in_external_tool,
            commands::os::copy_to_clipboard,
            commands::bench::run_bench_scan,
            commands::workspace::get_workspace_snapshot,
            commands::workspace::pick_folders_for_intake,
            commands::workspace::confirm_workspace_intake,
            commands::workspace::cancel_workspace_intake,
            commands::workspace::pick_folder_for_relocate,
            commands::workspace::remove_workspace_root,
            commands::workspace::remove_repo,
            commands::workspace::refresh_workspace,
            commands::workspace::set_default_editor,
            commands::diff::get_worktree_diff,
            commands::diff::load_oversized_file_diff,
            commands::review::set_file_viewed,
            commands::review::list_annotations,
            commands::review::create_annotation,
            commands::review::update_annotation,
            commands::review::delete_annotation,
            commands::review::export_annotations_markdown,
            commands::review::run_review_housekeeping,
            commands::commit::stage_files,
            commands::commit::unstage_files,
            commands::commit::stage_hunk,
            commands::commit::unstage_hunk,
            commands::commit::commit_changes,
            commands::commit::check_head_pushed,
            commands::git_ops::discard_tracked_file,
            commands::git_ops::discard_tracked_hunk,
            commands::git_ops::discard_untracked_path,
            commands::git_ops::revert_commit,
            commands::git_ops::list_stashes,
            commands::git_ops::stash_save,
            commands::git_ops::stash_apply,
            commands::git_ops::stash_pop,
            commands::git_ops::stash_drop,
            commands::git_ops::git_fetch,
            commands::git_ops::git_pull,
            commands::git_ops::git_push,
            commands::git_ops::list_branches,
            commands::git_ops::create_branch,
            commands::git_ops::switch_branch,
            commands::git_ops::delete_branch,
            commands::git_ops::create_worktree,
            commands::git_ops::remove_worktree,
            commands::git_ops::abort_conflict,
            commands::graph::get_commit_graph,
            commands::blame_history::list_repo_files,
            commands::blame_history::read_repo_file,
            commands::blame_history::get_file_blame,
            commands::blame_history::get_diff_file_blame,
            commands::blame_history::get_file_history,
            commands::blame_history::get_line_history,
            commands::edit::open_inline_edit,
            commands::edit::save_inline_edit,
        ])
        .setup(move |app| {
            use tauri::{WebviewUrl, WebviewWindowBuilder};
            if let Some(win_cfg) = app.config().app.windows.first() {
                let mut cfg = win_cfg.clone();
                // Limit initial backing-store allocation at Retina pixel densities.
                // Resizing and the configured minimum are unaffected.
                if app
                    .primary_monitor()?
                    .is_some_and(|m| m.scale_factor() > 1.0)
                {
                    cfg.width = cfg.width.min(1280.0);
                    cfg.height = cfg.height.min(800.0);
                }
                if automated {
                    // Configure the window before creating it. Hiding it after
                    // construction would briefly steal focus on every cold run.
                    cfg.visible = false;
                    cfg.focus = false;
                    cfg.focusable = false;
                    cfg.skip_taskbar = true;
                    cfg.background_throttling = Some(
                        tauri::utils::config::BackgroundThrottlingPolicy::Disabled,
                    );
                    cfg.url = WebviewUrl::App("index.html?mode=prototype".into());
                    commands::bench::start_scan(app.handle());
                } else if app.state::<AppState>().db_path.exists() {
                    commands::workspace::start_scan(app.handle());
                }
                WebviewWindowBuilder::from_config(app.handle(), &cfg)?
                    .on_navigation(|url| is_navigation_allowed(url.as_str()))
                    .build()?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building wa-diff Tauri application");
    #[cfg(target_os = "macos")]
    let application = {
        let mut application = application;
        if automated {
            application.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        }
        application
    };
    application.run(|_, _| {});
}

fn build_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let item = |id: &str, text: &str, shortcut: &str| {
        MenuItemBuilder::with_id(id, text)
            .accelerator(shortcut)
            .build(app)
    };
    let application = SubmenuBuilder::new(app, "wa-diff")
        .about_with_text("关于 wa-diff", None)
        .separator()
        .item(&item("open_preferences", "偏好设置…", "Cmd+,")?)
        .separator()
        .services_with_text("服务")
        .separator()
        .hide_with_text("隐藏 wa-diff")
        .hide_others_with_text("隐藏其他应用")
        .separator()
        .quit_with_text("退出 wa-diff")
        .build()?;
    let file = SubmenuBuilder::new(app, "文件")
        .item(&item("open_intake", "选择文件夹或仓库…", "Cmd+O")?)
        .item(&item("browse_repo_files", "浏览仓库全部文件", "Cmd+P")?)
        .separator()
        .close_window_with_text("关闭窗口")
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .separator()
        .item(&item("create_annotation", "添加批注", "Cmd+Shift+A")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "视图")
        .item(&item("toggle_dirty_filter", "仅看有改动", "Cmd+1")?)
        .item(&item("refresh_workspace", "刷新", "Cmd+R")?)
        .item(&item("toggle_notes", "显示或隐藏批注", "Cmd+Shift+N")?)
        .separator()
        .fullscreen_with_text("切换全屏")
        .build()?;
    let window = SubmenuBuilder::new(app, "窗口")
        .minimize_with_text("最小化")
        .build()?;
    let diagnostics = SubmenuBuilder::new(app, "诊断")
        .item(&item(
            "open_diagnostics",
            "运行状态与 Git 日志",
            "Cmd+Alt+D",
        )?)
        .build()?;
    MenuBuilder::new(app)
        .items(&[&application, &file, &edit, &view, &window, &diagnostics])
        .build()
}
