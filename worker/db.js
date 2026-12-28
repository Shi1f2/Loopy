// Every question the worker asks the database, in one place. The rest of the worker only
// uses these functions, so tests can swap in a pretend database.

/** Postgres answers with a code when it refuses the data itself. Trying again won't help. */
function toError({ error, status }) {
  const signedOut = status === 401;
  const permanent = Boolean(error.code) && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  const message = signedOut
    ? 'Signed out. Run "npm run worker:login" in another window; this worker will then carry on.'
    : error.message;
  return Object.assign(new Error(message), { permanent, code: error.code });
}

async function ask(request) {
  const result = await request;
  if (result.error) throw toError(result);
  return result.data;
}

const now = () => new Date().toISOString();

export function createDb(client) {
  const from = (table) => client.from(table);
  return {
    async registerWorker(name) {
      const row = await ask(from('workers').upsert({ name, last_seen: now() }, { onConflict: 'owner,name' }).select('id').single());
      return row.id;
    },

    async registerProjects(workerId, names) {
      await ask(from('projects').upsert(
        names.map((name) => ({ worker_id: workerId, name, available: true })), { onConflict: 'worker_id,name' }));
      const rows = await ask(from('projects').select('id, name').eq('worker_id', workerId).eq('available', true).retry(false));
      const removed = rows.filter((row) => !names.includes(row.name)).map((row) => row.id);
      // Not deleted: that would erase their old reports too.
      if (removed.length) await ask(from('projects').update({ available: false }).in('id', removed));
    },

    async touchWorker(workerId) {
      const rows = await ask(from('workers').update({ last_seen: now() }).eq('id', workerId).select('id'));
      if (!rows.length) throw new Error('This laptop is no longer in the database. Restart the worker to add it again.');
    },

    /** The oldest waiting run for one of this worker's projects, or null. */
    async nextRun(workerId) {
      const [row] = await ask(from('runs')
        .select('id, stop_requested, projects!inner(name)')
        .eq('status', 'queued').eq('projects.worker_id', workerId)
        .order('requested_at').limit(1).retry(false));
      return row ? { id: row.id, project: row.projects.name, stopRequested: row.stop_requested } : null;
    },

    /** The run's limits if we got it. Null if it was stopped, taken or deleted first. */
    async claim(runId, startedAt, model) {
      const [row] = await ask(from('runs')
        .update({ status: 'running', started_at: startedAt, heartbeat_at: startedAt, model })
        .eq('id', runId).eq('status', 'queued').eq('stop_requested', false).select('minutes, max_proofs'));
      return row ? { minutes: row.minutes, maxProofs: row.max_proofs } : null;
    },

    /** False if it was no longer waiting. */
    async stopQueued(runId) {
      const rows = await ask(from('runs').update({ status: 'stopped', finished_at: now() }).eq('id', runId).eq('status', 'queued').select('id'));
      return rows.length === 1;
    },

    /** Null if the run was deleted. */
    async runState(runId) {
      const row = await ask(from('runs').select('status, stop_requested, started_at, minutes, max_proofs').eq('id', runId).maybeSingle().retry(false));
      return row && {
        status: row.status, stopRequested: row.stop_requested, startedAt: row.started_at, minutes: row.minutes, maxProofs: row.max_proofs,
      };
    },

    /** Changes a run only while it is still running. False if it was deleted or already ended. */
    async updateRunning(runId, patch) {
      const rows = await ask(from('runs').update(patch).eq('id', runId).eq('status', 'running').select('id'));
      return rows.length === 1;
    },

    saveFindings: (runId, rows) => ask(from('findings').upsert(
      rows.map((row) => ({ run_id: runId, ...row })), { onConflict: 'run_id,position' })),

    /** Runs a crashed worker left behind. */
    async leftovers(workerId) {
      const rows = await ask(from('runs').select('id, problems, projects!inner(name)')
        .eq('status', 'running').eq('projects.worker_id', workerId).retry(false));
      return rows.map((row) => ({ id: row.id, problems: row.problems, project: row.projects.name }));
    },

    closeWaiting: (runId, reason) => ask(from('findings').update({ status: 'unproven', reason }).eq('run_id', runId).eq('status', 'waiting')),

    subscriptions: () => ask(from('push_subscriptions').select('id, endpoint, keys').retry(false)),
    deleteSubscription: (id) => ask(from('push_subscriptions').delete().eq('id', id)),
  };
}
