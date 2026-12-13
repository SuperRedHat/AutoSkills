// Run the JavaScript examples as written. They receive only the parsed data
// a Codex tool call would have, never a live ledger or a user directory.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { normalizeTask, readyTasks } from '../../scripts/lib/ledger-read.mjs';

const page = readFileSync(new URL('../../skills/project-next/codex-read.md', import.meta.url), 'utf8');
const snippets = [...page.matchAll(/^```js\r?\n([\s\S]*?)^```/gm)].map(match => match[1]);
const { taskRange, taskIndex, timing, brief } = runInNewContext(
  snippets.join('\n') + '\n({ taskRange, taskIndex, timing, brief })', {},
);

function task(id, status, extra = {}) {
  return normalizeTask({ id, status, ...extra });
}

// Compare what the model can infer from the wire representation with the
// existing read-only scheduler, keeping out-of-scope dependencies read-only.
function fromIndex(rows) {
  return JSON.parse(JSON.stringify(rows)).map(
    ([id, status, dependencies, priority, stage_gate, replacement_task_id]) =>
      ({ id, status, dependencies, priority, stage_gate, replacement_task_id }),
  );
}

test('feedback follows ledger order including closed tasks and checks both endpoints', () => {
  const tasks = [task('T2', 'done'), task('T10', 'cancelled'), task('T3', 'awaiting_manual_acceptance')];
  assert.deepEqual(taskRange(tasks, 'T2', 'T3'), tasks);
  assert.deepEqual(taskRange(tasks, 'T10', 'T10'), [tasks[1]]);
  assert.throws(() => taskRange(tasks, 'bad', 'T3'), /endpoints/);
  assert.throws(() => taskRange(tasks, 'T2', 'bad'), /endpoints/);
  assert.throws(() => taskRange(tasks, 'T3', 'T2'), /endpoints/);
});

test('a range preserves cross-range replacements, stage gates, ties and cancelled dependencies', () => {
  const tasks = [
    task('old', 'superseded', { replacement_task_id: 'newer' }),
    task('newer', 'superseded', { replacement_task_id: 'done' }),
    task('done', 'done'), task('cancelled', 'cancelled'),
    task('review', 'awaiting_manual_acceptance'),
    task('gate', 'awaiting_manual_acceptance', { stage_gate: true }),
    task('outside', 'todo', { priority: 100 }),
    task('T9', 'todo', { dependencies: ['old'] }),
    task('T1', 'todo'),
    task('T3', 'todo', { dependencies: ['review'], priority: 5 }),
    task('T4', 'todo', { dependencies: ['gate'], priority: 8 }),
    task('T5', 'todo', { dependencies: ['cancelled'] }),
    task('T6', 'todo', { dependencies: ['outside'] }),
  ];
  const ids = taskRange(tasks, 'T9', 'T6').map(t => t.id);
  const index = fromIndex(taskIndex(tasks, ids));
  for (const awaitingBlocks of [true, false]) {
    const ready = list => readyTasks(list, { awaitingBlocks }).map(t => t.id).filter(id => ids.includes(id));
    assert.deepEqual(ready(index), ready(tasks));
    assert.deepEqual(ready(index), awaitingBlocks ? ['T9', 'T1'] : ['T3', 'T9', 'T1']);
  }
});

test('cycles terminate, missing or ambiguous rows cannot silently satisfy dependencies', () => {
  const cycle = [task('X', 'todo', { dependencies: ['Y'] }),
    task('Y', 'superseded', { replacement_task_id: 'Z' }),
    task('Z', 'superseded', { replacement_task_id: 'Y' })];
  assert.deepEqual(readyTasks(fromIndex(taskIndex(cycle, ['X']))), []);
  assert.throws(() => taskIndex(cycle, ['unknown']), /Missing requested task/);
  assert.throws(() => taskIndex([...cycle, cycle[0]], ['X']), /Duplicate/);
});

test('a missing dependency or replacement blocks only the affected task', () => {
  const tasks = [
    task('A', 'todo', { dependencies: ['missing'] }),
    task('B', 'todo'),
    task('C', 'todo', { dependencies: ['D'] }),
    task('D', 'superseded', { replacement_task_id: 'gone' }),
  ];
  const index = fromIndex(taskIndex(tasks, ['A', 'B', 'C']));
  assert.deepEqual(index[0].dependencies, ['missing']);
  assert.deepEqual(readyTasks(index).map(t => t.id), ['B']);
});

test('irrelevant history and large notes stay out of a scoped result', () => {
  const tasks = Array.from({ length: 300 }, (_, i) => task(String(i), 'done', { notes: 'x'.repeat(2000) }));
  tasks.push(task('current', 'todo', { dependencies: ['3'], notes: 'preserve this' }));
  const rows = taskIndex(tasks, ['current']);
  assert.deepEqual(fromIndex(rows).map(t => t.id), ['3', 'current']);
  assert.ok(JSON.stringify(rows).length < 200);
  assert.equal(tasks.at(-1).notes, 'preserve this');
});

test('only requested todos expand their own dependencies, even behind a replacement', () => {
  const tasks = Array.from({ length: 301 }, (_, i) =>
    task('T' + i, 'todo', { dependencies: i ? ['T' + (i - 1)] : [] }));
  const scoped = ids => fromIndex(taskIndex(tasks, ids));
  assert.deepEqual(scoped(['T300']).map(t => t.id), ['T299', 'T300']);
  tasks.push(task('old', 'superseded', { replacement_task_id: 'T300' }),
    task('new', 'todo', { dependencies: ['old'] }), task('ready', 'todo'));
  for (const ids of [['new', 'ready'], ['T300', 'new', 'ready']]) {
    const rows = scoped(ids);
    assert.equal(rows.length, ids.length + 2);
    const ready = list => readyTasks(list).map(t => t.id).filter(id => ids.includes(id));
    assert.deepEqual(ready(rows), ready(tasks));
    assert.deepEqual(ready(rows), ['ready']);
  }
});

test('status retains checklists and counts without exposing old focus or notes', () => {
  const pending = Array.from({ length: 7 }, (_, i) => task('A' + i, 'awaiting_manual_acceptance',
    { notes: 'private history', review_checklist: ['review ' + i], stage_gate: i === 1 }));
  const summary = { metrics: { done: 3 }, by_status: { awaiting_manual_acceptance: 7, in_progress: 2 },
    awaiting_acceptance: pending, next_task: task('N', 'todo', { notes: 'history' }) };
  const context = { tasks_summary: summary, recent_logs: [{ timestamp: '2026-02-02' }],
    current_focus: { is_stale: false, updated_at: '2026-02-01', summary: 'focus' } };
  const view = brief(context);
  assert.equal(view.focus, undefined);
  assert.equal(view.pending.length, 5);
  assert.equal(view.more, 2);
  assert.equal(view.next, 'N');
  assert.equal(view.counts.in_progress, 2);
  assert.equal(view.pending[1].stage_gate, true);
  assert.deepEqual(view.pending[1].review_checklist, ['review 1']);
  assert.doesNotMatch(JSON.stringify(view), /history/);
  context.current_focus.updated_at = '2026-02-03';
  assert.equal(brief(context).focus, 'focus');
  context.current_focus.is_stale = true;
  assert.equal(brief(context).focus, undefined);
  pending.pop();
  assert.throws(() => brief(context), /Recheck/);
});

test('estimate pairs completed attempts by task and ignores incomplete history', () => {
  const event = (task_id, to_status, seconds) =>
    ({ task_id, to_status, timestamp: new Date(seconds * 1000).toISOString() });
  const start = (id, seconds) => event(id, 'in_progress', seconds);
  const end = (id, seconds) => event(id, 'auto_verified', seconds);
  const events = [end('A', 1), start('A', 2), start('B', 3), end('A', 6), end('B', 9),
    start('A', 11), end('A', 19), start('C', 22), end('C', 32), start('D', 40)];
  const estimate = history => ({ ...timing([...history].reverse()) });
  assert.deepEqual(estimate(events.slice(0, 5)), { count: 2, medianMs: null });
  assert.deepEqual(estimate(events.slice(0, 7)), { count: 3, medianMs: 6000 });
  assert.deepEqual(estimate(events), { count: 4, medianMs: 7000 });
});
