// npm run worker [-- --keep-awake]
import net from 'node:net';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { createModel } from '../src/model.js';
import { review } from '../src/review.js';
import { keepAwake } from './awake.js';
import { checkReady } from './checks.js';
import { loadConfig } from './config.js';
import { removeLeftoverCopies } from './copy.js';
import { createDb } from './db.js';
import { createNotifier } from './push.js';
import { connect, createSessionStore, hasSession } from './session.js';
import { PlainError, printable } from './util.js';
import { runWorker } from './worker.js';

const FORCE_QUIT_MS = 60_000;
const log = (message) => console.log(`${new Date().toLocaleTimeString()}  ${printable(message)}`);

/**
 * A second worker would mark the first one's run as failed and delete its copy. A named pipe
 * is a private Windows channel, not a network port, and disappears if the worker crashes.
 */
function onlyOne() {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.on('error', () => reject(new PlainError('A Loopy worker is already running on this laptop.')));
    server.listen(`\\\\.\\pipe\\loopy-worker-${os.userInfo().username}`, () => { server.unref(); resolve(); });
  });
}

async function main() {
  const { values } = parseArgs({ options: { 'keep-awake': { type: 'boolean', default: false } } });
  const config = loadConfig();
  const store = createSessionStore();
  if (!hasSession(config, store)) throw new PlainError('Not signed in yet. Run this first: npm run worker:login');
  await onlyOne();
  removeLeftoverCopies(undefined, log);

  const stop = new AbortController();
  const quit = () => {
    if (stop.signal.aborted) process.exit(1); // Second Ctrl+C: leave now.
    log('Stopping. Press Ctrl+C again to quit without saving.');
    stop.abort();
    setTimeout(() => process.exit(1), FORCE_QUIT_MS).unref();
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(name, quit);

  const letSleep = values['keep-awake'] ? keepAwake({ log }) : () => {};
  const db = createDb(connect(config, { store }));
  if (!config.push) log('No "push" settings in loopy.config.json, so the phone gets no notifications.');
  const { url, name, key, huntEffort, proveEffort, maxTokens } = config.model;
  try {
    await runWorker({
      db, config, signal: stop.signal, review, log,
      createModel: () => createModel({ url, name, key, maxTokens, effort: { suspects: huntEffort, test_suspects: huntEffort, proof: proveEffort, verdict: proveEffort } }),
      checkReady: (signal) => checkReady(config.model, signal),
      notify: createNotifier({ db, push: config.push, log }),
    });
  } finally {
    letSleep();
  }
}

main().then(() => process.exit(0), (error) => {
  console.error(error instanceof PlainError ? error.message : error);
  process.exit(1);
});
