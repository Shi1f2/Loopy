import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

export const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const TABLES = ['workers', 'projects', 'runs', 'findings', 'push_subscriptions'];

// Only what a Supabase project already contains before our migration runs.
const SUPABASE = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    )::uuid
  $$;
  grant usage on schema auth, public to anon, authenticated;
  create publication supabase_realtime;
`;
const BROAD_DEFAULTS = `
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

// Supabase is moving to projects without the broad default grants, so both kinds are supported.
export async function open({ broadDefaults = true } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE + (broadDefaults ? BROAD_DEFAULTS : ''));
  await db.exec(await readFile(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  return db;
}

// One request, the way Supabase's API makes it: a transaction with the role and claims set.
export function as(db, who, sql, params = []) {
  return db.transaction(async (tx) => {
    const role = who === 'anon' ? 'anon' : 'authenticated';
    const claims = who === 'anon' ? { role } : { role, sub: who };
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec(`set local role ${role}`);
    const result = await tx.query(sql, params);
    return { rows: result.rows, changed: result.affectedRows };
  });
}

// One row in every table for this user, made through the user's own access.
export async function fill(db, who) {
  await db.query('insert into auth.users values ($1) on conflict do nothing', [who]);
  const add = async (sql, params) => (await as(db, who, sql + ' returning id', params)).rows[0].id;
  const workers = await add(`insert into workers (name) values ('laptop')`);
  const projects = await add(`insert into projects (worker_id, name) values ($1, 'site')`, [workers]);
  const runs = await add(`insert into runs (project_id) values ($1)`, [projects]);
  const findings = await add(
    `insert into findings (run_id, position, status, kind, severity, file, title, test)
     values ($1, 0, 'proven', 'bug', 'high', 'a.js', 'Bug', 'private code')`, [runs]);
  const push_subscriptions = await add(
    `insert into push_subscriptions (endpoint, keys) values ($1, '{}')`, [`https://push.example/${who}`]);
  return { workers, projects, runs, findings, push_subscriptions };
}
