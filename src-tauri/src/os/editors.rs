use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::env::EnvResolver;
use crate::ipc::types::{AppError, AppErrorCode, AppResult, ExternalEditor};
use crate::os::trash::canonicalize_inside_roots;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchStyle {
    JetBrainsLine,
    VsCodeGoto,
    TerminalDir,
    FinderReveal,
}

#[derive(Debug, Clone, Copy)]
struct ToolSpec {
    id: &'static str,
    name: &'static str,
    kind: &'static str,
    bundle_names: &'static [&'static str],
    bundle_cli_rel_paths: &'static [&'static str],
    path_cli_names: &'static [&'static str],
    launch_style: LaunchStyle,
}

const TOOL_SPECS: &[ToolSpec] = &[
    ToolSpec {
        id: "intellij-idea",
        name: "IntelliJ IDEA",
        kind: "editor",
        bundle_names: &[
            "IntelliJ IDEA.app",
            "IntelliJ IDEA Ultimate.app",
            "IntelliJ IDEA CE.app",
        ],
        bundle_cli_rel_paths: &["Contents/MacOS/idea"],
        path_cli_names: &["idea"],
        launch_style: LaunchStyle::JetBrainsLine,
    },
    ToolSpec {
        id: "openidea",
        name: "OpenIDEA",
        kind: "editor",
        bundle_names: &["OpenIDEA.app"],
        bundle_cli_rel_paths: &["Contents/Resources/bin/openidea", "Contents/MacOS/openidea"],
        path_cli_names: &["openidea"],
        launch_style: LaunchStyle::JetBrainsLine,
    },
    ToolSpec {
        id: "vscode",
        name: "Visual Studio Code",
        kind: "editor",
        bundle_names: &[
            "Visual Studio Code.app",
            "Visual Studio Code - Insiders.app",
        ],
        bundle_cli_rel_paths: &["Contents/Resources/app/bin/code"],
        path_cli_names: &["code"],
        launch_style: LaunchStyle::VsCodeGoto,
    },
    ToolSpec {
        id: "antigravity",
        name: "Antigravity IDE",
        kind: "editor",
        bundle_names: &["Antigravity IDE.app", "Antigravity.app"],
        bundle_cli_rel_paths: &[
            "Contents/Resources/app/bin/antigravity-ide",
            "Contents/Resources/app/bin/antigravity",
            "Contents/Resources/app/bin/agy",
        ],
        path_cli_names: &["antigravity-ide", "antigravity", "agy"],
        launch_style: LaunchStyle::VsCodeGoto,
    },
    ToolSpec {
        id: "iterm2",
        name: "iTerm 2",
        kind: "terminal",
        bundle_names: &["iTerm 2.app", "iTerm.app"],
        bundle_cli_rel_paths: &[],
        path_cli_names: &[],
        launch_style: LaunchStyle::TerminalDir,
    },
    ToolSpec {
        id: "terminal",
        name: "Terminal",
        kind: "terminal",
        bundle_names: &["Terminal.app"],
        bundle_cli_rel_paths: &[],
        path_cli_names: &[],
        launch_style: LaunchStyle::TerminalDir,
    },
    ToolSpec {
        id: "finder",
        name: "Finder",
        kind: "finder",
        bundle_names: &["Finder.app"],
        bundle_cli_rel_paths: &[],
        path_cli_names: &[],
        launch_style: LaunchStyle::FinderReveal,
    },
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchInvocation {
    pub program: PathBuf,
    pub args: Vec<String>,
}

pub trait ProcessLauncher {
    fn spawn_detached(&self, invocation: &LaunchInvocation) -> AppResult<()>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemProcessLauncher;

impl ProcessLauncher for SystemProcessLauncher {
    fn spawn_detached(&self, invocation: &LaunchInvocation) -> AppResult<()> {
        let mut cmd = Command::new(&invocation.program);
        cmd.args(&invocation.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        EnvResolver::global().apply_to_command(&mut cmd);

        cmd.spawn().map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!(
                    "failed to launch external tool {}: {e}",
                    invocation.program.display()
                ),
            )
        })?;
        Ok(())
    }
}

/// Returns the canonical macOS application search directories per `IR-004` and `spec.md` condition #1.
pub fn default_app_search_dirs(home_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("/Applications")];
    if let Some(home) = home_dir {
        dirs.push(home.join("Applications"));
    }
    dirs.push(PathBuf::from("/System/Applications"));
    dirs.push(PathBuf::from("/System/Applications/Utilities"));
    dirs.push(PathBuf::from("/System/Library/CoreServices"));
    dirs
}

fn is_executable_file(path: &Path) -> bool {
    match fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

fn find_cli_in_path(path_env: Option<&str>, cli_names: &[&str]) -> Option<PathBuf> {
    let path_str = path_env?;
    for cli_name in cli_names {
        for dir in std::env::split_paths(path_str) {
            let candidate = dir.join(cli_name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_bundle_cli(bundle_path: &Path, rel_paths: &[&str]) -> Option<PathBuf> {
    for rel in rel_paths {
        let candidate = bundle_path.join(rel);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Scans standard macOS application directories and the resolved login-shell `PATH`
/// to detect installed editors, terminals, and Finder (`IR-004`, `FR-021`).
pub fn detect_external_editors() -> Vec<ExternalEditor> {
    let env = EnvResolver::global();
    let home = env
        .get("HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from));
    let search_dirs = default_app_search_dirs(home.as_deref());
    detect_external_editors_in(&search_dirs, env.path())
}

/// Deterministic editor detection across caller-supplied `search_dirs` and `path_env`.
pub fn detect_external_editors_in(
    search_dirs: &[PathBuf],
    path_env: Option<&str>,
) -> Vec<ExternalEditor> {
    let mut detected = Vec::new();

    for spec in TOOL_SPECS {
        let mut found_bundles = Vec::new();
        for dir in search_dirs {
            for bundle_name in spec.bundle_names {
                let candidate = dir.join(bundle_name);
                if candidate.is_dir() {
                    found_bundles.push(candidate);
                }
            }
        }

        let path_cli = find_cli_in_path(path_env, spec.path_cli_names);

        // Prefer a bundle that provides an in-bundle CLI; otherwise take the first matched bundle.
        let mut chosen_bundle: Option<PathBuf> = None;
        let mut bundle_cli: Option<PathBuf> = None;

        for bundle in &found_bundles {
            if let Some(cli) = find_bundle_cli(bundle, spec.bundle_cli_rel_paths) {
                chosen_bundle = Some(bundle.clone());
                bundle_cli = Some(cli);
                break;
            }
        }
        if chosen_bundle.is_none() {
            chosen_bundle = found_bundles.into_iter().next();
        }

        let cli_path = bundle_cli.or(path_cli);
        if chosen_bundle.is_none() && cli_path.is_none() {
            continue;
        }

        let app_path = chosen_bundle
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();

        detected.push(ExternalEditor {
            id: spec.id.to_string(),
            name: spec.name.to_string(),
            app_path,
            cli_path: cli_path.map(|p| p.display().to_string()),
            kind: spec.kind.to_string(),
            available: true,
        });
    }

    detected
}

fn launch_style_for(editor_id: &str) -> Option<LaunchStyle> {
    TOOL_SPECS
        .iter()
        .find(|spec| spec.id == editor_id)
        .map(|spec| spec.launch_style)
}

/// Builds a strictly argv-only `LaunchInvocation` (`SEC-005`) for a validated canonical `target_path`.
pub fn build_launch_invocation(
    editor: &ExternalEditor,
    canonical_target: &Path,
    line: Option<usize>,
) -> AppResult<LaunchInvocation> {
    if !editor.available {
        return Err(AppError::new(
            AppErrorCode::IoError,
            format!("external tool '{}' is currently unavailable", editor.name),
        ));
    }

    let style = launch_style_for(&editor.id).ok_or_else(|| {
        AppError::new(
            AppErrorCode::InvalidPath,
            format!("unsupported external tool id '{}'", editor.id),
        )
    })?;

    let target_str = canonical_target.display().to_string();
    let effective_line = line.filter(|&n| n > 0);

    match style {
        LaunchStyle::JetBrainsLine => {
            if let Some(ref cli) = editor.cli_path {
                let mut args = Vec::new();
                if let Some(n) = effective_line {
                    args.push("--line".to_string());
                    args.push(n.to_string());
                }
                args.push(target_str);
                Ok(LaunchInvocation {
                    program: PathBuf::from(cli),
                    args,
                })
            } else {
                open_app_invocation(&editor.app_path, &target_str)
            }
        }
        LaunchStyle::VsCodeGoto => {
            if let Some(ref cli) = editor.cli_path {
                let args = match effective_line {
                    Some(n) => vec!["--goto".to_string(), format!("{target_str}:{n}")],
                    None => vec![target_str],
                };
                Ok(LaunchInvocation {
                    program: PathBuf::from(cli),
                    args,
                })
            } else {
                open_app_invocation(&editor.app_path, &target_str)
            }
        }
        LaunchStyle::TerminalDir => {
            let dir_target = if canonical_target.is_file() {
                canonical_target
                    .parent()
                    .unwrap_or(canonical_target)
                    .display()
                    .to_string()
            } else {
                target_str
            };
            open_app_invocation(&editor.app_path, &dir_target)
        }
        LaunchStyle::FinderReveal => {
            let args = if canonical_target.is_dir() {
                vec![target_str]
            } else {
                vec!["-R".to_string(), target_str]
            };
            Ok(LaunchInvocation {
                program: PathBuf::from("/usr/bin/open"),
                args,
            })
        }
    }
}

fn open_app_invocation(app_path: &str, target: &str) -> AppResult<LaunchInvocation> {
    if app_path.trim().is_empty() {
        return Err(AppError::new(
            AppErrorCode::IoError,
            "external tool has neither a CLI path nor a macOS .app bundle path",
        ));
    }
    Ok(LaunchInvocation {
        program: PathBuf::from("/usr/bin/open"),
        args: vec!["-a".to_string(), app_path.to_string(), target.to_string()],
    })
}

/// Validates `target_path` inside `allowed_roots` (`SEC-002`) and launches the configured external tool
/// strictly via OS argv vectors (`SEC-005`, `IR-004`).
pub fn open_in_external_tool_in_roots(
    editor_id: &str,
    target_path: &Path,
    line: Option<usize>,
    allowed_roots: &[PathBuf],
) -> AppResult<()> {
    let editors = detect_external_editors();
    open_in_external_tool_with(
        editor_id,
        target_path,
        line,
        allowed_roots,
        &editors,
        &SystemProcessLauncher,
    )
}

/// Testable entry point allowing callers to inject detected editors and a stubbed `ProcessLauncher`.
pub fn open_in_external_tool_with<L: ProcessLauncher>(
    editor_id: &str,
    target_path: &Path,
    line: Option<usize>,
    allowed_roots: &[PathBuf],
    detected_editors: &[ExternalEditor],
    launcher: &L,
) -> AppResult<()> {
    let canonical_target = canonicalize_inside_roots(target_path, allowed_roots)?;
    let editor = detected_editors
        .iter()
        .find(|e| e.id == editor_id && e.available)
        .ok_or_else(|| {
            AppError::new(
                AppErrorCode::IoError,
                format!("external tool '{editor_id}' is not installed or unavailable"),
            )
        })?;

    let invocation = build_launch_invocation(editor, &canonical_target, line)?;
    launcher.spawn_detached(&invocation)
}
