// The main loop: say hello, clean up after a crash, then wait for runs and do them one by one.
import { executeRun } from './run.js';
import { every, retry, sleep } from './util.js';

export const TIMING = { poll: 5000, heartbeat: 20_000, uploadGap: 2000, retry: 2000, grace: 20_000, minute: 60_000 };

const RESTARTED = 'The worker on the laptop restarted while this run was busy, so it could not finish.';

/** Prints a connection problem once instead of every few seconds. */
function createReporter(log) {
  let last = null;
  return {
    onError(error) {
      if (error.message !== last) log(`Problem talking to the database: ${error.message}`);
      last = error.message;
    },
    ok() {
      if (last) log('Connected again.');
      last = null;
    },
  };
}

async function closeLeftovers(db, workerId, notify, signal) {
  for (const { id, problems, project } of await db.leftovers(workerId)) {
    await db.closeWaiting(id, 'not tried: the run ended early');
    const patch = { status: 'failed', finished_at: new Date().toISOString(), problems: [...problems, RESTARTED] };
    if (await db.updateRunning(id, patch)) await notify({ runId: id, project, status: 'failed' }, signal);
  }
}

/** The run's limits as they were when we got it, or null if we didn't. */
async function claim(db, run, modelName, options) {
  const startedAt = new Date().toISOString();
  let unsure = false;
  return retry(async () => {
    try {
      const limits = await db.claim(run.id, startedAt, modelName);
      if (limits || !unsure) return limits;
    } catch (error) {
      unsure = true;
      throw error;
    }
    // An earlier try may have worked although its answer got lost. Our start time shows it.
    const state = await db.runState(run.id);
    const ours = state?.status === 'running' && Date.parse(state.startedAt) === Date.parse(startedAt);
    return ours ? { minutes: state.minutes, maxProofs: state.maxProofs } : null;
  }, options);
}

/** Runs until the signal fires. A run in progress is then stopped and its status written. */
export async function runWorker({
  db, config, signal, review, createModel, checkReady, notify = async () => {}, log = () => {}, timing: changes, tempDir,
}) {
  const timing = { ...TIMING, ...changes };
  const { onError, ok } = createReporter(log);
  const patient = { signal, firstDelay: timing.retry, onError };
  const heart = new AbortController(); // Beats until the very end, also while a run is being closed.
  const giveUp = new AbortController();
  signal.addEventListener('abort', () => { setTimeout(() => giveUp.abort(), timing.grace).unref(); }, { once: true });

  try {
    const workerId = await retry(() => db.registerWorker(config.worker.name), patient);
    await retry(() => db.registerProjects(workerId, Object.keys(config.projects)), patient);
    await retry(() => closeLeftovers(db, workerId, notify, signal), patient);
    ok();
    log(`Ready as "${config.worker.name}" with ${Object.keys(config.projects).join(', ')}. Waiting for runs. Press Ctrl+C to quit.`);
    every(timing.heartbeat, () => db.touchWorker(workerId), { signal: heart.signal, onError });

    while (!signal.aborted) {
      try {
        const run = await db.nextRun(workerId);
        ok();
        if (run?.stopRequested) {
          if (await db.stopQueued(run.id)) log(`${run.project}: stopped before it started`);
        } else if (run) {
          const limits = await claim(db, run, config.model.name, patient);
          if (limits) {
            log(`Starting ${run.project} (${limits.minutes} minutes at most)`);
            await executeRun({ ...run, ...limits }, {
              db, projects: config.projects, review, createModel, checkReady, notify,
              closing: signal, giveUp: giveUp.signal, timing, tempDir, log, onError,
            });
          }
        }
      } catch (error) {
        onError(error);
      }
      await sleep(timing.poll, signal);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    heart.abort();
  }
}
