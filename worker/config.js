// Reads and checks loopy.config.json.
import fs from 'node:fs';
import path from 'node:path';
import { PlainError } from './util.js';

export const CONFIG_FILE = path.join(import.meta.dirname, '..', 'loopy.config.json');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';

function need(ok, message) {
  if (!ok) throw new PlainError(`loopy.config.json: ${message}`);
}

/** Only the public key is accepted. The secret one would skip every safety rule in the database. */
export function isPublicKey(key) {
  if (!isText(key)) return false;
  if (key.startsWith('sb_publishable_')) return true;
  try {
    // The older style of public key is a token whose role is "anon".
    return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'anon';
  } catch {
    return false;
  }
}

function isSafeUrl(value) {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === 'https:' || (protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname));
}

export function checkConfig(raw) {
  need(isObject(raw), 'must be a { ... } object.');
  const { supabase, worker, projects, model = {}, push } = raw;

  need(isSafeUrl(supabase?.url), '"supabase.url" must be your https://... project address.');
  need(isPublicKey(supabase.publishableKey),
    '"supabase.publishableKey" must be the publishable key (sb_publishable_...). Never put the secret or service_role key here.');

  need(isText(worker?.name) && worker.name.length <= 100, '"worker.name" must be a name of 1 to 100 letters.');

  need(isObject(projects) && Object.keys(projects).length > 0, '"projects" needs at least one "name": "folder" line.');
  for (const [name, folder] of Object.entries(projects)) {
    need(isText(name) && name.length <= 100, `the project name "${name}" must be 1 to 100 letters.`);
    need(isText(folder) && path.isAbsolute(folder) && !/[\x00-\x1f]/.test(folder),
      `the folder of "${name}" must be a full path. Write it with forward slashes, like C:/Users/me/my-app.`);
  }

  const settings = { url: 'http://127.0.0.1:11434/v1', name: 'loopy-nanbeige', huntEffort: 'none', proveEffort: 'none', maxTokens: 8000, ...model };
  need(URL.canParse(settings.url), '"model.url" must be a web address.');
  need(isText(settings.name), '"model.name" must be the name of a model.');
  need(Number.isInteger(settings.maxTokens) && settings.maxTokens > 0, '"model.maxTokens" must be a whole number.');

  if (push !== undefined) {
    need(isText(push?.publicKey) && isText(push.privateKey), '"push" needs "publicKey" and "privateKey".');
    need(/^(mailto:.+@|https:\/\/)./.test(push.subject), '"push.subject" must look like mailto:you@example.com.');
  }
  return { supabase, worker, projects, model: settings, push };
}

export function loadConfig(file = CONFIG_FILE) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new PlainError('loopy.config.json is missing. Copy loopy.config.example.json to loopy.config.json and fill it in.');
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, '')); // Notepad may add an invisible first character.
  } catch {
    // The parser's own message quotes the file, which holds the private push key.
    throw new PlainError('loopy.config.json is not valid JSON. Check for missing commas or quotes, and write folders with forward slashes: C:/Users/me/my-app.');
  }
  return checkConfig(raw);
}

/** A name from the database is only ever looked up here. It is never used as a path. */
export function folderFor(projects, name) {
  return Object.hasOwn(projects, name) ? projects[name] : null;
}
