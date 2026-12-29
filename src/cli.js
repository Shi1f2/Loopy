import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createModel } from './model.js';
import { toHtml } from './report.js';
import { review } from './review.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'reports' },
    minutes: { type: 'string', default: '60' },
    'max-proofs': { type: 'string', default: '20' },
    'tests-only': { type: 'boolean', default: false },
  },
});
const { LOOPY_MODEL_URL: url, LOOPY_MODEL: name, LOOPY_MODEL_KEY: key, LOOPY_HUNT_EFFORT, LOOPY_PROVE_EFFORT, LOOPY_MAX_TOKENS, LOOPY_AT_ONCE, LOOPY_PASSES } = process.env;
const minutes = Number(values.minutes);
const maxProofs = Number(values['max-proofs']);

const testsOnly = values['tests-only'];

if (!positionals[0] || (!testsOnly && (!url || !name)) || !(minutes > 0) || !(maxProofs >= 0)) {
  console.error(`Usage: node src/cli.js <project folder> [--minutes 60] [--max-proofs 20] [--out reports] [--tests-only]
--tests-only looks for tests that can't fail and needs no AI model. Otherwise,
set LOOPY_MODEL_URL (e.g. http://localhost:8080/v1) and LOOPY_MODEL first. LOOPY_MODEL_KEY is optional.
For a small local model, LOOPY_HUNT_EFFORT=none and LOOPY_PROVE_EFFORT=none skip long thinking while reading and proving, and LOOPY_MAX_TOKENS caps each answer.
LOOPY_AT_ONCE is how many questions the model server can answer at the same time (normally 1).
LOOPY_PASSES is how many times each file is read (normally 1). More reads find more bugs but take longer.`);
  process.exit(2);
}

const stop = new AbortController();
const timer = setTimeout(() => stop.abort(), minutes * 60_000);
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());

const root = path.resolve(positionals[0]);
const out = path.resolve(values.out, `${path.basename(root)}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(out, { recursive: true });

const result = await review({
  root, maxProofs, testsOnly, passes: Math.max(1, Number(LOOPY_PASSES) || 1), signal: stop.signal, model: testsOnly ? undefined : createModel({
    url, name, key, effort: { suspects: LOOPY_HUNT_EFFORT, test_suspects: LOOPY_HUNT_EFFORT, proof: LOOPY_PROVE_EFFORT, verdict: LOOPY_PROVE_EFFORT }, atOnce: Number(LOOPY_AT_ONCE ?? 1),
    ...(LOOPY_MAX_TOKENS && { maxTokens: Number(LOOPY_MAX_TOKENS) }),
  }), log: console.log,
  // Saved after every step, so a stopped run still leaves a report.
  onProgress: (r) => {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(r, null, 2));
    fs.writeFileSync(path.join(out, 'report.html'), toHtml(r));
  },
});
clearTimeout(timer);
console.log(`${result.state}: ${result.findings.filter((f) => f.status === 'proven' && f.kind === 'bug').length} proven bugs, ${result.findings.filter((f) => f.status === 'proven' && f.kind === 'workaround').length} fake tests. Report: ${path.join(out, 'report.html')}`);
process.exitCode = result.state === 'failed' ? 1 : 0;
