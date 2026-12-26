import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FolderOpen,
  KeyRound,
  Lock,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import type {
  DiagnosticsSnapshot,
  GitCommandLogEntry,
  ProcessFootprintEntry,
} from '../../types/ipc';
import {
  extractLockPathFromText,
  normalizeAppError,
  useCommitStore,
} from '../commit-drawer/commitStore';

export interface DiagnosticsDrawerProps {
  onClose: () => void;
}

const MEMORY_BUDGET_MB = 300;

function formatRoleLabel(role: ProcessFootprintEntry['role']): string {
  switch (role) {
    case 'main':
      return 'wa-diff';
    case 'webkit_webcontent':
      return 'WebKit.WebContent';
    case 'webkit_gpu':
      return 'WebKit.GPU';
    case 'webkit_networking':
      return 'WebKit.Networking';
    default:
      return 'Other';
  }
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toISOString().slice(11, 19);
  } catch {
    return iso;
  }
}

function shortRepoLabel(repoPath: string): string {
  const parts = repoPath.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? repoPath;
}

export function DiagnosticsDrawer({ onClose }: DiagnosticsDrawerProps) {
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [expandedCmdId, setExpandedCmdId] = useState<string | null>(null);

  const lastCommitError = useCommitStore((s) => s.lastError);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await invoke<DiagnosticsSnapshot>('get_diagnostics_snapshot');
      setSnapshot(next);
    } catch (err) {
      setLoadError(normalizeAppError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const orderedCommands = useMemo<GitCommandLogEntry[]>(() => {
    if (!snapshot) return [];
    const reversed = [...snapshot.recentCommands].reverse();
    return errorsOnly ? reversed.filter((c) => c.exitCode !== 0) : reversed;
  }, [snapshot, errorsOnly]);

  const errorCount = useMemo(
    () =>
      snapshot
        ? snapshot.recentCommands.filter((c) => c.exitCode !== 0).length
        : 0,
    [snapshot]
  );

  // Extract latest actionable `INDEX_LOCKED` lockPath (`OBS-003`) from either active UI error or recent commands.
  const latestLockHint = useMemo(() => {
    if (lastCommitError?.code === 'INDEX_LOCKED') {
      const resolved =
        lastCommitError.lockPath ??
        extractLockPathFromText(lastCommitError.stderr) ??
        extractLockPathFromText(lastCommitError.message);
      if (resolved) {
        return {
          lockPath: resolved,
          timestamp: null as string | null,
        };
      }
    }
    if (!snapshot) return null;
    for (let i = snapshot.recentCommands.length - 1; i >= 0; i -= 1) {
      const cmd = snapshot.recentCommands[i];
      if (cmd.errorCode === 'INDEX_LOCKED') {
        const extracted = extractLockPathFromText(cmd.stderrPreview);
        return {
          lockPath: extracted ?? `${cmd.repoPath}/.git/index.lock`,
          timestamp: cmd.timestamp,
        };
      }
    }
    return null;
  }, [lastCommitError, snapshot]);

  // Extract latest `HOOK_REJECTED` output (`OBS-002`, `FR-020`).
  const latestHookHint = useMemo(() => {
    if (lastCommitError?.code === 'HOOK_REJECTED') {
      return {
        command: 'git commit',
        output:
          [lastCommitError.stderr, lastCommitError.stdout]
            .filter((s) => s && s.trim().length > 0)
            .join('\n') || lastCommitError.message,
      };
    }
    if (!snapshot) return null;
    for (let i = snapshot.recentCommands.length - 1; i >= 0; i -= 1) {
      const cmd = snapshot.recentCommands[i];
      if (cmd.errorCode === 'HOOK_REJECTED') {
        return {
          command: `git ${cmd.args.join(' ')}`,
          output: cmd.stderrPreview ?? 'Git hook returned a non-zero exit code.',
        };
      }
    }
    return null;
  }, [lastCommitError, snapshot]);

  // Detect recent `AUTH_REQUIRED` errors (`OBS-003`).
  const latestAuthFailure = useMemo(() => {
    if (lastCommitError?.code === 'AUTH_REQUIRED') {
      return lastCommitError.stderr || lastCommitError.message;
    }
    if (!snapshot) return null;
    for (let i = snapshot.recentCommands.length - 1; i >= 0; i -= 1) {
      const cmd = snapshot.recentCommands[i];
      if (cmd.errorCode === 'AUTH_REQUIRED') {
        return (
          cmd.stderrPreview ??
          'Remote Git authentication failed; check SSH_AUTH_SOCK and macOS Keychain.'
        );
      }
    }
    return null;
  }, [lastCommitError, snapshot]);

  const memoryMb = snapshot?.memory.totalMb ?? 0;
  const memoryOverBudget = memoryMb > MEMORY_BUDGET_MB;
  const memoryPct = Math.min(100, Math.round((memoryMb / MEMORY_BUDGET_MB) * 100));

  return (
    <div
      data-testid="diagnostics-drawer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        maxHeight: '52vh',
        minHeight: 260,
        background: 'var(--bg-surface)',
        borderTop: '1px solid var(--border-strong)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 14px',
          background: 'var(--bg-surface-elevated)',
          borderBottom: '1px solid var(--border-subtle)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Activity size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <strong style={{ fontSize: 12.5 }}>Diagnostics &amp; Git Command Log</strong>
          {snapshot && (
            <>
              <span
                className={`badge mono ${
                  memoryOverBudget ? 'badge-danger' : 'badge-add'
                }`}
                data-testid="diagnostics-memory-pill"
              >
                <Cpu size={10} />
                {snapshot.memory.totalMb.toFixed(1)} MB / {MEMORY_BUDGET_MB} MB
              </span>
              <span
                className="badge mono"
                data-testid="diagnostics-watched-count"
              >
                {snapshot.watchedRepoCount} watched repo
                {snapshot.watchedRepoCount === 1 ? '' : 's'}
              </span>
              <span className="badge mono">
                {snapshot.recentCommands.length} cmd
                {snapshot.recentCommands.length === 1 ? '' : 's'}
              </span>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="btn"
            data-testid="diagnostics-refresh-btn"
            disabled={loading}
            onClick={() => void loadSnapshot()}
            style={{ padding: '3px 8px', fontSize: 11.5 }}
          >
            <RefreshCw size={12} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Close Diagnostics Drawer"
            data-testid="diagnostics-close-btn"
            onClick={onClose}
            style={{ padding: '3px 8px', fontSize: 11.5 }}
          >
            <X size={12} />
            Close
          </button>
        </div>
      </div>

      {/* Content */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '8px 14px 58px',
          overflowY: 'auto',
          minHeight: 0,
          flex: 1,
        }}
      >
        {loadError && (
          <div
            role="alert"
            data-testid="diagnostics-error"
            style={{
              padding: '7px 10px',
              borderRadius: 6,
              background: 'var(--danger-bg)',
              color: 'var(--danger-fg)',
              fontSize: 12,
            }}
          >
            Failed to load diagnostics snapshot: {loadError}
          </div>
        )}

        {snapshot && (
          <>
            {/* Top 2-column strip: Live Memory Breakdown (OBS-002) + Actionable Hints (OBS-003) */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(290px, 1fr) minmax(300px, 1.1fr)',
                gap: 10,
              }}
            >
              {/* OBS-002: Live macOS phys_footprint Breakdown */}
              <div
                data-testid="diagnostics-memory-card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--bg-app)',
                  border: '1px solid var(--border-subtle)',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={13} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 12 }}>macOS phys_footprint (OBS-002)</strong>
                  </div>
                  <span
                    className="badge mono"
                    data-testid="diagnostics-attribution-method"
                    style={{ fontSize: 10 }}
                  >
                    {snapshot.memory.attributionMethod}
                  </span>
                </div>

                {/* Budget bar */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {snapshot.memory.totalMb.toFixed(2)} MB total
                    </span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                      Target ≤ {MEMORY_BUDGET_MB} MB
                    </span>
                  </div>
                  <div
                    style={{
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--bg-surface-elevated)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${memoryPct}%`,
                        height: '100%',
                        background: memoryOverBudget
                          ? 'var(--danger-fg)'
                          : memoryPct > 80
                            ? 'var(--warn-fg)'
                            : 'var(--add-fg)',
                        borderRadius: 999,
                      }}
                    />
                  </div>
                </div>

                {/* Per-PID Process Table */}
                <div
                  style={{
                    borderRadius: 5,
                    border: '1px solid var(--border-subtle)',
                    overflow: 'hidden',
                  }}
                >
                  <table
                    data-testid="diagnostics-process-table"
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 11,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          background: 'var(--bg-surface-elevated)',
                          color: 'var(--text-muted)',
                          textAlign: 'left',
                        }}
                      >
                        <th style={{ padding: '2px 6px', fontWeight: 600 }}>PID</th>
                        <th style={{ padding: '2px 6px', fontWeight: 600 }}>Role</th>
                        <th style={{ padding: '2px 6px', fontWeight: 600 }}>Process</th>
                        <th
                          style={{
                            padding: '2px 6px',
                            fontWeight: 600,
                            textAlign: 'right',
                          }}
                        >
                          Footprint
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.memory.processes.map((proc) => (
                        <tr
                          key={`${proc.pid}-${proc.role}`}
                          data-testid={`diagnostics-proc-${proc.pid}`}
                          style={{ borderTop: '1px solid var(--border-subtle)' }}
                        >
                          <td className="mono" style={{ padding: '2px 6px' }}>
                            {proc.pid}
                          </td>
                          <td style={{ padding: '2px 6px', fontWeight: 500 }}>
                            {formatRoleLabel(proc.role)}
                          </td>
                          <td
                            className="mono"
                            style={{
                              padding: '2px 6px',
                              color: 'var(--text-secondary)',
                              maxWidth: 130,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={proc.name}
                          >
                            {proc.name}
                          </td>
                          <td
                            className="mono"
                            style={{
                              padding: '2px 6px',
                              textAlign: 'right',
                              fontWeight: 600,
                            }}
                          >
                            {formatBytesMb(proc.physFootprintBytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Local Storage Paths */}
                <div
                  data-testid="diagnostics-paths"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    fontSize: 10.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <FolderOpen size={10} style={{ flexShrink: 0 }} />
                    <span style={{ flexShrink: 0 }}>Logs:</span>
                    <span
                      className="mono"
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={snapshot.logDir}
                    >
                      {snapshot.logDir}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <FolderOpen size={10} style={{ flexShrink: 0 }} />
                    <span style={{ flexShrink: 0 }}>SQLite DB:</span>
                    <span
                      className="mono"
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={snapshot.dbPath}
                    >
                      {snapshot.dbPath}
                    </span>
                  </div>
                </div>
              </div>

              {/* OBS-003: Actionable Diagnostic Hints (EnvResolver + index.lock + Hook/Auth) */}
              <div
                data-testid="diagnostics-obs003-panel"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--bg-app)',
                  border: '1px solid var(--border-subtle)',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Terminal size={13} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 12 }}>
                      Actionable Diagnostic Hints (OBS-003)
                    </strong>
                  </div>
                  <span className="badge mono" style={{ fontSize: 10 }}>
                    {snapshot.envHints.shell || 'unresolved'} ·{' '}
                    {snapshot.envHints.probeDurationMs} ms
                  </span>
                </div>

                {/* EnvResolver Status Pills */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  <span
                    data-testid="env-hint-path"
                    className={`badge mono ${
                      snapshot.envHints.pathPresent ? 'badge-add' : 'badge-danger'
                    }`}
                  >
                    PATH: {snapshot.envHints.pathPresent ? 'OK' : 'Missing'}
                  </span>
                  <span
                    data-testid="env-hint-ssh"
                    className={`badge mono ${
                      snapshot.envHints.sshAuthSockPresent ? 'badge-add' : 'badge-warn'
                    }`}
                  >
                    SSH_AUTH_SOCK:{' '}
                    {snapshot.envHints.sshAuthSockPresent ? 'Present' : 'Missing'}
                  </span>
                  <span
                    data-testid="env-hint-gnupg"
                    className={`badge mono ${
                      snapshot.envHints.gnupgHomePresent ? 'badge-add' : ''
                    }`}
                  >
                    GNUPGHOME: {snapshot.envHints.gnupgHomePresent ? 'Set' : 'Default'}
                  </span>
                  {snapshot.envHints.probeTimedOut && (
                    <span
                      data-testid="env-hint-timeout"
                      className="badge badge-warn"
                    >
                      <AlertTriangle size={10} />
                      Shell probe timed out (&gt; 3 s)
                    </span>
                  )}
                </div>

                {/* Actionable EnvResolver warnings */}
                {!snapshot.envHints.sshAuthSockPresent && (
                  <div
                    data-testid="env-hint-ssh-warning"
                    style={{
                      padding: '5px 8px',
                      borderRadius: 5,
                      background: 'var(--warn-bg)',
                      color: 'var(--text-primary)',
                      fontSize: 11,
                    }}
                  >
                    <strong>SSH_AUTH_SOCK not detected:</strong> SSH remote operations may
                    fail unless <code className="mono">ssh-agent</code> is running or macOS
                    Keychain credential helper is configured.
                  </div>
                )}

                {snapshot.envHints.probeTimedOut && (
                  <div
                    style={{
                      padding: '5px 8px',
                      borderRadius: 5,
                      background: 'var(--warn-bg)',
                      color: 'var(--text-primary)',
                      fontSize: 11,
                    }}
                  >
                    <strong>Login shell probe timed out:</strong> wa-diff fell back to default
                    macOS + Homebrew <code className="mono">PATH</code>. Check slow commands
                    in your shell profile.
                  </div>
                )}

                {/* Resolved INDEX_LOCKED hint */}
                {latestLockHint && (
                  <div
                    data-testid="diagnostics-lock-hint"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      padding: '5px 7px',
                      borderRadius: 5,
                      background: 'var(--warn-bg)',
                      border: '1px solid var(--warn-fg)',
                      fontSize: 11,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <Lock size={12} style={{ color: 'var(--warn-fg)', flexShrink: 0 }} />
                      <strong style={{ color: 'var(--warn-fg)' }}>
                        Recent INDEX_LOCKED Contention
                      </strong>
                    </div>
                    <div
                      className="mono"
                      data-testid="diagnostics-lock-path"
                      style={{
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--bg-surface)',
                        overflowWrap: 'anywhere',
                        fontSize: 10.5,
                      }}
                    >
                      {latestLockHint.lockPath}
                    </div>
                    <span style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>
                      Wait for the active Git process to complete, then retry (wa-diff never
                      auto-deletes lock files).
                    </span>
                  </div>
                )}

                {/* Recent HOOK_REJECTED detail */}
                {latestHookHint && (
                  <div
                    data-testid="diagnostics-hook-hint"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      padding: '5px 7px',
                      borderRadius: 5,
                      background: 'var(--danger-bg)',
                      border: '1px solid var(--danger-fg)',
                      fontSize: 11,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <AlertOctagon
                        size={12}
                        style={{ color: 'var(--danger-fg)', flexShrink: 0 }}
                      />
                      <strong style={{ color: 'var(--danger-fg)' }}>
                        Recent Hook Rejection ({latestHookHint.command})
                      </strong>
                    </div>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: '3px 6px',
                        borderRadius: 4,
                        background: 'var(--bg-surface)',
                        fontSize: 10.5,
                        maxHeight: 54,
                        overflow: 'auto',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {latestHookHint.output}
                    </pre>
                  </div>
                )}

                {/* Recent AUTH_REQUIRED hint */}
                {latestAuthFailure && (
                  <div
                    data-testid="diagnostics-auth-hint"
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 5,
                      background: 'var(--danger-bg)',
                      fontSize: 11,
                    }}
                  >
                    <KeyRound
                      size={12}
                      style={{ color: 'var(--danger-fg)', flexShrink: 0, marginTop: 2 }}
                    />
                    <span>
                      <strong>Remote Auth Failure:</strong> {latestAuthFailure}
                    </span>
                  </div>
                )}

                {!latestLockHint && !latestHookHint && !latestAuthFailure && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      marginTop: 'auto',
                    }}
                  >
                    <CheckCircle2 size={12} style={{ color: 'var(--add-fg)' }} />
                    <span>No active index.lock, hook rejection, or auth faults detected.</span>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Section: Recent Git Command Log Table */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                borderRadius: 7,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '5px 10px',
                  background: 'var(--bg-surface-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 11.5,
                }}
              >
                <strong>Recent Git Commands</strong>
                <div style={{ display: 'inline-flex', gap: 4 }}>
                  <button
                    type="button"
                    className={`btn ${!errorsOnly ? 'btn-primary' : ''}`}
                    data-testid="diagnostics-filter-all"
                    onClick={() => setErrorsOnly(false)}
                    style={{ padding: '1px 7px', fontSize: 10.5 }}
                  >
                    All ({snapshot.recentCommands.length})
                  </button>
                  <button
                    type="button"
                    className={`btn ${errorsOnly ? 'btn-primary' : ''}`}
                    data-testid="diagnostics-filter-errors"
                    onClick={() => setErrorsOnly(true)}
                    style={{ padding: '1px 7px', fontSize: 10.5 }}
                  >
                    Errors ({errorCount})
                  </button>
                </div>
              </div>

              {orderedCommands.length === 0 ? (
                <div
                  style={{
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                  }}
                >
                  {errorsOnly
                    ? 'No failing Git commands recorded.'
                    : 'No Git commands recorded yet.'}
                </div>
              ) : (
                <div style={{ maxHeight: 165, overflowY: 'auto' }}>
                  <table
                    data-testid="diagnostics-command-table"
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 11,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          background: 'var(--bg-surface)',
                          color: 'var(--text-muted)',
                          textAlign: 'left',
                          borderBottom: '1px solid var(--border-subtle)',
                        }}
                      >
                        <th style={{ padding: '4px 8px', width: 68 }}>Time</th>
                        <th style={{ padding: '4px 8px', width: 110 }}>Repo</th>
                        <th style={{ padding: '4px 8px' }}>Command</th>
                        <th style={{ padding: '4px 8px', width: 66, textAlign: 'right' }}>
                          Duration
                        </th>
                        <th style={{ padding: '4px 8px', width: 42, textAlign: 'right' }}>
                          Exit
                        </th>
                        <th style={{ padding: '4px 8px', width: 118 }}>Code</th>
                        <th style={{ padding: '4px 8px' }}>Stderr</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderedCommands.map((cmd) => {
                        const failed = cmd.exitCode !== 0;
                        const expanded = expandedCmdId === cmd.id;
                        return (
                          <tr
                            key={cmd.id}
                            data-testid={`diagnostics-cmd-row-${cmd.id}`}
                            onClick={() => {
                              if (cmd.stderrPreview) {
                                setExpandedCmdId(expanded ? null : cmd.id);
                              }
                            }}
                            style={{
                              borderTop: '1px solid var(--border-subtle)',
                              background: failed ? 'var(--danger-bg)' : 'transparent',
                              cursor: cmd.stderrPreview ? 'pointer' : 'default',
                            }}
                          >
                            <td className="mono" style={{ padding: '4px 8px', color: 'var(--text-muted)' }}>
                              {formatShortTime(cmd.timestamp)}
                            </td>
                            <td
                              className="mono"
                              style={{
                                padding: '4px 8px',
                                maxWidth: 110,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={cmd.repoPath}
                            >
                              {shortRepoLabel(cmd.repoPath)}
                            </td>
                            <td
                              className="mono"
                              style={{
                                padding: '4px 8px',
                                maxWidth: 260,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={`git ${cmd.args.join(' ')}`}
                            >
                              git {cmd.args.join(' ')}
                            </td>
                            <td
                              className="mono"
                              style={{ padding: '4px 8px', textAlign: 'right' }}
                            >
                              {cmd.durationMs} ms
                            </td>
                            <td
                              className="mono"
                              style={{
                                padding: '4px 8px',
                                textAlign: 'right',
                                fontWeight: 600,
                                color: failed ? 'var(--danger-fg)' : 'var(--add-fg)',
                              }}
                            >
                              {cmd.exitCode}
                            </td>
                            <td className="mono" style={{ padding: '4px 8px' }}>
                              {cmd.errorCode ? (
                                <span className="badge badge-danger" style={{ fontSize: 9.5 }}>
                                  {cmd.errorCode}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>OK</span>
                              )}
                            </td>
                            <td
                              className="mono"
                              style={{
                                padding: '4px 8px',
                                maxWidth: 240,
                                overflow: expanded ? 'visible' : 'hidden',
                                textOverflow: expanded ? 'clip' : 'ellipsis',
                                whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                                color: failed ? 'var(--danger-fg)' : 'var(--text-muted)',
                              }}
                              title={cmd.stderrPreview ?? ''}
                            >
                              {cmd.stderrPreview ?? '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
