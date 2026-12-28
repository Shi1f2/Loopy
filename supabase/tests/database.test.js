import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { A, B, TABLES, as, fill, open } from './setup.js';

const DENIED = { code: '42501' };
const NO_PARENT = { code: '23503' };
const DUPLICATE = { code: '23505' };
const BAD_VALUE = { code: '23514' };

let db, a, b;
before(async () => { db = await open(); });
after(() => db.close());
beforeEach(async () => {
  await db.query('delete from auth.users');
  a = await fill(db, A);
  b = await fill(db, B);
});

const everything = async () => {
  const all = {};
  for (const t of TABLES) all[t] = (await db.query(`select * from ${t} order by id`)).rows;
  return all;
};
const status = async (id) => (await db.query('select status from runs where id = $1', [id])).rows[0].status;

describe('a stranger who is not signed in', () => {
  for (const t of TABLES) {
    test(`can do nothing with ${t}`, async () => {
      const before = await everything();
      for (const sql of [
        `select * from ${t}`,
        `select count(*) from ${t}`,
        `insert into ${t} (owner) values ('${A}')`,
        `update ${t} set owner = owner`,
        `delete from ${t}`,
        `truncate ${t} cascade`,
      ]) await assert.rejects(as(db, 'anon', sql), DENIED, sql);
      assert.deepEqual(await everything(), before);
    });
  }

  test('holds no privilege of any kind on any table or column', async () => {
    const { rows } = await db.query(`
      select c.relname, p.privilege from pg_class c,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p(privilege)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p')
        and has_table_privilege('anon', c.oid, p.privilege)
      union all
      select c.relname, p.privilege from pg_class c, unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) p(privilege)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p')
        and has_any_column_privilege('anon', c.oid, p.privilege)`);
    assert.deepEqual(rows, []);
  });
});

describe('every table', () => {
  test('is known to these tests and has row security with the owner policy only', async () => {
    const { rows } = await db.query(`
      select c.relname as name, c.relrowsecurity as secured,
        (select json_agg(json_build_array(p.polname, p.polcmd, p.polroles::regrole[]::text)) from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p') order by 1`);
    assert.deepEqual(rows, [...TABLES].sort().map((name) => (
      { name, secured: true, policies: [['owner_only', '*', '{authenticated}']] })));
  });

  test('gives signed-in users only select, insert, update and delete', async () => {
    const { rows } = await db.query(`
      select c.relname, p.privilege from pg_class c,
        unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p(privilege)
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
        and has_table_privilege('authenticated', c.oid, p.privilege)`);
    assert.deepEqual(rows, []);
  });

  test('live updates cover every table except push subscriptions', async () => {
    const { rows } = await db.query(
      `select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`);
    assert.deepEqual(rows.map((r) => r.tablename), ['findings', 'projects', 'runs', 'workers']);
  });
});

describe('a signed-in user, against another user', () => {
  for (const t of TABLES) {
    test(`cannot read, change, take, delete or empty ${t}`, async () => {
      const before = await everything();
      assert.deepEqual((await as(db, B, `select id from ${t}`)).rows, [{ id: b[t] }]);
      assert.deepEqual((await as(db, B, `select id from ${t} where id = $1`, [a[t]])).rows, []);
      assert.equal((await as(db, B, `update ${t} set owner = owner where id = $1`, [a[t]])).changed, 0);
      assert.equal((await as(db, B, `update ${t} set owner = $1 where id = $2`, [B, a[t]])).changed, 0);
      assert.equal((await as(db, B, `delete from ${t} where id = $1`, [a[t]])).changed, 0);
      // Emptying a table ignores row security, so the privilege itself must be missing.
      await assert.rejects(as(db, B, `truncate ${t} cascade`), DENIED);
      assert.deepEqual(await everything(), before);
    });

    test(`cannot give a ${t} row to someone else`, async () => {
      await assert.rejects(as(db, B, `update ${t} set owner = $1 where id = $2`, [A, b[t]]), DENIED);
    });
  }

  test('cannot fake the owner of a new row', async () => {
    for (const [sql, params] of [
      [`insert into workers (owner, name) values ($1, 'fake')`, [A]],
      [`insert into projects (owner, worker_id, name) values ($1, $2, 'fake')`, [A, a.workers]],
      [`insert into runs (owner, project_id, status) values ($1, $2, 'finished')`, [A, a.projects]],
      [`insert into findings (owner, run_id, position, status, kind, severity, file, title)
        values ($1, $2, 1, 'proven', 'bug', 'high', 'x', 'x')`, [A, a.runs]],
      [`insert into push_subscriptions (owner, endpoint, keys) values ($1, 'https://evil.example', '{}')`, [A]],
    ]) await assert.rejects(as(db, B, sql, params), DENIED, sql);
  });

  test('cannot attach a new row to another user’s parent row', async () => {
    for (const [sql, params] of [
      [`insert into projects (worker_id, name) values ($1, 'x')`, [a.workers]],
      [`insert into runs (project_id, status) values ($1, 'finished')`, [a.projects]],
      [`insert into findings (run_id, position, status, kind, severity, file, title)
        values ($1, 1, 'proven', 'bug', 'high', 'x', 'x')`, [a.runs]],
    ]) await assert.rejects(as(db, B, sql, params), NO_PARENT, sql);
  });

  test('cannot move an existing row under another user’s parent row', async () => {
    await db.query(`update runs set status = 'finished'`);
    await db.query(`update projects set name = 'other' where id = $1`, [b.projects]);
    await db.query(`update findings set position = 9 where id = $1`, [b.findings]);
    await assert.rejects(as(db, B, 'update projects set worker_id = $1', [a.workers]), NO_PARENT);
    await assert.rejects(as(db, B, 'update runs set project_id = $1', [a.projects]), NO_PARENT);
    await assert.rejects(as(db, B, 'update findings set run_id = $1', [a.runs]), NO_PARENT);
  });

  test('cannot block another user’s project by starting a run on it', async () => {
    await as(db, A, 'delete from runs');
    await assert.rejects(as(db, B, 'insert into runs (project_id) values ($1)', [a.projects]), NO_PARENT);
    assert.equal((await as(db, A, 'insert into runs (project_id) values ($1)', [a.projects])).changed, 1);
  });

  test('cannot overwrite rows through an upsert', async () => {
    const before = await everything();
    await assert.rejects(as(db, B, `
      insert into findings (run_id, position, status, kind, severity, file, title)
      values ($1, 0, 'proven', 'bug', 'high', 'x', 'x')
      on conflict (run_id, position) do update set title = excluded.title`, [a.runs]), DENIED);
    await assert.rejects(as(db, B, `
      insert into push_subscriptions (endpoint, keys) values ($1, '{"x":1}')
      on conflict (endpoint) do update set keys = excluded.keys, owner = excluded.owner`,
    [`https://push.example/${A}`]), DENIED);
    assert.deepEqual(await everything(), before);
  });

  test('sees and adds nothing when the sign-in carries no user id', async () => {
    const nobody = (sql) => db.transaction(async (tx) => {
      await tx.exec('set local role authenticated');
      return tx.query(sql);
    });
    for (const t of TABLES) assert.deepEqual((await nobody(`select * from ${t}`)).rows, []);
    await assert.rejects(nobody(`insert into workers (name) values ('x')`), DENIED);
  });
});

describe('runs', () => {
  const start = () => as(db, A, 'insert into runs (project_id) values ($1)', [a.projects]);

  test('only one is active per project', async () => {
    await assert.rejects(start(), DUPLICATE);
    await as(db, A, `update runs set status = 'running'`);
    await assert.rejects(start(), DUPLICATE);
    for (const done of ['finished', 'stopped', 'failed']) {
      await as(db, A, 'update runs set status = $1 where id = $2', [done, a.runs]);
      const { rows } = await as(db, A, 'insert into runs (project_id) values ($1) returning id', [a.projects]);
      await assert.rejects(as(db, A, `update runs set status = 'queued' where id = $1`, [a.runs]), DUPLICATE);
      await as(db, A, 'delete from runs where id = $1', [rows[0].id]);
    }
  });

  test('a second project can have its own active run', async () => {
    const { rows } = await as(db, A, `insert into projects (worker_id, name) values ($1, 'two') returning id`, [a.workers]);
    assert.equal((await as(db, A, 'insert into runs (project_id) values ($1)', [rows[0].id])).changed, 1);
  });

  // PGlite has one connection, so the claimers take turns; it cannot show two overlapping transactions.
  const claim = (who) => as(db, who,
    `update runs set status = 'running', started_at = now() where id = $1 and status = 'queued' returning id`, [a.runs]);

  test('of two claimers only the first gets the run, and another user never does', async () => {
    assert.equal((await claim(B)).rows.length, 0);
    const results = await Promise.all([claim(A), claim(A)]);
    assert.deepEqual(results.map((r) => r.rows.length).sort(), [0, 1]);
    assert.equal(await status(a.runs), 'running');
  });

  test('stopping and claiming a queued run cannot both succeed', async () => {
    const stop = () => as(db, A, `update runs set status = 'stopped' where id = $1 and status = 'queued' returning id`, [a.runs]);
    assert.equal((await stop()).rows.length, 1);
    assert.equal((await claim(A)).rows.length, 0);
    assert.equal(await status(a.runs), 'stopped');
  });
});

describe('value limits', () => {
  const refused = (sql, params, error = BAD_VALUE) => assert.rejects(as(db, A, sql, params), error, `${sql} ${params}`);

  test('run length, proofs and status', async () => {
    for (const v of [4, 481, -1]) await refused('update runs set minutes = $1', [v]);
    for (const v of [-1, 101]) await refused('update runs set max_proofs = $1', [v]);
    await refused('update runs set status = $1', ['paused']);
    for (const column of ['minutes', 'max_proofs', 'status', 'stop_requested', 'owner', 'project_id']) {
      await refused(`update runs set ${column} = null`, [], (e) => ['23502', '42501'].includes(e.code));
    }
    for (const [minutes, proofs] of [[5, 0], [480, 100]]) {
      assert.equal((await as(db, A, 'update runs set minutes = $1, max_proofs = $2', [minutes, proofs])).changed, 1);
    }
  });

  test('names, findings and push addresses', async () => {
    for (const t of ['workers', 'projects']) {
      for (const v of ['', 'x'.repeat(101)]) await refused(`update ${t} set name = $1`, [v]);
    }
    await refused('update findings set position = $1', [-1]);
    for (const column of ['status', 'kind', 'severity']) await refused(`update findings set ${column} = $1`, ['other']);
    for (const v of ['http://push.example', 'javascript:x', '']) await refused('update push_subscriptions set endpoint = $1', [v]);
  });

  test('names and positions are not repeated', async () => {
    await refused(`insert into workers (name) values ('laptop')`, [], DUPLICATE);
    await refused(`insert into projects (worker_id, name) values ($1, 'site')`, [a.workers], DUPLICATE);
    await refused(`insert into findings (run_id, position, status, kind, severity, file, title)
      values ($1, 0, 'proven', 'bug', 'high', 'x', 'x')`, [a.runs], DUPLICATE);
  });
});

describe('deleting', () => {
  const left = async () => Object.fromEntries(Object.entries(await everything()).map(([t, rows]) => [t, rows.map((r) => r.owner)]));

  test('a parent row removes what is under it and nothing of anyone else', async () => {
    await as(db, A, 'delete from workers');
    assert.deepEqual(await left(), { workers: [B], projects: [B], runs: [B], findings: [B], push_subscriptions: (await left()).push_subscriptions });
    assert.equal((await left()).push_subscriptions.length, 2);
  });

  test('a user removes all of their rows', async () => {
    await db.query('delete from auth.users where id = $1', [A]);
    assert.deepEqual(await left(), Object.fromEntries(TABLES.map((t) => [t, [B]])));
  });
});

test('works on a project without Supabase’s broad default grants', async () => {
  const strict = await open({ broadDefaults: false });
  try {
    const own = await fill(strict, A);
    for (const t of TABLES) {
      assert.deepEqual((await as(strict, A, `select id from ${t}`)).rows, [{ id: own[t] }]);
      await assert.rejects(as(strict, 'anon', `select * from ${t}`), DENIED);
    }
  } finally {
    await strict.close();
  }
});
