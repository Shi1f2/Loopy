// Sends the state of one run to the database: never too often, only what changed, and it
// survives a bad connection. It always reads the newest state at the moment of sending.
import os from 'node:os';
import path from 'node:path';
import { redact } from '../src/project.js';
import { retry, sleep } from './util.js';

const FINDINGS_PER_REQUEST = 50;
const MAX_INT = 2_147_483_647;
const RUN_WAS_DELETED = '23503'; // Postgres: the row this belongs to does not exist.

/** Makes a cleaner that hides secrets and local folders, and removes what Postgres can't store. */
export function createCleaner(folders = []) {
  const hidden = [...folders, [os.tmpdir(), 'temp'], [os.homedir(), '~']].map(([folder, label]) => [
    new RegExp(path.resolve(folder).split(path.sep).map(RegExp.escape).join('[\\\\/]+'), 'gi'), label,
  ]);
  return (value) => {
    let text = redact(String(value ?? '').replaceAll('\0', '').toWellFormed());
    for (const [pattern, label] of hidden) text = text.replace(pattern, () => label);
    return text;
  };
}

/** The model does not always stick to the allowed words, and the database refuses other ones. */
const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

export function toRow(finding, position, clean) {
  const optional = (value) => (value == null ? null : clean(value));
  return {
    position,
    status: oneOf(finding.status, ['waiting', 'proven', 'opinion', 'unproven'], 'unproven'),
    kind: oneOf(finding.kind, ['bug', 'workaround'], 'bug'),
    severity: oneOf(finding.severity, ['high', 'medium', 'low'], 'medium'),
    file: clean(finding.file),
    line: Number.isInteger(finding.line) && Math.abs(finding.line) <= MAX_INT ? finding.line : null,
    title: clean(finding.title),
    why: clean(finding.why),
    suggestion: optional(finding.suggestion),
    reason: optional(finding.reason),
    explanation: optional(finding.explanation),
    test: optional(finding.test),
    edits: finding.edits?.map(({ find, replace }) => ({ find: clean(find), replace: clean(replace) })) ?? null,
    evidence: optional(finding.evidence),
  };
}

export function createUploader({ db, runId, clean, gapMs = 2000, retryMs = 2000, onError = () => {} }) {
  const sent = new Map(); // position -> what the database already has
  const refused = new Set(); // positions the database would not take
  let sentProgress = '';
  let latest = null;
  let gone = false;
  const closing = new AbortController();
  let wake;
  let woken = new Promise((resolve) => { wake = resolve; });

  async function saveRows(rows) {
    if (gone) return;
    try {
      await db.saveFindings(runId, rows.map(({ row }) => row));
      for (const { row } of rows) refused.delete(row.position);
    } catch (error) {
      if (error.code === RUN_WAS_DELETED) gone = true;
      else if (!error.permanent) throw error;
      else if (rows.length > 1) {
        // One bad finding must not hold back the others, so find it and leave it out.
        for (const one of rows) await saveRows([one]);
        return;
      } else {
        onError(error);
        refused.add(rows[0].row.position);
      }
    }
    for (const { row, json } of rows) sent.set(row.position, json);
  }

  async function sendFindings() {
    const changed = (latest?.findings ?? [])
      .map((finding, i) => { const row = toRow(finding, i, clean); return { row, json: JSON.stringify(row) }; })
      .filter(({ row, json }) => sent.get(row.position) !== json);
    for (let i = 0; i < changed.length; i += FINDINGS_PER_REQUEST) await saveRows(changed.slice(i, i + FINDINGS_PER_REQUEST));
  }

  const progress = () => ({ files_total: latest.filesTotal, files_read: latest.filesRead, problems: latest.problems.map(clean) });

  async function send() {
    await sendFindings();
    const patch = progress();
    const json = JSON.stringify(patch);
    if (json === sentProgress) return;
    await db.updateRunning(runId, patch);
    sentProgress = json;
  }

  const loop = (async () => {
    while (true) {
      await woken;
      if (closing.signal.aborted) return;
      woken = new Promise((resolve) => { wake = resolve; });
      let wait = gapMs;
      try {
        await send();
      } catch (error) {
        onError(error);
        wait = Math.max(gapMs, retryMs);
        wake(); // Something is still unsent, so don't wait for news.
      }
      await sleep(wait, closing.signal);
    }
  })();

  const close = () => {
    closing.abort();
    wake();
    return loop;
  };

  return {
    update(result) {
      latest = result;
      wake();
    },
    /** Stops without saving anything more. */
    close,
    /**
     * Writes the last findings and then the end of the run. Keeps trying until it works or
     * the signal fires. False if the run no longer exists or was already ended.
     */
    async finish({ status, notes = [] }, signal) {
      await close();
      const finishedAt = new Date().toISOString();
      const options = { signal, firstDelay: retryMs, onError };
      await retry(sendFindings, options);
      if (gone) return false;
      let unsure = false; // A request can succeed even if its answer gets lost.
      return retry(async () => {
        const { problems, ...rest } = progress();
        const lost = refused.size ? [`${refused.size} finding(s) could not be saved.`] : [];
        const patch = { ...rest, problems: [...problems, ...notes, ...lost], status, finished_at: finishedAt };
        try {
          if (await db.updateRunning(runId, patch)) return true;
        } catch (error) {
          unsure = true;
          throw error;
        }
        return unsure && (await db.runState(runId))?.status === status;
      }, options);
    },
  };
}
