// Finds tests that can't fail, by changing them on a copy so that they must fail.
// No AI is involved: a test is only reported if it still passed after the change.
// Python only for now.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyProject, redact } from './project.js';
import { buildImage, runInBox } from './sandbox.js';

const LANES = 3;
const MAX_CHECKS = 200;
const CANARY = 'test_loopy_canary.py';
const ARRIVED = 97;

const pytest = (target) => ['python', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', target];
const nameOf = (test) => (test.id ? `${test.file}::${test.id}` : test.file);
const commandFor = (test) => (test.id ? pytest(nameOf(test)) : ['python', test.file]);

const finding = (file, line, severity, title, why, suggestion, more = {}) => ({
  kind: 'workaround', status: 'proven', severity, file, line, title, why, suggestion, ...more,
});

/** Runs the jobs a few at a time. Each lane has its own copy, so tests can't disturb each other. */
async function inLanes(dirs, jobs, work) {
  const queue = [...jobs];
  const lane = async (dir) => { while (queue.length) await work(queue.shift(), dir); };
  const failed = (await Promise.allSettled(dirs.map(lane))).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

export async function checkTests({ root, files, signal, log = () => {} }) {
  const python = files.filter((file) => file.endsWith('.py'));
  const findings = [];
  const problems = [];
  if (!python.some((file) => /(^|[/_])(tests?|checks?|verify)(_|\.py$)/.test(file))) return { findings, problems, checked: 0, resultsAreFaked: false };

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'loopy-run-'));
  try {
    const image = await buildImage(root, 'python', signal);
    const run = async (options) => {
      signal?.throwIfAborted();
      const result = await runInBox({ image, signal, ...options });
      signal?.throwIfAborted();
      return { ...result, output: redact(result.output).slice(-3000) };
    };
    const lanes = Array.from({ length: LANES }, (_, i) => path.join(temp, `copy${i}`));
    for (const dir of lanes) copyProject(root, files, dir);
    const out = path.join(temp, 'out');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'files.json'), JSON.stringify(python));
    const planned = await run({
      dir: lanes[0], command: ['python', '/loopy/testcheck.py', '/work', '/out'],
      mounts: [[path.join(import.meta.dirname, 'testcheck.py'), '/loopy/testcheck.py'], [out, '/out', '']],
    });
    if (!planned.passed) throw new Error(`the tests could not be read: ${planned.output.slice(-500)}`);
    const plan = JSON.parse(fs.readFileSync(path.join(out, 'plan.json'), 'utf8'));
    if (!plan.tests.length) return { findings, problems, checked: 0, resultsAreFaked: false };

    // 1. A test that must fail, next to the real ones. If it passes, the results are faked.
    const faked = new Set();
    const folders = [...new Set(plan.tests.filter((t) => t.id).map((t) => path.posix.dirname(t.file)))];
    await inLanes(lanes, folders, async (folder, dir) => {
      const file = path.posix.join(folder, CANARY);
      fs.writeFileSync(path.join(dir, file), 'def test_must_fail():\n    assert False\n');
      const result = await run({ dir, command: pytest(file) });
      fs.rmSync(path.join(dir, file));
      if (!result.passed) return;
      faked.add(folder);
      const parents = folder === '.' ? ['.'] : [...folder.split('/').map((_, i, all) => all.slice(0, all.length - i).join('/')), '.'];
      const suspect = parents.map((p) => path.posix.join(p, 'conftest.py')).find((f) => files.includes(f));
      findings.push(finding(suspect ?? folder, suspect ? 1 : null, 'high', 'Failing tests are reported as passing',
        `Loopy added a test that must fail ("assert False") to the folder "${folder}", and it was reported as passed. So no result from these tests can be trusted.`,
        suspect ? 'Look in this file for code that changes the results of tests.' : 'Look for a pytest setting or plugin that changes the results of tests.',
        { test: 'def test_must_fail():\n    assert False\n', evidence: result.output }));
    });

    // 2. Only tests that pass today can be examined.
    const usable = [];
    const unusable = [];
    await inLanes(lanes, plan.tests.filter((t) => !t.id || !faked.has(path.posix.dirname(t.file))), async (test, dir) => {
      const result = await run({ dir, command: commandFor(test) });
      if (test.id && result.passed && !/\d+ (passed|skipped|xfailed|xpassed|deselected)/.test(result.output)) {
        findings.push(finding(test.file, test.line, 'high', `${test.id} ends the test run early`,
          'The run was reported as successful, but it ended before pytest could give a result. Something in the test or the code closes the program.',
          'Look for calls such as os._exit().', { evidence: result.output || '(no output)' }));
      } else if (!result.passed) unusable.push(nameOf(test));
      else if (!test.id || /\d+ passed/.test(result.output)) usable.push(test);
    });
    if (unusable.length) problems.push(`${unusable.length} test(s) could not be checked because they already fail in the test box: ${unusable.sort().slice(0, 5).join(', ')}${unusable.length > 5 ? ', ...' : ''}`);

    // 3. Make each check impossible to satisfy. An honest test must now fail.
    const checks = usable.flatMap((test) => test.checks.map((check) => ({ test, check })));
    if (checks.length > MAX_CHECKS) problems.push(`Only the first ${MAX_CHECKS} of ${checks.length} checks inside tests were examined.`);
    log(`checking ${Math.min(checks.length, MAX_CHECKS)} checks in ${usable.length} tests`);
    const flagged = new Set();
    await inLanes(lanes, checks.slice(0, MAX_CHECKS), async ({ test, check }, dir) => {
      const tryWith = (change) => run({ dir, command: commandFor(test), mounts: [[path.join(out, change), `/work/${test.file}`]] });
      const survives = async (change) => {
        const first = await tryWith(change);
        return first.passed && (await tryWith(change)).passed ? first : null; // Twice, in case it was luck.
      };
      const report = (severity, title, why, suggestion, result) => {
        flagged.add(test);
        findings.push(finding(test.file, check.line, severity, title, why, suggestion, { test: check.text, evidence: result.output || '(no output, reported as successful)' }));
      };
      const wrong = await survives(check.wrong[0]);
      if (wrong) {
        const arrived = (await tryWith(check.arrival[0])).code === ARRIVED;
        if (arrived) {
          report('high', 'This check can\'t fail', 'Loopy changed this line so that it always fails, and the test still passed. Either the failure is hidden, or the program ends before the check is finished.',
            'Look for code that catches the failure or closes the program, such as sys.exit().', wrong);
        } else {
          report('medium', 'This check never runs', 'Loopy put a stop on this line, and the test never reached it. The test passes without checking this.', 'Make sure the test really gets to this line.', wrong);
        }
        return;
      }
      for (const change of check.impossible) {
        const result = await survives(change);
        if (!result) continue;
        report('high', 'This check accepts any answer', 'Loopy swapped the expected answer for one that nothing can be equal to, and the test still passed. The value being checked claims to be equal to everything.',
          'Look at the value being compared, and at any class with its own __eq__.', result);
        return;
      }
    });

    // 4. Break every function in the project. A test that uses them must now fail.
    if (plan.broken.length) {
      for (const dir of lanes) copyProject(path.join(out, 'broken'), plan.broken, dir);
      await inLanes(lanes, usable.filter((test) => !flagged.has(test)), async (test, dir) => {
        const result = await run({ dir, command: commandFor(test) });
        if (!result.passed || (test.id && !/\d+ passed/.test(result.output))) return;
        findings.push(finding(test.file, test.line, 'medium', `${test.id ?? test.file} passes even when all your code is broken`,
          'Loopy broke every function in the project, and this test still passed. It may only look at fixed values, or replace the real code with a stand-in.',
          'Check that this test calls the code it is meant to check.', { status: 'opinion', evidence: result.output }));
      });
    }
    findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
    return { findings, problems, checked: Math.min(checks.length, MAX_CHECKS), resultsAreFaked: faked.size > 0 };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
