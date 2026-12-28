// npm run worker:login. Asks for email and password and keeps only the resulting session.
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { loadConfig } from './config.js';
import { connect, createSessionStore, SESSION_FILE } from './session.js';
import { PlainError } from './util.js';

export async function askCredentials(input = process.stdin, output = process.stdout) {
  if (!input.isTTY) throw new PlainError('Run this in a normal terminal window, so the password can be hidden.');
  let hidden = false;
  const screen = new Writable({ write(chunk, _, done) { if (!hidden) output.write(chunk); done(); } });
  const lines = readline.createInterface({ input, output: screen, terminal: true, historySize: 0 });
  const cancelled = new Promise((_, reject) => { lines.once('close', () => reject(new PlainError('Cancelled.'))); });
  cancelled.catch(() => {});
  try {
    const email = (await Promise.race([lines.question('Email: '), cancelled])).trim();
    output.write('Password (nothing appears while you type): ');
    hidden = true;
    const password = await Promise.race([lines.question(''), cancelled]);
    output.write('\n');
    return { email, password };
  } finally {
    lines.close();
  }
}

export async function login({ config, credentials, store, realFetch }) {
  const client = connect(config, { store, autoRefresh: false, realFetch });
  const { error } = await client.auth.signInWithPassword(credentials);
  if (error) {
    throw new PlainError(error.code === 'invalid_credentials' ? 'Wrong email or password.' : `Could not sign in: ${error.message}`);
  }
  if (!store.isSaved()) throw new PlainError('Signed in, but the sign-in could not be saved. Is the disk full?');
}

if (import.meta.main) {
  try {
    const config = loadConfig();
    await login({ config, credentials: await askCredentials(), store: createSessionStore() });
    console.log(`Signed in. Saved in ${SESSION_FILE} (without your password). Now run: npm run worker`);
    process.exit(0);
  } catch (error) {
    console.error(error instanceof PlainError ? error.message : error);
    process.exit(1);
  }
}
