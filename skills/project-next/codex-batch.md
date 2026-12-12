# Codex 连续执行工具步骤

只取需要的片段，适用于支持一次调用内多次等待工具的客户端。判断、审查和授权仍由原流程处理。每次写入先确认主检出、主线程身份、范围及本轮仍允许执行。暂停、权限拒绝、控制器错误或预算到期时按契约收尾。以下是 JavaScript 调用示例，不需要安装命令。

## 验证

传入已核对的原命令数组和检出根目录。`record(command, chunk)` 按原顺序收集每段输出，完整长日志在执行端保留。输出截断且没有完整日志、记录失败或触发停点时，回调必须抛错，保留未退出的会话号。使用合适的 shell，轮询沿用原会话，不重启命令。每条最终都要报告命令、实际退出码和日志位置。

```js
async function verifyInOrder(commands, workdir, record) {
  if (!Array.isArray(commands) || !commands.length) throw Error('Missing verification commands');
  for (const command of commands) {
    let chunk = await tools.exec_command({ cmd: command, workdir, yield_time_ms: 10000 });
    await record(command, chunk);
    while (chunk.session_id != null) {
      chunk = await tools.write_stdin({
        session_id: chunk.session_id, chars: '', yield_time_ms: 30000
      });
      await record(command, chunk);
    }
    if (chunk.exit_code !== 0) throw Error('Check verification evidence: ' + command);
  }
}
```

## 验证、审查、提交均已核实后的记账

仅用于正常的 in_progress 收尾。先用 `get_task_by_id` 读最新任务，核对状态、依赖、验收字段和原始要求仍与验证时一致。将该任务、实际证据摘要和调用 `update_task_status` 的函数传入。回调返回 1.5.1 的 MCP 原始结果。写入按顺序进行，纯状态迁移不再传 notes。

```js
async function finishVerified(task, evidence, update) {
  const { id, status, stage_gate: gate } = task;
  const mode = task.acceptance_mode;
  if (status !== 'in_progress' || !id || !evidence.trim() ||
      !['auto', 'manual', 'milestone_manual'].includes(mode) ||
      typeof gate !== 'boolean') throw Error('Recheck task and evidence');
  const manual = mode === 'manual' || (mode === 'milestone_manual' && gate);
  const target = manual ? 'awaiting_manual_acceptance' : 'done';
  const notes = task.notes ? task.notes + '\n' + evidence : evidence;
  for (const step of [{ id, status: 'auto_verified', notes }, { id, status: target }]) {
    const reply = await update(step);
    const expected = 'Task ' + id + ' updated to ' + step.status + '.';
    if (reply?.isError || !Array.isArray(reply?.content) || reply.content.length !== 1 ||
        reply.content[0]?.type !== 'text' || reply.content[0].text !== expected) {
      throw Error('Recheck ' + id + ' after ' + step.status, { cause: reply });
    }
  }
  return target;
}
```

异常时保留错误和已成功的步骤，读回真实状态。已到 auto_verified 时按 project-resume 复验，已到待验收时只列清单，禁止重放整批。成功后仍需核对停点和范围，再选下一项。
