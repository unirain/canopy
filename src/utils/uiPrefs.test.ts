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

test('v2 storage migrates without turning on the dirty filter or main Blame', () => {
  let data = JSON.stringify({ sidebarFilter: 'pending', layout: 'unified', wordWrap: false });
  const storage = { getItem: () => data, setItem: (_: string, v: string) => { data = v; } };
  expect(readUiPrefs(storage)).toMatchObject({
    layout: 'unified', wordWrap: false, dirtyOnly: false, graphSplitRatio: 0.45,
    lastSelectedWorktreeId: null, collapsedRepoIds: [], diffBlameEnabled: false,
    commitDetailBlameEnabled: true,
  });
  patchUiPrefs({ dirtyOnly: true, commitDetailBlameEnabled: false, lastSelectedWorktreeId: 'w' }, storage);
  patchUiPrefs({ diffBlameEnabled: true, graphSplitRatio: 2 }, storage);
  expect(readUiPrefs(storage)).toMatchObject({
    dirtyOnly: true, graphSplitRatio: 0.68, lastSelectedWorktreeId: 'w',
    commitDetailBlameEnabled: false, diffBlameEnabled: true,
  });
  const ids = Array.from({ length: 202 }, (_, i) => String(i));
  expect(patchUiPrefs({ collapsedRepoIds: [...ids, '201'], graphSplitRatio: 0 }, storage))
    .toMatchObject({ collapsedRepoIds: ids.slice(2), graphSplitRatio: 0.28 });
  data = '{"collapsedRepoIds":[null,1,"","x","x"],"graphSplitRatio":"1","lastSelectedWorktreeId":false}';
  expect(readUiPrefs(storage)).toMatchObject({
    graphSplitRatio: 0.45, collapsedRepoIds: ['x'], lastSelectedWorktreeId: null,
  });
});
