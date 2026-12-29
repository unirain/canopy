import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { formatAppErrorSummary } from '../../i18n/zhCN';
import type { DiffBlameOutcome } from '../../types/ipc';

export interface BlameSource {
  worktreePath: string;
  filePath: string;
  rev: string | null;
}
export type Result = DiffBlameOutcome | { kind: 'error'; message: string };
interface Entry { source: BlameSource; result: Result }
interface Job {
  id: number;
  source: BlameSource;
  allowLarge: boolean;
  owners: number;
  started: boolean;
}
type Fetch = (source: BlameSource, allowLarge: boolean) => Promise<DiffBlameOutcome>;
interface BlameStore {
  cache: ReadonlyMap<string, Entry>;
  revision: number;
  acquire: (source: BlameSource, allowLarge?: boolean) => () => void;
  evictAll: () => void;
  evictWorkingTree: (path: string) => void;
  evictRepo: (paths: readonly string[]) => void;
}

export function blameKey({ worktreePath, filePath, rev }: BlameSource) {
  return JSON.stringify([worktreePath, filePath, rev ?? '__working_tree__']);
}

export function createBlameStore(fetch: Fetch) {
  // An IPC already executing cannot be aborted. Keep its slot occupied until
  // settlement, even if the last renderer detached or the source was evicted.
  const jobs = new Map<string, Job>();
  let serial = 0;
  let active = 0;
  return create<BlameStore>((set, get) => {
    function save(key: string, entry: Entry) {
      const cache = new Map(get().cache);
      cache.delete(key);
      cache.set(key, entry);
      if (cache.size > 24) cache.delete(cache.keys().next().value!);
      set({ cache });
    }

    async function run(key: string, job: Job) {
      job.started = true;
      active++;
      try {
        const result = await fetch(job.source, job.allowLarge);
        if (jobs.get(key)?.id === job.id) save(key, { source: job.source, result });
      } catch (err) {
        if (jobs.get(key)?.id === job.id) {
          // The command writes redacted diagnostics. Never reflect raw Git stderr.
          const message = formatAppErrorSummary({ code: (err as { code?: string })?.code });
          save(key, { source: job.source, result: { kind: 'error', message } });
        }
      } finally {
        active--;
        if (jobs.get(key)?.id === job.id) jobs.delete(key);
        drain();
      }
    }

    function drain() {
      for (const [key, job] of jobs) {
        if (active >= 2) break;
        if (!job.started) void run(key, job);
      }
    }

    function acquire(source: BlameSource, allowLarge = false) {
      const key = blameKey(source);
      const entry = get().cache.get(key);
      if (entry && entry.result.kind !== 'error' &&
          !(allowLarge && entry.result.kind === 'needs_manual_load')) {
        save(key, entry);
        return () => {};
      }
      let job = jobs.get(key);
      if (!job) {
        job = { source, id: ++serial, allowLarge, owners: 0, started: false };
        jobs.set(key, job);
      }
      job.owners++;
      const current = job;
      queueMicrotask(drain);
      return () => {
        if (--current.owners === 0 && jobs.get(key) === current) jobs.delete(key);
      };
    }

    function invalidate(matches: (source: BlameSource) => boolean) {
      for (const [key, job] of jobs) if (matches(job.source)) jobs.delete(key);
      const cache = new Map(get().cache);
      for (const [key, entry] of cache) if (matches(entry.source)) cache.delete(key);
      set({ cache, revision: get().revision + 1 });
    }

    return {
      cache: new Map(), revision: 0, acquire,
      evictAll: () => invalidate(() => true),
      evictWorkingTree: path => invalidate(s => s.worktreePath === path && s.rev === null),
      evictRepo: paths => invalidate(s => paths.includes(s.worktreePath)),
    };
  });
}

export const useBlameStore = createBlameStore((source, allowLarge) =>
  invoke<DiffBlameOutcome>('get_diff_file_blame', { ...source, allowLarge })
);
