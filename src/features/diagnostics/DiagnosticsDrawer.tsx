import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy, RefreshCw, X } from 'lucide-react';
import { formatAppErrorSummary, zhCN } from '../../i18n/zhCN';
import type { DiagnosticsSnapshot, GitCommandLogEntry } from '../../types/ipc';
import { extractLockPathFromText, normalizeAppError, useCommitStore } from '../commit-drawer/commitStore';
import '../radar/radar.css';

const processNames = {
  main: 'wa-diff',
  webkit_webcontent: 'WebKit.WebContent',
  webkit_networking: 'WebKit.Networking',
  webkit_gpu: 'WebKit.GPU',
  other: '其他进程',
};

function CommandLog({ command }: { command: GitCommandLogEntry }) {
  const [copied, setCopied] = useState('');
  const { timestamp, exitCode, args, stderrPreview, repoPath, durationMs, id } = command;
  const copy = async () => {
    try {
      await invoke('copy_to_clipboard', { text: stderrPreview });
      setCopied('已复制');
    } catch {
      setCopied('复制失败，点按重试');
    }
  };
  return (
    <details data-testid={`diagnostics-cmd-row-${id}`}>
      <summary>
        <time className="radar-caption" title={timestamp}>{new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</time>
        <code>{`git ${args.join(' ')}`}</code>
        <span className={exitCode ? 'radar-minus' : 'radar-caption'}>{exitCode ? `退出码 ${exitCode}` : `${durationMs} ms`}</span>
      </summary>
      <p>{repoPath} · {durationMs} ms · 退出码 {exitCode}</p>
      {stderrPreview && <>
        <pre>{stderrPreview}</pre>
        <button className="btn" onClick={copy} data-testid={`diagnostics-copy-${id}`}>
          <Copy size={12} />{copied || '复制错误输出'}
        </button>
      </>}
    </details>
  );
}

function DiagnosticHints({ snapshot }: { snapshot: DiagnosticsSnapshot }) {
  const last = useCommitStore((s) => s.lastError);
  const commands = [...snapshot.recentCommands].reverse();
  const lock = commands.find((cmd) => cmd.errorCode === 'INDEX_LOCKED');
  const lockPath = last?.code === 'INDEX_LOCKED'
    ? last.lockPath || extractLockPathFromText(last.stderr) || extractLockPathFromText(last.message)
    : extractLockPathFromText(lock?.stderrPreview);
  const hook = commands.find((cmd) => cmd.errorCode === 'HOOK_REJECTED');
  const auth = commands.find((cmd) => cmd.errorCode === 'AUTH_REQUIRED');
  const env = snapshot.envHints;
  return (
    <>
      <h3>环境与故障提示</h3>
      <section className="radar-group">
        <div className="radar-line">
          <span data-testid="env-hint-path">PATH {env.pathPresent ? '已设置' : '未设置'}</span>
          <span data-testid="env-hint-ssh">SSH_AUTH_SOCK {env.sshAuthSockPresent ? '已设置' : '未设置'}</span>
          <span data-testid="env-hint-gnupg">GNUPGHOME {env.gnupgHomePresent ? '已设置' : '未设置'}</span>
        </div>
        <p>登录环境 {env.shell} · {env.probeDurationMs} ms</p>
        {env.probeTimedOut && <p className="radar-warning" data-testid="env-hint-timeout">读取登录环境超时，请检查启动脚本。</p>}
        {!env.sshAuthSockPresent && <p data-testid="env-hint-ssh-warning">使用 SSH 访问远程仓库前，请确认 SSH 代理已启动。</p>}
        {(lock || last?.code === 'INDEX_LOCKED') && <div data-testid="diagnostics-lock-hint">
          <p>Git 索引被占用，请等待其他 Git 操作完成后重试。</p>
          {lockPath && <code data-testid="diagnostics-lock-path">{lockPath}</code>}
        </div>}
        {(hook || last?.code === 'HOOK_REJECTED') && <details data-testid="diagnostics-hook-hint">
          <summary>Git Hook 拒绝了 Commit</summary>
          <pre>{last?.code === 'HOOK_REJECTED'
            ? [last.stderr, last.stdout].filter(Boolean).join('\n') || formatAppErrorSummary(last)
            : hook?.stderrPreview}</pre>
        </details>}
        {(auth || last?.code === 'AUTH_REQUIRED') && <details data-testid="diagnostics-auth-hint">
          <summary>远程身份验证失败，请检查 SSH 和 macOS 钥匙串</summary>
          <pre>{last?.code === 'AUTH_REQUIRED' ? last.stderr : auth?.stderrPreview}</pre>
        </details>}
      </section>
    </>
  );
}

export function DiagnosticsPanel() {
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [error, setError] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      setSnapshot(await invoke<DiagnosticsSnapshot>('get_diagnostics_snapshot'));
      setError('');
    } catch (err) {
      setError(formatAppErrorSummary(normalizeAppError(err)));
    } finally {
      pending.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => { if (!document.hidden) void refresh(); }, 10000);
    return () => clearInterval(interval);
  }, [refresh]);

  const memory = snapshot?.memory;
  const commands = [...(snapshot?.recentCommands ?? [])].reverse();
  const errors = commands.filter((cmd) => cmd.exitCode !== 0);
  return (
    <div className="radar-diagnostics" data-testid="diagnostics-panel">
      <div className="radar-line">
        <h3>{snapshot ? <span data-testid="diagnostics-watched-count">正在监控 {snapshot.watchedRepoCount} 个仓库</span> : '运行状态'}</h3>
        <button className="btn" onClick={refresh} data-testid="diagnostics-refresh-btn"><RefreshCw size={13} />{zhCN.refresh}</button>
      </div>
      {error && <div className="radar-warning" data-testid="diagnostics-error">{error}</div>}
      {snapshot && memory && <>
        <section className="radar-group" data-testid="diagnostics-memory-card">
          <details>
            <summary>内存占用 <span className="radar-caption">phys_footprint</span>
              <strong data-testid="diagnostics-memory-pill" className={memory.totalMb > 300 ? 'radar-minus' : ''}>
                {memory.totalMb.toFixed(1)} MB
              </strong>
            </summary>
            <p>统计方式 <code data-testid="diagnostics-attribution-method">{memory.attributionMethod}</code> · 预算 300 MB</p>
            {memory.processes.map(({ pid, name, role, physFootprintBytes }) => (
              <div key={pid} data-testid={`diagnostics-proc-${pid}`} className="radar-line mono" title={name}>
                <span className="radar-ellipsis">{processNames[role]} · PID {pid}</span>
                {(physFootprintBytes / 1048576).toFixed(1)} MB
              </div>
            ))}
          </details>
          <details data-testid="diagnostics-paths">
            <summary>本地存储位置</summary>
            <p>日志目录 <code>{snapshot.logDir}</code></p>
            <p>数据库 <code>{snapshot.dbPath}</code></p>
          </details>
        </section>
        <DiagnosticHints snapshot={snapshot} />
        <div className="radar-line">
          <h3>最近的 Git 命令</h3>
          <div className="radar-segment">
            <button data-testid="diagnostics-filter-all" aria-pressed={!errorsOnly} onClick={() => setErrorsOnly(false)}>全部</button>
            <button data-testid="diagnostics-filter-errors" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(true)}>错误 ({errors.length})</button>
          </div>
        </div>
        <div className="radar-group" data-testid="diagnostics-command-table">
          {!(errorsOnly ? errors : commands).length && <p>暂无记录</p>}
          {(errorsOnly ? errors : commands).map((command) => <CommandLog key={command.id} command={command} />)}
        </div>
      </>}
    </div>
  );
}

export function DiagnosticsDrawer({ onClose }: { onClose: () => void }) {
  return (
    <div data-testid="diagnostics-drawer" className="radar-sheet-body">
      <button className="radar-icon" onClick={onClose} aria-label={zhCN.close} data-testid="diagnostics-close-btn">
        <X size={14} />
      </button>
      <DiagnosticsPanel />
    </div>
  );
}
