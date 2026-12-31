import type { DiffViewLayout } from '../types/slots';

export const themes = {
  system: '跟随系统',
  'github-light': 'GitHub Light',
  'github-dark': 'GitHub Dark',
  'ide-dark': 'IDE Dark',
  'solarized-light': 'Solarized Light',
  nord: 'Nord',
  catppuccin: 'Catppuccin Mocha',
} as const;
export type ThemeId = keyof typeof themes;

export interface UiPrefs {
  theme: ThemeId;
  layout: DiffViewLayout;
  viewMode: 'continuous' | 'single';
  collapseUnchanged: boolean;
  showWhitespace: boolean;
  wordWrap: boolean;
  dirtyOnly: boolean;
  lastSelectedWorktreeId: string | null;
  collapsedRepoIds: string[];
  sidebarCollapsed: boolean;
  graphSplitRatio: number;
  compactHistory: boolean;
  commitDetailBlameEnabled: boolean;
  diffBlameEnabled: boolean;
}

export const UI_PREFS_KEY = 'wa-diff:ui-prefs:v2';

function normalize(value: Partial<UiPrefs> | null): UiPrefs {
  // The old inspector saved its 45% default on every unrelated preference update.
  const ratio = value?.compactHistory === undefined && value?.graphSplitRatio === 0.45
    ? undefined : value?.graphSplitRatio;
  const validId = (id: unknown): id is string => typeof id === 'string' && id.trim().length > 0;
  return {
    theme: typeof value?.theme === 'string' && Object.hasOwn(themes, value.theme) ? value.theme : 'system',
    dirtyOnly: value?.dirtyOnly === true,
    sidebarCollapsed: value?.sidebarCollapsed === true,
    compactHistory: value?.compactHistory === true,
    lastSelectedWorktreeId: validId(value?.lastSelectedWorktreeId) ? value.lastSelectedWorktreeId : null,
    collapsedRepoIds: Array.isArray(value?.collapsedRepoIds)
      ? [...new Set(value.collapsedRepoIds.filter(validId))].slice(-200) : [],
    graphSplitRatio: typeof ratio === 'number' && Number.isFinite(ratio)
      ? Math.max(0.28, Math.min(0.68, ratio)) : 0.66,
    commitDetailBlameEnabled: value?.commitDetailBlameEnabled !== false,
    diffBlameEnabled: value?.diffBlameEnabled === true,
    layout: value?.layout === 'unified' ? 'unified' : 'split',
    viewMode: value?.viewMode === 'single' ? 'single' : 'continuous',
    collapseUnchanged: value?.collapseUnchanged !== false,
    showWhitespace: value?.showWhitespace === true,
    wordWrap: value?.wordWrap !== false,
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function readUiPrefs(storage?: StorageLike): UiPrefs {
  try {
    return normalize(JSON.parse((storage ?? localStorage).getItem(UI_PREFS_KEY) ?? 'null'));
  } catch {
    return normalize(null);
  }
}

export function patchUiPrefs(patch: Partial<UiPrefs>, storage?: StorageLike): UiPrefs {
  const updated = normalize({ ...readUiPrefs(storage), ...patch });
  try {
    (storage ?? localStorage).setItem(UI_PREFS_KEY, JSON.stringify(updated));
  } catch {
    // Keep the in-memory view usable when the WebView storage is unavailable.
  }
  return updated;
}
