// Uses a pretend model with scripted answers, but real Docker runs.
// This checks the proving machinery, not how clever any real model is.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createModel, parseJson } from '../src/model.js';
import { listFiles, redact } from '../src/project.js';
import { toHtml } from '../src/report.js';
import { applyEdits, codeOnly, mergeReads, missingName, review, surroundings } from '../src/review.js';

const PY = `def average(numbers):
    """Return the mean, or 0 for an empty list."""
    return sum(numbers) / len(numbers)


def double(n):
    return n * 2
`;
const JS = `export function lastItem(list) {\n  return list[list.length];\n}\n`;
const TSX = `import { useState } from 'react';
import './look.css';
export function Counter() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 2)}>{n}</button>;
}
export function Cart({ items }: { items?: string[] }) {
  if (!items) return <p>Empty</p>;
  return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}
`;

const suspect = (title, kind = 'bug') => ({ kind, severity: 'high', line: 3, title, why: 'because', suggestion: 'fix it' });
const goodEdit = [{ find: 'return sum(numbers) / len(numbers)', replace: 'return sum(numbers) / len(numbers) if numbers else 0' }];
const averageTest = 'from calc import average\n\ndef test_empty():\n    print("ghp_" + "a" * 30)\n    assert average([]) == 0\n';

const PROOFS = {
  'REAL PY': { test: averageTest, edits: goodEdit },
  'REAL JS': {
    test: "import test from 'node:test';\nimport assert from 'node:assert';\nimport { lastItem } from './last.mjs';\ntest('last', () => assert.equal(lastItem([1, 2]), 2));\n",
    edits: [{ find: 'list[list.length]', replace: 'list[list.length - 1]' }],
  },
  'REAL REACT': {
    test: "import test from 'node:test';\nimport assert from 'node:assert';\nimport { renderToString } from 'react-dom/server';\nimport { Cart } from '@/Cart';\ntest('empty cart', () => assert.equal(renderToString(<Cart items={[]} />), '<p>Empty</p>'));\n",
    edits: [{ find: 'if (!items)', replace: 'if (!items?.length)' }],
  },
  'REAL CLICK': {
    test: "Here is the test:\n```tsx\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { act } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport { Counter } from '@/Cart';\ntest('click adds one', async () => {\n  const box = document.createElement('div');\n  document.body.append(box);\n  await act(async () => createRoot(box).render(<Counter />));\n  await act(async () => box.querySelector('button')!.click());\n  assert.equal(box.textContent, '1');\n});\n```\nIt fails now.",
    edits: [{ find: 'n + 2', replace: 'n + 1' }],
  },
  'FALSE ALARM': { test: 'from calc import double\n\ndef test_double():\n    assert double(2) == 4\n', edits: [{ find: 'n * 2', replace: 'n + n' }] },
  'BROKEN TEST': { test: 'import does_not_exist\n\ndef test_x():\n    pass\n', edits: goodEdit },
  'INVENTED RULE': { test: averageTest, edits: goodEdit },
  'NEEDS INTERNET': {
    test: 'import urllib.request\n\ndef test_net():\n    urllib.request.urlopen("http://example.com", timeout=5)\n', edits: goodEdit,
  },
};

let server, url, root;
const seen = [];
let busy = 0;
let mostBusy = 0;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopy-sample-'));
  fs.writeFileSync(path.join(root, 'calc.py'), PY);
  fs.writeFileSync(path.join(root, 'last.mjs'), JS);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'Cart.tsx'), TSX);
  fs.writeFileSync(path.join(root, 'src', 'look.css'), 'html body{height:auto}');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sample', dependencies: { react: '^19', 'react-dom': '^19' } }));
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'preserve', module: 'esnext', moduleResolution: 'bundler', paths: { '@/*': ['./src/*'] } } }));
  fs.writeFileSync(path.join(root, '.env'), 'PASSWORD=hunter2hunter2');
  server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push(raw);
    mostBusy = Math.max(mostBusy, ++busy);
    res.on('close', () => busy--);
    await new Promise((r) => setTimeout(r, 20));
    const body = JSON.parse(raw);
    const user = body.messages[1].content;
    const kind = body.response_format.json_schema.name;
    let answer;
    if (kind === 'suspects') {
      answer = user.startsWith('File: calc.py')
        ? { suspects: [...['REAL PY', 'FALSE ALARM', 'BROKEN TEST', 'INVENTED RULE', 'NEEDS INTERNET'].map((t) => suspect(t)), suspect('SWALLOWED <ERROR>', 'workaround')] }
        : { suspects: user.startsWith('File: last') ? [suspect('REAL JS')] : [suspect('REAL REACT'), suspect('REAL CLICK')] };
    } else if (kind === 'proof') {
      answer = { explanation: '', ...PROOFS[Object.keys(PROOFS).find((t) => user.includes(t))] };
    } else {
      const invented = user.includes('INVENTED RULE');
      answer = { where: 'calc.py', reach: 'normal use', intended: false, invented, reason: 'nobody asked for this' };
    }
    const text = `<think>{hm}</think>${JSON.stringify(answer)}`;
    const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    send({ choices: [{ delta: { content: text.slice(0, 25) } }] });
    send({ choices: [{ delta: { content: text.slice(25) }, finish_reason: 'stop' }] });
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/v1`;
});

after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('only real, reproducible bugs are called proven', { timeout: 600_000 }, async () => {
  const result = await review({ root, model: createModel({ url, name: 'pretend' }) });
  assert.deepEqual(result.problems, []);
  assert.equal(mostBusy, 1, 'the model gets one question at a time');
  assert.equal(result.state, 'finished');
  const by = Object.fromEntries(result.findings.map((f) => [f.title, f]));
  assert.equal(by['REAL PY'].status, 'proven', by['REAL PY'].reason);
  assert.match(by['REAL PY'].evidence, /ZeroDivisionError/);
  assert.match(by['REAL PY'].evidence, /\[REDACTED\]/);
  assert.equal(by['REAL JS'].status, 'proven', by['REAL JS'].reason);
  assert.equal(by['REAL REACT'].status, 'proven', by['REAL REACT'].reason);
  assert.equal(by['REAL CLICK'].status, 'proven', by['REAL CLICK'].reason);
  assert.match(by['FALSE ALARM'].reason, /passed on your current code/);
  assert.match(by['BROKEN TEST'].reason, /still failed after the fix/);
  assert.match(by['INVENTED RULE'].reason, /second check said no/);
  assert.match(by['NEEDS INTERNET'].reason, /still failed after the fix/);
  assert.equal(by['SWALLOWED <ERROR>'].status, 'opinion');

  assert.equal(fs.readFileSync(path.join(root, 'calc.py'), 'utf8'), PY, 'the real project must not change');
  assert.deepEqual(fs.readdirSync(root).sort(), ['.env', 'calc.py', 'last.mjs', 'package.json', 'src', 'tsconfig.json']);
  assert.ok(!seen.some((s) => s.includes('hunter2')), '.env must never reach the model');
  assert.ok(toHtml(result).includes('SWALLOWED &lt;ERROR&gt;'));
  assert.ok(toHtml(result).includes('Proven bugs'));
  const testsOnly = toHtml({ ...result, testsOnly: true, checksExamined: 3, findings: [] });
  assert.ok(testsOnly.includes('examined 3 checks') && !testsOnly.includes('Proven bugs'));
});

test('a stopped run still gives a report', async () => {
  const stop = new AbortController();
  const result = await review({ root, model: createModel({ url, name: 'pretend' }), signal: stop.signal, onProgress: (r) => r.filesRead === 1 && stop.abort() });
  assert.equal(result.state, 'stopped');
  assert.ok(result.findings.length > 0);
  assert.ok(result.findings.every((f) => f.status !== 'waiting'));
});

test('helpers', () => {
  const texts = { 'src/a.ts': "import './a.css';\nimport { b } from './b';", 'src/a.css': 'p{}', 'src/b.ts': 'export const b = 1;', 'src/page.ts': "import { a } from './a';", 'src/other.ts': 'let x;' };
  assert.deepEqual(surroundings('src/a.ts', texts['src/a.ts'], Object.keys(texts), (f) => texts[f]).map((f) => f.file), ['src/a.css', 'src/page.ts', 'src/b.ts']);
  assert.equal(missingName('let a = 1', 'let a = newest()', 'TypeError: newest is not a function'), 'newest');
  assert.equal(missingName('stops[9].focus()', 'stops[0]?.focus()', 'TypeError: focus is not a function'), undefined);
  const s = (line, title, kind = 'bug') => ({ kind, line, title, why: title, file: 'a.js' });
  const merged = mergeReads([[s(5, 'one'), s(20, 'two')], [s(6, 'uno'), s(5, 'style', 'workaround')], []]);
  assert.deepEqual(merged.map((m) => [m.kind, m.line, m.seen]), [['bug', 5, 2], ['bug', 20, 1], ['workaround', 5, 1]]);
  assert.match(merged[0].why, /Also described as: uno/);
  assert.equal(mergeReads([[s(5, 'one'), s(5, 'other bug')]]).length, 2, 'one read never merges with itself');
  assert.equal(codeOnly('Hi:\n```ts\nlet a;\n```\nBye'), 'let a;\n');
  assert.equal(codeOnly('let a = `b`;'), 'let a = `b`;');
  assert.equal(codeOnly('import a;\\nimport b;\\n\\nt(\\"x\\");\\n'), 'import a;\nimport b;\n\nt("x");\n');
  assert.equal(codeOnly('print("a\\nb")'), 'print("a\\nb")');
  assert.throws(() => applyEdits('a a', [{ find: 'a', replace: 'b' }]), /exactly once/);
  assert.equal(applyEdits('x = 1', [{ find: '1', replace: "$&$'" }]), "x = $&$'");
  assert.deepEqual(parseJson('<think>{no}</think>```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(redact('api_key = "abcdef123456"'), 'api_key = "[REDACTED]"');
  assert.ok(!listFiles(root).includes('.env'));
});
