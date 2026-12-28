// How the worker behaves, with a pretend database and a pretend review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFiles } from '../../src/project.js';
import { PlainError } from '../util.js';
import { fakeDb, slowReview, start, until } from './fake.js';

const ended = (db, id = 'r1') => until(() => !['queued', 'running'].includes(db.state.runs.get(id).status), 'the run to end');

test('a run is claimed, reviewed on a copy, saved and announced', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1', maxProofs: 7 }] });
  const slow = slowReview();
  const told = [];
  const { project, tempDir } = start(t, { db, review: slow.review, notify: async (run) => { told.push(run); } });
  const before = listFiles(project).map((file) => fs.readFileSync(path.join(project, file), 'utf8'));

  await until(() => slow.started);
  const { root, maxProofs } = slow.options;
  assert.equal(maxProofs, 7);
  assert.notEqual(root, project);
  assert.equal(path.dirname(root), tempDir);
  assert.ok(fs.existsSync(path.join(root, 'src', 'a.js')));
  assert.ok(!fs.existsSync(path.join(root, '.env')), 'secrets are not copied');
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'changed by the review');
  slow.finish();
  await ended(db);

  const run = db.state.runs.get('r1');
  assert.equal(run.status, 'finished');
  assert.ok(run.finished_at);
  assert.deepEqual([run.files_read, run.files_total, run.model], [2, 2, 'fake-model']);
  assert.equal(db.state.findings.get('r1').get(0).status, 'proven');
  await until(() => told.length);
  assert.equal(told[0].project, 'app');
  assert.equal(slow.state.project, 'app');
  assert.deepEqual(listFiles(project).map((file) => fs.readFileSync(path.join(project, file), 'utf8')), before);
  assert.deepEqual(fs.readdirSync(tempDir), [], 'the copy is deleted');
});

test('losing the race for a run means not reviewing it', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const claim = db.claim;
  db.claim = async (...args) => {
    db.state.runs.get('r1').status = 'stopped'; // The phone was just a bit faster.
    return claim(...args);
  };
  const slow = slowReview();
  start(t, { db, review: slow.review });
  await until(() => db.state.calls.nextRun?.length > 3);
  assert.equal(slow.started, false);
  assert.equal(db.state.runs.get('r1').status, 'stopped');
});

test('a claim that worked but whose answer got lost is still carried out', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const claim = db.claim;
  let lost = false;
  db.claim = async (...args) => {
    const answer = await claim(...args);
    if (lost) return answer;
    lost = true;
    throw new Error('fetch failed');
  };
  const slow = slowReview();
  start(t, { db, review: slow.review });
  await until(() => slow.started);
  slow.finish();
  await ended(db);
  assert.equal(db.state.runs.get('r1').status, 'finished');
});

test('a waiting run that was cancelled never starts', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1', stopRequested: true }] });
  const slow = slowReview();
  start(t, { db, review: slow.review });
  await ended(db);
  assert.equal(db.state.runs.get('r1').status, 'stopped');
  assert.equal(slow.started, false);
});

test('a stop request ends a running review', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const slow = slowReview();
  const { tempDir } = start(t, { db, review: slow.review });
  await until(() => slow.started);
  db.state.runs.get('r1').stopRequested = true;
  await ended(db);
  assert.equal(db.state.runs.get('r1').status, 'stopped');
  assert.equal(db.state.findings.get('r1').get(0).status, 'unproven');
  assert.deepEqual(fs.readdirSync(tempDir), []);
});

test('reaching the time limit counts as finished, with a note', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1', minutes: 5 }] });
  start(t, { db, review: slowReview().review, timing: { minute: 4 } });
  await ended(db);
  assert.equal(db.state.runs.get('r1').status, 'finished');
  assert.match(db.state.runs.get('r1').problems.at(-1), /time limit of 5 minutes/);
});

test('an outage does not disturb the review, and the end still arrives', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const slow = slowReview();
  const { tempDir } = start(t, { db, review: slow.review });
  await until(() => db.state.findings.get('r1')?.size);
  db.state.offline = true;
  slow.state.filesRead = 2;
  slow.save();
  const tries = db.state.calls.updateRunning.length;
  await until(() => db.state.calls.updateRunning.length > tries + 2);
  assert.equal(slow.aborted, false);
  slow.finish();
  await until(() => fs.readdirSync(tempDir).length === 0);
  assert.equal(db.state.runs.get('r1').status, 'running');
  db.state.offline = false;
  await ended(db);
  assert.equal(db.state.runs.get('r1').status, 'finished');
  assert.equal(db.state.findings.get('r1').get(0).status, 'proven');
});

for (const [what, broken] of [['heartbeat', 'runState'], ['stop check', 'updateRunning']]) {
  test(`deleting a run (or its project) aborts the review, noticed by the ${what}`, async (t) => {
    const db = fakeDb({ runs: [{ id: 'r1' }, { id: 'r2' }] });
    // Switch the other way of noticing off, so each is tested alone.
    db[broken] = async () => { throw new Error('fetch failed'); };
    const slow = slowReview();
    const told = [];
    const { tempDir } = start(t, { db, review: slow.review, notify: async (run) => { told.push(run); } });
    await until(() => slow.started);
    db.state.runs.delete('r1');
    await until(() => slow.aborted);
    // The next run only starts after the first review has ended.
    await until(() => slow.options.signal.aborted === false && db.state.runs.get('r2').status === 'running');
    assert.equal(fs.readdirSync(tempDir).length, 1);
    assert.deepEqual(told, []);
  });
}

test('after a restart, runs left behind are marked failed', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1', status: 'running', problems: ['old'] }] });
  db.state.findings.set('r1', new Map([[0, { position: 0, status: 'waiting' }], [1, { position: 1, status: 'proven' }]]));
  const told = [];
  start(t, { db, review: slowReview().review, notify: async (run) => { told.push(run.status); } });
  await ended(db);
  const run = db.state.runs.get('r1');
  assert.equal(run.status, 'failed');
  assert.equal(run.problems[0], 'old');
  assert.match(run.problems[1], /restarted/);
  assert.deepEqual([...db.state.findings.get('r1').values()].map((f) => f.status), ['unproven', 'proven']);
  await until(() => told.length);
});

test('a project name that is not in the list fails and is never used as a path', async (t) => {
  for (const project of ['../../secret', 'C:/Windows', 'constructor', '__proto__']) {
    const db = fakeDb({ runs: [{ id: 'r1', project }] });
    const slow = slowReview();
    const { tempDir } = start(t, { db, review: slow.review });
    await ended(db);
    assert.equal(db.state.runs.get('r1').status, 'failed');
    assert.match(db.state.runs.get('r1').problems[0], /not in this laptop's list/);
    assert.equal(slow.started, false);
    assert.deepEqual(fs.readdirSync(tempDir), []);
  }
});

test('limits outside the allowed range, a missing folder and a missing model all fail in plain words', async (t) => {
  const cases = [
    [{ run: { minutes: 9999 } }, /time limit/],
    [{ run: { maxProofs: 101 } }, /proofs/],
    [{ projects: { app: path.resolve('/loopy-no-such-folder') } }, /folder can't be found/],
    [{ checkReady: async () => { throw new PlainError('Open Ollama'); } }, /^Open Ollama$/],
  ];
  for (const [{ run, ...options }, message] of cases) {
    const db = fakeDb({ runs: [{ id: 'r1', ...run }] });
    const slow = slowReview();
    start(t, { db, review: slow.review, ...options });
    await ended(db);
    assert.equal(db.state.runs.get('r1').status, 'failed');
    assert.match(db.state.runs.get('r1').problems[0], message);
    assert.equal(slow.started, false);
  }
});

test('closing the worker stops the review and saves that', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const slow = slowReview();
  const { quit, done, tempDir } = start(t, { db, review: slow.review });
  await until(() => slow.started);
  quit();
  await done;
  assert.equal(db.state.runs.get('r1').status, 'stopped');
  assert.match(db.state.runs.get('r1').problems.at(-1), /closed on the laptop/);
  assert.deepEqual(fs.readdirSync(tempDir), []);
});

test('closing the worker without a connection does not hang', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }] });
  const slow = slowReview();
  const { quit, done } = start(t, { db, review: slow.review, timing: { grace: 30 } });
  await until(() => slow.started);
  db.state.offline = true;
  quit();
  await done;
});

test('a review that crashes becomes a failed run and the worker carries on', async (t) => {
  const db = fakeDb({ runs: [{ id: 'r1' }, { id: 'r2' }] });
  start(t, { db, review: async () => { throw new Error('boom'); } });
  await ended(db, 'r1');
  await ended(db, 'r2');
  assert.deepEqual(db.state.runs.get('r2').problems, ['boom']);
});
