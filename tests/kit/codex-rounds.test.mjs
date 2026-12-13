// Exercise the skill examples with deterministic tool replies, without starting
// a model, changing the project ledger or running a verification subprocess.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../../skills/' + file, import.meta.url), 'utf8');
const page = read('project-next/codex-batch.md');
const code = [...page.matchAll(/^```js\r?\n([\s\S]*?)^```/gm)].map(match => match[1]).join('\n');

function example(tools = {}) {
  return runInNewContext(code + '\n({ verifyInOrder, finishVerified })', { tools });
}

test('the plain request is routed to execution and recovery hands the snapshot back', () => {
  const next = read('project-next/SKILL.md');
  const resume = read('project-resume/SKILL.md');
  assert.match(next, /^description: .*自动完成这个项目剩下的所有任务/m);
  assert.match(next, /codex-batch\.md/);
  assert.match(next, /auto_verified.*project-resume/);
  assert.match(resume, /^description: .*project-next/m);
  assert.match(resume, /已恢复的任务直接进入/);
});

test('direct execution checks the driver before task lookup and limits recovery to the request', () => {
  const entry = read('project-next/SKILL.md').split('## 循环')[0];
  assert.match(entry, /除驱动发起的“这是无人值守的运行”会话外，查任务前先按 project-resume 第 2 步核对主检出的锁/);
  assert.match(entry, /True.*Unknown.*只读并停止执行.*核对运行报告/);
  assert.match(read('project-resume/SKILL.md'), /## 3\. 接着做\r?\n- 只恢复本轮范围内的任务/);
});

test('one invocation waits for the real exit, records each chunk and keeps commands separate', async () => {
  const seen = [];
  const commands = ['node --test "a test.mjs"', 'git diff --check'];
  const pending = [{ session_id: 7, output: 'more' }, { exit_code: 0, output: 'last' }];
  const { verifyInOrder } = example({
    async exec_command({ cmd, workdir }) {
      assert.equal(workdir, 'repo');
      seen.push(cmd);
      if (cmd === commands[0]) return { session_id: 7, output: 'start' };
      assert.equal(pending.length, 0);
      return { exit_code: 0, output: 'diff' };
    },
    async write_stdin({ session_id, chars }) {
      assert.equal(session_id, 7);
      assert.equal(chars, '');
      return pending.shift();
    },
  });
  await verifyInOrder(commands, 'repo', (cmd, chunk) => seen.push(chunk.output));
  assert.deepEqual(seen, [commands[0], 'start', 'more', 'last', commands[1], 'diff']);
});

test('failure, lost exit code or log failure cannot start a second command', async () => {
  for (const result of [{ exit_code: 1 }, {}, { exit_code: 0 }]) {
    const calls = [];
    const { verifyInOrder } = example({
      async exec_command({ cmd }) { calls.push(cmd); return { session_id: 3 }; },
      async write_stdin() { return result; },
    });
    await assert.rejects(verifyInOrder(['first', 'second'], 'repo', (cmd, chunk) => {
      if (chunk.exit_code === 0) throw Error('cannot save log');
    }), /verification evidence|cannot save log/);
    assert.deepEqual(calls, ['first']);
  }
});

test('missing commands and truncated evidence without a full log stop verification', async () => {
  const calls = [];
  const { verifyInOrder } = example({
    async exec_command({ cmd }) {
      calls.push(cmd);
      return { exit_code: 0, output: 'Warning: truncated output' };
    },
  });
  const record = (cmd, chunk) => {
    if (chunk.output.includes('truncated output')) throw Error('missing full log');
  };
  await assert.rejects(verifyInOrder([], 'repo', record), /Missing verification commands/);
  await assert.rejects(verifyInOrder(['first', 'second'], 'repo', record), /missing full log/);
  assert.deepEqual(calls, ['first']);
});

const task = { id: 'T1', status: 'in_progress', acceptance_mode: 'auto', stage_gate: false, notes: 'prior' };
const success = step => ({ content: [{ type: 'text', text: 'Task ' + step.id + ' updated to ' + step.status + '.' }] });

test('invalid commands anywhere in a batch stop before launching any process', async () => {
  const calls = [];
  const { verifyInOrder } = example({ exec_command(args) { calls.push(args); return { exit_code: 0 }; } });
  for (const list of [['first', '  '], ['first', null], ['first', 1], ['first', , 'last']]) {
    await assert.rejects(verifyInOrder(list, 'repo', () => {}), /Invalid verification/);
  }
  assert.deepEqual(calls, []);
});

test('a pause keeps a pending session and stops a partial transition without replay', async () => {
  const calls = [];
  const { verifyInOrder, finishVerified } = example({
    exec_command({ cmd }) { calls.push(cmd); return { session_id: 7 }; },
    write_stdin() { assert.fail('must not poll after pause'); },
  });
  const pause = async (step, session) => {
    if (session === 7 || step === 'done') throw Error('paused');
  };
  await assert.rejects(verifyInOrder([' first ', 'second'], 'repo',
    (_, chunk) => calls.push(chunk.session_id), pause), /paused/);
  await assert.rejects(finishVerified(task, 'proof', step => {
    calls.push(step.status);
    return success(step);
  }, pause), /paused/);
  assert.deepEqual(calls, [' first ', 7, 'auto_verified']);
});

test('ambiguous session result cannot start another command', async () => {
  const { verifyInOrder } = example({ exec_command() { return { session_id: 3, exit_code: 0 }; } });
  await assert.rejects(verifyInOrder(['one', 'two'], 'repo', () => {}), /Conflicting/);
});

test('persistent work retains the same recovery, lock, user feedback and stop boundaries', () => {
  const next = read('project-next/SKILL.md');
  assert.match(next, /\/goal 和持续模式走同一入口/);
  assert.match(next, /GPT-6\.3 Astra.*\/persistent.*沿用当前模型和权限/);
  assert.match(next, /上下文压缩后按 project-resume/);
  assert.match(page, /cell_id.*functions\.wait.*session_id.*write_stdin/);
  const resume = read('project-resume/SKILL.md');
  assert.match(resume.split('set_project_dir')[0], /无法确认旧调用.*停止写入/);
  for (const skill of ['plan', 'next', 'feedback', 'consult', 'quick']) {
    const entry = read('project-' + skill + '/SKILL.md').split('set_project_dir')[0];
    assert.match(entry, /核实旧调用/);
    if (skill === 'plan') assert.match(entry, /驱动锁.*只读并停止/);
  }
  assert.match(read('project-feedback/SKILL.md'), /用户已暂停时不续跑/);
  assert.match(read('project-feedback/SKILL.md'), /同一主检出.*实际展示.*另有 n 项.*请用户点名/);
  assert.match(read('project-plan/SKILL.md'), /确认后落盘\r?\n跨回合.*驱动锁和项目核对/);
  for (const skill of ['feedback', 'consult', 'quick']) {
    assert.match(read('project-' + skill + '/SKILL.md'), /切换项目时.*set_project_dir.*get_server_info/);
  }
});

test('normal completion appends evidence once and keeps each manual acceptance boundary', async () => {
  const { finishVerified } = example();
  for (const [mode, gate, target] of [
    ['auto', false, 'done'], ['manual', false, 'awaiting_manual_acceptance'],
    ['manual', true, 'awaiting_manual_acceptance'], ['milestone_manual', false, 'done'],
    ['milestone_manual', true, 'awaiting_manual_acceptance'],
  ]) {
    const writes = [];
    const item = { ...task, acceptance_mode: mode, stage_gate: gate };
    const result = await finishVerified(item, 'evidence', async step => {
      writes.push({ ...step });
      return success(step);
    });
    assert.equal(result, target);
    assert.deepEqual(writes, [
      { id: 'T1', status: 'auto_verified', notes: 'prior\nevidence' },
      { id: 'T1', status: target },
    ]);
  }
});

test('a rejected transition, ambiguous reply or transport error prevents further writes', async () => {
  const { finishVerified } = example();
  const ok = success({ id: 'T1', status: 'auto_verified' });
  for (const reply of [
    { content: [{ type: 'text', text: 'Error: invalid transition' }] }, { isError: true, ...ok },
    { content: [...ok.content, { type: 'text', text: 'Error: inconsistent reply' }] },
    { content: [{ ...ok.content[0], type: 'image' }] },
    { content: [] }, success({ id: 'T2', status: 'auto_verified' }), null,
  ]) {
    const writes = [];
    await assert.rejects(finishVerified(task, 'evidence', async step => {
      writes.push(step.status);
      if (!reply) throw Error('connection lost');
      return reply;
    }), error => reply ? error.cause === reply && /Recheck/.test(error.message) : /connection lost/.test(error.message));
    assert.deepEqual(writes, ['auto_verified']);
  }
});

test('partial completion cannot be replayed as a new transition or used to accept a task', async () => {
  const { finishVerified } = example();
  const writes = [];
  const update = async step => {
    writes.push(step.status);
    return writes.length === 1 ? success(step) : { content: [{ text: 'Error: write failed' }] };
  };
  await assert.rejects(finishVerified(task, 'evidence', update), /Recheck/);
  for (const status of ['auto_verified', 'awaiting_manual_acceptance', 'done', 'todo']) {
    await assert.rejects(finishVerified({ ...task, status }, 'retry', update), /Recheck/);
  }
  await assert.rejects(finishVerified(task, '', update), /Recheck/);
  await assert.rejects(finishVerified({ ...task, acceptance_mode: 'unknown' }, 'proof', update), /Recheck/);
  assert.deepEqual(writes, ['auto_verified', 'done']);
});
