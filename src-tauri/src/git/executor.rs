use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{Mutex as AsyncMutex, Notify, OwnedMutexGuard, Semaphore};
use uuid::Uuid;

use crate::diagnostics::DiagnosticsService;
use crate::ipc::types::{AppError, AppErrorCode, AppErrorExtra, AppResult, GitCommandLogEntry};

/// Canonical Git empty-tree SHA-1 used as comparison fallback on unborn-`HEAD` repositories
/// (`spec.md` approval condition #4, `DR-002`).
pub const EMPTY_TREE_SHA: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// Maximum concurrent read-only `git` subprocesses (`DEC-002`, `IR-001`).
pub const DEFAULT_READ_CONCURRENCY: usize = 8;

/// Default timeout for local read/write Git commands (`IR-001`).
pub const DEFAULT_LOCAL_TIMEOUT: Duration = Duration::from_secs(10);

/// Default timeout for remote network Git commands (`fetch`, `pull`, `push`).
pub const DEFAULT_REMOTE_TIMEOUT: Duration = Duration::from_secs(120);

/// Bounded retry backoff delays (ms) when encountering `.git/index.lock` contention.
pub const INDEX_LOCK_RETRY_DELAYS_MS: [u64; 2] = [300, 700];

/// Raw result returned from an executed `git` CLI invocation.
#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: i32,
    pub duration_ms: u64,
}

impl GitOutput {
    pub fn stdout_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    pub fn stdout_str(&self) -> Result<&str, std::str::Utf8Error> {
        std::str::from_utf8(&self.stdout)
    }
}

pub type BoxGitFuture<'a, T> = Pin<Box<dyn Future<Output = AppResult<T>> + Send + 'a>>;

/// Dyn-compatible service trait encapsulating system `git` CLI execution (`DEC-002`).
pub trait GitService: Send + Sync {
    fn run_read<'a>(&'a self, worktree_path: &'a Path, args: &'a [&'a str]) -> BoxGitFuture<'a, GitOutput>;

    fn run_read_raw<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput>;

    fn run_write<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput>;

    fn run_write_with_stdin<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
        stdin_bytes: &'a [u8],
    ) -> BoxGitFuture<'a, GitOutput>;

    fn run_remote<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput>;

    fn resolve_git_path<'a>(
        &'a self,
        worktree_path: &'a Path,
        rel_git_path: &'a str,
    ) -> BoxGitFuture<'a, PathBuf>;

    fn resolve_common_git_dir<'a>(&'a self, worktree_path: &'a Path) -> BoxGitFuture<'a, PathBuf>;
}

/// Concurrency-safe system `git` CLI executor enforcing:
/// - Bounded read concurrency pool (`<= 8` via Tokio `Semaphore`) with `GIT_OPTIONAL_LOCKS=0`
/// - Per-`CanonicalCommonGitDir` write `AsyncMutex` shared across linked worktrees
/// - Strict argv-only execution (`SEC-005`) with `GIT_TERMINAL_PROMPT=0`
/// - Per-command cancellable timeouts (10 s local / 120 s remote)
/// - Bounded `.git/index.lock` retry (300 ms, 700 ms) without ever deleting lock files
/// - Structured stderr classification (`IndexLocked`, `HookRejected`, `MergeConflict`, `AuthRequired`)
#[derive(Clone)]
pub struct GitExecutor {
    git_binary: String,
    read_semaphore: Arc<Semaphore>,
    max_read_concurrency: usize,
    write_locks: Arc<StdMutex<HashMap<PathBuf, Arc<AsyncMutex<()>>>>>,
    env_vars: Arc<RwLock<HashMap<String, String>>>,
    diagnostics: Option<Arc<DiagnosticsService>>,
    local_timeout: Duration,
    remote_timeout: Duration,
    index_lock_retry_delays: Vec<Duration>,
}

impl Default for GitExecutor {
    fn default() -> Self {
        Self::new()
    }
}

impl GitExecutor {
    pub fn new() -> Self {
        Self {
            git_binary: "git".to_string(),
            read_semaphore: Arc::new(Semaphore::new(DEFAULT_READ_CONCURRENCY)),
            max_read_concurrency: DEFAULT_READ_CONCURRENCY,
            write_locks: Arc::new(StdMutex::new(HashMap::new())),
            env_vars: Arc::new(RwLock::new(HashMap::new())),
            diagnostics: None,
            local_timeout: DEFAULT_LOCAL_TIMEOUT,
            remote_timeout: DEFAULT_REMOTE_TIMEOUT,
            index_lock_retry_delays: INDEX_LOCK_RETRY_DELAYS_MS
                .iter()
                .map(|ms| Duration::from_millis(*ms))
                .collect(),
        }
    }

    pub fn with_diagnostics(mut self, diagnostics: Arc<DiagnosticsService>) -> Self {
        self.diagnostics = Some(diagnostics);
        self
    }

    pub fn with_env(self, env: HashMap<String, String>) -> Self {
        self.set_env(env);
        self
    }

    pub fn with_git_binary(mut self, binary: impl Into<String>) -> Self {
        self.git_binary = binary.into();
        self
    }

    pub fn with_max_read_concurrency(mut self, max_concurrency: usize) -> Self {
        let clamped = max_concurrency.max(1);
        self.max_read_concurrency = clamped;
        self.read_semaphore = Arc::new(Semaphore::new(clamped));
        self
    }

    pub fn with_timeouts(mut self, local_timeout: Duration, remote_timeout: Duration) -> Self {
        self.local_timeout = local_timeout;
        self.remote_timeout = remote_timeout;
        self
    }

    pub fn with_index_lock_retry_delays(mut self, delays: Vec<Duration>) -> Self {
        self.index_lock_retry_delays = delays;
        self
    }

    pub fn set_env(&self, env: HashMap<String, String>) {
        if let Ok(mut guard) = self.env_vars.write() {
            *guard = env;
        }
    }

    pub fn max_read_concurrency(&self) -> usize {
        self.max_read_concurrency
    }

    pub fn available_read_permits(&self) -> usize {
        self.read_semaphore.available_permits()
    }

    /// Returns the shared async write mutex for a canonicalized common `.git` directory.
    /// Linked worktrees sharing the same common `.git` directory receive the identical `Arc<AsyncMutex<()>>`.
    pub fn write_mutex_for_common_dir(&self, common_git_dir: &Path) -> Arc<AsyncMutex<()>> {
        let canonical = canonicalize_best_effort(common_git_dir);
        let mut map = self
            .write_locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.entry(canonical)
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }

    /// Resolves `worktree_path`'s canonical common `.git` directory and acquires its write mutex.
    /// Useful for both Git mutations and `O_NOFOLLOW` inline-edit writes (`FR-027`).
    pub async fn acquire_write_guard(&self, worktree_path: &Path) -> AppResult<OwnedMutexGuard<()>> {
        let common_git_dir = self.resolve_common_git_dir(worktree_path).await?;
        let mutex = self.write_mutex_for_common_dir(&common_git_dir);
        Ok(mutex.lock_owned().await)
    }

    /// Resolves the canonical common `.git` directory via `git rev-parse --path-format=absolute --git-common-dir`.
    pub async fn resolve_common_git_dir(&self, worktree_path: &Path) -> AppResult<PathBuf> {
        let out = self
            .run_read(
                worktree_path,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )
            .await?;
        let raw = out.stdout_lossy().trim().to_string();
        if raw.is_empty() {
            return Err(AppError::new(
                AppErrorCode::GitError,
                format!(
                    "Empty --git-common-dir returned for {}",
                    worktree_path.display()
                ),
            ));
        }
        let path = PathBuf::from(&raw);
        let abs = if path.is_absolute() {
            path
        } else {
            worktree_path.join(path)
        };
        Ok(canonicalize_best_effort(&abs))
    }

    /// Resolves a Git metadata/state/lock file path relative to the worktree's active gitdir
    /// using `git rev-parse --path-format=absolute --git-path <rel_git_path>`.
    /// Works identically in both main repositories and linked worktrees where `.git` is a file.
    pub async fn resolve_git_path(
        &self,
        worktree_path: &Path,
        rel_git_path: &str,
    ) -> AppResult<PathBuf> {
        validate_no_nul(rel_git_path)?;
        let out = self
            .run_read(
                worktree_path,
                &[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-path",
                    rel_git_path,
                ],
            )
            .await?;
        let raw = out.stdout_lossy().trim().to_string();
        if raw.is_empty() {
            return Err(AppError::new(
                AppErrorCode::GitError,
                format!(
                    "Empty --git-path '{}' returned for {}",
                    rel_git_path,
                    worktree_path.display()
                ),
            ));
        }
        let path = PathBuf::from(&raw);
        let abs = if path.is_absolute() {
            path
        } else {
            worktree_path.join(path)
        };
        Ok(canonicalize_with_existing_ancestor(&abs))
    }

    /// Checks whether `worktree_path` has an unborn `HEAD` (freshly initialized repo with zero commits).
    pub async fn is_unborn_head(&self, worktree_path: &Path) -> AppResult<bool> {
        let head_check = self
            .run_read_raw(worktree_path, &["rev-parse", "--verify", "--quiet", "HEAD"])
            .await?;
        if head_check.exit_code == 0 {
            return Ok(false);
        }
        // Confirm the path is actually a valid Git repository rather than a broken directory.
        let repo_check = self
            .run_read_raw(worktree_path, &["rev-parse", "--git-dir"])
            .await?;
        if repo_check.exit_code == 0 {
            Ok(true)
        } else {
            Err(classify_git_stderr(
                &["rev-parse".to_string(), "--git-dir".to_string()],
                &repo_check.stderr_lossy(),
                &repo_check.stdout_lossy(),
            ))
        }
    }

    /// Returns `"HEAD"` for repositories with at least one commit, or [`EMPTY_TREE_SHA`]
    /// when `HEAD` is unborn (`spec.md` approval condition #4).
    pub async fn head_or_empty_tree(&self, worktree_path: &Path) -> AppResult<String> {
        if self.is_unborn_head(worktree_path).await? {
            Ok(EMPTY_TREE_SHA.to_string())
        } else {
            Ok("HEAD".to_string())
        }
    }

    /// Runs a read-only Git command under the bounded read semaphore with `GIT_OPTIONAL_LOCKS=0`
    /// and `GIT_TERMINAL_PROMPT=0`, returning an error on non-zero exit status.
    pub async fn run_read(&self, worktree_path: &Path, args: &[&str]) -> AppResult<GitOutput> {
        self.run_read_with_options(worktree_path, args, self.local_timeout, None, true)
            .await
    }

    /// Runs a read-only Git command and returns the `GitOutput` regardless of exit status
    /// (useful for probing commands like `rev-parse --verify` or `merge-base --is-ancestor`).
    pub async fn run_read_raw(&self, worktree_path: &Path, args: &[&str]) -> AppResult<GitOutput> {
        self.run_read_with_options(worktree_path, args, self.local_timeout, None, false)
            .await
    }

    /// Runs a read-only Git command with an explicit timeout and optional cancellation notifier.
    pub async fn run_read_cancellable(
        &self,
        worktree_path: &Path,
        args: &[&str],
        timeout: Duration,
        cancel: Option<Arc<Notify>>,
    ) -> AppResult<GitOutput> {
        self.run_read_with_options(worktree_path, args, timeout, cancel, true)
            .await
    }

    async fn run_read_with_options(
        &self,
        worktree_path: &Path,
        args: &[&str],
        timeout: Duration,
        cancel: Option<Arc<Notify>>,
        fail_on_nonzero: bool,
    ) -> AppResult<GitOutput> {
        validate_args(args)?;
        ensure_worktree_exists(worktree_path)?;

        let _permit = self
            .read_semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| AppError::new(AppErrorCode::GitError, "Read semaphore closed"))?;

        let output = self
            .spawn_and_collect(worktree_path, args, true, None, timeout, cancel)
            .await?;

        if fail_on_nonzero && output.exit_code != 0 {
            let owned_args: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
            return Err(classify_git_stderr(
                &owned_args,
                &output.stderr_lossy(),
                &output.stdout_lossy(),
            ));
        }

        Ok(output)
    }

    /// Runs a mutating local Git command serialized under the repository's `CanonicalCommonGitDir`
    /// write mutex, with `.git/index.lock` retry (300 ms, 700 ms) and no automatic lock deletion.
    pub async fn run_write(&self, worktree_path: &Path, args: &[&str]) -> AppResult<GitOutput> {
        self.run_write_internal(worktree_path, args, None, self.local_timeout, None)
            .await
    }

    /// Runs a mutating local Git command supplying `stdin_bytes` (e.g. `git apply --cached --unidiff-zero`)
    /// under the repository's `CanonicalCommonGitDir` write mutex.
    pub async fn run_write_with_stdin(
        &self,
        worktree_path: &Path,
        args: &[&str],
        stdin_bytes: &[u8],
    ) -> AppResult<GitOutput> {
        self.run_write_internal(
            worktree_path,
            args,
            Some(stdin_bytes),
            self.local_timeout,
            None,
        )
        .await
    }

    /// Runs a mutating local Git command with custom timeout and optional cancellation signal.
    pub async fn run_write_cancellable(
        &self,
        worktree_path: &Path,
        args: &[&str],
        stdin_bytes: Option<&[u8]>,
        timeout: Duration,
        cancel: Option<Arc<Notify>>,
    ) -> AppResult<GitOutput> {
        self.run_write_internal(worktree_path, args, stdin_bytes, timeout, cancel)
            .await
    }

    /// Runs a remote network Git command (`fetch`, `pull`, `push`) with the 120 s remote timeout
    /// and per-`CanonicalCommonGitDir` write mutex serialization.
    pub async fn run_remote(&self, worktree_path: &Path, args: &[&str]) -> AppResult<GitOutput> {
        self.run_write_internal(worktree_path, args, None, self.remote_timeout, None)
            .await
    }

    /// Runs a remote network Git command with optional cancellation signal.
    pub async fn run_remote_cancellable(
        &self,
        worktree_path: &Path,
        args: &[&str],
        cancel: Option<Arc<Notify>>,
    ) -> AppResult<GitOutput> {
        self.run_write_internal(worktree_path, args, None, self.remote_timeout, cancel)
            .await
    }

    async fn run_write_internal(
        &self,
        worktree_path: &Path,
        args: &[&str],
        stdin_bytes: Option<&[u8]>,
        timeout: Duration,
        cancel: Option<Arc<Notify>>,
    ) -> AppResult<GitOutput> {
        validate_args(args)?;
        validate_not_bare_force_push(args)?;
        ensure_worktree_exists(worktree_path)?;

        let _write_guard = self.acquire_write_guard(worktree_path).await?;
        let owned_args: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
        let total_attempts = 1 + self.index_lock_retry_delays.len();

        for attempt in 0..total_attempts {
            let output = self
                .spawn_and_collect(
                    worktree_path,
                    args,
                    false,
                    stdin_bytes,
                    timeout,
                    cancel.clone(),
                )
                .await?;

            if output.exit_code == 0 {
                return Ok(output);
            }

            let mut err = classify_git_stderr(
                &owned_args,
                &output.stderr_lossy(),
                &output.stdout_lossy(),
            );

            if err.code == AppErrorCode::IndexLocked {
                if attempt < self.index_lock_retry_delays.len() {
                    let delay = self.index_lock_retry_delays[attempt];
                    if let Some(ref cancel_notify) = cancel {
                        tokio::select! {
                            _ = tokio::time::sleep(delay) => {}
                            _ = cancel_notify.notified() => {
                                return Err(AppError::new(
                                    AppErrorCode::Timeout,
                                    "Git write operation cancelled during index.lock retry",
                                ));
                            }
                        }
                    } else {
                        tokio::time::sleep(delay).await;
                    }
                    continue;
                }

                // Retries exhausted — NEVER delete index.lock. Resolve the exact lock path
                // via `git rev-parse --git-path index.lock` (works across main and linked worktrees).
                if let Ok(resolved_lock) = self.resolve_git_path(worktree_path, "index.lock").await {
                    let lock_str = resolved_lock.display().to_string();
                    err.message = format!(
                        "Git index is locked at '{lock_str}'. Another git process may be running; wait for it to finish and retry (wa-diff never auto-deletes lock files)."
                    );
                    err.extra_mut().lock_path = Some(lock_str);
                }
            }

            return Err(err);
        }

        unreachable!("retry loop always returns on final attempt")
    }

    async fn spawn_and_collect(
        &self,
        worktree_path: &Path,
        args: &[&str],
        is_read: bool,
        stdin_bytes: Option<&[u8]>,
        timeout: Duration,
        cancel: Option<Arc<Notify>>,
    ) -> AppResult<GitOutput> {
        let started = Instant::now();
        let mut cmd = Command::new(&self.git_binary);
        cmd.current_dir(worktree_path);
        cmd.args(args);
        cmd.kill_on_drop(true);

        // Apply allowlisted login-shell env vars first so mandatory Git safety overrides always win.
        if let Ok(env_guard) = self.env_vars.read() {
            for (k, v) in env_guard.iter() {
                cmd.env(k, v);
            }
        }
        cmd.env("GIT_TERMINAL_PROMPT", "0");
        if is_read {
            cmd.env("GIT_OPTIONAL_LOCKS", "0");
        }

        if stdin_bytes.is_some() {
            cmd.stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            let err = AppError::new(
                AppErrorCode::IoError,
                format!("Failed to spawn '{}' in {}: {e}", self.git_binary, worktree_path.display()),
            );
            self.record_command(worktree_path, args, started.elapsed(), -1, Some(&e.to_string()), Some(err.code.clone()));
            err
        })?;

        let child_stdin = child.stdin.take();
        let mut child_stdout = child.stdout.take();
        let mut child_stderr = child.stderr.take();

        let stdin_task = stdin_bytes.map(|bytes| {
            let owned = bytes.to_vec();
            tokio::spawn(async move {
                if let Some(mut stdin) = child_stdin {
                    let _ = stdin.write_all(&owned).await;
                    let _ = stdin.shutdown().await;
                }
            })
        });

        let stdout_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(ref mut out) = child_stdout {
                let _ = out.read_to_end(&mut buf).await;
            }
            buf
        });

        let stderr_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(ref mut err) = child_stderr {
                let _ = err.read_to_end(&mut buf).await;
            }
            buf
        });

        enum WaitOutcome {
            Completed(std::io::Result<std::process::ExitStatus>),
            TimedOut,
            Cancelled,
        }

        let outcome = if let Some(ref cancel_notify) = cancel {
            tokio::select! {
                res = tokio::time::timeout(timeout, child.wait()) => {
                    match res {
                        Ok(status_res) => WaitOutcome::Completed(status_res),
                        Err(_) => WaitOutcome::TimedOut,
                    }
                }
                _ = cancel_notify.notified() => WaitOutcome::Cancelled,
            }
        } else {
            match tokio::time::timeout(timeout, child.wait()).await {
                Ok(status_res) => WaitOutcome::Completed(status_res),
                Err(_) => WaitOutcome::TimedOut,
            }
        };

        let elapsed = started.elapsed();

        match outcome {
            WaitOutcome::TimedOut => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                if let Some(t) = stdin_task {
                    t.abort();
                }
                stdout_task.abort();
                stderr_task.abort();

                let msg = format!(
                    "Git command timed out after {} ms in {}",
                    timeout.as_millis(),
                    worktree_path.display()
                );
                self.record_command(
                    worktree_path,
                    args,
                    elapsed,
                    -1,
                    Some(&msg),
                    Some(AppErrorCode::Timeout),
                );
                Err(AppError::new(AppErrorCode::Timeout, msg))
            }
            WaitOutcome::Cancelled => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                if let Some(t) = stdin_task {
                    t.abort();
                }
                stdout_task.abort();
                stderr_task.abort();

                let msg = format!("Git command cancelled in {}", worktree_path.display());
                self.record_command(
                    worktree_path,
                    args,
                    elapsed,
                    -1,
                    Some(&msg),
                    Some(AppErrorCode::Timeout),
                );
                Err(AppError::new(AppErrorCode::Timeout, msg))
            }
            WaitOutcome::Completed(status_res) => {
                if let Some(t) = stdin_task {
                    let _ = t.await;
                }
                let stdout = stdout_task.await.unwrap_or_default();
                let stderr = stderr_task.await.unwrap_or_default();

                let status = status_res.map_err(|e| {
                    AppError::new(
                        AppErrorCode::IoError,
                        format!("Failed waiting for git command in {}: {e}", worktree_path.display()),
                    )
                })?;

                let exit_code = status.code().unwrap_or(-1);
                let duration_ms = elapsed.as_millis() as u64;
                let stderr_text = String::from_utf8_lossy(&stderr);
                let owned_args: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
                let error_code = if exit_code == 0 {
                    None
                } else {
                    Some(
                        classify_git_stderr(
                            &owned_args,
                            &stderr_text,
                            &String::from_utf8_lossy(&stdout),
                        )
                        .code,
                    )
                };

                let stderr_preview = if stderr_text.trim().is_empty() {
                    None
                } else {
                    Some(truncate_chars(stderr_text.trim(), 512))
                };

                self.record_command(
                    worktree_path,
                    args,
                    elapsed,
                    exit_code,
                    stderr_preview.as_deref(),
                    error_code,
                );

                Ok(GitOutput {
                    stdout,
                    stderr,
                    exit_code,
                    duration_ms,
                })
            }
        }
    }

    fn record_command(
        &self,
        worktree_path: &Path,
        args: &[&str],
        elapsed: Duration,
        exit_code: i32,
        stderr_preview: Option<&str>,
        error_code: Option<AppErrorCode>,
    ) {
        if let Some(ref diag) = self.diagnostics {
            diag.record_git_command(GitCommandLogEntry {
                id: Uuid::new_v4().to_string(),
                timestamp: Utc::now().to_rfc3339(),
                repo_path: worktree_path.display().to_string(),
                args: args.iter().map(|s| (*s).to_string()).collect(),
                duration_ms: elapsed.as_millis() as u64,
                exit_code,
                stderr_preview: stderr_preview.map(ToString::to_string),
                error_code,
            });
        }
    }
}

impl GitService for GitExecutor {
    fn run_read<'a>(&'a self, worktree_path: &'a Path, args: &'a [&'a str]) -> BoxGitFuture<'a, GitOutput> {
        Box::pin(self.run_read(worktree_path, args))
    }

    fn run_read_raw<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput> {
        Box::pin(self.run_read_raw(worktree_path, args))
    }

    fn run_write<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput> {
        Box::pin(self.run_write(worktree_path, args))
    }

    fn run_write_with_stdin<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
        stdin_bytes: &'a [u8],
    ) -> BoxGitFuture<'a, GitOutput> {
        Box::pin(self.run_write_with_stdin(worktree_path, args, stdin_bytes))
    }

    fn run_remote<'a>(
        &'a self,
        worktree_path: &'a Path,
        args: &'a [&'a str],
    ) -> BoxGitFuture<'a, GitOutput> {
        Box::pin(self.run_remote(worktree_path, args))
    }

    fn resolve_git_path<'a>(
        &'a self,
        worktree_path: &'a Path,
        rel_git_path: &'a str,
    ) -> BoxGitFuture<'a, PathBuf> {
        Box::pin(self.resolve_git_path(worktree_path, rel_git_path))
    }

    fn resolve_common_git_dir<'a>(&'a self, worktree_path: &'a Path) -> BoxGitFuture<'a, PathBuf> {
        Box::pin(self.resolve_common_git_dir(worktree_path))
    }
}

/// Rejects arguments containing embedded NUL bytes (`SEC-005`).
pub fn validate_no_nul(arg: &str) -> AppResult<()> {
    if arg.as_bytes().contains(&0) {
        return Err(AppError::new(
            AppErrorCode::InvalidPath,
            "Git argument contains forbidden NUL byte",
        ));
    }
    Ok(())
}

fn validate_args(args: &[&str]) -> AppResult<()> {
    for arg in args {
        validate_no_nul(arg)?;
    }
    Ok(())
}

/// Defense-in-depth enforcement of `BR-002`: bare `git push --force` / `-f` is strictly prohibited.
/// Only `--force-with-lease` is permitted for push commands.
pub fn validate_not_bare_force_push(args: &[&str]) -> AppResult<()> {
    let mut idx = 0;
    while idx < args.len() {
        let token = args[idx];
        // Skip global git flags that take a separate value argument.
        if matches!(token, "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            idx += 2;
            continue;
        }
        if token.starts_with('-') {
            idx += 1;
            continue;
        }
        // First positional argument is the git subcommand.
        if token == "push" {
            for flag in &args[idx + 1..] {
                if *flag == "--" {
                    break;
                }
                if *flag == "--force" || *flag == "-f" {
                    return Err(AppError::new(
                        AppErrorCode::GitError,
                        "Bare `git push --force` is prohibited (BR-002); use `--force-with-lease` instead",
                    ));
                }
                // Guard combined short flags such as `-fu` or `-uf`.
                if flag.starts_with('-')
                    && !flag.starts_with("--")
                    && flag[1..].chars().any(|c| c == 'f')
                {
                    return Err(AppError::new(
                        AppErrorCode::GitError,
                        "Bare `git push -f` is prohibited (BR-002); use `--force-with-lease` instead",
                    ));
                }
            }
        }
        break;
    }
    Ok(())
}

fn ensure_worktree_exists(worktree_path: &Path) -> AppResult<()> {
    if !worktree_path.exists() {
        return Err(AppError::new(
            AppErrorCode::RepoMissing,
            format!("Repository path does not exist: {}", worktree_path.display()),
        ));
    }
    Ok(())
}

/// Classifies Git CLI failure stderr/stdout into structured [`AppError`] codes (`IR-001`).
pub fn classify_git_stderr(args: &[String], stderr: &str, stdout: &str) -> AppError {
    let combined = if stdout.is_empty() {
        stderr.to_string()
    } else if stderr.is_empty() {
        stdout.to_string()
    } else {
        format!("{stderr}\n{stdout}")
    };
    let lower = combined.to_ascii_lowercase();

    let mut extra = AppErrorExtra {
        stderr: if stderr.is_empty() {
            None
        } else {
            Some(stderr.to_string())
        },
        stdout: if stdout.is_empty() {
            None
        } else {
            Some(stdout.to_string())
        },
        ..Default::default()
    };

    // 1. `.git/index.lock` contention
    if lower.contains("index.lock")
        || lower.contains("another git process seems to be running")
        || (lower.contains("unable to create '") && lower.contains(".lock': file exists"))
        || (lower.contains(".lock': file exists"))
    {
        if let Some(lock_path) = extract_lock_path_from_stderr(&combined) {
            extra.lock_path = Some(lock_path);
        }
        let msg = match extra.lock_path {
            Some(ref p) => format!(
                "Git lock file exists at '{p}'. Wait for the concurrent Git process to finish and retry."
            ),
            None => "Git index lock contention detected; wait for the concurrent Git process to finish and retry.".to_string(),
        };
        return AppError::new(AppErrorCode::IndexLocked, msg).with_extra(extra);
    }

    // 2. Merge / revert / stash conflict
    if combined.contains("CONFLICT (")
        || lower.contains("automatic merge failed")
        || lower.contains("fix conflicts and then commit")
        || lower.contains("merge conflict")
        || lower.contains("you have not concluded your merge")
        || lower.contains("resolve all conflicts manually")
        || lower.contains("unmerged files")
        || lower.contains("needs merge")
    {
        let conflicted = extract_conflicted_files(&combined);
        if !conflicted.is_empty() {
            extra.conflicted_files = Some(conflicted);
        }
        return AppError::new(
            AppErrorCode::MergeConflict,
            "Git operation produced merge conflicts that require resolution",
        )
        .with_extra(extra);
    }

    // 3. Git hook rejection (pre-commit, commit-msg, prepare-commit-msg, pre-push, remote hook)
    if lower.contains("pre-commit")
        || lower.contains("commit-msg")
        || lower.contains("prepare-commit-msg")
        || lower.contains("pre-push")
        || lower.contains("pre-receive")
        || lower.contains("hook declined")
        || lower.contains("hook failed")
        || lower.contains("rejected by hook")
        || lower.contains("failed to run hook")
        || (lower.contains("hook") && (lower.contains("rejected") || lower.contains("declined") || lower.contains("aborted")))
    {
        let cmd_label = args.first().map(String::as_str).unwrap_or("git");
        return AppError::new(
            AppErrorCode::HookRejected,
            format!("Git hook rejected `{cmd_label}`; staged changes and draft message were preserved"),
        )
        .with_extra(extra);
    }

    // 4. Authentication / SSH / Keychain credential failure
    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("permission denied (publickey")
        || lower.contains("host key verification failed")
        || lower.contains("http basic: access denied")
        || lower.contains("invalid username or")
        || lower.contains("sign_and_send_pubkey")
        || lower.contains("publickey,keyboard-interactive")
        || (lower.contains("unable to access") && (lower.contains("401") || lower.contains("403")))
    {
        return AppError::new(
            AppErrorCode::AuthRequired,
            "Git remote authentication failed; verify SSH agent (SSH_AUTH_SOCK) or macOS Keychain credentials",
        )
        .with_extra(extra);
    }

    // 5. General Git failure
    let summary = stderr
        .lines()
        .find(|line| !line.trim().is_empty())
        .or_else(|| stdout.lines().find(|line| !line.trim().is_empty()))
        .unwrap_or("Git command failed")
        .trim()
        .to_string();

    AppError::new(AppErrorCode::GitError, summary).with_extra(extra)
}

fn extract_lock_path_from_stderr(text: &str) -> Option<String> {
    // Matches `Unable to create '/path/to/.git/index.lock': File exists.`
    for marker in ["Unable to create '", "unable to create '", "fatal: cannot lock ref '"] {
        if let Some(start) = text.find(marker) {
            let after = &text[start + marker.len()..];
            if let Some(end) = after.find('\'') {
                let candidate = &after[..end];
                if candidate.ends_with(".lock") {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

fn extract_conflicted_files(text: &str) -> Vec<String> {
    let mut files = Vec::new();
    for line in text.lines() {
        if let Some(idx) = line.find("Merge conflict in ") {
            let file = line[idx + "Merge conflict in ".len()..].trim();
            if !file.is_empty() && !files.iter().any(|existing| existing == file) {
                files.push(file.to_string());
            }
        }
    }
    files
}

fn canonicalize_best_effort(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn canonicalize_with_existing_ancestor(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    while !cur.exists() {
        match cur.file_name() {
            Some(name) => {
                missing_tail.push(name.to_os_string());
                if !cur.pop() {
                    return path.to_path_buf();
                }
            }
            None => return path.to_path_buf(),
        }
    }
    let mut base = std::fs::canonicalize(&cur).unwrap_or(cur);
    for seg in missing_tail.into_iter().rev() {
        base.push(seg);
    }
    base
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push_str("...");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_bare_force_push_but_allows_force_with_lease_and_worktree_force() {
        assert!(validate_not_bare_force_push(&["push", "--force", "origin", "main"]).is_err());
        assert!(validate_not_bare_force_push(&["push", "-f", "origin", "main"]).is_err());
        assert!(validate_not_bare_force_push(&["push", "-uf", "origin", "main"]).is_err());
        assert!(validate_not_bare_force_push(&["-C", "/tmp", "push", "--force"]).is_err());

        assert!(
            validate_not_bare_force_push(&["push", "--force-with-lease", "origin", "main"]).is_ok()
        );
        assert!(
            validate_not_bare_force_push(&["push", "--force-with-lease=main:abc123"]).is_ok()
        );
        assert!(validate_not_bare_force_push(&["worktree", "remove", "--force", "/tmp/wt"]).is_ok());
        assert!(validate_not_bare_force_push(&["push", "origin", "--", "--force"]).is_ok());
    }

    #[test]
    fn classifies_stderr_variants_accurately() {
        let lock_err = classify_git_stderr(
            &["add".into()],
            "fatal: Unable to create '/tmp/repo/.git/index.lock': File exists.",
            "",
        );
        assert_eq!(lock_err.code, AppErrorCode::IndexLocked);
        assert_eq!(
            lock_err.extra.as_ref().and_then(|e| e.lock_path.as_deref()),
            Some("/tmp/repo/.git/index.lock")
        );

        let hook_err = classify_git_stderr(
            &["commit".into()],
            "pre-commit hook failed: lint errors found",
            "",
        );
        assert_eq!(hook_err.code, AppErrorCode::HookRejected);

        let conflict_err = classify_git_stderr(
            &["pull".into()],
            "",
            "Auto-merging src/app.rs\nCONFLICT (content): Merge conflict in src/app.rs\nAutomatic merge failed; fix conflicts and then commit the result.",
        );
        assert_eq!(conflict_err.code, AppErrorCode::MergeConflict);
        assert_eq!(
            conflict_err
                .extra
                .as_ref()
                .and_then(|e| e.conflicted_files.as_ref()),
            Some(&vec!["src/app.rs".to_string()])
        );

        let auth_err = classify_git_stderr(
            &["fetch".into()],
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
            "",
        );
        assert_eq!(auth_err.code, AppErrorCode::AuthRequired);

        let generic_err = classify_git_stderr(
            &["status".into()],
            "fatal: not a git repository (or any of the parent directories): .git",
            "",
        );
        assert_eq!(generic_err.code, AppErrorCode::GitError);
    }

    #[test]
    fn rejects_nul_bytes_in_arguments() {
        assert!(validate_no_nul("normal-path.txt").is_ok());
        assert!(validate_no_nul("bad\0path").is_err());
    }
}
