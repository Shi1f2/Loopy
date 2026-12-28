// A pretend database with the same functions as worker/db.js, kept in memory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runWorker } from '../worker.js';

export const FAST = { poll: 5, heartbeat: 5, uploadGap: 5, retry: 5, grace: 300, minute: 60_000 };

export function fakeDb({ runs = [], subscriptions = [] } = {}) {
  const state = {
    offline: false, projects: {}, calls: {}, subscriptions, findings: new Map(),
    runs: new Map(runs.map((run) => [run.id, {
      status: 'queued', stopRequested: false, minutes: 60, maxProofs: 20, problems: [], project: 'app', ...run,
    }])),
  };
  const rowsOf = (id) => {
    if (!state.findings.has(id)) state.findings.set(id, new Map());
    return state.findings.get(id);
  };
  const functions = {
    registerWorker: () => 'worker-1',
    registerProjects: (_, names) => {
      for (const name of Object.keys(state.projects)) state.projects[name] = false;
      for (const name of names) state.projects[name] = true;
    },
    touchWorker: () => {},
    nextRun: () => {
      const run = [...state.runs.values()].find((r) => r.status === 'queued');
      return run ? { id: run.id, project: run.project, stopRequested: run.stopRequested } : null;
    },
    claim: (id, startedAt, model) => {
      const run = state.runs.get(id);
      if (run?.status !== 'queued' || run.stopRequested) return null;
      Object.assign(run, { status: 'running', startedAt, model });
      return { minutes: run.minutes, maxProofs: run.maxProofs };
    },
    stopQueued: (id) => {
      const run = state.runs.get(id);
      if (run?.status !== 'queued') return false;
      run.status = 'stopped';
      return true;
    },
    runState: (id) => (state.runs.has(id) ? { ...state.runs.get(id) } : null),
    updateRunning: (id, patch) => {
      const run = state.runs.get(id);
      if (run?.status !== 'running') return false;
      Object.assign(run, structuredClone(patch));
      return true;
    },
    saveFindings: (id, rows) => {
      if (!state.runs.has(id)) throw Object.assign(new Error('no such run'), { permanent: true, code: '23503' });
      for (const row of rows) rowsOf(id).set(row.position, structuredClone(row));
    },
    leftovers: () => [...state.runs.values()].filter((r) => r.status === 'running').map(({ id, problems, project }) => ({ id, problems, project })),
    closeWaiting: (id, reason) => {
      for (const row of rowsOf(id).values()) if (row.status === 'waiting') Object.assign(row, { status: 'unproven', reason });
    },
    subscriptions: () => state.subscriptions,
    deleteSubscription: (id) => { state.subscriptions = state.subscriptions.filter((s) => s.id !== id); },
  };
  const db = { state };
  for (const [name, fn] of Object.entries(functions)) {
    db[name] = async (...args) => {
      (state.calls[name] ??= []).push(args);
      if (state.offline) throw new Error('fetch failed');
      return fn(...args);
    };
  }
  return db;
}

export async function until(check, what = 'something') {
  for (const end = Date.now() + 3000; Date.now() < end;) {
    if (check()) return;
    await new Promise((resolve) => { setTimeout(resolve, 3); });
  }
  throw new Error(`waited too long for ${what}`);
}

export const finding = (more = {}) => ({
  kind: 'bug', severity: 'high', file: 'a.js', line: 1, title: 'T', why: 'W', suggestion: 'S', status: 'waiting', ...more,
});

/** A pretend review that reports one finding and then waits until it is let go or stopped. */
export function slowReview() {
  const control = { started: false, aborted: false, options: null, state: null, finish: null };
  control.review = async (options) => {
    const state = { project: path.basename(options.root), state: 'running', filesTotal: 2, filesRead: 1, findings: [finding()], problems: [] };
    Object.assign(control, { started: true, options, state });
    options.onProgress(state);
    await new Promise((resolve) => {
      control.finish = resolve;
      options.signal.addEventListener('abort', () => { control.aborted = true; resolve(); });
    });
    state.state = options.signal.aborted ? 'stopped' : 'finished';
    state.filesRead = 2;
    state.findings[0].status = options.signal.aborted ? 'unproven' : 'proven';
    options.onProgress(state);
    return state;
  };
  control.save = () => control.options.onProgress(control.state);
  return control;
}

export function tempFolder(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Starts a worker with one small project called "app". */
export function start(t, { db, review, checkReady = async () => {}, projects, timing, ...rest }) {
  const project = tempFolder(t, 'loopy-test-project-');
  const tempDir = tempFolder(t, 'loopy-test-temp-');
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(project, '.env'), 'PASSWORD=hunter2');
  const stop = new AbortController();
  const logs = [];
  const done = runWorker({
    db, review, checkReady, tempDir, signal: stop.signal, createModel: () => ({}), log: (line) => logs.push(line),
    config: { worker: { name: 'test' }, projects: projects ?? { app: project }, model: { name: 'fake-model' } },
    timing: { ...FAST, ...timing }, ...rest,
  });
  t.after(async () => { stop.abort(); await done; });
  return { project, tempDir, logs, done, quit: () => stop.abort() };
}
