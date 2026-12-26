use std::collections::BTreeMap;
use std::fmt;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

use crate::ipc::types::EnvDiagnosticHints;

pub const DEFAULT_FALLBACK_SHELL: &str = "/bin/zsh";
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
pub const DEFAULT_MACOS_PATH: &str =
    "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

static GLOBAL_ENV: OnceLock<EnvResolver> = OnceLock::new();

/// Returns `true` iff `key` is on the strict `IR-002` / `SEC-003` environment allowlist.
pub fn is_allowlisted_env_key(key: &str) -> bool {
    if matches!(
        key,
        "PATH"
            | "SSH_AUTH_SOCK"
            | "GNUPGHOME"
            | "GIT_SSH_COMMAND"
            | "LANG"
            | "HOME"
            | "TMPDIR"
    ) {
        return true;
    }
    key.starts_with("LC_")
        && key.len() > 3
        && key
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

/// Parses NUL-delimited `KEY=VALUE\0` output from `/usr/bin/env -0`, retaining ONLY
/// allowlisted keys (`IR-002`) and discarding all secrets/tokens (`SEC-003`).
pub fn parse_env_nul_bytes(bytes: &[u8]) -> BTreeMap<String, String> {
    let mut allowed = BTreeMap::new();
    for entry in bytes.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let Some(eq_idx) = entry.iter().position(|&b| b == b'=') else {
            continue;
        };
        let raw_key = &entry[..eq_idx];
        // If a user's login profile printed a non-NUL banner line prior to `/usr/bin/env -0`,
        // strip everything up through the last newline before `=`.
        let key_bytes = match raw_key.iter().rposition(|&b| b == b'\n' || b == b'\r') {
            Some(nl) => &raw_key[nl + 1..],
            None => raw_key,
        };
        let Ok(key) = std::str::from_utf8(key_bytes) else {
            continue;
        };
        if !is_allowlisted_env_key(key) {
            continue;
        }
        let value = String::from_utf8_lossy(&entry[eq_idx + 1..]).into_owned();
        allowed.insert(key.to_string(), value);
    }
    allowed
}

/// Resolves the user's login shell from `$SHELL`, falling back to `/bin/zsh` if absent or non-executable.
pub fn resolve_login_shell() -> String {
    if let Ok(candidate) = std::env::var("SHELL") {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() && is_executable_file(Path::new(trimmed)) {
            return trimmed.to_string();
        }
    }
    DEFAULT_FALLBACK_SHELL.to_string()
}

fn is_executable_file(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111 != 0),
        Err(_) => false,
    }
}

/// Captures only allowlisted environment variables from the current process environment,
/// ensuring a baseline macOS + Homebrew `PATH` is always present (`DEC-006`).
pub fn fallback_allowlisted_env() -> BTreeMap<String, String> {
    let mut vars = BTreeMap::new();
    for (key, value) in std::env::vars() {
        if is_allowlisted_env_key(&key) {
            vars.insert(key, value);
        }
    }
    ensure_baseline_path(&mut vars);
    vars
}

fn ensure_baseline_path(vars: &mut BTreeMap<String, String>) {
    match vars.get("PATH") {
        Some(existing) if !existing.trim().is_empty() => {}
        _ => {
            vars.insert("PATH".to_string(), DEFAULT_MACOS_PATH.to_string());
        }
    }
}

fn build_hints(
    shell: String,
    vars: &BTreeMap<String, String>,
    probe_duration_ms: u64,
    probe_timed_out: bool,
) -> EnvDiagnosticHints {
    EnvDiagnosticHints {
        shell,
        path_present: vars
            .get("PATH")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false),
        ssh_auth_sock_present: vars
            .get("SSH_AUTH_SOCK")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false),
        gnupg_home_present: vars
            .get("GNUPGHOME")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false),
        probe_duration_ms,
        probe_timed_out,
    }
}

/// Holds strictly allowlisted macOS login-shell environment variables in memory (`IR-002`, `SEC-003`).
/// Raw environment values are never printed by `Debug` or logged.
#[derive(Clone)]
pub struct EnvResolver {
    vars: BTreeMap<String, String>,
    hints: EnvDiagnosticHints,
}

impl fmt::Debug for EnvResolver {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EnvResolver")
            .field("allowlisted_key_count", &self.vars.len())
            .field("hints", &self.hints)
            .finish()
    }
}

impl EnvResolver {
    /// Returns the process-wide cached `EnvResolver`, performing the login-shell probe once (`IR-002`).
    pub fn global() -> &'static Self {
        GLOBAL_ENV.get_or_init(Self::resolve)
    }

    /// Runs a single read-only, 3-second bounded login-shell probe (`$SHELL -l -c '/usr/bin/env -0'`).
    pub fn resolve() -> Self {
        let shell = resolve_login_shell();
        Self::resolve_with_shell(&shell, DEFAULT_PROBE_TIMEOUT)
    }

    /// Runs a bounded login-shell probe using the specified `shell` binary and `timeout`.
    pub fn resolve_with_shell(shell: &str, timeout: Duration) -> Self {
        let resolved_shell = if !shell.trim().is_empty() && is_executable_file(Path::new(shell)) {
            shell.to_string()
        } else {
            DEFAULT_FALLBACK_SHELL.to_string()
        };

        let start = Instant::now();
        let mut active_shell = resolved_shell;
        let mut probe_outcome = run_bounded_probe(&active_shell, timeout);
        if matches!(probe_outcome, ProbeOutcome::Failed)
            && active_shell != DEFAULT_FALLBACK_SHELL
            && is_executable_file(Path::new(DEFAULT_FALLBACK_SHELL))
        {
            let elapsed = start.elapsed();
            if let Some(remaining) = timeout.checked_sub(elapsed) {
                if !remaining.is_zero() {
                    active_shell = DEFAULT_FALLBACK_SHELL.to_string();
                    probe_outcome = run_bounded_probe(&active_shell, remaining);
                }
            }
        }
        let duration_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX);

        match probe_outcome {
            ProbeOutcome::Success(stdout_bytes) => {
                let mut vars = parse_env_nul_bytes(&stdout_bytes);
                if vars.is_empty() {
                    vars = fallback_allowlisted_env();
                } else {
                    ensure_baseline_path(&mut vars);
                }
                let hints = build_hints(active_shell, &vars, duration_ms, false);
                Self { vars, hints }
            }
            ProbeOutcome::TimedOut => {
                let vars = fallback_allowlisted_env();
                let hints = build_hints(active_shell, &vars, duration_ms, true);
                Self { vars, hints }
            }
            ProbeOutcome::Failed => {
                let vars = fallback_allowlisted_env();
                let hints = build_hints(active_shell, &vars, duration_ms, false);
                Self { vars, hints }
            }
        }
    }

    /// Constructs an `EnvResolver` directly from an arbitrary map, enforcing allowlist scrubbing.
    pub fn from_raw_map(raw: BTreeMap<String, String>, shell: impl Into<String>) -> Self {
        let vars: BTreeMap<String, String> = raw
            .into_iter()
            .filter(|(k, _)| is_allowlisted_env_key(k))
            .collect();
        let hints = build_hints(shell.into(), &vars, 0, false);
        Self { vars, hints }
    }

    pub fn vars(&self) -> &BTreeMap<String, String> {
        &self.vars
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.vars.get(key).map(String::as_str)
    }

    pub fn path(&self) -> Option<&str> {
        self.get("PATH")
    }

    pub fn hints(&self) -> &EnvDiagnosticHints {
        &self.hints
    }

    /// Applies only the allowlisted environment variables to a subprocess `Command`.
    pub fn apply_to_command(&self, cmd: &mut Command) {
        for (key, value) in &self.vars {
            cmd.env(key, value);
        }
    }
}

enum ProbeOutcome {
    Success(Vec<u8>),
    TimedOut,
    Failed,
}

fn run_bounded_probe(shell: &str, timeout: Duration) -> ProbeOutcome {
    let mut child = match Command::new(shell)
        .args(["-l", "-c", "/usr/bin/env -0"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return ProbeOutcome::Failed,
    };

    let mut stdout = match child.stdout.take() {
        Some(out) => out,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            return ProbeOutcome::Failed;
        }
    };

    // Drain stdout on a dedicated thread so a large environment cannot deadlock the pipe buffer.
    let reader = thread::spawn(move || {
        let mut buf = Vec::with_capacity(8192);
        let _ = stdout.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + timeout;
    let poll_interval = Duration::from_millis(10);

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().unwrap_or_default();
                if status.success() {
                    return ProbeOutcome::Success(bytes);
                }
                return ProbeOutcome::Failed;
            }
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return ProbeOutcome::TimedOut;
                }
                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(poll_interval.min(remaining));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return ProbeOutcome::Failed;
            }
        }
    }
}
