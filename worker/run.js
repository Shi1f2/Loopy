// Carries out one claimed run, from copying the project to the final status.
import { folderFor } from './config.js';
import { deleteCopy, makeCopy } from './copy.js';
import { createCleaner, createUploader } from './uploader.js';
import { every, PlainError } from './util.js';

const EMPTY = { state: 'failed', filesTotal: 0, filesRead: 0, findings: [], problems: [] };

const within = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** What to write at the end, given how the review ended and why it was stopped. */
export function outcome(result, why, minutes) {
  if (result.state === 'finished') return { status: 'finished', notes: [] };
  if (result.state !== 'stopped') return { status: 'failed', notes: [] };
  if (why === 'time') {
    return { status: 'finished', notes: [`The time limit of ${minutes} minutes was reached, so some things were not checked.`] };
  }
  return { status: 'stopped', notes: why === 'closing' ? ['The worker was closed on the laptop.'] : [] };
}

/**
 * `closing` fires when the worker is being shut down, `giveUp` a little later, when it is
 * time to stop trying to reach the database.
 */
export async function executeRun(run, {
  db, projects, review, createModel, checkReady, notify, closing, giveUp, timing, tempDir, log, onError,
}) {
  const stop = new AbortController();
  let why = null;
  const stopFor = (reason) => { why ??= reason; stop.abort(); };
  const onClosing = () => stopFor('closing');
  closing.addEventListener('abort', onClosing, { once: true });
  if (closing.aborted) onClosing();

  const watching = new AbortController();
  const watch = { signal: watching.signal, onError };
  const watchers = [
    every(timing.poll, async () => {
      const state = await db.runState(run.id);
      if (state?.status !== 'running') stopFor('gone'); // Deleted, or already ended.
      else if (state.stopRequested) stopFor('user');
    }, watch),
    every(timing.heartbeat, async () => {
      if (!await db.updateRunning(run.id, { heartbeat_at: new Date().toISOString() })) stopFor('gone');
    }, watch),
  ];

  const folder = folderFor(projects, run.project);
  const known = folder ? [[folder, run.project]] : [];
  let clean = createCleaner(known);
  const uploader = createUploader({
    db, runId: run.id, clean: (value) => clean(value), gapMs: timing.uploadGap, retryMs: timing.retry, onError,
  });
  let copy = null;
  let timer;
  let result = EMPTY;
  try {
    if (!folder) throw new PlainError(`"${run.project}" is not in this laptop's list of projects. Add it to loopy.config.json and restart the worker.`);
    if (!within(run.minutes, 5, 480) || !within(run.maxProofs, 0, 100)) throw new PlainError('The time limit or the number of proofs is not allowed.');
    await checkReady(stop.signal);
    stop.signal.throwIfAborted();
    copy = makeCopy(folder, tempDir);
    clean = createCleaner([[copy, run.project], ...known]);
    timer = setTimeout(() => stopFor('time'), run.minutes * timing.minute);
    result = await review({
      root: copy, model: createModel(), maxProofs: run.maxProofs, signal: stop.signal, log,
      onProgress: (state) => {
        result = state;
        state.project = run.project; // The engine uses the folder's name, which is the copy's here.
        uploader.update(state);
      },
    });
    result.project = run.project;
  } catch (error) {
    result = stop.signal.aborted
      ? { ...result, state: 'stopped' }
      : { ...result, state: 'failed', problems: [...result.problems, error.message] };
  } finally {
    clearTimeout(timer);
    closing.removeEventListener('abort', onClosing);
    watching.abort();
    if (copy) {
      try { deleteCopy(copy); } catch (error) { log(`Could not delete the copy: ${error.message}`); }
    }
  }
  await Promise.all(watchers);
  uploader.update(result);

  const { status, notes } = outcome(result, why, run.minutes);
  if (why === 'gone') await uploader.close();
  else if (await uploader.finish({ status, notes }, giveUp)) {
    log(`${run.project}: ${status}`);
    await notify({ runId: run.id, project: run.project, status, findings: result.findings }, giveUp);
    return;
  }
  log(`${run.project}: the run was deleted or already ended, so nothing more was saved.`);
}
