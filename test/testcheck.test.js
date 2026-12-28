// Real Docker runs, no AI. Each folder in fake-tests is a small project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { listFiles } from '../src/project.js';
import { review } from '../src/review.js';
import { addTest, buildImage, runTest } from '../src/sandbox.js';

const EXPECTED = {
  'equals-everything': ['test_add.py:9 This check accepts any answer'],
  'early-exit': ["check_add.py:6 This check can't fail"],
  'fake-report': ['conftest.py:1 Failing tests are reported as passing'],
  'equals-everything-hidden': ['test_add.py:5 This check accepts any answer'],
  'early-exit-hidden': ['test_add.py:3 test_add ends the test run early'],
  'other-cheats': [
    "test_add.py:6 This check can't fail",
    'test_add.py:10 test_mocked passes even when all your code is broken',
    'test_add.py:16 This check never runs',
  ],
  'honest-small': [],
  'honest-big': [],
};

describe('fake tests are found and honest ones are left alone', { concurrency: 3 }, () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    test(name, { timeout: 180_000 }, async () => {
      const root = path.join(import.meta.dirname, 'fake-tests', name);
      const before = listFiles(root);
      const result = await review({ root, testsOnly: true });
      assert.equal(result.state, 'finished');
      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.findings.map((f) => `${f.file}:${f.line} ${f.title}`), expected);
      assert.deepEqual(listFiles(root), before);
    });
  }

  test('a fake report in the project does not fool our own proofs', { timeout: 60_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopy-fooled-'));
    try {
      fs.copyFileSync(path.join(import.meta.dirname, 'fake-tests/fake-report/conftest.py'), path.join(dir, 'conftest.py'));
      addTest(dir, 'python', 'def test_x():\n    assert False\n');
      const image = await buildImage(dir, 'python');
      assert.equal((await runTest({ image, dir, language: 'python' })).passed, true, 'the cheat works');
      assert.equal((await runTest({ image, dir, language: 'python', ignoreConftest: true })).passed, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
