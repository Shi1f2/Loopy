import { createClient } from '@supabase/supabase-js';
import type { Backend, Edit, Finding, Home, Run } from './types.ts';
import { UserError } from './types.ts';

const RUN = 'id, project_id, status, stop_requested, minutes, files_total, files_read, problems, requested_at, started_at, finished_at, findings(status, kind)';
const FINDING = 'id, run_id, position, status, kind, severity, file, line, title, why, suggestion, reason, explanation, test, edits, evidence';
const HISTORY = 50;

interface Failure { message: string; code?: string; status?: number }

function toUserError(error: Failure): UserError {
  if (error.code === '23505') return new UserError('This project already has a run going. Stop that one first, or wait for it to end.');
  if (error.code === 'invalid_credentials') return new UserError('Wrong email or password.');
  if (error.code === 'over_request_rate_limit') return new UserError('Too many tries. Wait a minute, then try again.');
  // Chrome says "Failed to fetch", Safari says "Load failed" or "network connection was lost".
  if (error.status === 0 || /fetch|load failed|network/i.test(error.message)) {
    return new UserError("Can't connect. Check your internet and try again.");
  }
  console.error(error);
  return new UserError('Something went wrong. Try again in a moment.');
}

async function rows<T>(query: PromiseLike<{ data: unknown; error: Failure | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw toUserError(error);
  return data as T[];
}

// The two free-form columns: keep only what has the expected shape.
const cleanRun = (run: Run): Run => ({ ...run, problems: Array.isArray(run.problems) ? run.problems.map(String) : [] });
const isEdit = (e: Partial<Edit> | null) => typeof e?.find === 'string' && typeof e.replace === 'string';
const cleanFinding = (f: Finding): Finding => ({ ...f, edits: Array.isArray(f.edits) ? f.edits.filter(isEdit) : null });

export function createSupabase(url: string, key: string): Backend {
  const db = createClient(url, key);

  return {
    onUser(callback) {
      const { data } = db.auth.onAuthStateChange((_event, session) => callback(session ? (session.user.email ?? '') : null));
      return () => data.subscription.unsubscribe();
    },
    async signIn(email, password) {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) throw toUserError(error);
    },
    async signOut() {
      // "local": the laptop uses the same account and must stay signed in.
      const { error } = await db.auth.signOut({ scope: 'local' });
      if (error) throw toUserError(error);
    },

    async loadHome() {
      const [workers, projects, runs] = await Promise.all([
        rows<Home['workers'][number]>(db.from('workers').select('id, name, last_seen').order('name')),
        rows<Home['projects'][number]>(db.from('projects').select('id, worker_id, name, available').order('name')),
        rows<Run>(db.from('runs').select(RUN).order('requested_at', { ascending: false }).limit(HISTORY)),
      ]);
      return { workers, projects, runs: runs.map(cleanRun) };
    },
    async loadRun(id) {
      const [runs, findings] = await Promise.all([
        rows<Run>(db.from('runs').select(RUN).eq('id', id)),
        rows<Finding>(db.from('findings').select(FINDING).eq('run_id', id).order('position')),
      ]);
      return runs[0] ? { run: cleanRun(runs[0]), findings: findings.map(cleanFinding) } : null;
    },

    async startRun(run) {
      await rows(db.from('runs').insert(run).select('id'));
    },
    async stopRun(id) {
      // Still queued: end it here, so this works while the laptop is off.
      const ended = await rows(db.from('runs')
        .update({ stop_requested: true, status: 'stopped', finished_at: new Date().toISOString() })
        .eq('id', id).eq('status', 'queued').select('id'));
      // No row back from this one either means the run had already ended.
      if (!ended.length) await rows(db.from('runs').update({ stop_requested: true }).eq('id', id).eq('status', 'running').select('id'));
    },

    watch(onChanges, onGap) {
      const changed = { workers: new Set<string>(), projects: new Set<string>(), runs: new Set<string>(), findings: new Set<string>() };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;

      // Events only say which rows changed. The rows are then read again, because events leave out long values.
      const flush = async () => {
        timer = undefined;
        const read = async <T,>(table: keyof typeof changed, columns: string) => {
          const ids = [...changed[table]];
          changed[table].clear();
          return ids.length ? rows<T>(db.from(table).select(columns).in('id', ids)) : [];
        };
        try {
          const [workers, projects, runs, findings] = await Promise.all([
            read<Home['workers'][number]>('workers', 'id, name, last_seen'),
            read<Home['projects'][number]>('projects', 'id, worker_id, name, available'),
            read<Run>('runs', RUN),
            read<Finding>('findings', FINDING),
          ]);
          if (!closed) onChanges({ workers, projects, runs: runs.map(cleanRun), findings: findings.map(cleanFinding) });
        } catch {
          if (!closed) onGap();
        }
      };

      let channel = db.channel('loopy');
      for (const table of ['workers', 'projects', 'runs', 'findings'] as const) {
        channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, (event) => {
          if (event.eventType === 'DELETE') return onGap();
          const row = event.new as { id?: string; run_id?: string };
          if (!row.id) return onGap();
          changed[table].add(row.id);
          if (table === 'findings' && row.run_id) changed.runs.add(row.run_id); // its counts changed too
          timer ??= setTimeout(flush, 300);
        });
      }
      // Also called after every reconnect.
      channel.subscribe((status) => { if (status === 'SUBSCRIBED' && !closed) onGap(); });
      return () => {
        closed = true;
        clearTimeout(timer);
        void db.removeChannel(channel);
      };
    },

    async savePush({ endpoint, keys }) {
      await rows(db.from('push_subscriptions').upsert({ endpoint, keys }, { onConflict: 'endpoint' }).select('id'));
    },
    async removePush(endpoint) {
      await rows(db.from('push_subscriptions').delete().eq('endpoint', endpoint).select('id'));
    },
  };
}
