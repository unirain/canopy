import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, FolderGit2, X } from 'lucide-react';
import type { IntakeConfirmSheetProps } from '../../types/slots';
import type { SkippedItem, WorktreeSummary } from '../../types/ipc';
import { zhCN } from '../../i18n/zhCN';
import { resolveTargetWorktree, useRadarStore } from './radarStore';
import './radar.css';

export function Sheet({ title, name, onClose, children }: {
  title: string;
  name: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={`radar-sheet ${name}`} data-testid={name} aria-label={title}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          onClose();
        }
      }}>
      {children}
    </dialog>
  );
}

function SkippedItems({ items }: { items: SkippedItem[] }) {
  return items.length ? (
    <div className="radar-skipped" data-testid="intake-skipped-items">
      {items.map(({ path, reason }, index) => (
        <div key={index} title={path}>已跳过 {path.split('/').pop()} · {reason}</div>
      ))}
    </div>
  ) : null;
}

export function RadarNotice({ floating = false }: { floating?: boolean }) {
  const error = useRadarStore((s) => s.error);
  const skipped = useRadarStore((s) => s.skippedItems);
  const clear = useRadarStore((s) => s.clearError);
  if (!error && !skipped.length) return null;
  return (
    <div className={`radar-notice${floating ? ' floating' : ''}`} role="status" data-testid="radar-error-banner">
      <AlertCircle size={15} />
      <div>{error}<SkippedItems items={skipped} /></div>
      <button className="radar-icon" aria-label={zhCN.close} onClick={clear}><X size={14} /></button>
    </div>
  );
}

export function IntakeConfirmSheet({ preview, onConfirm, onCancel, busy }: IntakeConfirmSheetProps) {
  const [choices, setChoices] = useState(() => preview.parentCandidates.map(({ repos }, parentIndex) => ({
    parentIndex,
    addAsRoot: true,
    selectedRepoIndices: repos.map((_, index) => index),
  })));
  const count = choices.reduce((sum, choice) => sum + (choice.addAsRoot
    ? preview.parentCandidates[choice.parentIndex].repos.length
    : choice.selectedRepoIndices.length), 0);
  const cancel = () => { if (!busy) onCancel(); };
  return (
    <Sheet name="intake-confirm-sheet" title="添加仓库" onClose={cancel}>
      <header><h2>添加仓库</h2></header>
      <div className="radar-sheet-body">
        {preview.autoCommittedRepoIds.length > 0 && (
          <p>已直接添加 {preview.autoCommittedRepoIds.length} 个仓库。取消后仍会保留这些仓库。</p>
        )}
        <SkippedItems items={preview.skippedItems} />
        {preview.parentCandidates.map(({ name, path, repos, worktreeCount, truncated }, index) => {
          const choice = choices[index];
          const { addAsRoot, selectedRepoIndices } = choice;
          const update = (patch: Partial<typeof choice>) => setChoices((prev) =>
            prev.map((entry, i) => index === i ? { ...entry, ...patch } : entry)
          );
          return (
            <section key={path} className="radar-group">
              <div className="radar-line">
                <FolderGit2 size={18} />
                <strong className="radar-ellipsis" title={path}>{name}</strong>
                <span className="radar-caption">{repos.length} 个仓库 · {worktreeCount} 个 Worktree</span>
              </div>
              {truncated && <div className="radar-warning">已达到扫描上限，仅显示前 100 个仓库。</div>}
              <label className="radar-line">
                <input type="checkbox" data-testid={`intake-root-${index}`} checked={addAsRoot}
                  disabled={busy} onChange={() => update({ addAsRoot: !addAsRoot })} />
                持续自动监控此目录
              </label>
              <details open={!addAsRoot} className="intake-choices">
                <summary>{addAsRoot ? '查看发现的仓库' : `选择要添加的仓库（${selectedRepoIndices.length}/${repos.length}）`}</summary>
                {!addAsRoot && (
                  <button className="radar-link" disabled={busy} onClick={() => update({
                    selectedRepoIndices: selectedRepoIndices.length ? [] : repos.map((_, i) => i),
                  })}>{selectedRepoIndices.length ? '取消全选' : '全选'}</button>
                )}
                {repos.map((repo, i) => (
                  <label key={repo} className="radar-line" title={repo}>
                    {!addAsRoot && <input type="checkbox" disabled={busy} checked={selectedRepoIndices.includes(i)}
                      data-testid={`intake-repo-${index}-${i}`}
                      onChange={(event) => update({ selectedRepoIndices: event.target.checked
                        ? [...selectedRepoIndices, i] : selectedRepoIndices.filter((n) => n !== i) })} />}
                    <span className="mono radar-ellipsis">{repo.startsWith(path + '/') ? repo.slice(path.length + 1) : repo}</span>
                  </label>
                ))}
              </details>
            </section>
          );
        })}
      </div>
      <footer>
        <button className="btn" disabled={busy} onClick={cancel} data-testid="intake-cancel">{zhCN.cancel}</button>
        <button className="btn btn-primary" disabled={!count || busy} data-testid="intake-confirm"
          onClick={() => onConfirm(choices.map((choice) => choice.addAsRoot
            ? { parentIndex: choice.parentIndex, addAsRoot: true } : choice))}>
          {busy ? '正在添加…' : `添加 ${count} 个仓库`}
        </button>
      </footer>
    </Sheet>
  );
}

// Stays mounted across workspace transitions, including the very first intake.
export function RadarOverlays({ onSelectWorktree, selectedWorktreeId }: {
  onSelectWorktree: (wt: WorktreeSummary) => void;
  selectedWorktreeId?: string | null;
  onSelectAllDirty?: () => void;
}) {
  const preview = useRadarStore((s) => s.intakePreview);
  const busy = useRadarStore((s) => s.intakeBusy);
  const navigation = useRadarStore((s) => s.intakeNavigation);
  const hasWorkspace = useRadarStore((s) => s.repoIds.length + s.roots.length > 0);
  useEffect(() => {
    const state = useRadarStore.getState();
    if (!navigation || state.intakeNavigation !== navigation) return;
    useRadarStore.setState({ intakeNavigation: null });
    const tree = resolveTargetWorktree(state, { ...navigation, selectedWorktreeId });
    if (tree) onSelectWorktree(tree);
  }, [navigation, onSelectWorktree, selectedWorktreeId]);

  if (!preview) return hasWorkspace ? <RadarNotice floating /> : null;
  return <IntakeConfirmSheet key={preview.intakeToken} preview={preview} busy={busy}
    onConfirm={useRadarStore.getState().confirmWorkspaceIntake}
    onCancel={useRadarStore.getState().cancelWorkspaceIntake} />;
}
