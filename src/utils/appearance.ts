import { create } from 'zustand';
import { patchUiPrefs, readUiPrefs, type ThemeId } from './uiPrefs';

type Palette = Exclude<ThemeId, 'system'>;
const query = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined;

function resolve(theme: ThemeId) {
  const system: Palette = query?.matches ? 'github-dark' : 'github-light';
  const palette = theme === 'system' ? system : theme;
  const syntax = palette === 'catppuccin' ? 'catppuccin-mocha' as const
    : palette === 'ide-dark' ? 'github-dark' as const : palette;
  return { theme, palette, syntax, dark: palette !== 'github-light' && palette !== 'solarized-light' };
}

export const useAppearance = create(() => resolve(readUiPrefs().theme));

function apply(theme: ThemeId) {
  const next = resolve(theme);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = next.palette;
  useAppearance.setState(next);
}

export function selectTheme(theme: ThemeId) {
  patchUiPrefs({ theme });
  apply(theme);
}

export function connectAppearance() {
  apply(readUiPrefs().theme);
  const update = () => apply(useAppearance.getState().theme);
  query?.addEventListener?.('change', update);
  return () => query?.removeEventListener?.('change', update);
}
