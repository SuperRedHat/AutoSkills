# Codex 连续执行工具步骤

只取需要的片段，适用于支持一次调用内多次等待工具的客户端。判断、审查和授权仍由原流程处理。每次写入先确认主检出、主线程身份、范围及本轮仍允许执行。暂停、权限拒绝、控制器错误或预算到期时按契约收尾。以下是 JavaScript 调用示例，不需要安装命令。

两个示例的 `beforeStep` 用于检查停点。每次启动命令、等待或迁移前调用，发现暂停、范围或项目变化、预算耗尽等情况就抛错。能感知这些信号时传入回调。不能感知时，在需要用户判断、接近截止时间或可能切换项目的边界拆开执行。不要假定工具能在一批调用中途收到用户消息。

## 验证

在提供 `functions.exec` 的客户端，先分清两层等待。外层返回 `cell_id` 时用 `functions.wait` 等原调用，不能重发整段代码。内层 `exec_command` 返回 `session_id` 时，用 `write_stdin` 等原命令。两种编号不可混用。等待超时、收到部分输出、外层结束都不能代替命令的实际退出码。

传入已核对的原命令数组和检出根目录。`record(command, chunk)` 按原顺序收集每段输出，完整长日志在执行端保留。输出截断且没有完整日志、记录失败或触发停点时，回调必须抛错，保留未退出的会话号。使用合适的 shell，轮询沿用原会话，不重启命令。每条最终都要报告命令、实际退出码和日志位置。

```js
async function verifyInOrder(commands, workdir, record, beforeStep = () => {}) {
  if (!Array.isArray(commands) || !commands.length) throw Error('Missing verification commands');
  for (const command of commands) {
    if (typeof command !== 'string' || !command.trim()) throw Error('Invalid verification command');
  }
  for (const command of commands) {
    await beforeStep(command);
    let chunk = await tools.exec_command({ cmd: command, workdir, yield_time_ms: 10000 });
    await record(command, chunk);
    while (chunk.session_id != null) {
      if (chunk.exit_code != null) throw Error('Conflicting session and exit code');
      await beforeStep(command, chunk.session_id);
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
async function finishVerified(task, evidence, update, beforeStep = () => {}) {
  const { id, status, stage_gate: gate } = task;
  const mode = task.acceptance_mode;
  if (status !== 'in_progress' || !id || !evidence.trim() ||
      !['auto', 'manual', 'milestone_manual'].includes(mode) ||
      typeof gate !== 'boolean') throw Error('Recheck task and evidence');
  const manual = mode === 'manual' || (mode === 'milestone_manual' && gate);
  const target = manual ? 'awaiting_manual_acceptance' : 'done';
  const notes = task.notes ? task.notes + '\n' + evidence : evidence;
  for (const step of [{ id, status: 'auto_verified', notes }, { id, status: target }]) {
    await beforeStep(step.status);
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
