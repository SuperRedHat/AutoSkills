// Tests for the ledger command of scripts/autoskills.mjs (scripts/lib/ledger/cli.mjs; node:test, zero dependencies).
// Every ledger is synthetic and lives in an OS temp dir; nothing here reads the state of a real project.
// The index rows and the estimate are held against the JavaScript of skills/project-next/codex-read.md, run as it is
// written there, so a Claude Code session and a Codex session pick tasks from the same view.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { main } from '../../scripts/autoskills.mjs';
import { normalizeTask, readyTasks, stateDir } from '../../scripts/lib/ledger-read.mjs';
import {
  indexRows, indexView, taskRange, splitRange, timing, briefOf, BRIEF_LIMIT, TIMING_WINDOW, LedgerViewError,
} from '../../scripts/lib/ledger/cli.mjs';

const page = fs.readFileSync(new URL('../../skills/project-next/codex-read.md', import.meta.url), 'utf8');
const snippets = [...page.matchAll(/^```js\r?\n([\s\S]*?)^```/gm)].map((m) => m[1]);
const codex = runInNewContext(`${snippets.join('\n')}\n({ taskRange, taskIndex, timing })`, {});
/** A value from the other realm as plain data of this one. */
const plain = (v) => JSON.parse(JSON.stringify(v));

const temps = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

const T = (id, status = 'todo', extra = {}) => ({
  id, title: `task ${id}`, description: '', dependencies: [], complexity: 'S', acceptance_criteria: [], files: [],
  module: 'm', needs_manual_review: false, status, created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z', commit_hash: '', notes: '', ...extra,
});
const norm = (tasks) => tasks.map(normalizeTask);
const move = (task_id, to_status, seconds) => ({
  timestamp: new Date(seconds * 1000).toISOString(), type: 'task_status_change', kind: 'task_transition',
  task_id, from_status: null, to_status, message: `${task_id} -> ${to_status}`,
});

function project(tasks, logs, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoskills-ledger-'));
  temps.push(dir);
  fs.mkdirSync(stateDir(dir), { recursive: true });
  const files = {
    'tasks.json': JSON.stringify({ tasks }, null, 2),
    ...(logs ? { 'logs.json': JSON.stringify({ logs }, null, 2) } : {}),
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(stateDir(dir), name), text);
  return dir;
}

const sink = () => {
  const chunks = [];
  return { write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') };
};
async function ledger(...args) {
  const io = { stdout: sink(), stderr: sink() };
  const code = await main(['ledger', ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

/** Every file below a folder with its sha256, as one comparable object. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** The tasks a reader can rebuild from index rows alone. */
const fromRows = (rows) => rows.map(([id, status, dependencies, priority, stage_gate, replacement_task_id]) =>
  ({ id, status, dependencies, priority, stage_gate, replacement_task_id }));

// The sets of tests/kit/codex-context.test.mjs, and a larger generated one.
const CROSS = norm([
  T('old', 'superseded', { replacement_task_id: 'newer' }),
  T('newer', 'superseded', { replacement_task_id: 'done' }),
  T('done', 'done'), T('cancelled', 'cancelled'),
  T('review', 'awaiting_manual_acceptance'),
  T('gate', 'awaiting_manual_acceptance', { stage_gate: true }),
  T('outside', 'todo', { priority: 100 }),
  T('T9', 'todo', { dependencies: ['old'] }),
  T('T1', 'todo'),
  T('T3', 'todo', { dependencies: ['review'], priority: 5 }),
  T('T4', 'todo', { dependencies: ['gate'], priority: 8 }),
  T('T5', 'todo', { dependencies: ['cancelled'] }),
  T('T6', 'todo', { dependencies: ['outside'] }),
]);
const CYCLE = norm([
  T('X', 'todo', { dependencies: ['Y'] }),
  T('Y', 'superseded', { replacement_task_id: 'Z' }),
  T('Z', 'superseded', { replacement_task_id: 'Y' }),
]);
const MISSING = norm([
  T('A', 'todo', { dependencies: ['missing'] }),
  T('B', 'todo'),
  T('C', 'todo', { dependencies: ['D'] }),
  T('D', 'superseded', { replacement_task_id: 'gone' }),
]);
const CHAIN = norm(Array.from({ length: 301 }, (_, i) => T(`T${i}`, 'todo', { dependencies: i ? [`T${i - 1}`] : [] })));

/** A ledger of `n` tasks with every status, dependencies in both directions and replacements; the same for a seed. */
function generated(n, seed) {
  let state = seed;
  const next = (below) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor(state / 65536) % below; // the low bits of this generator repeat too soon
  };
  const statuses = ['done', 'done', 'done', 'todo', 'todo', 'in_progress', 'auto_verified', 'awaiting_manual_acceptance', 'cancelled', 'superseded'];
  const tasks = [];
  for (let i = 0; i < n; i += 1) {
    const status = statuses[next(statuses.length)];
    const dependencies = [];
    for (let k = next(3); k > 0; k -= 1) {
      const dep = `G${next(n + 8)}`; // may name itself, a later task or a task that is not there
      if (!dependencies.includes(dep)) dependencies.push(dep);
    }
    tasks.push(T(`G${i}`, status, {
      dependencies, priority: next(3), stage_gate: next(4) === 0,
      replacement_task_id: status === 'superseded' && next(4) ? `G${next(n + 4)}` : null,
    }));
  }
  return norm(tasks);
}

describe('the index', () => {
  const cases = [
    ['a range with replacements, gates and an outside dependency', CROSS, codex.taskRange(CROSS, 'T9', 'T6').map((t) => t.id)],
    ['a replacement cycle', CYCLE, ['X']],
    ['a missing dependency and a missing replacement', MISSING, ['A', 'B', 'C']],
    ['the end of a long chain', CHAIN, ['T300']],
    ['the whole chain', CHAIN, CHAIN.map((t) => t.id)],
  ];
  for (const seed of [1, 7, 20261214]) {
    const tasks = generated(60, seed);
    cases.push([`a generated ledger (seed ${seed}), a range`, tasks, tasks.slice(20, 45).map((t) => t.id)]);
    cases.push([`a generated ledger (seed ${seed}), every open task`, tasks, tasks.filter((t) => !['done', 'cancelled', 'superseded'].includes(t.status)).map((t) => t.id)]);
    cases.push([`a generated ledger (seed ${seed}), three tasks named out of order`, tasks, ['G41', 'G3', 'G17']]);
  }

  for (const [name, tasks, ids] of cases) {
    test(`rows are those of taskIndex in codex-read.md: ${name}`, () => {
      assert.deepEqual(indexRows(tasks, ids), plain(codex.taskIndex(tasks, ids)));
    });

    test(`what is ready can be told from the rows alone: ${name}`, () => {
      for (const awaitingBlocks of [true, false]) {
        const view = indexView(tasks, ids, { awaitingBlocks });
        const inScope = (list) => readyTasks(list, { awaitingBlocks }).map((t) => t.id).filter((id) => ids.includes(id));
        assert.deepEqual(view.ready, inScope(tasks));
        assert.deepEqual(view.ready, inScope(fromRows(view.rows)));
        assert.deepEqual(view.scope, tasks.filter((t) => ids.includes(t.id)).map((t) => t.id));
      }
    });
  }

  test('the generated ledgers do exercise the rules', () => {
    const tasks = generated(60, 7);
    const all = indexView(tasks, tasks.map((t) => t.id));
    assert.ok(all.ready.length > 0, 'something is ready');
    assert.ok(all.missing.length > 0, 'a dependency is missing');
    assert.ok(tasks.some((t) => t.status === 'superseded' && t.replacement_task_id), 'a task is replaced');
    assert.notDeepEqual(all.ready, indexView(tasks, tasks.map((t) => t.id), { awaitingBlocks: false }).ready);
  });

  test('the known answers: priority first, ties in ledger order, a gate holds back, a cancelled dependency never passes', () => {
    const ids = codex.taskRange(CROSS, 'T9', 'T6').map((t) => t.id);
    assert.deepEqual(indexView(CROSS, ids).ready, ['T9', 'T1']);
    assert.deepEqual(indexView(CROSS, ids, { awaitingBlocks: false }).ready, ['T3', 'T9', 'T1']);
    assert.deepEqual(indexView(CYCLE, ['X']).ready, []);
    assert.deepEqual(indexView(MISSING, ['A', 'B', 'C']).ready, ['B']);
    assert.deepEqual(indexView(MISSING, ['A', 'B', 'C']).missing, [{ task: 'A', dependency: 'missing' }]);
    assert.deepEqual(indexRows(CHAIN, ['T300']).map((r) => r[0]), ['T299', 'T300']);
  });

  test('a task that is not there or a task id held twice is an error, never a guess', () => {
    assert.throws(() => indexRows(CROSS, ['T1', 'nope']), (e) => e instanceof LedgerViewError && /no task nope/.test(e.message));
    assert.throws(() => indexRows([...CYCLE, CYCLE[0]], ['X']), (e) => e instanceof LedgerViewError && /more than once: X/.test(e.message));
    assert.throws(() => codex.taskIndex(CROSS, ['T1', 'nope']), /Missing requested task/);
  });

  test('the command prints one short line a task and the ready ones; notes never leave the ledger', async () => {
    const history = Array.from({ length: 300 }, (_, i) => T(`H${i}`, 'done', { notes: 'secret-note '.repeat(170) }));
    const dir = project([...history, ...CROSS.map((t) => ({ ...t, notes: 'secret-note '.repeat(170) }))]);
    const r = await ledger(dir, 'index', '--range', 'T9..T6');
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, '');
    assert.deepEqual(r.out.trimEnd().split('\n'), [
      'scope: 6 task(s); 7 more listed as dependencies or replacements',
      'old superseded deps=- prio=0 gate=no repl=newer [dep only]',
      'newer superseded deps=- prio=0 gate=no repl=done [dep only]',
      'done done deps=- prio=0 gate=no [dep only]',
      'cancelled cancelled deps=- prio=0 gate=no [dep only]',
      'review awaiting_manual_acceptance deps=- prio=0 gate=no [dep only]',
      'gate awaiting_manual_acceptance deps=- prio=0 gate=yes [dep only]',
      'outside todo deps=- prio=100 gate=no [dep only]',
      'T9 todo deps=old prio=0 gate=no',
      'T1 todo deps=- prio=0 gate=no',
      'T3 todo deps=review prio=5 gate=no',
      'T4 todo deps=gate prio=8 gate=no',
      'T5 todo deps=cancelled prio=0 gate=no',
      'T6 todo deps=outside prio=0 gate=no',
      'ready: T9, T1',
    ]);
    assert.ok(Buffer.byteLength(r.out) < 2000, `${Buffer.byteLength(r.out)} bytes`);
    assert.doesNotMatch(r.out, /secret-note/);
    assert.ok(fs.statSync(path.join(stateDir(dir), 'tasks.json')).size > 600000, 'the ledger itself is long');

    const pass = await ledger(dir, 'index', '--range', 'T9..T6', '--awaiting-pass');
    assert.match(pass.out, /^ready: T3, T9, T1$/m);
    const json = await ledger(dir, 'index', '--range', 'T9..T6', '--json');
    assert.deepEqual(JSON.parse(json.out), indexView(norm(JSON.parse(fs.readFileSync(path.join(stateDir(dir), 'tasks.json'), 'utf8')).tasks), ['T9', 'T1', 'T3', 'T4', 'T5', 'T6']));
  });

  test('--ids names tasks, --open and no scope take every open task, a missing dependency is said', async () => {
    const dir = project(MISSING);
    const named = await ledger(dir, 'index', '--ids', 'C, A');
    assert.equal(named.code, 0, named.err);
    assert.deepEqual(named.out.trimEnd().split('\n'), [
      'scope: 2 task(s); 1 more listed as dependencies or replacements',
      'A todo deps=missing prio=0 gate=no',
      'C todo deps=D prio=0 gate=no',
      'D superseded deps=- prio=0 gate=no repl=gone [dep only]',
      'missing: A names missing, which is not in the ledger',
      'ready: none',
    ]);
    const open = await ledger(dir, 'index', '--open');
    const bare = await ledger(dir, 'index');
    assert.equal(open.out, bare.out);
    assert.match(open.out, /^scope: 3 task\(s\); 1 more/);
    assert.match(open.out, /^ready: B$/m);
    const unknown = await ledger(dir, 'index', '--ids', 'A,nope');
    assert.equal(unknown.code, 1);
    assert.equal(unknown.out, '');
    assert.match(unknown.err, /no task nope in the ledger/);
  });
});

describe('a range', () => {
  const tasks = norm([
    T('T2', 'done'), T('T10', 'cancelled'), T('T3.1', 'awaiting_manual_acceptance', { stage_gate: true }),
    T('T3.5', 'todo'), T('a', 'todo'), T('b..c', 'todo'), T('a..b', 'todo'), T('c', 'todo'),
  ]);

  test('runs in ledger order, closed tasks included, both ends included', () => {
    assert.deepEqual(taskRange(tasks, 'T2', 'T3.1').map((t) => t.id), ['T2', 'T10', 'T3.1']);
    assert.deepEqual(taskRange(tasks, 'T10', 'T10').map((t) => t.id), ['T10']);
    assert.deepEqual(taskRange(tasks, 'T2', 'T3.1'), plain(codex.taskRange(tasks, 'T2', 'T3.1')));
    for (const [first, last, why] of [['bad', 'T3.1', /no task bad/], ['T2', 'bad', /no task bad/], ['T3.1', 'T2', /T2 comes before T3\.1/]]) {
      assert.throws(() => taskRange(tasks, first, last), (e) => e instanceof LedgerViewError && why.test(e.message));
      assert.throws(() => codex.taskRange(tasks, first, last), /endpoints/);
    }
  });

  test('an id may hold dots; a text that reads two ways is refused', () => {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    assert.deepEqual(splitRange('T2..T10', byId), ['T2', 'T10']);
    assert.deepEqual(splitRange('T3.1..T3.5', byId), ['T3.1', 'T3.5']);
    assert.deepEqual(splitRange('a..b..T3.5', byId), ['a..b', 'T3.5']);
    assert.throws(() => splitRange('a..b..c', byId), /more than one way/);
    assert.throws(() => splitRange('T2..nope', byId), /no task nope in the ledger/);
    assert.throws(() => splitRange('x..y', byId), /no task x and no task y/);
    assert.throws(() => splitRange('x..y..z', byId), /no reading of it names two tasks/);
    for (const text of ['T2', 'T2..', '..T2', '..']) assert.throws(() => splitRange(text, byId), /a range is <first>\.\.<last>/);
  });

  test('the command: id, status and gate a line; an end that is not there prints no task', async () => {
    const dir = project(tasks);
    const r = await ledger(dir, 'range', 'T2..T3.5');
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, 'T2 done gate=no\nT10 cancelled gate=no\nT3.1 awaiting_manual_acceptance gate=yes\nT3.5 todo gate=no\n');
    assert.deepEqual(JSON.parse((await ledger(dir, 'range', 'T10..T3.1', '--json')).out), [
      { id: 'T10', status: 'cancelled', stage_gate: false }, { id: 'T3.1', status: 'awaiting_manual_acceptance', stage_gate: true },
    ]);
    for (const [text, why] of [['T2..T99', /no task T99/], ['T3.5..T2', /T2 comes before T3\.5/], ['a..b..c', /more than one way/]]) {
      const bad = await ledger(dir, 'range', text);
      assert.equal(bad.code, 1, text);
      assert.equal(bad.out, '', text);
      assert.match(bad.err, why);
    }
    const indexed = await ledger(dir, 'index', '--range', 'T3.5..T2');
    assert.equal(indexed.code, 1);
    assert.equal(indexed.out, '');
  });
});

describe('the brief', () => {
  const awaiting = Array.from({ length: 7 }, (_, i) => T(`W${i}`, 'awaiting_manual_acceptance',
    { stage_gate: i === 1, review_checklist: [`check ${i}`], notes: 'history that stays in the ledger' }));
  const tasks = norm([
    T('D1', 'done'), T('D2', 'done'), T('X1', 'cancelled'), T('S1', 'superseded', { replacement_task_id: 'D1' }),
    ...awaiting,
    T('P1', 'in_progress', { title: 'the one in hand', notes: '受阻：old reason\nfixed since\n受阻：waits for the owner to close a window\nmore text' }),
    T('P2', 'in_progress'),
    T('N1', 'todo', { dependencies: ['P1', 'W0', 'nowhere'] }),
    T('N2', 'todo', { dependencies: ['W1'], priority: 9 }),
    T('N3', 'todo', { dependencies: ['S1'], title: 'the next one' }),
    T('N4', 'todo', { dependencies: ['X1'] }),
  ]);
  const logs = [
    move('D1', 'in_progress', 100), move('D1', 'auto_verified', 400), move('D1', 'done', 401),
    move('D2', 'in_progress', 500), move('D2', 'auto_verified', 1100), move('D2', 'done', 1101),
    move('W0', 'in_progress', 1200), move('W0', 'auto_verified', 2100), move('W0', 'awaiting_manual_acceptance', 2101),
    move('P1', 'in_progress', 3000),
    { timestamp: new Date(3500 * 1000).toISOString(), type: 'note', kind: 'note', task_id: 'P1', message: 'not a status change' },
  ];

  test('counts, what is in hand, blocked, waiting, awaiting, next and the estimate', () => {
    const b = briefOf(tasks, logs);
    assert.equal(b.total, tasks.length);
    assert.deepEqual(b.counts, { done: 2, cancelled: 1, superseded: 1, awaiting_manual_acceptance: 7, in_progress: 2, todo: 4 });
    assert.deepEqual(b.in_progress, { shown: [{ id: 'P1', title: 'the one in hand' }, { id: 'P2', title: 'task P2' }], more: 0 });
    assert.deepEqual(b.blocked, { shown: [{ id: 'P1', status: 'in_progress', reason: 'waits for the owner to close a window' }], more: 0 });
    assert.equal(b.awaiting.shown.length, BRIEF_LIMIT);
    assert.equal(b.awaiting.more, 2);
    assert.deepEqual(b.awaiting.shown[1], { id: 'W1', title: 'task W1', stage_gate: true, review_checklist: ['check 1'] });
    assert.deepEqual(b.waiting.shown, [
      { id: 'N1', title: 'task N1', on: [{ id: 'P1', status: 'in_progress' }, { id: 'W0', status: 'awaiting_manual_acceptance' }, { id: 'nowhere', status: 'missing' }] },
      { id: 'N2', title: 'task N2', on: [{ id: 'W1', status: 'awaiting_manual_acceptance' }] },
      { id: 'N4', title: 'task N4', on: [{ id: 'X1', status: 'cancelled' }] },
    ]);
    assert.deepEqual(b.next, { id: 'N3', title: 'the next one' });
    assert.equal(b.remaining, 6);
    assert.deepEqual(b.timing, { count: 3, medianMs: 600000 });
    assert.doesNotMatch(JSON.stringify(b), /history that stays|old reason|more text/);

    const pass = briefOf(tasks, logs, { awaitingBlocks: false });
    assert.deepEqual(pass.waiting.shown.map((t) => [t.id, t.on.map((d) => d.id)]), [['N1', ['P1', 'nowhere']], ['N2', ['W1']], ['N4', ['X1']]]);
  });

  test('the estimate pairs like timing in codex-read.md and needs three finished tasks', () => {
    const events = [move('A', 'auto_verified', 1), move('A', 'in_progress', 2), move('B', 'in_progress', 3), move('A', 'auto_verified', 6),
      move('B', 'auto_verified', 9), move('A', 'in_progress', 11), move('A', 'auto_verified', 19), move('C', 'in_progress', 22),
      move('C', 'auto_verified', 32), move('D', 'in_progress', 40), move('E', 'in_progress', 50), move('E', 'done', 55)];
    for (let n = 0; n <= events.length; n += 1) {
      const some = events.slice(0, n);
      const shuffled = [...some.slice(n >> 1), ...some.slice(0, n >> 1)]; // the order in the file does not matter
      assert.deepEqual(timing(shuffled), plain(codex.timing([...some].reverse())), `${n} events`);
    }
    assert.deepEqual(timing(events.slice(0, 5)), { count: 2, medianMs: null });
    assert.deepEqual(timing(events.slice(0, 7)), { count: 3, medianMs: 6000 });
    assert.deepEqual(timing(events), { count: 4, medianMs: 7000 });
    assert.deepEqual(timing([]), { count: 0, medianMs: null });
  });

  test('the estimate looks back over the newest status changes only, as project-status does', () => {
    const many = [];
    for (let i = 0; i < 40; i += 1) many.push(move(`T${i}`, 'in_progress', i * 100), move(`T${i}`, 'auto_verified', i * 100 + 10 + i));
    assert.equal(many.length, 80);
    assert.deepEqual(timing(many), plain(codex.timing([...many].reverse().slice(0, TIMING_WINDOW))));
    assert.equal(timing(many).count, TIMING_WINDOW / 2);
    assert.equal(timing(many, 4).count, 2);
  });

  test('the command prints one screen: five tasks a section at most, the rest as a count', async () => {
    const dir = project(tasks, logs, { 'project.json': JSON.stringify({ name: 'Demo project' }) });
    const r = await ledger(dir, 'brief');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trimEnd().split('\n'), [
      'Demo project: 17 task(s): done 2, in_progress 2, awaiting_manual_acceptance 7, todo 4, cancelled 1, superseded 1',
      'in progress (2):',
      '  P1 the one in hand',
      '  P2 task P2',
      'blocked (1):',
      '  P1 (in_progress) waits for the owner to close a window',
      'waiting (3):',
      '  N1 task N1: on P1 (in_progress), W0 (awaiting_manual_acceptance), nowhere (missing)',
      '  N2 task N2: on W1 (awaiting_manual_acceptance)',
      '  N4 task N4: on X1 (cancelled)',
      'awaiting acceptance (7):',
      '  W0 task W0 gate=no', '    - check 0',
      '  W1 task W1 gate=yes', '    - check 1',
      '  W2 task W2 gate=no', '    - check 2',
      '  W3 task W3 gate=no', '    - check 3',
      '  W4 task W4 gate=no', '    - check 4',
      '  and 2 more',
      'next ready: N3 the next one',
      'estimate: median 10 min from in_progress to auto_verified over 3 task(s); 6 task(s) todo or in progress, about 60 min',
    ]);
    assert.deepEqual(JSON.parse((await ledger(dir, 'brief', '--json')).out), plain(briefOf(tasks, logs)));
  });

  test('an empty ledger, no logs and no project file still give a brief', async () => {
    const dir = project([]);
    const r = await ledger(dir, 'brief');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trimEnd().split('\n'), [
      `${path.basename(dir)}: 0 task(s): none`,
      'next ready: none',
      `estimate: not enough samples (0 finished task(s) in the last ${TIMING_WINDOW} status changes; 3 are needed); 0 task(s) todo or in progress`,
    ]);
    assert.equal((await ledger(dir, 'index')).out, 'scope: 0 task(s); 0 more listed as dependencies or replacements\nready: none\n');
  });
});

describe('the command as a whole', () => {
  test('it writes nothing: the project folder is the same after every view', async () => {
    const dir = project(CROSS, [move('T1', 'in_progress', 10)], { 'project.json': '{"name":"p"}', 'focus.json': '{}' });
    const before = snapshot(dir);
    for (const args of [['index'], ['index', '--range', 'T9..T6'], ['index', '--ids', 'T1', '--json'], ['range', 'old..T6'], ['brief'],
      ['brief', '--awaiting-pass', '--json'], ['range', 'T6..old'], ['index', '--ids', 'nope'], ['nonsense']]) {
      await ledger(dir, ...args);
    }
    assert.deepEqual(snapshot(dir), before);
    assert.deepEqual(Object.keys(before).sort(), ['focus.json', 'logs.json', 'project.json', 'tasks.json'].map((f) => path.join('.claude', 'state', f)));
  });

  test('help exits 0; a usage error exits 2 with the usage on stderr and nothing on stdout', async () => {
    const dir = project(CROSS);
    for (const args of [['--help'], [dir, 'index', '--help'], ['-h']]) {
      const r = await ledger(...args);
      assert.equal(r.code, 0);
      assert.match(r.out, /^Usage: node scripts\/autoskills\.mjs ledger <project dir> <view>/);
      assert.equal(r.err, '');
    }
    for (const [args, why] of [
      [[], /no project dir/], [[dir], /no view/], [[dir, 'everything'], /no view "everything"/],
      [[dir, 'index', '--range', 'T9..T6', '--open'], /choose one of --range, --ids and --open/],
      [[dir, 'index', 'T9..T6'], /index takes no further word/], [[dir, 'index', '--ids', ' , '], /--ids needs at least one/],
      [[dir, 'index', '--range', 'T9'], /a range is <first>\.\.<last>/], [[dir, 'index', '--frobnicate'], /frobnicate/],
      [[dir, 'range'], /range takes one/], [[dir, 'range', 'T9..T6', 'T1..T3'], /range takes one/],
      [[dir, 'range', 'T9..T6', '--ids', 'T1'], /--ids belongs to the index view/],
      [[dir, 'range', 'T9..T6', '--awaiting-pass'], /--awaiting-pass belongs to the index and brief views/],
      [[dir, 'brief', 'now'], /brief takes no further word/], [[dir, 'brief', '--open'], /--open belongs to the index view/],
    ]) {
      const r = await ledger(...args);
      assert.equal(r.code, 2, args.join(' '));
      assert.equal(r.out, '', args.join(' '));
      assert.match(r.err, why);
      assert.match(r.err, /Usage: node scripts\/autoskills\.mjs ledger/);
    }
  });

  test('no ledger, a ledger that cannot be read and a task id held twice exit 1', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'autoskills-ledger-'));
    temps.push(empty);
    const none = await ledger(empty, 'brief');
    assert.equal(none.code, 1);
    assert.match(none.err, /no ledger in /);
    const gone = await ledger(path.join(empty, 'not-there'), 'index');
    assert.equal(gone.code, 1);

    const broken = project([]);
    fs.writeFileSync(path.join(stateDir(broken), 'tasks.json'), '{ "tasks": [');
    const unreadable = await ledger(broken, 'index');
    assert.equal(unreadable.code, 1);
    assert.equal(unreadable.out, '');
    assert.match(unreadable.err, /tasks\.json/);
    fs.writeFileSync(path.join(stateDir(broken), 'tasks.json'), '{ "tasks": {} }');
    assert.equal((await ledger(broken, 'brief')).code, 1);

    const twice = project([T('A'), T('B'), T('A', 'done')]);
    for (const args of [['index'], ['range', 'A..B'], ['brief']]) {
      const r = await ledger(twice, ...args);
      assert.equal(r.code, 1, args.join(' '));
      assert.equal(r.out, '', args.join(' '));
      assert.match(r.err, /more than once: A/);
    }
  });

  test('a damaged task or log file exits 1 with one line that says why, never a stack trace', async () => {
    const damaged = [
      [project([T('A'), null]), /^autoskills ledger: tasks\.json: entry 2 of tasks is not an object\n$/],
      [project([T('A'), T('B', 'awaiting_manual_acceptance', { review_checklist: 'look' })]), /^autoskills ledger: tasks\.json: task B: review_checklist must be a list\n$/],
      // Read as "no dependencies", B would be named as ready although A is not done.
      [project([T('A'), T('B', 'todo', { dependencies: 'A' })]), /^autoskills ledger: tasks\.json: task B: dependencies must be a list of task ids\n$/],
      [project([T('A'), T('B')], undefined, { 'logs.json': '{"logs":{}}' }), /^autoskills ledger: logs\.json: the top level must be \{ logs: \[\.\.\.\] \}\n$/],
    ];
    for (const [dir, why] of damaged) {
      for (const args of [['index'], ['range', 'A..B'], ['brief']]) {
        const r = await ledger(dir, ...args);
        const label = `${why} ${args.join(' ')}`;
        assert.equal(r.code, 1, label);
        assert.equal(r.out, '', label);
        assert.match(r.err, why, label);
        assert.doesNotMatch(r.err, /TypeError|\n\s+at /, label);
      }
    }
  });
});
