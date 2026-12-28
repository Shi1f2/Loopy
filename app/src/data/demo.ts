// Made-up data that behaves like the real thing. Used only when VITE_DEMO=1.
// Add ?demo=idle, off, empty or error to the address to see those cases.
import { isActive } from '../logic.ts';
import type { Backend, Changes, Finding, Home, Run } from './types.ts';
import { UserError } from './types.ts';

type Plan = Omit<Finding, 'id' | 'run_id' | 'position'>;

const blank = { suggestion: null, reason: null, explanation: null, test: null, edits: null, evidence: null };

const PLAN: Plan[] = [
  {
    ...blank, kind: 'bug', status: 'proven', severity: 'high', file: 'src/cart/total.ts', line: 41,
    title: 'Two discount codes can make the total negative',
    why: 'Each code is taken off the full price, one after the other, and nothing stops at zero. With a 60% code and a 50% code on a 20.00 cart, the total is -2.00 and the shop owes the customer money.',
    explanation: 'The total now stops at zero.',
    edits: [{
      find: "  let total = subtotal(items);\n  for (const code of codes) {\n    total -= subtotal(items) * code.percent / 100;\n  }\n  return total;",
      replace: "  let total = subtotal(items);\n  for (const code of codes) {\n    total -= subtotal(items) * code.percent / 100;\n  }\n  return Math.max(0, total);",
    }],
    test: "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { cartTotal } from './src/cart/total.ts';\n\ntest('the total never goes below zero', () => {\n  const items = [{ id: 'mug', price: 2000, quantity: 1 }];\n  const codes = [{ percent: 60 }, { percent: 50 }];\n  assert.equal(cartTotal(items, codes), 0);\n});\n",
    evidence: "✖ the total never goes below zero (1.9ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n  -200 !== 0\n\n      at TestContext.<anonymous> (file:///work/loopy.test.tsx:8:10)\n\nℹ tests 1\nℹ pass 0\nℹ fail 1\n",
  },
  {
    ...blank, kind: 'workaround', status: 'opinion', severity: 'medium', file: 'src/checkout/pay.ts', line: 88,
    title: 'Waits 3 seconds and hopes the payment went through',
    why: 'The code sleeps for 3 seconds and then shows "Paid". On a slow day the payment may still be waiting, or may have failed.',
    suggestion: 'Ask the payment service for the result, and show "Paid" only when it says so.',
  },
  {
    ...blank, kind: 'bug', status: 'proven', severity: 'medium', file: 'src/features/account/orders/history/components/OrderHistoryDateRangeFilterDropdown.tsx', line: 112,
    title: 'Orders made on the last day of the month are missing',
    why: 'The end date is set to midnight at the start of the last day, so an order made at 14:00 on 31 March does not show up under March.',
    explanation: 'The range now ends just before the next month starts.',
    edits: [{
      find: 'const end = new Date(year, month + 1, 0);\nreturn orders.filter((order) => order.date >= start && order.date <= end);',
      replace: 'const end = new Date(year, month + 1, 1);\nreturn orders.filter((order) => order.date >= start && order.date < end);',
    }],
    test: "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { ordersInMonth } from './src/features/account/orders/history/components/OrderHistoryDateRangeFilterDropdown.tsx';\n\ntest('includes the last afternoon of the month', () => {\n  const order = { id: 1, date: new Date(2026, 2, 31, 14) };\n  assert.deepEqual(ordersInMonth([order], 2026, 2), [order]);\n});\n",
    evidence: '✖ includes the last afternoon of the month (2.4ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:\n  + actual - expected\n\n  + []\n  - [ { date: 2026-03-31T14:00:00.000Z, id: 1 } ]\n\nℹ tests 1\nℹ fail 1\n',
  },
  {
    ...blank, kind: 'bug', status: 'unproven', severity: 'low', file: 'src/search/index.ts', line: 23,
    title: 'Searching for "+" may crash the page',
    why: 'The search text goes straight into a pattern, where some characters have a special meaning.',
    suggestion: 'Escape the search text first.',
    reason: 'the test passed on your current code, so the bug did not show up',
  },
  {
    ...blank, kind: 'workaround', status: 'opinion', severity: 'low', file: 'src/lib/api.ts', line: 17,
    title: 'Errors are caught and thrown away',
    why: 'If loading products fails, the empty catch hides it and the shop just looks empty.',
    suggestion: 'Show a message, and write the error to the log.',
  },
  {
    ...blank, kind: 'bug', status: 'proven', severity: 'high', file: 'src/stock/reserve.ts', line: 9,
    title: 'You can order more than there is in stock',
    why: 'The check looks at each cart line by itself. Two lines of 3 mugs both pass when only 4 are left.',
    explanation: 'Lines for the same product are now added up before the check.',
    edits: [{
      find: 'return lines.every((line) => line.quantity <= stock[line.id]);',
      replace: 'const wanted = {};\nfor (const line of lines) {\n  wanted[line.id] = (wanted[line.id] ?? 0) + line.quantity;\n}\nreturn Object.entries(wanted).every(([id, quantity]) => quantity <= stock[id]);',
    }],
    test: "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { canReserve } from './src/stock/reserve.ts';\n\ntest('adds up lines for the same product', () => {\n  const lines = [{ id: 'mug', quantity: 3 }, { id: 'mug', quantity: 3 }];\n  assert.equal(canReserve(lines, { mug: 4 }), false);\n});\n",
    evidence: '✖ adds up lines for the same product (1.2ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n  true !== false\n\nℹ tests 1\nℹ fail 1\n',
  },
  {
    ...blank, kind: 'bug', status: 'unproven', severity: 'medium', file: 'src/auth/session.ts', line: 54,
    title: 'You may be signed out while still using the shop',
    why: 'The sign-in time is set once and does not seem to be extended.',
    reason: 'second check said no: the test expects something the author may not have wanted',
  },
];

const WORKER = 'a0000000-0000-4000-8000-000000000001';
const SHOP = 'b0000000-0000-4000-8000-000000000001';
const GYM = 'b0000000-0000-4000-8000-000000000002';
const OLD = 'b0000000-0000-4000-8000-000000000003';
const runId = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SIGNED_IN = 'loopy-demo-user';

export function createDemo(): Backend {
  const scenario = new URLSearchParams(location.search).get('demo');
  const laptopOn = scenario !== 'off';
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 250));

  const plans = new Map<string, Plan[]>();
  const findings: Finding[] = [];
  const add = (run_id: string, plan: Plan, done: boolean) => {
    const position = findings.filter((f) => f.run_id === run_id).length;
    const shown: Plan = done || plan.status === 'opinion' ? plan : { ...plan, ...blank, suggestion: plan.suggestion, status: 'waiting' };
    const finding: Finding = { ...shown, id: `${run_id}-${position}`, run_id, position };
    findings.push(finding);
    return finding;
  };

  const base = { stop_requested: false, problems: [], findings: [], files_total: 64, files_read: 64 };
  const past = (n: number, project_id: string, status: Run['status'], started: number, minutes: number, lasted: number, plan: Plan[], over: Partial<Run> = {}): Run => {
    for (const p of plan) add(runId(n), p, true);
    return { ...base, id: runId(n), project_id, status, minutes, requested_at: minutesAgo(started), started_at: minutesAgo(started), finished_at: minutesAgo(started - lasted), ...over };
  };

  const home: Home = scenario === 'empty' ? { workers: [], projects: [], runs: [] } : {
    workers: [{ id: WORKER, name: 'Home laptop', last_seen: minutesAgo(laptopOn ? 0 : 132) }],
    projects: [
      { id: SHOP, worker_id: WORKER, name: 'corner-shop', available: true },
      { id: GYM, worker_id: WORKER, name: 'gym-log', available: true },
      { id: OLD, worker_id: WORKER, name: 'old-site', available: false },
    ],
    runs: [
      past(4, SHOP, 'finished', 60 * 13, 180, 141, PLAN, { problems: ['src/data/countries.ts: skipped, too long'] }),
      past(3, GYM, 'finished', 60 * 27, 30, 30, [PLAN[4]!, PLAN[3]!], { files_total: 22, files_read: 22 }),
      past(2, SHOP, 'failed', 60 * 50, 60, 2, [], { files_read: 0, problems: ['The AI on your laptop did not answer.'] }),
      past(1, OLD, 'finished', 60 * 24 * 9, 60, 38, [PLAN[1]!], { files_total: 17, files_read: 17 }),
    ],
  };
  if (!scenario) {
    home.runs.unshift({ ...base, id: runId(5), project_id: SHOP, status: 'running', minutes: 180, files_read: 46, requested_at: minutesAgo(62), started_at: minutesAgo(62), finished_at: null });
    for (const p of PLAN.slice(0, 4)) add(runId(5), p, false);
    plans.set(runId(5), PLAN.slice(4));
  }

  const withFindings = (run: Run): Run => ({ ...run, findings: findings.filter((f) => f.run_id === run.id).map(({ status, kind }) => ({ status, kind })) });
  const listeners = new Set<(changes: Changes) => void>();
  const tell = (run?: Run, changed: Finding[] = []) => {
    for (const listener of listeners) {
      listener({ workers: home.workers.map((w) => ({ ...w })), runs: run ? [withFindings(run)] : [], findings: changed.map((f) => ({ ...f })) });
    }
  };

  // One step every 3 seconds. A demo run lives about 3 minutes per step.
  function step() {
    if (!laptopOn || !home.workers[0]) return;
    home.workers[0].last_seen = minutesAgo(0);
    const run = home.runs.find((r) => r.status === 'running') ?? home.runs.findLast((r) => r.status === 'queued');
    if (!run) return tell();
    if (run.stop_requested) {
      Object.assign(run, { status: 'stopped', finished_at: minutesAgo(0) });
      const left = findings.filter((f) => f.run_id === run.id && f.status === 'waiting');
      for (const f of left) Object.assign(f, { status: 'unproven', reason: 'not tried: the run ended early' });
      return tell(run, left);
    }
    if (run.status === 'queued') {
      Object.assign(run, { status: 'running', started_at: minutesAgo(0), files_total: 64 });
      plans.set(run.id, [...PLAN]);
      return tell(run);
    }
    run.started_at = new Date(Date.parse(run.started_at!) - 3 * 60_000).toISOString();
    const plan = plans.get(run.id) ?? [];
    if (run.files_read < run.files_total) {
      run.files_read = Math.min(run.files_total, run.files_read + 5);
      const next = plan.shift();
      return tell(run, next && [add(run.id, next, false)]);
    }
    const waiting = findings.find((f) => f.run_id === run.id && f.status === 'waiting');
    if (waiting) Object.assign(waiting, PLAN.find((p) => p.title === waiting.title));
    else Object.assign(run, { status: 'finished', finished_at: minutesAgo(0) });
    tell(run, waiting && [waiting]);
  }

  let tellUser: (email: string | null) => void = () => {};
  const load = async () => {
    await pause();
    if (scenario === 'error') throw new UserError("Can't connect. Check your internet and try again.");
  };

  return {
    onUser(callback) {
      tellUser = callback;
      callback(localStorage.getItem(SIGNED_IN));
      return () => { tellUser = () => {}; };
    },
    async signIn(email) {
      await pause();
      localStorage.setItem(SIGNED_IN, email);
      tellUser(email);
    },
    async signOut() {
      localStorage.removeItem(SIGNED_IN);
      tellUser(null);
    },
    async loadHome() {
      await load();
      return structuredClone({ ...home, runs: home.runs.map(withFindings) });
    },
    async loadRun(id) {
      await load();
      const run = home.runs.find((r) => r.id === id);
      return run ? structuredClone({ run: withFindings(run), findings: findings.filter((f) => f.run_id === id) }) : null;
    },
    async startRun({ project_id, minutes }) {
      await pause();
      if (home.runs.some((r) => r.project_id === project_id && isActive(r))) {
        throw new UserError('This project already has a run going. Stop that one first, or wait for it to end.');
      }
      home.runs.unshift({ ...base, id: crypto.randomUUID(), project_id, minutes, status: 'queued', files_total: 0, files_read: 0, requested_at: minutesAgo(0), started_at: null, finished_at: null });
    },
    async stopRun(id) {
      await pause();
      const run = home.runs.find((r) => r.id === id);
      if (!run || !isActive(run)) return;
      run.stop_requested = true;
      if (run.status === 'queued') Object.assign(run, { status: 'stopped', finished_at: minutesAgo(0) });
    },
    watch(onChanges) {
      listeners.add(onChanges);
      const timer = setInterval(step, 3000);
      return () => { listeners.delete(onChanges); clearInterval(timer); };
    },
    async savePush() {},
    async removePush() {},
  };
}
