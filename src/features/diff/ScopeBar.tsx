import { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  ChevronsDownUp,
  Columns2,
  FileCode2,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitGraph,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  Rows2,
  ScrollText,
  Space,
  WrapText,
} from 'lucide-react';
import type { DiffFileEntry, DiffScope, WorktreeSummary } from '../../types/ipc';
import type { ActiveWorkbenchMode, DiffViewLayout } from '../../types/slots';
import type { DiffViewMode } from './diffStore';

export interface ScopeBarProps {
  mode: ActiveWorkbenchMode;
  worktree: WorktreeSummary | null;
  scope: DiffScope;
  layout: DiffViewLayout;
  viewMode: DiffViewMode;
  collapseUnchanged: boolean;
  showWhitespace: boolean;
  wordWrap: boolean;
  fileTreeCollapsed: boolean;
  activeFile: DiffFileEntry | null;
  activeFileIndex: number;
  totalFiles: number;
  viewedCount: number;
  totalInsertions: number;
  totalDeletions: number;
  activeHunkIndex: number;
  totalHunks: number;
  isEditing: boolean;
  isLoading: boolean;
  availableBranches?: string[];
  onModeChange: (mode: ActiveWorkbenchMode) => void;
  onScopeChange: (scope: DiffScope) => void;
  onLayoutChange: (layout: DiffViewLayout) => void;
  onViewModeChange: (viewMode: DiffViewMode) => void;
  onToggleCollapseUnchanged: () => void;
  onToggleShowWhitespace: () => void;
  onToggleWordWrap: () => void;
  onToggleFileTree: () => void;
  onPrevHunk: () => void;
  onNextHunk: () => void;
  onPrevFile: () => void;
  onNextFile: () => void;
  onToggleEdit: () => void;
  onRequestRefresh: () => void;
}

type ScopeTab = 'uncommitted' | 'branch_base' | 'commits' | 'refs';

function activeScopeTab(scope: DiffScope): ScopeTab {
  switch (scope.kind) {
    case 'uncommitted':
      return 'uncommitted';
    case 'branch_base':
      return 'branch_base';
    case 'commit':
    case 'range':
      return 'commits';
    case 'refs':
      return 'refs';
  }
}

const INPUT_STYLE: React.CSSProperties = {
  padding: '2px 6px',
  height: 22,
  borderRadius: 5,
  border: '1px solid var(--border-strong)',
  background: 'var(--bg-app)',
  color: 'var(--text-primary)',
  fontSize: 11,
  fontFamily: 'var(--font-mono)',
};

const SEGMENT_GROUP_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 6,
  background: 'var(--bg-surface-elevated)',
  border: '1px solid var(--border-subtle)',
  gap: 1,
};

function segmentBtnStyle(active: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 7px',
    height: 22,
    borderRadius: 4,
    border: 'none',
    background: active ? 'var(--accent-hover)' : 'transparent',
    color: active ? '#ffffff' : 'var(--text-secondary)',
    fontSize: 11,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

function toolBtnStyle(active = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '2px 6px',
    height: 24,
    borderRadius: 5,
    border: `1px solid ${active ? 'transparent' : 'var(--border-subtle)'}`,
    background: active ? 'var(--bg-selected)' : 'var(--bg-surface)',
    color: active ? 'var(--accent)' : 'var(--text-primary)',
    fontSize: 11,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

export function ScopeBar({
  mode,
  worktree,
  scope,
  layout,
  viewMode,
  collapseUnchanged,
  showWhitespace,
  wordWrap,
  fileTreeCollapsed,
  activeFile,
  activeFileIndex,
  totalFiles,
  viewedCount,
  totalInsertions,
  totalDeletions,
  activeHunkIndex,
  totalHunks,
  isEditing,
  isLoading,
  availableBranches = [],
  onModeChange,
  onScopeChange,
  onLayoutChange,
  onViewModeChange,
  onToggleCollapseUnchanged,
  onToggleShowWhitespace,
  onToggleWordWrap,
  onToggleFileTree,
  onPrevHunk,
  onNextHunk,
  onPrevFile,
  onNextFile,
  onToggleEdit,
  onRequestRefresh,
}: ScopeBarProps) {
  const currentTab = activeScopeTab(scope);
  const [baseRefInput, setBaseRefInput] = useState(
    scope.kind === 'branch_base' ? scope.baseRef : 'main'
  );
  const [commitMode, setCommitMode] = useState<'single' | 'range'>(
    scope.kind === 'range' ? 'range' : 'single'
  );
  const [commitShaInput, setCommitShaInput] = useState(
    scope.kind === 'commit' ? scope.sha : worktree?.headShortSha || 'HEAD'
  );
  const [rangeFromInput, setRangeFromInput] = useState(
    scope.kind === 'range' ? scope.fromSha : 'HEAD~1'
  );
  const [rangeToInput, setRangeToInput] = useState(
    scope.kind === 'range' ? scope.toSha : 'HEAD'
  );
  const [refAInput, setRefAInput] = useState(
    scope.kind === 'refs' ? scope.refA : 'main'
  );
  const [refBInput, setRefBInput] = useState(
    scope.kind === 'refs' ? scope.refB : 'HEAD'
  );

  useEffect(() => {
    if (scope.kind === 'branch_base') {
      setBaseRefInput(scope.baseRef);
    } else if (scope.kind === 'commit') {
      setCommitMode('single');
      setCommitShaInput(scope.sha);
    } else if (scope.kind === 'range') {
      setCommitMode('range');
      setRangeFromInput(scope.fromSha);
      setRangeToInput(scope.toSha);
    } else if (scope.kind === 'refs') {
      setRefAInput(scope.refA);
      setRefBInput(scope.refB);
    }
  }, [scope]);

  const branchSuggestions = Array.from(
    new Set([...availableBranches, 'main', 'master', 'develop', 'origin/main'])
  );

  const handleSelectScopeTab = (tab: ScopeTab) => {
    if (tab === 'uncommitted') {
      onScopeChange({ kind: 'uncommitted' });
    } else if (tab === 'branch_base') {
      onScopeChange({ kind: 'branch_base', baseRef: baseRefInput.trim() || 'main' });
    } else if (tab === 'commits') {
      if (commitMode === 'range') {
        onScopeChange({
          kind: 'range',
          fromSha: rangeFromInput.trim() || 'HEAD~1',
          toSha: rangeToInput.trim() || 'HEAD',
        });
      } else {
        onScopeChange({
          kind: 'commit',
          sha: commitShaInput.trim() || worktree?.headShortSha || 'HEAD',
        });
      }
    } else if (tab === 'refs') {
      onScopeChange({
        kind: 'refs',
        refA: refAInput.trim() || 'main',
        refB: refBInput.trim() || 'HEAD',
      });
    }
  };

  const applyBranchBase = () => {
    const trimmed = baseRefInput.trim();
    if (trimmed) {
      onScopeChange({ kind: 'branch_base', baseRef: trimmed });
    }
  };

  const applyCommits = () => {
    if (commitMode === 'range') {
      const fromSha = rangeFromInput.trim();
      const toSha = rangeToInput.trim();
      if (fromSha && toSha) {
        onScopeChange({ kind: 'range', fromSha, toSha });
      }
      return;
    }
    const raw = commitShaInput.trim();
    if (!raw) return;
    if (raw.includes('..')) {
      const [fromSha, toSha] = raw.split('..').map((s) => s.trim());
      if (fromSha && toSha) {
        setCommitMode('range');
        setRangeFromInput(fromSha);
        setRangeToInput(toSha);
        onScopeChange({ kind: 'range', fromSha, toSha });
        return;
      }
    }
    onScopeChange({ kind: 'commit', sha: raw });
  };

  const applyRefs = () => {
    const a = refAInput.trim();
    const b = refBInput.trim();
    if (a && b) {
      onScopeChange({ kind: 'refs', refA: a, refB: b });
    }
  };

  const canEditActive = Boolean(activeFile?.editable);
  const editDisabledReason = activeFile
    ? activeFile.readOnlyReason ?? 'File is read-only'
    : 'Select an editable working-tree file';

  return (
    <div
      data-testid="diff-scope-bar"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        padding: '6px 10px',
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-subtle)',
        flexShrink: 0,
      }}
    >
      {/* Row 1: Workbench Mode Switcher + 4-Scope Selector + Inline Ref Inputs + Summary Stats */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          {/* Mode Switcher: Diff / Graph / Files */}
          <div role="tablist" aria-label="Workbench mode" style={SEGMENT_GROUP_STYLE}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'diff' || mode === 'all_dirty'}
              data-testid="mode-tab-diff"
              style={segmentBtnStyle(mode === 'diff' || mode === 'all_dirty')}
              onClick={() => onModeChange(mode === 'all_dirty' ? 'all_dirty' : 'diff')}
            >
              <Layers size={12} />
              Diff
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'graph'}
              data-testid="mode-tab-graph"
              disabled={!worktree}
              title={!worktree ? 'Select a worktree to open Commit Graph' : 'Commit Graph'}
              style={{
                ...segmentBtnStyle(mode === 'graph'),
                opacity: !worktree ? 0.45 : 1,
                cursor: !worktree ? 'not-allowed' : 'pointer',
              }}
              onClick={() => onModeChange('graph')}
            >
              <GitGraph size={12} />
              Graph
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'files'}
              data-testid="mode-tab-files"
              disabled={!worktree}
              title={!worktree ? 'Select a worktree to browse repository files' : 'Repository Files'}
              style={{
                ...segmentBtnStyle(mode === 'files'),
                opacity: !worktree ? 0.45 : 1,
                cursor: !worktree ? 'not-allowed' : 'pointer',
              }}
              onClick={() => onModeChange('files')}
            >
              <FolderTree size={12} />
              Files
            </button>
          </div>

          {/* 4-Scope Selector (Single Worktree) or All-Dirty Badge */}
          {mode === 'all_dirty' ? (
            <span
              className="badge mono"
              data-testid="scope-all-dirty-badge"
              style={{
                padding: '2px 8px',
                background: 'var(--bg-selected)',
                color: 'var(--accent)',
                borderColor: 'transparent',
                fontWeight: 600,
              }}
            >
              All Dirty Overview · uncommitted
            </span>
          ) : (
            <div role="group" aria-label="Diff scope" style={SEGMENT_GROUP_STYLE}>
              <button
                type="button"
                data-testid="scope-btn-uncommitted"
                aria-pressed={currentTab === 'uncommitted'}
                style={segmentBtnStyle(currentTab === 'uncommitted')}
                onClick={() => handleSelectScopeTab('uncommitted')}
              >
                Uncommitted
              </button>
              <button
                type="button"
                data-testid="scope-btn-branch-base"
                aria-pressed={currentTab === 'branch_base'}
                style={segmentBtnStyle(currentTab === 'branch_base')}
                onClick={() => handleSelectScopeTab('branch_base')}
              >
                <GitBranch size={11} />
                Branch vs Base
              </button>
              <button
                type="button"
                data-testid="scope-btn-commits"
                aria-pressed={currentTab === 'commits'}
                style={segmentBtnStyle(currentTab === 'commits')}
                onClick={() => handleSelectScopeTab('commits')}
              >
                <GitCommitHorizontal size={11} />
                Commits
              </button>
              <button
                type="button"
                data-testid="scope-btn-refs"
                aria-pressed={currentTab === 'refs'}
                style={segmentBtnStyle(currentTab === 'refs')}
                onClick={() => handleSelectScopeTab('refs')}
              >
                <ArrowLeftRight size={11} />
                Compare Refs
              </button>
            </div>
          )}

          {/* Contextual Scope Parameter Inputs */}
          {mode !== 'all_dirty' && currentTab === 'branch_base' && (
            <form
              data-testid="scope-branch-base-form"
              onSubmit={(e) => {
                e.preventDefault();
                applyBranchBase();
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Base:</span>
              <input
                type="text"
                list="wa-diff-branch-suggestions"
                aria-label="Base branch ref"
                data-testid="input-base-ref"
                value={baseRefInput}
                onChange={(e) => setBaseRefInput(e.target.value)}
                placeholder="main"
                style={{ ...INPUT_STYLE, width: 88 }}
              />
              <datalist id="wa-diff-branch-suggestions">
                {branchSuggestions.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
              <button type="submit" className="btn" style={{ padding: '1px 7px', height: 22, fontSize: 11 }}>
                Apply
              </button>
            </form>
          )}

          {mode !== 'all_dirty' && currentTab === 'commits' && (
            <form
              data-testid="scope-commits-form"
              onSubmit={(e) => {
                e.preventDefault();
                applyCommits();
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <select
                aria-label="Commit scope mode"
                data-testid="select-commit-mode"
                value={commitMode}
                onChange={(e) => {
                  const next = e.target.value as 'single' | 'range';
                  setCommitMode(next);
                  if (next === 'range') {
                    onScopeChange({
                      kind: 'range',
                      fromSha: rangeFromInput.trim() || 'HEAD~1',
                      toSha: rangeToInput.trim() || 'HEAD',
                    });
                  } else {
                    onScopeChange({
                      kind: 'commit',
                      sha: commitShaInput.trim() || 'HEAD',
                    });
                  }
                }}
                style={{ ...INPUT_STYLE, fontFamily: 'var(--font-ui)', padding: '1px 4px' }}
              >
                <option value="single">Single</option>
                <option value="range">Range</option>
              </select>
              {commitMode === 'single' ? (
                <input
                  type="text"
                  aria-label="Commit SHA"
                  data-testid="input-commit-sha"
                  value={commitShaInput}
                  onChange={(e) => setCommitShaInput(e.target.value)}
                  placeholder="SHA or a..b"
                  style={{ ...INPUT_STYLE, width: 100 }}
                />
              ) : (
                <>
                  <input
                    type="text"
                    aria-label="From commit SHA"
                    data-testid="input-range-from"
                    value={rangeFromInput}
                    onChange={(e) => setRangeFromInput(e.target.value)}
                    placeholder="from"
                    style={{ ...INPUT_STYLE, width: 72 }}
                  />
                  <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>..</span>
                  <input
                    type="text"
                    aria-label="To commit SHA"
                    data-testid="input-range-to"
                    value={rangeToInput}
                    onChange={(e) => setRangeToInput(e.target.value)}
                    placeholder="to"
                    style={{ ...INPUT_STYLE, width: 72 }}
                  />
                </>
              )}
              <button type="submit" className="btn" style={{ padding: '1px 7px', height: 22, fontSize: 11 }}>
                Apply
              </button>
            </form>
          )}

          {mode !== 'all_dirty' && currentTab === 'refs' && (
            <form
              data-testid="scope-refs-form"
              onSubmit={(e) => {
                e.preventDefault();
                applyRefs();
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <input
                type="text"
                aria-label="Base ref A"
                data-testid="input-ref-a"
                value={refAInput}
                onChange={(e) => setRefAInput(e.target.value)}
                placeholder="ref A"
                style={{ ...INPUT_STYLE, width: 70 }}
              />
              <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>..</span>
              <input
                type="text"
                aria-label="Target ref B"
                data-testid="input-ref-b"
                value={refBInput}
                onChange={(e) => setRefBInput(e.target.value)}
                placeholder="ref B"
                style={{ ...INPUT_STYLE, width: 70 }}
              />
              <button type="submit" className="btn" style={{ padding: '1px 7px', height: 22, fontSize: 11 }}>
                Go
              </button>
            </form>
          )}
        </div>

        {/* Summary Counters */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <span className="badge mono" data-testid="diff-summary-files" style={{ fontSize: 10.5 }}>
            {totalFiles}f
          </span>
          <span className="badge badge-add mono" data-testid="diff-summary-insertions" style={{ fontSize: 10.5 }}>
            +{totalInsertions}
          </span>
          <span className="badge badge-del mono" data-testid="diff-summary-deletions" style={{ fontSize: 10.5 }}>
            -{totalDeletions}
          </span>
          <span
            className={`badge mono ${totalFiles > 0 && viewedCount === totalFiles ? 'badge-add' : ''}`}
            data-testid="diff-summary-viewed"
            style={{ fontSize: 10.5 }}
          >
            {viewedCount}/{totalFiles} ✓
          </span>
        </div>
      </div>

      {/* Row 2: Diff Layout, Presentation Toggles, Compact Keyboard Navigation & Active File Actions */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {/* File Tree Toggle */}
          <button
            type="button"
            data-testid="toggle-file-tree"
            title={fileTreeCollapsed ? 'Expand file tree' : 'Collapse file tree'}
            aria-pressed={!fileTreeCollapsed}
            style={toolBtnStyle(!fileTreeCollapsed)}
            onClick={onToggleFileTree}
          >
            {fileTreeCollapsed ? <PanelLeftOpen size={12} /> : <PanelLeftClose size={12} />}
            Tree
          </button>

          {/* Split / Unified */}
          <div role="group" aria-label="Diff layout" style={SEGMENT_GROUP_STYLE}>
            <button
              type="button"
              data-testid="layout-btn-split"
              aria-pressed={layout === 'split'}
              style={segmentBtnStyle(layout === 'split')}
              onClick={() => onLayoutChange('split')}
            >
              <Columns2 size={11} />
              Split
            </button>
            <button
              type="button"
              data-testid="layout-btn-unified"
              aria-pressed={layout === 'unified'}
              style={segmentBtnStyle(layout === 'unified')}
              onClick={() => onLayoutChange('unified')}
            >
              <Rows2 size={11} />
              Unified
            </button>
          </div>

          {/* Continuous / Single */}
          <div role="group" aria-label="File stream mode" style={SEGMENT_GROUP_STYLE}>
            <button
              type="button"
              data-testid="viewmode-btn-continuous"
              aria-pressed={viewMode === 'continuous'}
              style={segmentBtnStyle(viewMode === 'continuous')}
              onClick={() => onViewModeChange('continuous')}
            >
              <ScrollText size={11} />
              Continuous
            </button>
            <button
              type="button"
              data-testid="viewmode-btn-single"
              aria-pressed={viewMode === 'single'}
              style={segmentBtnStyle(viewMode === 'single')}
              onClick={() => onViewModeChange('single')}
            >
              <FileCode2 size={11} />
              Single
            </button>
          </div>

          {/* Collapse Unchanged / Whitespace / Wrap */}
          <button
            type="button"
            data-testid="toggle-collapse-unchanged"
            aria-pressed={collapseUnchanged}
            title="Collapse unchanged context regions"
            style={toolBtnStyle(collapseUnchanged)}
            onClick={onToggleCollapseUnchanged}
          >
            <ChevronsDownUp size={11} />
            Collapse
          </button>
          <button
            type="button"
            data-testid="toggle-whitespace"
            aria-label="Whitespace"
            aria-pressed={showWhitespace}
            title="Toggle whitespace visibility"
            style={toolBtnStyle(showWhitespace)}
            onClick={onToggleShowWhitespace}
          >
            <Space size={11} />
            WS
          </button>
          <button
            type="button"
            data-testid="toggle-word-wrap"
            aria-pressed={wordWrap}
            title="Toggle line wrapping (enabled by default for low memory)"
            style={toolBtnStyle(wordWrap)}
            onClick={onToggleWordWrap}
          >
            <WrapText size={11} />
            Wrap
          </button>
        </div>

        {/* Compact Navigation + Edit + Refresh (fits single row cleanly at 1280px) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {/* Prev/Next File (`k` / `j`) */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: '1px 4px',
              borderRadius: 6,
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <button
              type="button"
              data-testid="nav-prev-file"
              aria-label="Previous File (k)"
              disabled={totalFiles === 0}
              title="Previous File (k)"
              style={{
                ...toolBtnStyle(false),
                height: 20,
                padding: '0 4px',
                border: 'none',
                background: 'transparent',
                opacity: totalFiles === 0 ? 0.4 : 1,
                cursor: totalFiles === 0 ? 'not-allowed' : 'pointer',
              }}
              onClick={onPrevFile}
            >
              <ChevronUp size={12} />
            </button>
            <span
              className="mono"
              data-testid="nav-file-position"
              title="Active file (k / j)"
              style={{ fontSize: 10.5, color: 'var(--text-secondary)', padding: '0 2px', whiteSpace: 'nowrap' }}
            >
              {totalFiles > 0 && activeFileIndex >= 0 ? `${activeFileIndex + 1}/${totalFiles}` : '0/0'}
            </span>
            <button
              type="button"
              data-testid="nav-next-file"
              aria-label="Next File (j)"
              disabled={totalFiles === 0}
              title="Next File (j)"
              style={{
                ...toolBtnStyle(false),
                height: 20,
                padding: '0 4px',
                border: 'none',
                background: 'transparent',
                opacity: totalFiles === 0 ? 0.4 : 1,
                cursor: totalFiles === 0 ? 'not-allowed' : 'pointer',
              }}
              onClick={onNextFile}
            >
              <ChevronDown size={12} />
            </button>
          </div>

          {/* Prev/Next Hunk (`Shift+F7` / `F7`) */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: '1px 4px',
              borderRadius: 6,
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <button
              type="button"
              data-testid="nav-prev-hunk"
              aria-label="Previous Hunk (Shift+F7)"
              disabled={totalFiles === 0}
              title="Previous Hunk (Shift+F7)"
              style={{
                ...toolBtnStyle(false),
                height: 20,
                padding: '0 4px',
                border: 'none',
                background: 'transparent',
                opacity: totalFiles === 0 ? 0.4 : 1,
                cursor: totalFiles === 0 ? 'not-allowed' : 'pointer',
              }}
              onClick={onPrevHunk}
            >
              <ChevronUp size={12} />
            </button>
            <span
              className="mono"
              data-testid="nav-hunk-position"
              title="Active hunk (Shift+F7 / F7)"
              style={{ fontSize: 10.5, color: 'var(--text-secondary)', padding: '0 2px', whiteSpace: 'nowrap' }}
            >
              {totalHunks > 0 ? `H${Math.min(activeHunkIndex + 1, totalHunks)}/${totalHunks}` : 'H0/0'}
            </span>
            <button
              type="button"
              data-testid="nav-next-hunk"
              aria-label="Next Hunk (F7)"
              disabled={totalFiles === 0}
              title="Next Hunk (F7)"
              style={{
                ...toolBtnStyle(false),
                height: 20,
                padding: '0 4px',
                border: 'none',
                background: 'transparent',
                opacity: totalFiles === 0 ? 0.4 : 1,
                cursor: totalFiles === 0 ? 'not-allowed' : 'pointer',
              }}
              onClick={onNextHunk}
            >
              <ChevronDown size={12} />
            </button>
          </div>

          {/* Inline Edit Trigger */}
          <button
            type="button"
            data-testid="scope-edit-btn"
            disabled={!canEditActive}
            title={canEditActive ? 'Edit active file inline' : editDisabledReason}
            aria-pressed={isEditing}
            style={{
              ...toolBtnStyle(isEditing),
              opacity: !canEditActive ? 0.45 : 1,
              cursor: !canEditActive ? 'not-allowed' : 'pointer',
            }}
            onClick={onToggleEdit}
          >
            <Pencil size={11} />
            {isEditing ? 'Editing' : 'Edit'}
          </button>

          {/* Refresh */}
          <button
            type="button"
            data-testid="scope-refresh-btn"
            title="Refresh diffs"
            aria-label="Refresh diffs"
            disabled={isLoading}
            style={toolBtnStyle(false)}
            onClick={onRequestRefresh}
          >
            <RefreshCw size={11} />
          </button>
        </div>
      </div>
    </div>
  );
}
