# Codex 按需查账

仅在大范围选择、进度简报或估时时查相关片段。支持在工具内处理结果时，在同一次调用里解析账本返回的 JSON，再把所需结果传给模型。下面的 JavaScript 只处理已读取的数据。先检查工具错误和数据完整性。1.5.1 的 `get_all_tasks` 返回 `No tasks found.`、`get_logs` 返回 `No logs found.` 时按空数组处理。截断、解析失败或记录不全时按状态、id 补查，仍不能判断就报告缺口。没有预处理能力时照技能正文用原读工具。

## 任务范围

`tasks` 是一次 `get_all_tasks` 的完整数组。区间按原序取，端点有误就停下核实。反馈只需 `range.map(t => [t.id, t.status, t.stage_gate])`。选任务时给 `taskIndex` 传范围内的 id，依赖可以跨范围；全项目传所有未关闭项的 id。缺失的依赖不能放行。

```js
function taskRange(tasks, first, last) {
  const start = tasks.findIndex(t => t.id === first);
  const end = tasks.findIndex(t => t.id === last);
  if (start < 0 || end < start) throw Error('Check range endpoints');
  return tasks.slice(start, end + 1);
}

function taskIndex(tasks, ids) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  if (byId.size !== tasks.length) throw Error('Duplicate task id');
  const scope = new Set(ids);
  const keep = new Set(scope);
  for (const id of scope) {
    if (!byId.has(id)) throw Error('Missing requested task ' + id);
  }
  for (const id of keep) {
    const task = byId.get(id);
    if (!task) continue; // An unresolved dependency blocks only its dependents.
    if (task.status === 'superseded') {
      if (task.replacement_task_id) keep.add(task.replacement_task_id);
    } else if (scope.has(id) && task.status === 'todo') {
      for (const dep of task.dependencies) keep.add(dep);
    }
  }
  return tasks.filter(t => keep.has(t.id)).map(t => [
    t.id, t.status, t.dependencies, t.priority ?? 0, t.stage_gate, t.replacement_task_id
  ]);
}
```

每行依次是 id、状态、依赖、优先级、阶段门和替代 id。只从原范围挑任务。范围外只查直接依赖并追完替代链，遇到范围外的 todo 就知道这条依赖尚未满足，无需再展开它的前置。缺行先核实，确认不存在的依赖只挡住相关任务，其他候选照常判断。用 `project-next` 第 1 步判定就绪，已有同一快照的任务全文可直接取用。诊断受阻时再补读相关 notes。

## 进度简报

全局查进度时用 `get_project_context(max_recent_events=1, include_full_in_progress=false)`。只取展示字段，最多列五项待验收，验收操作另按 project-feedback 读原文。最近事件比焦点新时先对照最新任务，不直接复述旧焦点。没有计数的状态按需补查，不能把空的 in_progress_tasks 当作无人执行。

```js
function brief(context) {
  const { tasks_summary: summary, current_focus: focus, recent_logs: logs } = context;
  const { metrics, by_status: counts, awaiting_acceptance: pending, next_task: next } = summary;
  if (!metrics || !counts || !Array.isArray(pending) ||
      (pending.length && counts.awaiting_manual_acceptance == null) ||
      pending.length !== (counts.awaiting_manual_acceptance ?? 0)) throw Error('Recheck summary');
  const current = focus?.is_stale === false && Date.parse(focus.updated_at) >= Date.parse(logs?.[0]?.timestamp);
  return {
    metrics, counts, next: next?.id, reason: summary.next_task_blocked_reason,
    focus: current ? focus.summary : undefined,
    pending: pending.slice(0, 5).map(({ id, title, stage_gate, review_checklist }) =>
      ({ id, title, stage_gate, review_checklist })),
    more: Math.max(0, pending.length - 5)
  };
}
```

## 估时

`events` 来自 `get_logs(kind="task_transition", n=50)`，账本按时间倒序。每个完成事件只配最近一次进入进行中的事件。窗口外的起点和未完成尝试不计。

```js
function timing(events) {
  const started = new Map();
  const durations = [];
  for (const event of [...events].reverse()) {
    const id = event.task_id;
    if (!id) continue;
    const time = Date.parse(event.timestamp);
    if (event.to_status === 'in_progress') started.set(id, time);
    else if (event.to_status === 'auto_verified') {
      const elapsed = time - started.get(id);
      if (elapsed >= 0) durations.push(elapsed);
      started.delete(id);
    } else started.delete(id);
  }
  durations.sort((a, b) => a - b);
  const count = durations.length;
  const mid = Math.floor(count / 2);
  const medianMs = count < 3 ? null : (durations[mid] + durations[count - 1 - mid]) / 2;
  return { count, medianMs };
}
```
