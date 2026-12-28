import type { Edit, Finding, FindingKind, FindingStatus, Run, Worker } from './data/types.ts';

const MINUTE = 60_000;
export const OFFLINE_AFTER = MINUTE;

export const isOnline = (worker: Pick<Worker, 'last_seen'> | undefined, now: number) =>
  worker !== undefined && now - Date.parse(worker.last_seen) < OFFLINE_AFTER;

/** After a phone wakes up its data is old, so say "unknown" until it has checked again. */
export function laptopState(worker: Pick<Worker, 'last_seen'> | undefined, now: number, checkedAt: number): 'on' | 'off' | 'unknown' {
  if (isOnline(worker, now)) return 'on';
  return now - checkedAt < OFFLINE_AFTER ? 'off' : 'unknown';
}

export const isActive = (run: Pick<Run, 'status'>) => run.status === 'queued' || run.status === 'running';

/** How a run ended. A run that used all its time is "finished"; its other checks are listed as not tried. */
export function endingOf(run: Run): 'finished' | 'time-up' | 'you-stopped' | 'laptop-closed' | 'failed' {
  if (run.status === 'failed') return 'failed';
  if (run.status === 'stopped') return run.stop_requested ? 'you-stopped' : 'laptop-closed';
  const lasted = run.started_at && run.finished_at ? Date.parse(run.finished_at) - Date.parse(run.started_at) : 0;
  return lasted >= run.minutes * MINUTE ? 'time-up' : 'finished';
}

const RANK = { high: 0, medium: 1, low: 2 };
export const sortFindings = (findings: Finding[]) =>
  [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.position - b.position);

export const newestFirst = (runs: Run[]) =>
  [...runs].sort((a, b) => Date.parse(b.requested_at) - Date.parse(a.requested_at));

/** Replaces rows that changed and adds new ones. */
export function merge<T extends { id: string }>(rows: T[], changed: T[] = []): T[] {
  if (!changed.length) return rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of changed) byId.set(row.id, row);
  return [...byId.values()];
}

export type Group = FindingStatus | 'fake-test';
/** A proven workaround is always a test that Loopy showed can't fail. */
export const groupOf = (f: { status: FindingStatus; kind: FindingKind }): Group => (f.status === 'proven' && f.kind === 'workaround' ? 'fake-test' : f.status);

export const count = (run: Run, group: Group) => run.findings.filter((f) => groupOf(f) === group).length;

export type Step = 'queued' | 'reading' | 'testing' | 'done';
/** The engine reads every file first, then tests. Skipped files are never counted as read. */
export function stepOf(run: Run): Step {
  if (run.status === 'queued') return 'queued';
  if (run.status !== 'running') return 'done';
  const testing = count(run, 'proven') + count(run, 'unproven') > 0;
  return testing || (run.files_total > 0 && run.files_read >= run.files_total) ? 'testing' : 'reading';
}

/** Whole minutes left, never below 0. */
export const minutesLeft = (run: Run, now: number) =>
  run.started_at ? Math.max(0, Math.ceil((Date.parse(run.started_at) + run.minutes * MINUTE - now) / MINUTE)) : run.minutes;

export const timeUsed = (run: Run, now: number) =>
  run.started_at ? Math.min(1, Math.max(0, (now - Date.parse(run.started_at)) / (run.minutes * MINUTE))) : 0;

export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return [h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(' ');
}

export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface DiffLine { sign: ' ' | '-' | '+'; text: string }

/** Line-by-line difference of one edit, so lines that stay the same are not shown as changed. */
export function diffLines({ find, replace }: Edit): DiffLine[] {
  const split = (text: string) => (text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  const a = split(find);
  const b = split(replace);
  if (a.length * b.length > 250_000) {
    return [...a.map((text) => ({ sign: '-' as const, text })), ...b.map((text) => ({ sign: '+' as const, text }))];
  }
  // same[i][j]: most lines that a[i..] and b[j..] can share, in order.
  const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      same[i]![j] = a[i] === b[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i++]! });
      j++;
    } else if (i < a.length && (j >= b.length || same[i + 1]![j]! >= same[i]![j + 1]!)) {
      out.push({ sign: '-', text: a[i++]! });
    } else {
      out.push({ sign: '+', text: b[j++]! });
    }
  }
  return out;
}
