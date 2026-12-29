import { FolderGit2, FolderOpen } from 'lucide-react';
import { zhCN } from '../../i18n/zhCN';
import { RadarNotice } from './IntakeConfirmSheet';
import { useRadarStore } from './radarStore';

export function OnboardingEmptyState() {
  const busy = useRadarStore((s) => s.intakeBusy);
  const pick = useRadarStore((s) => s.pickFoldersForIntake);
  return (
    <section className="radar-welcome" data-testid="onboarding-empty-state">
      <FolderGit2 size={56} strokeWidth={1.3} aria-hidden />
      <h1>添加你的第一个仓库</h1>
      <p>将 Git 仓库或包含多个仓库的文件夹拖到这里</p>
      <button className="btn btn-primary" data-testid="onboarding-pick" disabled={busy} onClick={pick}>
        <FolderOpen size={16} /> {busy ? '正在查找仓库…' : zhCN.intake}
      </button>
      <RadarNotice />
    </section>
  );
}
