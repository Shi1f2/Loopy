// The smaller parts: uploads, notifications, settings, sign-in, copies and database questions.
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { checkDocker, checkModel } from '../checks.js';
import { checkConfig, isPublicKey, loadConfig } from '../config.js';
import { COPY_PREFIX, deleteCopy, makeCopy, removeLeftoverCopies } from '../copy.js';
import { createDb } from '../db.js';
import { askCredentials, login } from '../login.js';
import { createNotifier, isPushService, toMessage } from '../push.js';
import { connect, createSessionStore, hasSession } from '../session.js';
import { createCleaner, createUploader, toRow } from '../uploader.js';
import { fakeDb, finding, tempFolder, until } from './fake.js';

const settings = (more = {}) => ({
  supabase: { url: 'https://example.supabase.co', publishableKey: 'sb_publishable_abc' },
  worker: { name: 'laptop' }, projects: { app: path.resolve('/app') }, ...more,
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---- Uploads

const uploaderFor = (db, more) => createUploader({ db, runId: 'r1', clean: createCleaner(), gapMs: 40, retryMs: 5, ...more });
const progress = (findings) => ({ filesTotal: 1, filesRead: 1, problems: [], findings });

test('uploads are spaced out and hold only findings that changed', async () => {
  const db = fakeDb({ runs: [{ id: 'r1', status: 'running' }] });
  const uploader = uploaderFor(db);
  const state = progress([finding(), finding({ title: 'second' })]);
  for (let i = 0; i < 20; i++) uploader.update(state);
  await until(() => db.state.calls.saveFindings?.length === 1);
  state.findings[1].status = 'proven';
  const start = Date.now();
  uploader.update(state);
  await until(() => db.state.calls.saveFindings.length === 2);
  assert.ok(Date.now() - start >= 20, 'waited before sending again');
  assert.deepEqual(db.state.calls.saveFindings.map(([, rows]) => rows.map((r) => r.position)), [[0, 1], [1]]);
  assert.equal(await uploader.finish({ status: 'finished' }), true);
  assert.equal(db.state.calls.saveFindings.length, 2);
});

test('one finding the database refuses does not block the others or the end', async () => {
  const db = fakeDb({ runs: [{ id: 'r1', status: 'running' }] });
  const save = db.saveFindings;
  db.saveFindings = async (id, rows) => {
    if (rows.some((r) => r.title === 'bad')) throw Object.assign(new Error('refused'), { permanent: true, code: '22P02' });
    return save(id, rows);
  };
  const uploader = uploaderFor(db);
  uploader.update(progress([finding(), finding({ title: 'bad' }), finding()]));
  assert.equal(await uploader.finish({ status: 'finished' }), true);
  assert.deepEqual([...db.state.findings.get('r1').keys()], [0, 2]);
  assert.deepEqual(db.state.runs.get('r1').problems, ['1 finding(s) could not be saved.']);
});

test('an end that was saved but whose answer got lost is not reported as gone', async () => {
  const db = fakeDb({ runs: [{ id: 'r1', status: 'running' }] });
  const update = db.updateRunning;
  let lost = false;
  db.updateRunning = async (...args) => {
    const answer = await update(...args);
    if (lost) return answer;
    lost = true;
    throw new Error('fetch failed');
  };
  const uploader = uploaderFor(db);
  uploader.update(progress([]));
  assert.equal(await uploader.finish({ status: 'finished' }), true);
});

test('rows fit the database whatever the model wrote, and hide secrets and folders', () => {
  const copy = path.join(os.tmpdir(), 'loopy-worker-copy-abc');
  const clean = createCleaner([[copy, 'app']]);
  const row = toRow(finding({
    severity: 'critical', kind: 'typo', line: 1.5, title: `a\0b\ud800 ${'ghp_'}${'x'.repeat(30)}`,
    evidence: `${path.join(copy, 'a.js')} ${JSON.stringify(path.join(copy, 'b.js'))} ${path.join(os.homedir(), 'x')}`,
  }), 0, clean);
  assert.deepEqual([row.severity, row.kind, row.line], ['medium', 'bug', null]);
  assert.equal(row.title, 'ab\ufffd [REDACTED]');
  assert.ok(row.evidence.startsWith('app'));
  assert.ok(!row.evidence.toLowerCase().includes(os.homedir().toLowerCase()));
  assert.ok(!row.evidence.includes('loopy-worker-copy'));
});

// ---- Notifications

const push = { publicKey: 'p', privateKey: 'k', subject: 'mailto:me@example.com' };
const APPLE = 'https://web.push.apple.com/abc';

test('expired phones are removed, others are kept', async () => {
  const db = fakeDb({ subscriptions: [404, 410, 201, 403].map((code) => ({ id: code, endpoint: `${APPLE}${code}`, keys: {} })) });
  const send = async ({ endpoint }) => {
    const statusCode = Number(endpoint.slice(-3));
    if (statusCode >= 400) throw Object.assign(new Error('no'), { statusCode });
  };
  await createNotifier({ db, push, send })({ runId: 'r1', project: 'app', status: 'finished' });
  assert.deepEqual(db.state.subscriptions.map((s) => s.id), [201, 403]);
});

test('only known push services are contacted', async () => {
  const good = [APPLE, 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/x', 'https://wns2-am3p.notify.windows.com/x'];
  const bad = [
    'https://evil.example/x', 'https://push.apple.com.evil.example/x', 'https://evilpush.apple.com/x', 'https://x.fcm.googleapis.com/x',
    'http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://web.push.apple.com@evil.example/x', 'https://127.0.0.1/x', 'nonsense',
  ];
  assert.deepEqual(good.filter((url) => !isPushService(url)), []);
  assert.deepEqual(bad.filter(isPushService), []);

  const db = fakeDb({ subscriptions: [bad[0], good[0]].map((endpoint, id) => ({ id, endpoint, keys: {} })) });
  const sent = [];
  const logs = [];
  await createNotifier({ db, push, send: async (s) => { sent.push(s.endpoint); }, log: (line) => logs.push(line) })({ project: 'app', status: 'failed' });
  assert.deepEqual(sent, [good[0]]);
  assert.match(logs.join(), /Skipped/);
  assert.equal(db.state.subscriptions.length, 2);
});

test('a short push failure is tried again, a long one is given up without an error', async () => {
  const db = fakeDb({ subscriptions: [{ id: 1, endpoint: APPLE, keys: {} }] });
  let tries = 0;
  const logs = [];
  await createNotifier({ db, push, retryMs: 1, log: (l) => logs.push(l), send: async () => { tries++; throw new Error('offline'); } })({ project: 'app', status: 'failed' });
  assert.equal(tries, 3);
  assert.equal(logs.length, 1);
});

test('a notification holds counts and the project name only', () => {
  const message = toMessage({ runId: 'r1', project: 'app', status: 'finished', findings: [finding({ status: 'proven', title: 'SECRET' }), finding({ status: 'opinion' })] });
  assert.deepEqual(message, { title: 'Loopy: app', body: 'Finished: 1 proven bug, 0 not proven, 1 workaround.', runId: 'r1' });
});

test('web-push accepts what the worker gives it', async () => {
  const phone = createECDH('prime256v1');
  const keys = { p256dh: phone.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
  const db = fakeDb({ subscriptions: [{ id: 1, endpoint: APPLE, keys }] });
  const made = [];
  const send = async (...args) => { made.push(generateRequestDetails(...args)); };
  await createNotifier({ db, push: { ...generateVAPIDKeys(), subject: push.subject }, send })({ runId: 'r1', project: 'app', status: 'failed' });
  assert.equal(made[0].endpoint, APPLE);
  assert.match(made[0].headers.Authorization, /^vapid /);
  assert.ok(made[0].body.length > 50);
});

// ---- Settings

test('only a public key is accepted', () => {
  const token = (role) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.y`;
  assert.ok(isPublicKey('sb_publishable_abc') && isPublicKey(token('anon')));
  for (const key of [`sb_${'secret'}_abc`, token('service_role'), 'abc', '', undefined]) {
    assert.throws(() => checkConfig(settings({ supabase: { url: 'https://example.supabase.co', publishableKey: key } })), /publishable/);
  }
});

test('settings get defaults and clear errors', (t) => {
  assert.deepEqual(checkConfig(settings()).model, { url: 'http://127.0.0.1:11434/v1', name: 'loopy-nanbeige', huntEffort: 'none', proveEffort: 'none', maxTokens: 8000 });
  assert.throws(() => checkConfig(settings({ projects: { app: 'relative/path' } })), /full path/);
  assert.throws(() => checkConfig(settings({ supabase: { url: 'http://example.com', publishableKey: 'sb_publishable_a' } })), /https/);
  const file = path.join(tempFolder(t, 'loopy-test-config-'), 'c.json');
  assert.throws(() => loadConfig(file), /missing/);
  fs.writeFileSync(file, '{"projects": {"a": "C:\\Users"}}');
  assert.throws(() => loadConfig(file), /forward slashes/);
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(settings())}`);
  assert.equal(loadConfig(file).worker.name, 'laptop');
});

// ---- Sign-in, with the real supabase-js and a pretend server

const session = (number, expiresIn = 3600) => ({
  access_token: `h.${Buffer.from(JSON.stringify({ sub: 'u', exp: Math.floor(Date.now() / 1000) + expiresIn })).toString('base64url')}.s`,
  refresh_token: `refresh-${number}`, token_type: 'bearer', expires_in: expiresIn, user: { id: 'u' },
});

test('signing in saves the session but not the password, and refreshed tokens are saved again', async (t) => {
  const file = path.join(tempFolder(t, 'loopy-test-session-'), 'sub', 'session.json');
  const config = checkConfig(settings());
  const store = createSessionStore(file);
  assert.equal(hasSession(config, store), false);
  await login({ config, store, credentials: { email: 'a@b.c', password: 'hunter2' }, realFetch: async () => json(session(1, 1)) });
  assert.ok(hasSession(config, store));
  assert.ok(!fs.readFileSync(file, 'utf8').includes('hunter2'));

  // The session is about to expire. A bad connection must not sign us out.
  // supabase-js waits longer and longer between tries. Skip that waiting here.
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, _, ...args) => realTimeout(fn, 0, ...args));
  t.mock.method(console, 'error', () => {});
  let mode;
  const realFetch = async (url) => {
    if (mode === 'offline') throw new TypeError('fetch failed');
    if (mode === 'busy') return json({}, 429);
    return String(url).includes('/auth/') ? json(session(2)) : json([{ id: 'w1' }]);
  };
  for (mode of ['offline', 'busy']) {
    const { error } = await connect(config, { store, autoRefresh: false, realFetch }).auth.refreshSession();
    assert.ok(error, mode);
    assert.match(fs.readFileSync(file, 'utf8'), /refresh-1/);
  }
  mode = 'online';
  await createDb(connect(config, { store, autoRefresh: false, realFetch })).touchWorker('w1');
  assert.match(fs.readFileSync(file, 'utf8'), /refresh-2/);
});

test('the password is not shown while typing', async () => {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const output = new PassThrough();
  const answer = askCredentials(input, output);
  input.write('a@b.c\r');
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  input.write('hunter2\r');
  assert.deepEqual(await answer, { email: 'a@b.c', password: 'hunter2' });
  const shown = String(output.read());
  assert.ok(shown.includes('a@b.c') && !shown.includes('hunter'));
});

test('a wrong password gives a clear message', async (t) => {
  const store = createSessionStore(path.join(tempFolder(t, 'loopy-test-session-'), 's.json'));
  const realFetch = async () => json({ error_code: 'invalid_credentials', msg: 'x' }, 400);
  await assert.rejects(login({ config: checkConfig(settings()), store, credentials: { email: 'a', password: 'b' }, realFetch }), /Wrong email or password/);
});

// ---- Database questions, with the real supabase-js and a pretend server

function dbWith(t, answer) {
  const requests = [];
  const realFetch = async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    requests.push({ method: options.method, table: pathname.split('/').at(-1), query: Object.fromEntries(searchParams), body: options.body && JSON.parse(options.body) });
    return answer(requests.at(-1));
  };
  const store = createSessionStore(path.join(tempFolder(t, 'loopy-test-session-'), 's.json'));
  return { requests, db: createDb(connect(checkConfig(settings()), { store, autoRefresh: false, realFetch })) };
}

test('claiming only touches a run that is still waiting', async (t) => {
  let rows = [{ minutes: 30, max_proofs: 4 }];
  const { db, requests } = dbWith(t, () => json(rows));
  assert.deepEqual(await db.claim('r1', '2026-01-01T00:00:00.000Z', 'm'), { minutes: 30, maxProofs: 4 });
  const { method, table, query, body } = requests[0];
  assert.deepEqual([method, table, query.id, query.status, query.stop_requested], ['PATCH', 'runs', 'eq.r1', 'eq.queued', 'eq.false']);
  assert.equal(body.status, 'running');
  rows = [];
  assert.equal(await db.claim('r1', 'x', 'm'), null);
  assert.equal(await db.stopQueued('r1'), false);
  assert.equal(await db.updateRunning('r1', {}), false);
  assert.equal(requests.at(-1).query.status, 'eq.running');
});

test('the next run is the oldest one of this worker', async (t) => {
  const { db, requests } = dbWith(t, () => json([{ id: 'r1', stop_requested: false, projects: { name: 'app' } }]));
  assert.deepEqual(await db.nextRun('w1'), { id: 'r1', project: 'app', stopRequested: false });
  const { query } = requests[0];
  assert.deepEqual([query.status, query['projects.worker_id'], query.order, query.limit], ['eq.queued', 'eq.w1', 'requested_at.asc', '1']);
});

test('projects taken out of the settings are hidden, not deleted', async (t) => {
  const { db, requests } = dbWith(t, ({ method }) => json(method === 'GET' ? [{ id: 'p1', name: 'app' }, { id: 'p2', name: 'old' }] : []));
  await db.registerProjects('w1', ['app']);
  assert.deepEqual(requests.map((r) => r.method), ['POST', 'GET', 'PATCH']);
  assert.equal(requests[0].query.on_conflict, 'worker_id,name');
  assert.deepEqual([requests[2].query.id, requests[2].body], ['in.(p2)', { available: false }]);
});

test('refused data is told apart from trouble that may pass', async (t) => {
  let answer;
  const { db } = dbWith(t, () => answer());
  const failure = async () => db.updateRunning('r1', {}).then(() => assert.fail(), (error) => error);
  answer = () => json({ code: '23514', message: 'bad' }, 400);
  assert.equal((await failure()).permanent, true);
  answer = () => json({ code: '42501', message: 'no' }, 401);
  assert.equal((await failure()).permanent, false);
  assert.match((await failure()).message, /worker:login/);
  answer = () => json({ message: 'down' }, 503);
  assert.equal((await failure()).permanent, false);
  answer = () => { throw new TypeError('fetch failed'); };
  assert.equal((await failure()).permanent, false);
});

// ---- Copies

test('read-only files can be copied and deleted, and only our own leftovers are removed', (t) => {
  const project = tempFolder(t, 'loopy-test-project-');
  const tempDir = tempFolder(t, 'loopy-test-temp-');
  const file = path.join(project, 'a.js');
  fs.writeFileSync(file, 'x');
  fs.chmodSync(file, 0o444);
  deleteCopy(makeCopy(project, tempDir));
  makeCopy(project, tempDir);
  for (const name of ['loopy-run-abc', 'loopy-image-abc', 'other']) fs.mkdirSync(path.join(tempDir, name));
  fs.writeFileSync(path.join(tempDir, `${COPY_PREFIX}file`), 'a file, not a folder');
  removeLeftoverCopies(tempDir);
  assert.deepEqual(fs.readdirSync(tempDir).sort(), ['loopy-image-abc', 'loopy-run-abc', `${COPY_PREFIX}file`, 'other'].sort());
  assert.throws(() => deleteCopy(project), /refusing/);
  fs.chmodSync(file, 0o666);
});

// ---- Checks before a run

test('a missing model server, model or Docker gives a message in plain words', async (t) => {
  let body = { data: [{ id: 'good:latest' }] };
  const server = http.createServer((_, res) => res.end(JSON.stringify(body))).listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  await checkModel({ url, name: 'good' });
  await assert.rejects(checkModel({ url, name: 'other' }), /isn't installed/);
  body = {};
  await checkModel({ url, name: 'other' });
  await assert.rejects(checkModel({ url: 'http://127.0.0.1:1/v1', name: 'x' }), /isn't running/);
  await assert.rejects(checkDocker({ command: 'loopy-no-such-program' }), /Docker isn't running/);
});
