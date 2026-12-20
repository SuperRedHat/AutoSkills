// The ledger command of scripts/autoskills.mjs: read-only views of a project's ledger, small enough to read in a
// session. A session whose tools hand every result to the model whole (Claude Code) cannot filter a full task list
// first, and on a long ledger the list no longer fits. These views do the filtering here.
//   ledgerCommand(args, io) => exit code     args: <project dir> <view> [options]
// It starts no session, calls no ledger server and writes nothing.
//
// The rows of `index` are those of taskIndex in skills/project-next/codex-read.md, which does the same inside a Codex
// tool call; the estimate of `brief` follows timing there. tests/kit/autoskills-ledger.test.mjs holds each pair
// against the other, so the two platforms pick tasks from the same view.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  readLedger, readyTasks, dependencySatisfied, hasLedger, stateDir, BLOCKED_MARKS, CLOSED, LedgerReadError,
} from '../ledger-read.mjs';

const USAGE = `Usage: node scripts/autoskills.mjs ledger <project dir> <view> [options]
  Read-only views of the project's ledger (.claude/state), short enough to read in a session.
  Starts no session, calls no ledger server, writes nothing.
Views:
  index            the tasks in scope, their direct dependencies and replacement chains, in ledger order:
                     <id> <status> deps=<ids|-> prio=<n> gate=<yes|no> [repl=<id>] [dep only]
                   then the tasks of the scope that are ready now, in the order to take them
    --range <first>..<last>   the tasks between the two in ledger order, both included
    --ids <a,b,c>             these tasks
    --open                    every task that is not done, cancelled or superseded (the default)
    --awaiting-pass           a task awaiting acceptance satisfies its dependents unless it is a stage gate
                              (for a project whose contract says so; this view cannot tell how far the
                              contract lets that go, so check the ready line against it)
  range <first>..<last>   every task between the two in ledger order, both included: <id> <status> gate=<yes|no>
  brief            counts by status, the tasks in progress, blocked, waiting and awaiting acceptance (5 each at
                   most), the next ready task and the time estimate
    --awaiting-pass           as above
Options:
  --json           one JSON document instead of lines
  --help           this text
Exit codes: 0 done, 1 failed (no ledger, unreadable ledger, a task id that is not there, a range that cannot be
read), 2 usage error.
`;

const VIEWS = ['index', 'range', 'brief'];
/** How many tasks a section of `brief` lists; the rest is a count. */
export const BRIEF_LIMIT = 5;
/** How many status changes the estimate looks back over (project-status reads the same window). */
export const TIMING_WINDOW = 50;

class UsageError extends Error {}
/** The ledger was read, and the view asked for cannot be given: exit 1. */
export class LedgerViewError extends Error {}

function tasksById(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (byId.size !== tasks.length) {
    const seen = new Set();
    const twice = new Set();
    for (const t of tasks) (seen.has(t.id) ? twice : seen).add(t.id);
    throw new LedgerViewError(`the ledger holds a task id more than once: ${[...twice].join(', ')}`);
  }
  return byId;
}

/**
 * The two ends of "<first>..<last>". A task id may hold dots (T3.1), so every ".." of the text is tried and the
 * reading whose two sides are task ids is taken.
 * @param {string} text
 * @param {Map<string, object>} byId
 * @returns {[string, string]}
 */
export function splitRange(text, byId) {
  const cuts = [];
  for (let i = text.indexOf('..'); i >= 0; i = text.indexOf('..', i + 1)) {
    const first = text.slice(0, i);
    const last = text.slice(i + 2);
    if (first && last) cuts.push([first, last]);
  }
  if (!cuts.length) throw new UsageError(`a range is <first>..<last>, got ${JSON.stringify(text)}`);
  const hits = cuts.filter(([first, last]) => byId.has(first) && byId.has(last));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new LedgerViewError(`the range ${text} can be read more than one way; name the tasks with --ids`);
  const [first, last] = cuts[0];
  const missing = [first, last].filter((id) => !byId.has(id));
  throw new LedgerViewError(cuts.length === 1
    ? `the range ${text}: no task ${missing.join(' and no task ')} in the ledger`
    : `the range ${text}: no reading of it names two tasks of the ledger`);
}

/** The tasks from `first` to `last` in ledger order, both included. */
export function taskRange(tasks, first, last) {
  const start = tasks.findIndex((t) => t.id === first);
  const end = tasks.findIndex((t) => t.id === last);
  if (start < 0) throw new LedgerViewError(`no task ${first} in the ledger`);
  if (end < 0) throw new LedgerViewError(`no task ${last} in the ledger`);
  if (end < start) throw new LedgerViewError(`${last} comes before ${first} in the ledger; a range runs in ledger order`);
  return tasks.slice(start, end + 1);
}

/**
 * The index rows of a scope, in ledger order: the tasks named, the direct dependencies of those that are todo, and
 * every replacement chain met on the way. A dependency outside the scope is listed, not followed further: a todo
 * there already says the dependency is not satisfied.
 * @returns {Array<[string, string, string[], number, boolean, string|null]>}
 *   id, status, dependencies, priority, stage_gate, replacement_task_id
 */
export function indexRows(tasks, ids) {
  const byId = tasksById(tasks);
  const scope = new Set(ids);
  for (const id of scope) if (!byId.has(id)) throw new LedgerViewError(`no task ${id} in the ledger`);
  const keep = new Set(scope);
  // A Set hands out the ids added while it is walked, so the chains are followed to their end.
  for (const id of keep) {
    const task = byId.get(id);
    if (!task) continue; // a dependency that is not in the ledger holds back only the tasks that name it
    if (task.status === 'superseded') {
      if (task.replacement_task_id) keep.add(task.replacement_task_id);
    } else if (scope.has(id) && task.status === 'todo') {
      for (const dep of task.dependencies) keep.add(dep);
    }
  }
  return tasks.filter((t) => keep.has(t.id))
    .map((t) => [t.id, t.status, t.dependencies, t.priority ?? 0, t.stage_gate, t.replacement_task_id]);
}

/** The index of a scope: its rows, which of them are the scope, what is ready, and dependencies that are missing. */
export function indexView(tasks, ids, { awaitingBlocks = true } = {}) {
  const rows = indexRows(tasks, ids);
  const scope = new Set(ids);
  const byId = tasksById(tasks);
  const ready = readyTasks(tasks, { awaitingBlocks }).filter((t) => scope.has(t.id)).map((t) => t.id);
  const missing = [];
  for (const id of scope) {
    const task = byId.get(id);
    if (task.status !== 'todo') continue;
    for (const dep of task.dependencies) if (!byId.has(dep)) missing.push({ task: id, dependency: dep });
  }
  return { scope: tasks.filter((t) => scope.has(t.id)).map((t) => t.id), rows, ready, missing };
}

/**
 * How long finished tasks took: for each task the time from its last move to in_progress to its move to
 * auto_verified, over the newest `window` status changes. Fewer than 3 pairs give no median.
 * @param {object[]} logs the ledger's log entries, in any order
 * @returns {{count: number, medianMs: number|null}}
 */
export function timing(logs, window = TIMING_WINDOW) {
  const events = logs
    .filter((l) => l && l.task_id && l.to_status && (l.type === 'task_status_change' || l.kind === 'task_transition'))
    .map((l) => ({ id: l.task_id, to: l.to_status, time: Date.parse(l.timestamp) }))
    .filter((e) => Number.isFinite(e.time))
    .sort((a, b) => a.time - b.time)
    .slice(-window);
  const started = new Map();
  const durations = [];
  for (const e of events) {
    if (e.to === 'in_progress') started.set(e.id, e.time);
    else if (e.to === 'auto_verified') {
      const elapsed = e.time - started.get(e.id);
      if (elapsed >= 0) durations.push(elapsed);
      started.delete(e.id);
    } else started.delete(e.id);
  }
  durations.sort((a, b) => a - b);
  const count = durations.length;
  const mid = Math.floor(count / 2);
  return { count, medianMs: count < 3 ? null : (durations[mid] + durations[count - 1 - mid]) / 2 };
}

/** The text after the last blocked mark of a note, to the end of its line. */
function blockedReason(notes) {
  let at = -1;
  let mark = '';
  for (const m of BLOCKED_MARKS) {
    const i = notes.lastIndexOf(m);
    if (i > at) { at = i; mark = m; }
  }
  if (at < 0) return null;
  const line = notes.slice(at + mark.length).split(/\r?\n/)[0].trim();
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

const capped = (list) => ({ shown: list.slice(0, BRIEF_LIMIT), more: Math.max(0, list.length - BRIEF_LIMIT) });

/** What a status question needs, and no notes beyond the reason a task is blocked. */
export function briefOf(tasks, logs, { awaitingBlocks = true } = {}) {
  const byId = tasksById(tasks);
  const counts = {};
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1;
  const open = tasks.filter((t) => !CLOSED.includes(t.status));
  const ready = readyTasks(tasks, { awaitingBlocks });
  const readyIds = new Set(ready.map((t) => t.id));
  const waiting = tasks.filter((t) => t.status === 'todo' && !readyIds.has(t.id)).map((t) => ({
    id: t.id,
    title: t.title,
    on: t.dependencies.filter((d) => !dependencySatisfied(byId, d, { awaitingBlocks }))
      .map((d) => ({ id: d, status: byId.get(d)?.status ?? 'missing' })),
  }));
  return {
    total: tasks.length,
    counts,
    in_progress: capped(tasks.filter((t) => t.status === 'in_progress').map((t) => ({ id: t.id, title: t.title }))),
    blocked: capped(open.map((t) => ({ id: t.id, status: t.status, reason: blockedReason(t.notes) })).filter((b) => b.reason !== null)),
    awaiting: capped(tasks.filter((t) => t.status === 'awaiting_manual_acceptance')
      .map((t) => ({ id: t.id, title: t.title, stage_gate: t.stage_gate, review_checklist: t.review_checklist }))),
    waiting: capped(waiting),
    next: ready.length ? { id: ready[0].id, title: ready[0].title } : null,
    remaining: tasks.filter((t) => t.status === 'todo' || t.status === 'in_progress').length,
    timing: timing(logs),
  };
}

// ---------- text ----------

const yesNo = (v) => (v ? 'yes' : 'no');

function indexText(view) {
  const scope = new Set(view.scope);
  const lines = [`scope: ${view.scope.length} task(s); ${view.rows.length - view.scope.length} more listed as dependencies or replacements`];
  for (const [id, status, deps, priority, gate, replacement] of view.rows) {
    lines.push(`${id} ${status} deps=${deps.length ? deps.join(',') : '-'} prio=${priority} gate=${yesNo(gate)}`
      + `${replacement ? ` repl=${replacement}` : ''}${scope.has(id) ? '' : ' [dep only]'}`);
  }
  for (const m of view.missing) lines.push(`missing: ${m.task} names ${m.dependency}, which is not in the ledger`);
  lines.push(`ready: ${view.ready.length ? view.ready.join(', ') : 'none'}`);
  return lines.join('\n');
}

const minutes = (ms) => `${Math.round(ms / 60000)} min`;

function briefText(name, b) {
  const order = ['done', 'in_progress', 'auto_verified', 'awaiting_manual_acceptance', 'todo', 'cancelled', 'superseded'];
  const statuses = [...order.filter((s) => b.counts[s]), ...Object.keys(b.counts).filter((s) => !order.includes(s)).sort()];
  const lines = [`${name}: ${b.total} task(s): ${statuses.map((s) => `${s} ${b.counts[s]}`).join(', ') || 'none'}`];
  const section = (title, part, line) => {
    const count = part.shown.length + part.more;
    if (!count) return;
    lines.push(`${title} (${count}):`);
    for (const item of part.shown) lines.push(...[].concat(line(item)));
    if (part.more) lines.push(`  and ${part.more} more`);
  };
  section('in progress', b.in_progress, (t) => `  ${t.id} ${t.title}`);
  section('blocked', b.blocked, (t) => `  ${t.id} (${t.status}) ${t.reason}`);
  section('waiting', b.waiting, (t) => `  ${t.id} ${t.title}: on ${t.on.map((d) => `${d.id} (${d.status})`).join(', ') || 'nothing that is listed'}`);
  section('awaiting acceptance', b.awaiting, (t) => [
    `  ${t.id} ${t.title} gate=${yesNo(t.stage_gate)}`,
    ...t.review_checklist.map((c) => `    - ${c}`),
  ]);
  lines.push(`next ready: ${b.next ? `${b.next.id} ${b.next.title}` : 'none'}`);
  lines.push(b.timing.medianMs === null
    ? `estimate: not enough samples (${b.timing.count} finished task(s) in the last ${TIMING_WINDOW} status changes; 3 are needed); ${b.remaining} task(s) todo or in progress`
    : `estimate: median ${minutes(b.timing.medianMs)} from in_progress to auto_verified over ${b.timing.count} task(s); `
      + `${b.remaining} task(s) todo or in progress, about ${minutes(b.timing.medianMs * b.remaining)}`);
  return lines.join('\n');
}

// ---------- command ----------

function projectName(project) {
  try {
    const text = fs.readFileSync(path.join(stateDir(project), 'project.json'), 'utf8');
    const name = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  } catch { /* the folder name will do */ }
  return path.basename(project);
}

function parse(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        range: { type: 'string' }, ids: { type: 'string' }, open: { type: 'boolean' },
        'awaiting-pass': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (err) {
    throw new UsageError(err.message);
  }
  return parsed;
}

export async function ledgerCommand(args, io) {
  let opts;
  let words;
  try {
    ({ values: opts, positionals: words } = parse(args));
    if (opts.help) {
      io.stdout.write(USAGE);
      return 0;
    }
    const [project, view, ...rest] = words;
    if (!project) throw new UsageError('no project dir');
    if (!view) throw new UsageError(`no view; choose one of ${VIEWS.join(', ')}`);
    if (!VIEWS.includes(view)) throw new UsageError(`no view "${view}"; choose one of ${VIEWS.join(', ')}`);
    const scopes = ['range', 'ids', 'open'].filter((k) => opts[k] !== undefined);
    if (view === 'index') {
      if (rest.length) throw new UsageError(`index takes no further word, got ${rest.join(' ')}`);
      if (scopes.length > 1) throw new UsageError(`choose one of --range, --ids and --open, got ${scopes.map((k) => `--${k}`).join(' and ')}`);
    } else {
      if (scopes.length) throw new UsageError(`--${scopes[0]} belongs to the index view`);
      if (view === 'range' && rest.length !== 1) throw new UsageError('range takes one <first>..<last>');
      if (view === 'brief' && rest.length) throw new UsageError(`brief takes no further word, got ${rest.join(' ')}`);
      if (view === 'range' && opts['awaiting-pass']) throw new UsageError('--awaiting-pass belongs to the index and brief views');
    }

    const dir = path.resolve(project);
    if (!fs.existsSync(dir) || !hasLedger(dir)) {
      io.stderr.write(`autoskills ledger: no ledger in ${dir} (expected .claude/state/tasks.json)\n`);
      return 1;
    }
    const { tasks, logs } = readLedger(dir);
    const awaitingBlocks = !opts['awaiting-pass'];
    let doc;
    let text;
    if (view === 'range') {
      const [first, last] = splitRange(rest[0], tasksById(tasks));
      doc = taskRange(tasks, first, last).map((t) => ({ id: t.id, status: t.status, stage_gate: t.stage_gate }));
      text = doc.map((t) => `${t.id} ${t.status} gate=${yesNo(t.stage_gate)}`).join('\n');
    } else if (view === 'index') {
      let ids;
      if (opts.range !== undefined) {
        const [first, last] = splitRange(opts.range, tasksById(tasks));
        ids = taskRange(tasks, first, last).map((t) => t.id);
      } else if (opts.ids !== undefined) {
        ids = opts.ids.split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) throw new UsageError('--ids needs at least one task id');
      } else {
        ids = tasks.filter((t) => !CLOSED.includes(t.status)).map((t) => t.id);
      }
      doc = indexView(tasks, ids, { awaitingBlocks });
      text = indexText(doc);
    } else {
      doc = briefOf(tasks, logs, { awaitingBlocks });
      text = briefText(projectName(dir), doc);
    }
    io.stdout.write(opts.json ? `${JSON.stringify(doc)}\n` : `${text}\n`);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr.write(`autoskills ledger: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    if (err instanceof LedgerViewError || err instanceof LedgerReadError) {
      io.stderr.write(`autoskills ledger: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}
