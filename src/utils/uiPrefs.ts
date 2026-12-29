import type { DiffViewLayout } from '../types/slots';

export interface UiPrefs {
  layout: DiffViewLayout;
  viewMode: 'continuous' | 'single';
  collapseUnchanged: boolean;
  showWhitespace: boolean;
  wordWrap: boolean;
  sidebarFilter: 'pending' | 'all';
}

export const UI_PREFS_KEY = 'wa-diff:ui-prefs:v2';

function normalize(value: Partial<UiPrefs> | null): UiPrefs {
  return {
    layout: value?.layout === 'unified' ? 'unified' : 'split',
    viewMode: value?.viewMode === 'single' ? 'single' : 'continuous',
    collapseUnchanged: value?.collapseUnchanged !== false,
    showWhitespace: value?.showWhitespace === true,
    wordWrap: value?.wordWrap !== false,
    sidebarFilter: value?.sidebarFilter === 'all' ? 'all' : 'pending',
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
