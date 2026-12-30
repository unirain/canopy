import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  BenchResult,
  BlameLine,
  DiffFileEntry,
  MemoryFootprintReport,
  RepoGroup,
  WorktreeSummary,
} from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';
import {
  COMPACT_VIRTUALIZER_CONFIG,
  DiffRendererAdapter,
  DiffVirtualizer,
  DiffWorkerPoolProvider,
  getLastDiffWorkerError,
  useDiffWorkerPool,
} from '../../components/diff/DiffRendererAdapter';

interface BenchPayloadEvent {
  rootPath: string;
  repos: RepoGroup[];
  repoCount: number;
  worktreeCount: number;
  dirtyRepoCount: number;
  watchedCount: number;
  backendScanMs: number;
  launchEpochMs?: number;
  holdMs: number;
  snapshotEnabled?: boolean;
  automatedMode: boolean;
  timerSampling: boolean;
  diff500?: DiffFileEntry;
  diff2000?: DiffFileEntry;
  targetEditFile?: string;
  targetEditWorktree?: string;
}

interface BenchBlamePayload {
  blameFetch500RunsMs: number[];
  blameFetch500P95Ms: number;
  oldRef: string;
  diff500OldBlame: BlameLine[];
  diff500NewBlame: BlameLine[];
  diff2000OldBlame: BlameLine[];
  diff2000NewBlame: BlameLine[];
}

// Subscribe before invoking the command. This phase runs only after the
// original cold, idle, refresh and scroll samples have all been captured.
async function loadBenchBlame(): Promise<BenchBlamePayload> {
  let finish!: (data: BenchBlamePayload) => void;
  const payload = new Promise<BenchBlamePayload>(resolve => { finish = resolve; });
  const stop = await listen<BenchBlamePayload>('bench:blame-payload', e => finish(e.payload));
  let timer: number | undefined;
  try {
    await invoke('run_bench_scan', { rootPath: '', signal: 'blame_bench' });
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('未收到 Blame 样本')), 5000);
    });
    return await Promise.race([payload, timeout]);
  } finally {
    window.clearTimeout(timer);
    stop();
  }
}

interface BenchFsRefreshEvent {
  worktree: WorktreeSummary;
  changedPaths: string[];
  updatedDiff?: DiffFileEntry;
  backendRescanMs: number;
  emittedEpochMs: number;
}

interface ScrollBenchMetrics {
  maxFrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  frameTimesMs: number[];
  avgFrameMs: number;
  framesMeasured: number;
  scrollDistancePx: number;
  scrollHeightPx: number;
  clientHeightPx: number;
  driver: 'raf' | 'timer_display_asleep' | 'timer_requested';
}

interface WorkerHealthSnapshot {
  managerState: string;
  workersFailed: boolean;
  readyWorkers: number;
  configuredWorkers: number;
  diffCacheSize: number;
  lastError: string | null;
}

// Both idle samples must let the same WebKit GPU/GC buffers settle after paint.
const IDLE_SAMPLE_MS = 3500;

type RadarFilter = 'all' | 'dirty' | 'worktrees';
type ActiveDiffSlot = '500' | '2000' | 'live';

function logBenchUi(message: string): void {
  if (!isTauriRuntime()) return;
  void invoke('run_bench_scan', {
    rootPath: '',
    signal: 'log',
    reportJson: message,
  }).catch(() => {});
}

function probeRafActive(timeoutMs = 120): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, timeoutMs);
    requestAnimationFrame(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function flushLayoutTurn(): Promise<void> {
  return new Promise((resolve) => {
    // Force real WebKit style/layout commit and yield one macrotask turn
    void document.body.offsetHeight;
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function waitPaintFrames(count: number, rafActive: boolean): Promise<boolean> {
  if (!rafActive) {
    return flushLayoutTurn()
      .then(() => flushLayoutTurn())
      .then(() => false);
  }
  return new Promise((resolve) => {
    let remaining = count;
    let done = false;
    const finish = (firedViaRaf: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(firedViaRaf);
    };
    const timer = setTimeout(() => finish(false), 180);
    const step = () => {
      if (done) return;
      remaining -= 1;
      if (remaining <= 0) {
        finish(true);
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function runProgrammaticScrollBench(scrollEl: HTMLElement, timerSampling = false): Promise<ScrollBenchMetrics> {
  const scrollHeightPx = scrollEl.scrollHeight;
  const clientHeightPx = scrollEl.clientHeight;
  const maxTop = Math.max(0, scrollHeightPx - clientHeightPx);
  const steps = 40;
  const deltas: number[] = [];

  scrollEl.scrollTop = 0;
  // Window visibility may have changed since startup. Select a driver before
  // collecting frames, never discard slow samples or switch mid-measurement.
  const paintAvailable = await waitPaintFrames(2, true);
  const rafActive = paintAvailable && !timerSampling;

  if (rafActive) {
    await new Promise<void>((resolve, reject) => {
      let step = 0;
      let prevTs = performance.now();
      let settled = false;
      const guardTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            `requestAnimationFrame stalled during 2,000-line scroll benchmark (completed ${step}/${steps} steps)`
          )
        );
      }, 10000);

      const tick = (now: number) => {
        if (settled) return;
        if (step > 0) {
          deltas.push(now - prevTs);
        }
        prevTs = now;

        if (step >= steps) {
          settled = true;
          clearTimeout(guardTimer);
          scrollEl.scrollTop = 0;
          resolve();
          return;
        }

        const half = steps / 2;
        const ratio = step < half ? (step + 1) / half : 1 - (step + 1 - half) / half;
        scrollEl.scrollTop = Math.round(maxTop * Math.max(0, Math.min(1, ratio)));
        step += 1;
        requestAnimationFrame(tick);
      };

      requestAnimationFrame(tick);
    });
  } else {
    // Timer protocol (explicit or CVDisplayLink paused): drive real scroll events + forced WebKit
    // layout & Virtualizer reconciliation at 16ms cadence, measuring actual main-thread stall per step.
    for (let step = 0; step < steps; step += 1) {
      const half = steps / 2;
      const ratio = step < half ? (step + 1) / half : 1 - (step + 1 - half) / half;
      const t0 = performance.now();
      scrollEl.scrollTop = Math.round(maxTop * Math.max(0, Math.min(1, ratio)));
      scrollEl.dispatchEvent(new Event('scroll'));
      void scrollEl.getBoundingClientRect();
      void scrollEl.offsetHeight;
      await flushLayoutTurn();
      const stallMs = performance.now() - t0;
      deltas.push(stallMs);
      await sleepMs(16);
    }
    scrollEl.scrollTop = 0;
    scrollEl.dispatchEvent(new Event('scroll'));
    await flushLayoutTurn();
  }

  const sorted = [...deltas].sort((a, b) => a - b);
  const maxFrameMs =
    sorted.length > 0 ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0;
  const avgFrameMs =
    deltas.length > 0
      ? Math.round((deltas.reduce((acc, v) => acc + v, 0) / deltas.length) * 100) / 100
      : 0;

  return {
    maxFrameMs,
    p95FrameMs: percentile(sorted, 0.95),
    p99FrameMs: percentile(sorted, 0.99),
    frameTimesMs: deltas,
    avgFrameMs,
    framesMeasured: deltas.length,
    scrollDistancePx: maxTop * 2,
    scrollHeightPx,
    clientHeightPx,
    driver: rafActive ? 'raf' : paintAvailable ? 'timer_requested' : 'timer_display_asleep',
  };
}

type WorkerPool = ReturnType<typeof useDiffWorkerPool>;

function WorkerMonitor({ pool }: { pool: { current: WorkerPool } }) {
  const worker = useDiffWorkerPool();
  useLayoutEffect(() => {
    pool.current = worker;
    return () => { pool.current = undefined; };
  }, [worker, pool]);
  return null;
}

function BenchHarnessInner({ onWorkerError }: { onWorkerError: (message: string) => void }) {
  const workerPoolRef = useRef<WorkerPool>(undefined);
  const scrollWrapperRef = useRef<HTMLDivElement | null>(null);

  const [phase, setPhase] = useState<string>('Initializing prototype harness...');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [manualRoot, setManualRoot] = useState<string>('');
  const [payload, setPayload] = useState<BenchPayloadEvent | null>(null);
  const [repos, setRepos] = useState<RepoGroup[]>([]);
  const [radarFilter, setRadarFilter] = useState<RadarFilter>('all');
  const [layout, setLayout] = useState<DiffViewLayout>('split');
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [collapseUnchanged, setCollapseUnchanged] = useState(true);
  const [blame, setBlame] = useState<BenchBlamePayload | null>(null);
  const [activeSlot, setActiveSlot] = useState<ActiveDiffSlot>('500');
  const [liveDiff, setLiveDiff] = useState<DiffFileEntry | null>(null);
  const [lastRefreshedWorktree, setLastRefreshedWorktree] = useState<string | null>(null);
  const [selectedLineInfo, setSelectedLineInfo] = useState<string | null>(null);

  const [radarInteractiveMs, setRadarInteractiveMs] = useState<number | null>(null);
  const [coldStartMs, setColdStartMs] = useState<number | null>(null);
  const [refreshBackendMs, setRefreshBackendMs] = useState<number | null>(null);
  const [uiRefreshPaintEpochMs, setUiRefreshPaintEpochMs] = useState<number | null>(null);
  const [memoryIdle500, setMemoryIdle500] = useState<MemoryFootprintReport | null>(null);
  const [memoryAfter2000, setMemoryAfter2000] = useState<MemoryFootprintReport | null>(null);
  const [scrollMetrics, setScrollMetrics] = useState<ScrollBenchMetrics | null>(null);
  const [workerHealth, setWorkerHealth] = useState<WorkerHealthSnapshot | null>(null);

  const renderReadyResolversRef = useRef<Array<() => void>>([]);
  const readySignaledRef = useRef(false);
  const automatedSequenceStartedRef = useRef(false);
  const refreshHandledRef = useRef(false);
  const rafActiveRef = useRef(true);
  const payloadRef = useRef<BenchPayloadEvent | null>(null);
  const metricsRef = useRef<{
    radarInteractiveMs: number;
    coldStartMs: number;
    memoryIdle500: MemoryFootprintReport | null;
  }>({
    radarInteractiveMs: 0,
    coldStartMs: 0,
    memoryIdle500: null,
  });

  const captureWorkerHealth = useCallback((): WorkerHealthSnapshot => {
    const stats = workerPoolRef.current?.getStats();
    const snapshot: WorkerHealthSnapshot = {
      managerState: stats?.managerState ?? 'unavailable',
      workersFailed: stats?.workersFailed ?? false,
      readyWorkers: stats?.readyWorkers ?? 0,
      configuredWorkers: stats?.configuredWorkers ?? 0,
      diffCacheSize: stats?.diffCacheSize ?? 0,
      lastError: getLastDiffWorkerError(),
    };
    setWorkerHealth(snapshot);
    return snapshot;
  }, []);

  const waitForNextRenderReady = useCallback((timeoutMs = 2500): Promise<void> => {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      renderReadyResolversRef.current.push(done);
    });
  }, []);

  const handleDiffRenderReady = useCallback(() => {
    const callbacks = renderReadyResolversRef.current.splice(0);
    for (const cb of callbacks) {
      cb();
    }
    captureWorkerHealth();
  }, [captureWorkerHealth]);

  const triggerScan = useCallback(async (rootPath: string) => {
    setErrorMsg(null);
    setPhase('Scanning 30-repo workspace via GitExecutor + attaching FSEvents...');
    readySignaledRef.current = false;
    automatedSequenceStartedRef.current = false;
    refreshHandledRef.current = false;
    try {
      await invoke<BenchResult>('run_bench_scan', { rootPath });
    } catch (err) {
      const msg = err instanceof Error ? err.message : JSON.stringify(err);
      setErrorMsg(msg);
      setPhase('Scan failed');
    }
  }, []);

  const finishRefreshAndScrollBench = useCallback(
    async (refreshEv: BenchFsRefreshEvent) => {
      try {
        const currentPayload = payloadRef.current;
        if (!currentPayload) return;

        // Wait for WKWebView to paint the updated Radar counts & refreshed diff state.
        const paintRafOk = await waitPaintFrames(2, rafActiveRef.current);
        const paintEpochMs = Date.now();
        setUiRefreshPaintEpochMs(paintEpochMs);
        setRefreshBackendMs(refreshEv.backendRescanMs);
        logBenchUi(
          `fs-refresh painted epoch=${paintEpochMs} backendRescanMs=${refreshEv.backendRescanMs} raf=${paintRafOk}`
        );
        setPhase('External edit reflected in UI; running 2,000-line scroll benchmark...');

        let measuredScroll: ScrollBenchMetrics = {
          maxFrameMs: 0,
          p95FrameMs: 0,
          p99FrameMs: 0,
          frameTimesMs: [],
          avgFrameMs: 0,
          framesMeasured: 0,
          scrollDistancePx: 0,
          scrollHeightPx: 0,
          clientHeightPx: 0,
          driver: rafActiveRef.current ? 'raf' : 'timer_display_asleep',
        };

        if (currentPayload.diff2000) {
          const readyPromise = waitForNextRenderReady(2500);
          setActiveSlot('2000');
          await readyPromise;
          // Let Shiki Web Worker tokenize initial 2,000-line viewport and ensure diff2000 height committed
          await sleepMs(350);
          await waitPaintFrames(2, rafActiveRef.current);

          let scrollEl = scrollWrapperRef.current?.querySelector(
            '.bench-diff-scroll-container'
          ) as HTMLElement | null;
          for (let attempt = 0; attempt < 20; attempt += 1) {
            scrollEl = scrollWrapperRef.current?.querySelector(
              '.bench-diff-scroll-container'
            ) as HTMLElement | null;
            if (scrollEl && scrollEl.scrollHeight > 20000) {
              break;
            }
            await sleepMs(50);
          }
          if (scrollEl) {
            measuredScroll = await runProgrammaticScrollBench(scrollEl, currentPayload.timerSampling);
          }
          setScrollMetrics(measuredScroll);
          logBenchUi(`scroll2000=${JSON.stringify(measuredScroll)}`);
        }

        const memAfter2000 = await invoke<MemoryFootprintReport>('get_memory_footprint');
        setMemoryAfter2000(memAfter2000);
        const finalWorker = captureWorkerHealth();

        const idleMem = metricsRef.current.memoryIdle500 ?? memAfter2000;
        if (!currentPayload.diff500 || !currentPayload.diff2000 || !measuredScroll.framesMeasured) {
          throw new Error('基准 Diff 样本不完整');
        }
        setPhase('测量 Blame 请求与分栏自动换行…');
        const data = await loadBenchBlame();
        const showBlame = async (slot: '500' | '2000') => {
          const ready = waitForNextRenderReady();
          setActiveSlot(slot);
          setBlame(data);
          await ready;
          await sleepMs(slot === '500' ? IDLE_SAMPLE_MS : 350);
          await waitPaintFrames(2, rafActiveRef.current);
          const el = scrollWrapperRef.current?.querySelector<HTMLElement>('.bench-blame-scroll');
          if (!el?.querySelector('button.blame-cell') || el.scrollHeight < (slot === '500' ? 8000 : 20000)) {
            throw new Error('Blame 视口未就绪');
          }
          return el;
        };
        await showBlame('500');
        const blameIdle = await invoke<MemoryFootprintReport>('get_memory_footprint');
        await invoke('run_bench_scan', { rootPath: '', signal: 'blame_ready' });
        const viewport = await showBlame('2000');
        const blameScroll2000 = await runProgrammaticScrollBench(viewport, currentPayload.timerSampling);
        const finalReport = {
          blameFetch500RunsMs: data.blameFetch500RunsMs,
          blameFetch500P95Ms: data.blameFetch500P95Ms,
          blameIdle500MemMb: blameIdle.totalMb,
          blameMemoryIdle500: blameIdle,
          blameScroll2000,
          blameScroll2000MaxFrameMs: blameScroll2000.maxFrameMs,
          rootPath: currentPayload.rootPath,
          repoCount: currentPayload.repoCount,
          worktreeCount: currentPayload.worktreeCount,
          dirtyRepoCount: currentPayload.dirtyRepoCount,
          watchedCount: currentPayload.watchedCount,
          backendScanMs: currentPayload.backendScanMs,
          radarInteractiveMs: metricsRef.current.radarInteractiveMs,
          coldStartMs: metricsRef.current.coldStartMs,
          refreshBackendMs: refreshEv.backendRescanMs,
          fsRefreshEmittedEpochMs: refreshEv.emittedEpochMs,
          uiRefreshPaintEpochMs: paintEpochMs,
          changedPaths: refreshEv.changedPaths,
          updatedDiffSha256: refreshEv.updatedDiff?.diffSha256 ?? null,
          memoryIdle500: idleMem,
          memoryAfter2000: memAfter2000,
          scroll2000: measuredScroll,
          workerHealth: finalWorker,
        };

        setPhase('正在提交两组基准数据…');
        await invoke<BenchResult>('run_bench_scan', {
          rootPath: '',
          signal: 'report',
          reportJson: JSON.stringify(finalReport, null, 2),
        });
        setPhase('两组基准测量完成');
      } catch (err) {
        const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : JSON.stringify(err);
        logBenchUi(`refresh/scroll error: ${msg}`);
        setErrorMsg(msg);
        // Return a terminal error to the launcher instead of leaving it
        // waiting for a success signal that can no longer arrive.
        if (payloadRef.current?.automatedMode) {
          await invoke('run_bench_scan', {
            rootPath: '', signal: 'report', reportJson: JSON.stringify({ error: msg }),
          });
        }
      }
    },
    [captureWorkerHealth, waitForNextRenderReady]
  );

  // Register Tauri event listeners first, then kick off automated scan if WA_DIFF_BENCH_ROOT is active.
  useEffect(() => {
    if (!isTauriRuntime()) {
      setPhase('Browser preview mode (Tauri IPC unavailable)');
      return;
    }

    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      // Probe rAF availability in parallel with listener registration and backend scan
      const rafProbePromise = probeRafActive(120).then((active) => {
        rafActiveRef.current = active;
        return active;
      });

      const [unlistenPayload, unlistenRefresh] = await Promise.all([
        listen<BenchPayloadEvent>('bench:payload', (event) => {
          if (cancelled) return;
          const data = event.payload;
          logBenchUi(
            `payload received repos=${data.repoCount} diff500=${Boolean(data.diff500)} auto=${data.automatedMode}`
          );
          payloadRef.current = data;
          setPayload(data);
          setRepos(data.repos);
          setActiveSlot('500');
          setPhase(
            `Loaded ${data.repoCount} repos / ${data.worktreeCount} worktrees (${data.dirtyRepoCount} dirty)`
          );

          if (automatedSequenceStartedRef.current) return;
          automatedSequenceStartedRef.current = true;

          void (async () => {
            try {
              const rafActive = await rafProbePromise;
              const readyPromise = waitForNextRenderReady(2500);
              const radarRafOk = await waitPaintFrames(2, rafActive);
              const radarMs = data.launchEpochMs
                ? Math.max(0, Date.now() - data.launchEpochMs)
                : data.backendScanMs;
              setRadarInteractiveMs(radarMs);
              metricsRef.current.radarInteractiveMs = radarMs;
              logBenchUi(`radar interactive ms=${radarMs} raf=${radarRafOk}`);

              await readyPromise;
              const diffRafOk = await waitPaintFrames(2, rafActive);
              const coldMs = data.launchEpochMs
                ? Math.max(0, Date.now() - data.launchEpochMs)
                : data.backendScanMs;
              setColdStartMs(coldMs);
              metricsRef.current.coldStartMs = coldMs;
              const diffsEl = scrollWrapperRef.current?.querySelector('diffs-container');
              const renderedLines = diffsEl?.shadowRoot?.querySelectorAll('[data-line]').length ?? -1;
              const scEl = scrollWrapperRef.current?.querySelector('.bench-diff-scroll-container') as HTMLElement | null;
              logBenchUi(
                `diff500 ready ms=${coldMs} raf=${diffRafOk} shadowLines=${renderedLines} scrollH=${scEl?.scrollHeight ?? -1} clientH=${scEl?.clientHeight ?? -1}`
              );

              // Populate HUD first, then rest idle so WebKit releases transient startup GPU/GC buffers
              // before capturing the authoritative NFR-003 idle footprint + /usr/bin/footprint cross-check.
              const initialMem = await invoke<MemoryFootprintReport>('get_memory_footprint');
              if (cancelled) return;
              setMemoryIdle500(initialMem);
              captureWorkerHealth();
              await sleepMs(IDLE_SAMPLE_MS);

              const rawStats = workerPoolRef.current?.getStats();
              const workerSnap: WorkerHealthSnapshot = {
                managerState: rawStats?.managerState ?? 'unavailable',
                workersFailed: rawStats?.workersFailed ?? false,
                readyWorkers: rawStats?.readyWorkers ?? 0,
                configuredWorkers: rawStats?.configuredWorkers ?? 0,
                diffCacheSize: rawStats?.diffCacheSize ?? 0,
                lastError: getLastDiffWorkerError(),
              };
              logBenchUi(`worker health=${JSON.stringify(workerSnap)}`);
              const memReport = await invoke<MemoryFootprintReport>('get_memory_footprint');
              if (cancelled) return;
              metricsRef.current.memoryIdle500 = memReport;
              logBenchUi(`memIdle500=${memReport.totalMb}MB procs=${memReport.processes.length}`);

              if (data.snapshotEnabled && !cancelled) {
                setMemoryIdle500(memReport);
                setPhase('Live WKWebView verified (30 repos + 500-line Shiki diff)');
                await sleepMs(150);
                await invoke<BenchResult>('run_bench_scan', {
                  rootPath: '',
                  signal: 'snapshot',
                });
              }

              if (data.holdMs > 0) {
                setMemoryIdle500(memReport);
                setPhase(`Holding live WKWebView (${data.holdMs} ms) for visual inspection...`);
                await sleepMs(data.holdMs);
              }

              if (data.automatedMode && !cancelled) {
                readySignaledRef.current = true;
                // Do not trigger React repaint between get_memory_footprint() and WA_DIFF_BENCH_READY
                // so diagnostics/footprint.rs and /usr/bin/footprint observe the exact same idle state.
                await invoke<BenchResult>('run_bench_scan', {
                  rootPath: '',
                  signal: 'ready',
                  reportJson: JSON.stringify(
                    {
                      radarInteractiveMs: radarMs,
                      coldStartMs: coldMs,
                      backendScanMs: data.backendScanMs,
                      memoryIdle500: memReport,
                      workerHealth: workerSnap,
                      targetEditFile: data.targetEditFile ?? null,
                    },
                    null,
                    2
                  ),
                });
              }
            } catch (err) {
              const msg =
                err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : JSON.stringify(err);
              logBenchUi(`automated sequence error: ${msg}`);
              setErrorMsg(msg);
            }
          })();
        }),
        listen<BenchFsRefreshEvent>('bench:fs-refresh', (event) => {
          if (cancelled) return;
          const ev = event.payload;
          setRepos((prev) =>
            prev.map((repo) => ({
              ...repo,
              worktrees: repo.worktrees.map((wt) =>
                wt.path === ev.worktree.path ? ev.worktree : wt
              ),
            }))
          );
          setLastRefreshedWorktree(`${ev.worktree.repoName} (${ev.worktree.dirtyFileCount} dirty)`);
          if (ev.updatedDiff) {
            setLiveDiff(ev.updatedDiff);
          }

          if (
            payloadRef.current?.automatedMode &&
            readySignaledRef.current &&
            !refreshHandledRef.current
          ) {
            refreshHandledRef.current = true;
            void finishRefreshAndScrollBench(ev);
          }
        }),
      ]);
      unlisteners.push(unlistenPayload, unlistenRefresh);

      // Automatically trigger scan when launched in prototype benchmark mode.
      try {
        await invoke<BenchResult>('run_bench_scan', { rootPath: '' });
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : JSON.stringify(err);
          // In interactive mode without WA_DIFF_BENCH_ROOT, prompt user for a path cleanly.
          if (msg.includes('WA_DIFF_BENCH_ROOT')) {
            setPhase('Interactive mode — enter a 30-repo workspace root and click Run Scan');
          } else {
            setErrorMsg(msg);
            setPhase('Benchmark scan error');
          }
        }
      }
    };

    void setup();

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [captureWorkerHealth, finishRefreshAndScrollBench, waitForNextRenderReady]);

  const filteredRepos = useMemo(() => {
    if (radarFilter === 'dirty') {
      return repos.filter((r) => r.worktrees.some((w) => w.dirtyFileCount > 0));
    }
    if (radarFilter === 'worktrees') {
      return repos.filter((r) => r.worktrees.length > 1);
    }
    return repos;
  }, [radarFilter, repos]);

  const activeFile: DiffFileEntry | null = useMemo(() => {
    if (activeSlot === '2000' && payload?.diff2000) return payload.diff2000;
    if (activeSlot === 'live' && liveDiff) return liveDiff;
    return payload?.diff500 ?? payload?.diff2000 ?? liveDiff ?? null;
  }, [activeSlot, liveDiff, payload]);

  const handleManualScrollTest = useCallback(async () => {
    const scrollEl = scrollWrapperRef.current?.querySelector(
      '.bench-diff-scroll-container'
    ) as HTMLElement | null;
    if (!scrollEl) return;
    setPhase('Running manual 2,000-line scroll smoothness sweep...');
    const res = await runProgrammaticScrollBench(scrollEl);
    setScrollMetrics(res);
    setPhase(`Scroll bench done: max ${res.maxFrameMs} ms, p95 ${res.p95FrameMs} ms`);
  }, []);

  const handleManualMemoryRefresh = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const report = await invoke<MemoryFootprintReport>('get_memory_footprint');
    setMemoryIdle500(report);
    captureWorkerHealth();
  }, [captureWorkerHealth]);

  const linkedWorktreeCount = useMemo(
    () =>
      repos.reduce(
        (acc, repo) => acc + repo.worktrees.filter((w) => !w.isMain).length,
        0
      ),
    [repos]
  );

  const dirtyRepoCount = useMemo(
    () =>
      repos.filter((repo) => repo.worktrees.some((w) => w.dirtyFileCount > 0)).length,
    [repos]
  );

  return (
    <div
      data-testid="bench-harness"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        minHeight: 0,
        minWidth: 0,
        background: 'var(--bg-app)',
      }}
    >
      {/* Top GATE-001 Metrics HUD (Compact 2-Row Layout) */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '8px 12px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {/* Row 1: Title + Core Metric Badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12.5, marginRight: 2 }}>GATE-001 Prototype</strong>
          <span className="badge mono" data-testid="bench-repo-counts">
            {repos.length} repos · {linkedWorktreeCount} wt · {dirtyRepoCount} dirty
          </span>
          <span
            className={`badge mono ${coldStartMs !== null && coldStartMs <= 2000 ? 'badge-add' : ''}`}
            data-testid="bench-cold-start"
            title={
              radarInteractiveMs !== null
                ? `Radar interactive: ${radarInteractiveMs} ms`
                : undefined
            }
          >
            Cold: {coldStartMs !== null ? `${coldStartMs} ms` : '—'}
          </span>
          <span className="badge mono" data-testid="bench-refresh">
            FSEvents: {refreshBackendMs !== null ? `${refreshBackendMs} ms` : 'armed'}
            {uiRefreshPaintEpochMs !== null ? ' ✓' : ''}
          </span>
          <span
            className={`badge mono ${
              memoryIdle500 && memoryIdle500.totalMb <= 300 ? 'badge-add' : 'badge-warn'
            }`}
            data-testid="bench-memory"
          >
            Footprint:{' '}
            {memoryIdle500
              ? `${memoryIdle500.totalMb.toFixed(1)} MB (${memoryIdle500.processes.length}p)`
              : '—'}
          </span>
          <span
            className={`badge mono ${
              scrollMetrics && scrollMetrics.p95FrameMs <= 33 &&
                scrollMetrics.p99FrameMs <= 100 && scrollMetrics.maxFrameMs <= 200 ? 'badge-add' : ''
            }`}
            data-testid="bench-scroll"
          >
            2k Scroll: {scrollMetrics ? `${scrollMetrics.maxFrameMs.toFixed(1)} ms` : '—'}
          </span>
          <span
            className={`badge mono ${
              workerHealth && !workerHealth.workersFailed && workerHealth.readyWorkers > 0
                ? 'badge-add'
                : ''
            }`}
            data-testid="bench-worker"
          >
            Shiki:{' '}
            {workerHealth
              ? `${workerHealth.readyWorkers}/${workerHealth.configuredWorkers} ${workerHealth.managerState === 'initialized' ? '✓' : workerHealth.managerState}`
              : 'init'}
          </span>
          {errorMsg && (
            <span className="badge badge-danger" data-testid="bench-error">
              {errorMsg}
            </span>
          )}
        </div>

        {/* Row 2: Controls + Phase Indicator */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {!payload?.automatedMode && (
              <>
                <input
                  type="text"
                  value={manualRoot}
                  onChange={(e) => setManualRoot(e.target.value)}
                  placeholder="/tmp/wa-diff-bench-30-..."
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-app)',
                    width: 210,
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '3px 8px' }}
                  onClick={() => void triggerScan(manualRoot)}
                >
                  Run Scan
                </button>
              </>
            )}
            <button
              type="button"
              className={`btn ${activeSlot === '500' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px' }}
              disabled={!payload?.diff500}
              onClick={() => setActiveSlot('500')}
            >
              500-Line Diff
            </button>
            <button
              type="button"
              className={`btn ${activeSlot === '2000' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px' }}
              disabled={!payload?.diff2000}
              onClick={() => setActiveSlot('2000')}
            >
              2,000-Line Diff
            </button>
            {liveDiff && (
              <button
                type="button"
                className={`btn ${activeSlot === 'live' ? 'btn-primary' : ''}`}
                style={{ padding: '3px 8px' }}
                onClick={() => setActiveSlot('live')}
              >
                Live Edit Diff
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 8px' }}
              onClick={() => setLayout((l) => (l === 'split' ? 'unified' : 'split'))}
            >
              {layout === 'split' ? 'Split' : 'Unified'}
            </button>
            <button
              type="button"
              className={`btn ${wordWrap ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px' }}
              onClick={() => setWordWrap((w) => !w)}
            >
              Wrap
            </button>
            <button
              type="button"
              className={`btn ${showWhitespace ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px' }}
              onClick={() => setShowWhitespace((w) => !w)}
            >
              WS
            </button>
            <button
              type="button"
              className={`btn ${collapseUnchanged ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px' }}
              onClick={() => setCollapseUnchanged((c) => !c)}
            >
              Collapse
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 8px' }}
              onClick={() => void handleManualScrollTest()}
            >
              Scroll Test
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '3px 8px' }}
              onClick={() => void handleManualMemoryRefresh()}
            >
              Mem
            </button>
          </div>
          <span className="badge mono" data-testid="bench-phase" style={{ fontSize: 10.5 }}>
            {phase}
          </span>
        </div>
      </div>

      {/* Main Split Area: Prototype 30-Repo Radar + @pierre/diffs Live Viewer */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '280px 1fr',
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: 'hidden',
        }}
      >
        {/* Left Prototype 30-Repo Radar Panel */}
        <section
          aria-label="30-Repo Radar Summary"
          data-testid="bench-radar-list"
          style={{
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            borderRight: '1px solid var(--border-subtle)',
            background: 'var(--bg-sidebar)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 10px',
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <button
              type="button"
              className={`btn ${radarFilter === 'all' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setRadarFilter('all')}
            >
              All ({repos.length})
            </button>
            <button
              type="button"
              className={`btn ${radarFilter === 'dirty' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setRadarFilter('dirty')}
            >
              Dirty ({dirtyRepoCount})
            </button>
            <button
              type="button"
              className={`btn ${radarFilter === 'worktrees' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setRadarFilter('worktrees')}
            >
              WT ({linkedWorktreeCount})
            </button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px' }}>
            {filteredRepos.length === 0 ? (
              <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>
                No repositories loaded yet.
              </div>
            ) : (
              filteredRepos.map((repo) => (
                <div
                  key={repo.id}
                  style={{
                    marginBottom: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      fontWeight: 600,
                      fontSize: 12,
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {repo.name}
                    </span>
                    <span className="badge mono" style={{ fontSize: 10 }}>
                      {repo.worktrees.length} wt
                    </span>
                  </div>

                  {repo.worktrees.map((wt) => (
                    <div
                      key={wt.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        marginTop: 4,
                        paddingLeft: wt.isMain ? 0 : 10,
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span
                        className="mono"
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {wt.isMain ? '●' : '↳'}{' '}
                        {wt.branch ?? (wt.detached ? `@${wt.headShortSha ?? 'detached'}` : 'HEAD')}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        {wt.dirtyFileCount > 0 ? (
                          <>
                            <span className="badge badge-warn mono" style={{ fontSize: 10 }}>
                              {wt.dirtyFileCount}f
                            </span>
                            {wt.insertions > 0 && (
                              <span className="badge badge-add mono" style={{ fontSize: 10 }}>
                                +{wt.insertions}
                              </span>
                            )}
                            {wt.deletions > 0 && (
                              <span className="badge badge-del mono" style={{ fontSize: 10 }}>
                                -{wt.deletions}
                              </span>
                            )}
                          </>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>clean</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>

          {/* Per-PID Memory Breakdown Footer */}
          {memoryIdle500 && (
            <div
              style={{
                padding: '8px 10px',
                borderTop: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface-elevated)',
                fontSize: 11,
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                macOS phys_footprint ({memoryIdle500.totalMb.toFixed(1)} MB)
              </div>
              {memoryIdle500.processes.map((proc) => {
                const shortName = proc.name.replace(/^com\.apple\./, '');
                return (
                  <div
                    key={proc.pid}
                    className="mono"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 6,
                      color: 'var(--text-secondary)',
                      fontSize: 10,
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {shortName} #{proc.pid}
                    </span>
                    <span style={{ flexShrink: 0 }}>
                      {(proc.physFootprintBytes / (1024 * 1024)).toFixed(1)} MB
                    </span>
                  </div>
                );
              })}
              {memoryAfter2000 && (
                <div className="mono" style={{ marginTop: 4, color: 'var(--text-muted)', fontSize: 10 }}>
                  Post-2k scroll: {memoryAfter2000.totalMb.toFixed(1)} MB
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Live @pierre/diffs Viewer */}
        <section
          ref={scrollWrapperRef}
          aria-label="Live Diff Viewer"
          style={{
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            background: 'var(--bg-app)',
          }}
        >
          {activeFile ? (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 14px',
                  background: 'var(--bg-surface-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="badge mono">{activeFile.repoName}</span>
                  <strong
                    className="mono"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {activeFile.path}
                  </strong>
                  <span className="badge badge-add mono">+{activeFile.insertions}</span>
                  <span className="badge badge-del mono">-{activeFile.deletions}</span>
                  <span className="badge mono" style={{ fontSize: 10 }}>
                    sha:{activeFile.diffSha256.slice(0, 8)}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  {lastRefreshedWorktree && (
                    <span className="badge badge-add mono" data-testid="bench-live-refresh-badge">
                      FSEvents ✓ {lastRefreshedWorktree}
                    </span>
                  )}
                  {selectedLineInfo && (
                    <span className="badge mono">{selectedLineInfo}</span>
                  )}
                </div>
              </div>

              {blame ? (
                <DiffRendererAdapter
                  key={activeFile.path}
                  className="bench-blame-scroll"
                  style={{ flex: 1, minHeight: 0 }}
                  file={activeFile}
                  layout="split"
                  wordWrap
                  oldRef={blame.oldRef}
                  scope={{ kind: 'uncommitted' }}
                  prefetchedBlame={activeSlot === '500'
                    ? { old: blame.diff500OldBlame, new: blame.diff500NewBlame }
                    : { old: blame.diff2000OldBlame, new: blame.diff2000NewBlame }}
                  onRenderReady={handleDiffRenderReady}
                />
              ) : (
                <DiffWorkerPoolProvider onWorkerError={onWorkerError}>
                  <WorkerMonitor pool={workerPoolRef} />
                  <DiffVirtualizer
                    key={activeFile.path}
                    className="bench-diff-scroll-container"
                    config={COMPACT_VIRTUALIZER_CONFIG}
                    style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 10 }}
                  >
                    <div
                      style={{
                        border: '1px solid var(--border-subtle)',
                        borderRadius: activeFile.lineCount > 300 ? 0 : 8,
                        overflow: 'clip',
                        background: 'var(--bg-surface)',
                      }}
                    >
                      <DiffRendererAdapter
                        key={activeFile.path}
                        file={activeFile}
                        layout={layout}
                        showWhitespace={showWhitespace}
                        wordWrap={wordWrap}
                        collapseUnchanged={collapseUnchanged}
                        hideFileHeader={true}
                        onRenderReady={handleDiffRenderReady}
                        onSelectLineRange={(side, start, end) => {
                          setSelectedLineInfo(`${side}:L${start}-L${end}`);
                        }}
                      />
                    </div>
                  </DiffVirtualizer>
                </DiffWorkerPoolProvider>
              )}
            </>
          ) : (
            <DiffWorkerPoolProvider onWorkerError={onWorkerError}>
              {/* Start the shared pool during the native scan so worker
                  initialization and Git discovery can overlap. */}
              <WorkerMonitor pool={workerPoolRef} />
              <div style={{ padding: 24, color: 'var(--text-muted)' }}>
                {phase}
              </div>
            </DiffWorkerPoolProvider>
          )}
        </section>
      </div>
    </div>
  );
}

export function BenchHarness() {
  const [workerError, setWorkerError] = useState<string | null>(null);
  return (
    <>
      {workerError && (
        <div
          data-testid="bench-worker-error"
          style={{
            padding: '6px 12px',
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            fontSize: 12,
          }}
        >
          Shiki Worker Error: {workerError}
        </div>
      )}
      <BenchHarnessInner onWorkerError={setWorkerError} />
    </>
  );
}
