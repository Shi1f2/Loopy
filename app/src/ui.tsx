import { type ReactNode, useState } from 'react';
import type { Backend, Run, Worker } from './data/types.ts';
import { ago, duration, laptopState, minutesLeft, plural, stepOf, timeUsed } from './logic.ts';
import type { Loopy } from './useLoopy.ts';

export const Logo = () => (
  <span className="logo">
    <svg viewBox="0 0 44 28" aria-hidden="true">
      <rect x="4" y="4" width="36" height="20" rx="10" fill="none" stroke="currentColor" strokeWidth="7" />
      <circle cx="22" cy="4" r="4" className="logo-dot" />
    </svg>
    Loopy
  </span>
);

export function TopBar({ title }: { title: string }) {
  return (
    <header className="top">
      <a className="back" href="#/"><span aria-hidden="true">‹</span> Runs</a>
      <h1 tabIndex={-1}>{title}</h1>
    </header>
  );
}

// The loop: a running track, drawn clockwise from the middle of the top edge.
const STRAIGHT = 164;
const RADIUS = 78;
const LEFT = 88;
const TOP = 10;
const LAP = 2 * STRAIGHT + 2 * Math.PI * RADIUS;

function pointAt(part: number): [number, number] {
  let d = part * LAP;
  const right = LEFT + STRAIGHT;
  const curve = Math.PI * RADIUS;
  if (d <= STRAIGHT / 2) return [LEFT + STRAIGHT / 2 + d, TOP];
  d -= STRAIGHT / 2;
  if (d <= curve) return [right + RADIUS * Math.sin(d / RADIUS), TOP + RADIUS - RADIUS * Math.cos(d / RADIUS)];
  d -= curve;
  if (d <= STRAIGHT) return [right - d, TOP + 2 * RADIUS];
  d -= STRAIGHT;
  if (d <= curve) return [LEFT - RADIUS * Math.sin(d / RADIUS), TOP + RADIUS + RADIUS * Math.cos(d / RADIUS)];
  return [LEFT + d - curve, TOP];
}

export function Track({ part, runner, children }: { part: number; runner?: boolean; children: ReactNode }) {
  const [x, y] = pointAt(part);
  const right = LEFT + STRAIGHT;
  const bottom = TOP + 2 * RADIUS;
  const path = `M${LEFT + STRAIGHT / 2} ${TOP}H${right}A${RADIUS} ${RADIUS} 0 0 1 ${right} ${bottom}H${LEFT}A${RADIUS} ${RADIUS} 0 0 1 ${LEFT} ${TOP}Z`;
  return (
    <div className="track">
      <svg viewBox="0 0 340 176" aria-hidden="true">
        <path className="lane" d={path} />
        {part > 0 && <path className="lap" d={path} pathLength={1} strokeDasharray={`${part} 2`} />}
        {runner && <circle className="runner" cx={x} cy={y} r="5" />}
      </svg>
      <div className="infield">{children}</div>
    </div>
  );
}

/** Progress and Stop for a run that is queued or running. */
export function ActiveRun({ run, name, worker, busyWith, loopy, backend, link }: {
  run: Run; name: string; worker: Worker | undefined; busyWith?: string; loopy: Loopy; backend: Backend; link?: boolean;
}) {
  const { now, checkedAt } = loopy;
  const step = stepOf(run);
  const laptop = laptopState(worker, now, checkedAt);
  const left = minutesLeft(run, now);
  const waiting = run.findings.filter((f) => f.status === 'waiting').length;

  let note = '';
  if (step === 'queued') {
    note = laptop === 'off' ? "Your laptop is off or asleep. This run is saved and starts by itself when the laptop is back."
      : busyWith ? `Starts when the ${busyWith} run ends. The laptop does one at a time.`
      : 'Your laptop will start it in a few seconds.';
  } else if (run.stop_requested) {
    note = laptop === 'off' ? 'It will stop when your laptop is back.' : 'Stopping now. What it found is kept.';
  } else if (laptop === 'off') {
    note = `Lost touch with your laptop. Last seen ${ago(worker!.last_seen, now)}.`;
  } else if (step === 'reading') {
    note = run.files_total ? `Reading your code: ${run.files_read} of ${run.files_total} files` : 'Getting ready';
  } else {
    note = waiting ? `Testing what it found: ${waiting} to go` : 'Finishing up';
  }

  return (
    <section className="hero" aria-label={`Current run: ${name}`}>
      <Track part={timeUsed(run, now)} runner={run.status === 'running'}>
        <span className="infield-name">{name}</span>
        <strong>{step === 'queued' ? 'Waiting' : run.stop_requested ? 'Stopping' : left ? duration(left) : 'Time is up'}</strong>
        <span>{step === 'queued' ? `${duration(run.minutes)} run` : run.stop_requested || !left ? '' : 'left at most'}</span>
      </Track>
      <p className="hero-note" role="status">{note}</p>
      <div className="hero-actions">
        {link && <a className="button" href={`#/run/${run.id}`}>{run.findings.length ? `See ${plural(run.findings.length, 'finding')}` : 'Open'}</a>}
        {!run.stop_requested && <StopButton run={run} loopy={loopy} backend={backend} />}
      </div>
    </section>
  );
}

function StopButton({ run, loopy, backend }: { run: Run; loopy: Loopy; backend: Backend }) {
  const [asking, setAsking] = useState(false);
  const { busy, error, go } = useAction();
  if (!asking) return <button type="button" className="button quiet" onClick={() => setAsking(true)}>Stop</button>;
  return (
    <div className="ask" role="group" aria-label="Stop this run?">
      <p>{run.status === 'queued' ? 'Cancel this run?' : 'Stop this run? What it found is kept.'}</p>
      <button type="button" className="button" autoFocus disabled={busy} onClick={() => go(async () => {
        await backend.stopRun(run.id);
        await loopy.refresh();
        setAsking(false);
      })}>{busy ? 'Stopping' : 'Yes, stop'}</button>
      <button type="button" className="button quiet" disabled={busy} onClick={() => setAsking(false)}>Keep going</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

/** Runs one thing at a time and keeps its error message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, go };
}

/** Nothing to show yet: either loading, or the first load failed. */
export function NotLoaded({ loopy }: { loopy: Loopy }) {
  if (!loopy.error) return <p className="loading" role="status">Loading</p>;
  return (
    <div className="empty">
      <p role="alert">{loopy.error}</p>
      <button type="button" className="button" onClick={() => void loopy.refresh()}>Try again</button>
    </div>
  );
}
