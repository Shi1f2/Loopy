import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding, Run } from '../src/data/types.ts';
import { ago, diffLines, duration, endingOf, isOnline, laptopState, merge, minutesLeft, newestFirst, sortFindings, stepOf, timeUsed } from '../src/logic.ts';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();
const run = (over: Partial<Run> = {}): Run => ({
  id: 'r', project_id: 'p', status: 'running', stop_requested: false, minutes: 60, files_total: 10, files_read: 3,
  problems: [], requested_at: at(0), started_at: at(0), finished_at: null, findings: [], ...over,
});
const finding = (position: number, severity: Finding['severity']) => ({ position, severity }) as Finding;
const show = (find: string, replace: string) => diffLines({ find, replace }).map((l) => l.sign + l.text);

test('a laptop is offline 60 seconds after it was last seen', () => {
  assert.equal(isOnline({ last_seen: at(-59) }, NOW), true);
  assert.equal(isOnline({ last_seen: at(-60) }, NOW), false);
  assert.equal(isOnline({ last_seen: at(5) }, NOW), true, 'laptop clock slightly ahead');
  assert.equal(isOnline(undefined, NOW), false);
});

test('says truthfully how a run ended', () => {
  const ended = (over: Partial<Run>) => endingOf(run({ finished_at: at(600), ...over }));
  assert.equal(ended({ status: 'finished' }), 'finished');
  assert.equal(ended({ status: 'finished', finished_at: at(3601) }), 'time-up');
  assert.equal(ended({ status: 'stopped', stop_requested: true }), 'you-stopped');
  assert.equal(ended({ status: 'stopped' }), 'laptop-closed');
  assert.equal(ended({ status: 'stopped', started_at: null, stop_requested: true }), 'you-stopped');
  assert.equal(ended({ status: 'failed' }), 'failed');
});

test('a phone that just woke up does not claim the laptop is off before checking', () => {
  assert.equal(laptopState({ last_seen: at(-600) }, NOW, NOW - 600_000), 'unknown');
  assert.equal(laptopState({ last_seen: at(-600) }, NOW, NOW - 1000), 'off');
  assert.equal(laptopState({ last_seen: at(-5) }, NOW, NOW - 1000), 'on');
});

test('worst findings come first, then the order they were found, without changing the input', () => {
  const input = [finding(0, 'low'), finding(1, 'high'), finding(2, 'medium'), finding(3, 'high')];
  assert.deepEqual(sortFindings(input).map((f) => f.position), [1, 3, 2, 0]);
  assert.equal(input[0]!.position, 0);
});

test('runs are ordered by real time, whatever the time zone text looks like', () => {
  const runs = [run({ id: 'old', requested_at: '2026-12-28T12:30:00+02:00' }), run({ id: 'new', requested_at: '2026-12-28T11:00:00+00:00' })];
  assert.deepEqual(newestFirst(runs).map((r) => r.id), ['new', 'old']);
});

test('merge replaces and adds', () => {
  assert.deepEqual(merge([{ id: 'a', v: 1 }, { id: 'b', v: 1 }], [{ id: 'b', v: 2 }, { id: 'c', v: 1 }]),
    [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 1 }]);
});

test('a run that skipped files still moves on to testing', () => {
  assert.equal(stepOf(run()), 'reading');
  assert.equal(stepOf(run({ files_total: 0, files_read: 0 })), 'reading');
  assert.equal(stepOf(run({ files_read: 10 })), 'testing');
  assert.equal(stepOf(run({ files_read: 0, findings: [{ status: 'proven', kind: 'workaround' }] })), 'reading', 'fake tests are found before reading starts');
  assert.equal(stepOf(run({ files_read: 9, findings: [{ status: 'waiting', kind: 'bug' }, { status: 'proven', kind: 'bug' }] })), 'testing');
  assert.equal(stepOf(run({ findings: [{ status: 'waiting' }, { status: 'opinion' }] })), 'reading');
});

test('time left and used stay in range', () => {
  assert.equal(minutesLeft(run(), NOW + 90_000), 59);
  assert.equal(minutesLeft(run(), NOW + 9e6), 0);
  assert.equal(timeUsed(run(), NOW + 9e6), 1);
  assert.equal(timeUsed(run(), NOW - 5000), 0);
  assert.equal(timeUsed(run({ started_at: null }), NOW), 0);
});

test('times read well', () => {
  assert.deepEqual([0, 30, 60, 95, 480].map(duration), ['0 min', '30 min', '1 h', '1 h 35 min', '8 h']);
  assert.deepEqual([0, -180, -7200, -86400, -200000].map((s) => ago(at(s), NOW)), ['just now', '3 min ago', '2 h ago', '1 day ago', '2 days ago']);
});

test('a fix shows only the lines that really change', () => {
  assert.deepEqual(show('a\nb\nc', 'a\nB\nc'), [' a', '-b', '+B', ' c']);
  assert.deepEqual(show('a\r\nb', 'a\nb'), [' a', ' b']);
  assert.deepEqual(show('a\nb\n', ''), ['-a', '-b']);
  assert.deepEqual(show('', 'x'), ['+x']);
  assert.deepEqual(show('a', 'a\n\nb'), [' a', '+', '+b']);
});
