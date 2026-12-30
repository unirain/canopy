import { useEffect, useState } from 'react';
import { Activity, AppWindow, Folder, FolderGit2, Palette, Plus, RefreshCw, X } from 'lucide-react';
import { useAppearance, selectTheme } from '../../utils/appearance';
import { themes, type ThemeId } from '../../utils/uiPrefs';
import { zhCN } from '../../i18n/zhCN';
import type { PreferencesModalProps, PreferencesTab } from '../../types/slots';
import { DiagnosticsPanel } from '../diagnostics/DiagnosticsDrawer';
import { RadarNotice, Sheet } from './IntakeConfirmSheet';
import { useDiffStore } from '../diff/diffStore';
import { useRadarStore } from './radarStore';

const tabs = [
  { id: 'repos', label: '仓库与监控目录', Icon: FolderGit2 },
  { id: 'appearance', label: '外观', Icon: Palette },
  { id: 'editor', label: '外部编辑器', Icon: AppWindow },
  { id: 'diagnostics', label: zhCN.diagnostics, Icon: Activity },
] as const;

function RepositoryPreferences() {
  const editing = useDiffStore(s => s.draftOwner);
  const roots = useRadarStore((s) => s.roots);
  const repos = useRadarStore((s) => s.reposById);
  const busy = useRadarStore((s) => s.intakeBusy || s.refreshing);
  const { pickFoldersForIntake, removeRepo, removeWorkspaceRoot, pickFolderForRelocate } = useRadarStore.getState();
  return (
    <>
      <div className="radar-line">
        <h3>监控目录</h3>
        <button className="btn" disabled={busy} title={zhCN.intake} onClick={pickFoldersForIntake}
          data-testid="settings-add"><Plus size={13} />添加…</button>
      </div>
      {editing && <p role="status" className="radar-warning">
        {editing.repoName} 有未保存的编辑。请先保存或放弃草稿，再移除仓库或监控目录。
      </p>}
      <div className="radar-group">
        {!roots.length && <p>添加父目录后，可自动发现其中的 Git 仓库。</p>}
        {roots.map((root) => (
          <div key={root.id} className="radar-line">
            <Folder size={16} />
            <div className="radar-ellipsis" title={root.path}>
              {root.label || root.path}
              {root.label && <div className="radar-caption radar-ellipsis">{root.path}</div>}
            </div>
            <button className="radar-link" aria-label={`移除监控目录 ${root.label || root.path}`} disabled={busy || (!!editing && repos[editing.repoId]?.rootId === root.id)}
              onClick={() => void removeWorkspaceRoot(root.id)}>移除</button>
          </div>
        ))}
      </div>
      <h3>仓库</h3>
      <div className="radar-group">
        {!Object.keys(repos).length && <p>尚未添加仓库</p>}
        {Object.values(repos).map((repo) => (
          <div key={repo.id} className="radar-line">
            <FolderGit2 size={16} />
            <div className="radar-ellipsis" title={repo.rootPath}>
              {repo.name}
              <div className="radar-caption radar-ellipsis">{repo.rootPath}</div>
            </div>
            {repo.missingOnDisk && <button className="radar-link" disabled={busy || editing?.repoId === repo.id}
              onClick={() => void pickFolderForRelocate(repo.id)}>重新定位…</button>}
            <button className="radar-link" aria-label={`移除仓库 ${repo.name}`} disabled={busy || editing?.repoId === repo.id}
              onClick={() => void removeRepo(repo.id)}>移除</button>
          </div>
        ))}
      </div>
      <p>移除操作只会停止监控，磁盘上的文件仍会保留。</p>
    </>
  );
}

function AppearancePreferences() {
  const { theme } = useAppearance();
  return (
    <fieldset className="appearance-picker">
      <legend>主题</legend>
      <div className="appearance-grid">
        {(Object.keys(themes) as ThemeId[]).map(id => (
          <label key={id} className="theme-choice">
            <input type="radio" name="theme" data-testid={'theme-' + id} value={id}
              checked={id === theme} onChange={() => selectTheme(id)} />
            <span className="theme-sample" aria-hidden data-palette={id === 'system' ? 'github-light' : id}>
              <span className="theme-sample-tree" data-palette={id === 'system' ? 'github-dark' : undefined}><i /><i /><i /></span>
              <span className="theme-sample-code"><i /><i /><i /><i /></span>
            </span>
            <span className="theme-label">{themes[id]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function EditorPreferences() {
  const editors = useRadarStore((s) => s.editors);
  const defaultId = useRadarStore((s) => s.defaultEditorId);
  const loading = useRadarStore((s) => s.editorsLoading);
  const [saving, setSaving] = useState(false);
  const { loadEditors, saveDefaultEditor } = useRadarStore.getState();
  useEffect(() => { void loadEditors(); }, [loadEditors]);
  const installed = editors.filter((editor) => editor.kind === 'editor' && editor.available);
  const helpers = editors.filter((editor) => editor.kind !== 'editor' && editor.available);
  const current = installed.find((editor) => editor.id === defaultId);
  return (
    <>
      <div className="radar-line">
        <h3>默认编辑器</h3>
        <button className="btn" disabled={loading} onClick={() => void loadEditors()}>
          <RefreshCw size={13} />重新检测
        </button>
      </div>
      <div className="radar-group">
        <label className="radar-line">
          <span className="radar-ellipsis">打开文件时使用</span>
          <select data-testid="default-editor-select" disabled={saving || !installed.length} value={current?.id ?? ''}
            onChange={(e) => {
              setSaving(true);
              void saveDefaultEditor(e.target.value).catch(() => {
                // The store exposes the localized failure in the sheet.
              }).finally(() => setSaving(false));
            }}>
            <option value="" disabled>{installed.length ? '自动选择' : loading ? '正在检测…' : '未检测到编辑器'}</option>
            {installed.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      <h3>可用的应用</h3>
      <div className="radar-group">
        {installed.concat(helpers).map((editor) => (
          <div key={editor.id} className="radar-line" data-testid={`editor-card-${editor.id}`} title={editor.appPath}>
            <AppWindow size={15} />
            <span className="radar-ellipsis" data-testid={current === editor ? 'default-editor-saved' : undefined}>{editor.name}</span>
            <span className="radar-caption">{current === editor ? '默认' : editor.kind === 'terminal'
              ? '终端' : editor.kind === 'finder' ? '文件管理' : '编辑器'}</span>
          </div>
        ))}
        {!editors.length && <p>{loading ? '正在检测…' : '未检测到可用的应用'}</p>}
      </div>
    </>
  );
}

export function PreferencesModal({ initialTab, onClose }: PreferencesModalProps) {
  const [tab, setTab] = useState<PreferencesTab>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);
  return (
    <Sheet name="preferences-modal" title={zhCN.preferences} onClose={onClose}>
      <header>
        <h2>{zhCN.preferences}</h2>
        <button className="radar-icon" aria-label={zhCN.close} onClick={onClose} data-testid="settings-close">
          <X size={16} />
        </button>
      </header>
      <div className="radar-segment" role="tablist" aria-label={zhCN.preferences}>
        {tabs.map(({ id, Icon, label }) => (
          <button key={id} data-testid={`preferences-tab-${id}`} role="tab" aria-selected={tab === id}
            aria-controls="settings-panel" id={`tab-${id}`} onClick={() => setTab(id)}>
            <Icon size={14} />{label}
          </button>
        ))}
      </div>
      <div key={tab} className="radar-sheet-body" role="tabpanel" id="settings-panel" aria-labelledby={`tab-${tab}`}>
        <RadarNotice />
        {tab === 'repos' && <RepositoryPreferences />}
        {tab === 'appearance' && <AppearancePreferences />}
        {tab === 'editor' && <EditorPreferences />}
        {tab === 'diagnostics' && <DiagnosticsPanel />}
      </div>
    </Sheet>
  );
}
