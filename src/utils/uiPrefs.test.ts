import { expect, test } from 'bun:test';
import { patchUiPrefs, readUiPrefs, UI_PREFS_KEY } from './uiPrefs';
import { cleanAppMessage, formatAppErrorSummary, gitGlossary } from '../i18n/zhCN';

test('view changes merge with sidebar preferences and tolerate malformed storage', () => {
  let data = '{';
  const storage = {
    getItem: () => data,
    setItem: (key: string, value: string) => { expect(key).toBe(UI_PREFS_KEY); data = value; },
  };
  expect(readUiPrefs(storage).sidebarFilter).toBe('pending');
  patchUiPrefs({ sidebarFilter: 'all' }, storage);
  patchUiPrefs({ layout: 'unified', wordWrap: false }, storage);
  expect(readUiPrefs(storage)).toMatchObject({ layout: 'unified', sidebarFilter: 'all', wordWrap: false });
  data = '{"wordWrap":"false","layout":42}';
  expect(readUiPrefs(storage)).toMatchObject({ layout: 'split', wordWrap: true });
  expect(patchUiPrefs({ viewMode: 'single' }, {
    getItem() { throw Error(); }, setItem() { throw Error(); },
  }).viewMode).toBe('single');
});

test('application summaries hide internal references and retain approved Git terms', () => {
  expect(new Set(gitGlossary).size).toBe(29);
  for (const family of ['FR','BR','DR','IR','SEC','NFR','OBS','AC','DEC']) {
    expect(cleanAppMessage('失败 (' + family + '-123)')).toBe('失败');
  }
  expect(formatAppErrorSummary({ code: 'INVALID_PATH', message: 'Denied (SEC-002)' })).toContain('路径');
});
