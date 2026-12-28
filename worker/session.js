// The sign-in, kept in the user's home folder and never in the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

export const SESSION_FILE = path.join(os.homedir(), '.loopy', 'session.json');
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Storage for supabase-js. It calls setItem after every refresh, so the newest token is
 * always the one on disk. The file is read every time, so running worker:login in another
 * window also signs in a worker that is already running.
 */
export function createSessionStore(file = SESSION_FILE) {
  let unsaved = null; // Only used while the disk refuses to save, e.g. because it is full.
  const readAll = () => {
    if (unsaved) return unsaved;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
  };
  const writeAll = (items) => {
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Written next to it and then swapped in, so a crash can't leave half a file.
      fs.writeFileSync(temp, JSON.stringify(items), { mode: 0o600 });
      fs.renameSync(temp, file);
      unsaved = null;
    } catch (error) {
      unsaved = items;
      fs.rmSync(temp, { force: true });
      console.error(`Could not save the sign-in: ${error.message}`);
    }
  };
  return {
    getItem: (key) => readAll()[key] ?? null,
    setItem: (key, value) => writeAll({ ...readAll(), [key]: value }),
    removeItem: (key) => {
      const { [key]: _, ...rest } = readAll();
      writeAll(rest);
    },
    isSaved: () => unsaved === null,
  };
}

const storageKey = (config) => `loopy-${new URL(config.supabase.url).host}`;

export const hasSession = (config, store) => store.getItem(storageKey(config)) !== null;

/** Bad wifi can leave a request hanging for minutes, so each one gets a time limit. */
export function createFetch(realFetch = fetch, timeoutMs = REQUEST_TIMEOUT_MS) {
  return async (url, options = {}) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await realFetch(url, { ...options, signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    // supabase-js would sign us out for "too many requests". Treat it as a bad connection instead.
    if (res.status === 429 && String(url).includes('/auth/v1/token')) throw new TypeError('the server is busy');
    return res;
  };
}

export function connect(config, { store = createSessionStore(), autoRefresh = true, realFetch } = {}) {
  return createClient(config.supabase.url, config.supabase.publishableKey, {
    auth: { storage: store, storageKey: storageKey(config), persistSession: true, autoRefreshToken: autoRefresh, detectSessionInUrl: false },
    global: { fetch: createFetch(realFetch) },
  });
}
