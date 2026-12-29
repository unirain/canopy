import { expect, test } from 'bun:test';
import type { DiffBlameOutcome } from '../../types/ipc';
import { blameKey, createBlameStore } from './blameStore';
import type { BlameSource } from './blameStore';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const wt: BlameSource = { worktreePath: '/a', filePath: 'x', rev: null };
const loaded: DiffBlameOutcome = { kind: 'loaded', lines: [], isShallow: false, hasShallowBoundary: false };
const manual: DiffBlameOutcome = { kind: 'needs_manual_load', byteSize: 20000, lineCount: 7000 };

test('manual confirmation replaces a cached skip and reuses it on the next visit', async () => {
  const calls: boolean[] = [];
  const get = createBlameStore(async (_, large) => {
    calls.push(large);
    return large ? loaded : manual;
  }).getState;
  get().acquire(wt);
  await tick();
  expect(get().cache.get(blameKey(wt))?.result).toBe(manual);
  get().acquire(wt, true);
  await tick();
  get().acquire(wt);
  await tick();
  expect(get().cache.get(blameKey(wt))?.result).toBe(loaded);
  expect(calls).toEqual([false, true]);
});

test('LRU retains 24 recently read sides and distinguishes working-tree, repo and global eviction', async () => {
  const get = createBlameStore(async () => loaded).getState;
  const at = (i: number) => ({ ...wt, rev: String(i) });
  for (let i = 0; i < 24; i++) get().acquire(at(i));
  await tick();
  get().acquire(at(0));
  get().acquire(wt);
  get().acquire({ ...wt, worktreePath: '/b' });
  await tick();
  expect(get().cache.size).toBe(24);
  expect(get().cache.has(blameKey(at(0)))).toBeTrue();
  expect(get().cache.has(blameKey(at(1)))).toBeFalse();
  get().evictWorkingTree('/a');
  expect(get().cache.has(blameKey(wt))).toBeFalse();
  expect(get().cache.size).toBe(23);
  get().evictRepo(['/a']);
  expect(get().cache.size).toBe(1);
  get().evictAll();
  expect(get().cache.size).toBe(0);
});

test('switches cancel obsolete queued reads, bound running reads and reject late results on same key', async () => {
  const resolves: ((answer: DiffBlameOutcome) => void)[] = [];
  const get = createBlameStore(() => new Promise(resolve => resolves.push(resolve))).getState;
  const release = get().acquire(wt);
  get().acquire({ ...wt, rev: 'old' });
  const cancel = get().acquire({ ...wt, rev: 'skipped' });
  await tick();
  expect(resolves).toHaveLength(2);
  release();
  cancel();
  get().acquire(wt);
  await tick();
  expect(resolves).toHaveLength(2);
  resolves[1](loaded);
  await tick();
  expect(resolves).toHaveLength(3);
  resolves[2](loaded);
  resolves[0](manual);
  await tick();
  expect(get().cache.get(blameKey(wt))?.result).toBe(loaded);
  expect(get().cache.size).toBe(2);
});

test('a refresh invalidates in-flight results even when no rows have arrived', async () => {
  let finish!: (result: DiffBlameOutcome) => void;
  const get = createBlameStore(() => new Promise(resolve => { finish = resolve; })).getState;
  get().acquire(wt);
  await tick();
  get().evictWorkingTree(wt.worktreePath);
  finish(loaded);
  await tick();
  expect(get().cache.size).toBe(0);
});

test('shared historical reads deduplicate, sanitize errors and retry', async () => {
  let calls = 0;
  const get = createBlameStore(async () => {
    if (++calls === 1) throw { code: 'GIT_ERROR', message: '读取失败 /private/secret.ts' };
    return loaded;
  }).getState;
  const committed = { ...wt, rev: 'b'.repeat(40) };
  const release = get().acquire(committed);
  get().acquire(committed);
  release();
  await tick();
  expect(calls).toBe(1);
  expect(get().cache.get(blameKey(committed))?.result).toEqual({ kind: 'error', message: 'Git 操作失败' });
  get().acquire(committed);
  await tick();
  expect(calls).toBe(2);
  expect(get().cache.get(blameKey(committed))?.result).toBe(loaded);
});
