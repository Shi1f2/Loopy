import { useCallback, useEffect, useRef, useState } from 'react';
import type { Backend, Finding, Home, Run } from './data/types.ts';
import { merge } from './logic.ts';

const POLL = 30_000;
const TICK = 5_000;

export interface OpenRun { id: string; run: Run | null; findings: Finding[] }
export interface Loopy {
  home: Home | null;
  /** The report on screen. `run` is null when there is no such run. */
  open: OpenRun | null;
  error: string;
  now: number;
  /** When this phone last heard from the server. */
  checkedAt: number;
  online: boolean;
  refresh: () => Promise<void>;
}

const tally = (rows: { status: string }[]) => rows.map((r) => r.status).sort().join();

/** Keeps everything on screen up to date: live changes, a slow check in case they stop, and a full load when the app comes back. */
export function useLoopy(backend: Backend, runId: string | null): Loopy {
  const [home, setHome] = useState<Home | null>(null);
  const [open, setOpen] = useState<OpenRun | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const [checkedAt, setCheckedAt] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const latest = useRef(0);
  const loading = useRef(0);

  const load = useCallback(async (withRun: boolean) => {
    const turn = ++latest.current;
    loading.current++;
    try {
      const [nextHome, nextRun] = await Promise.all([backend.loadHome(), withRun && runId ? backend.loadRun(runId) : undefined]);
      if (turn !== latest.current) return; // a newer load is on its way
      setHome(nextHome);
      if (withRun && runId) setOpen({ id: runId, run: nextRun?.run ?? null, findings: nextRun?.findings ?? [] });
      setError('');
      setCheckedAt(Date.now());
      setNow(Date.now());
    } catch (e) {
      if (turn === latest.current) setError((e as Error).message);
    } finally {
      loading.current--;
    }
  }, [backend, runId]);
  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    void refresh();
    const wake = () => {
      setOnline(navigator.onLine);
      setNow(Date.now());
      if (document.visibilityState === 'visible' && navigator.onLine) void refresh();
    };
    const poll = setInterval(() => { if (document.visibilityState === 'visible' && !loading.current) void load(false); }, POLL);
    const tick = setInterval(() => setNow(Date.now()), TICK);
    const events: [EventTarget, string][] = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'online'], [window, 'offline']];
    for (const [target, name] of events) target.addEventListener(name, wake);
    const unwatch = backend.watch((changes) => {
      setCheckedAt(Date.now());
      setNow(Date.now());
      setHome((old) => old && {
        workers: merge(old.workers, changes.workers),
        projects: merge(old.projects, changes.projects),
        runs: merge(old.runs, changes.runs),
      });
      setOpen((old) => old && {
        ...old,
        run: changes.runs?.find((r) => r.id === old.id) ?? old.run,
        findings: merge(old.findings, changes.findings?.filter((f) => f.run_id === old.id)),
      });
    }, () => void refresh());
    return () => {
      latest.current++;
      clearInterval(poll);
      clearInterval(tick);
      for (const [target, name] of events) target.removeEventListener(name, wake);
      unwatch();
    };
  }, [backend, load, refresh]);

  // The slow check only loads counts. If they differ from the report on screen, a live change was missed.
  const listed = open?.id === runId ? home?.runs.find((r) => r.id === runId) : undefined;
  const missed = listed && open ? (tally(listed.findings) === tally(open.findings) ? '' : tally(listed.findings)) : '';
  useEffect(() => {
    if (!missed) return;
    const timer = setTimeout(() => void refresh(), 1000);
    return () => clearTimeout(timer);
  }, [missed, refresh]);

  // The slow check also has the newest state of the run itself.
  const shown = open?.id === runId ? { ...open, run: listed ?? open.run } : null;
  return { home, open: shown, error, now, checkedAt, online, refresh };
}
