---
name: project-status
description: 只读查看"进度""状态""看板""还剩多少""status"，列出阻塞、待验收清单和时间估计。
---

# /project-status — 只读进度

## 只读（写死）
- 只调读工具：`get_server_info`、`get_project_context`、`get_all_tasks`、`get_task_by_id`、`get_logs`、`get_current_focus`；看多个项目时用 `get_portfolio`。
- 不写账本，不调 `set_project_dir`。单项目查询给读工具传 `project_dir`（主检出的绝对路径），切换查询目标时不复用旧索引。
- 不改文件、不提交、不写 `.autoskills/`；git 只读（`git status --short`、`git log --oneline`）。套件命令只用 `ledger`（只读），不用 `verify`（它写 `.autoskills/`）。
- 在循环中被问到进度时，简短答完接着做，不取消正在执行的目标。

## 1. 读
- 单项只用 `get_task_by_id`。全局查询按需估时。Codex 可同轮取简报和估时样本，检查返回后按计数补查。复用同一快照。
- 简报用 `get_project_context(max_recent_events=1, include_full_in_progress=false)`。按相邻技能示例的 `brief` 提取计数、待验收清单、下一任务和受阻原因，用最近事件核对焦点。in_progress_tasks 为空时仍按 by_status 判断是否需用 `get_all_tasks(status="in_progress")` 补查。
- Claude：SessionStart 提示里有“套件命令”时，简报用 `<套件命令> ledger <主检出> brief`（契约写“待验收不挡下游：是”时加 `--awaiting-pass`，适用范围按契约另核对），计数、在做、受阻、待验收、下一项和估时一次给出；焦点另用 `get_current_focus` 核对。提示里没有套件命令时照原来的读工具做。
- Codex 先在工具内筛出显示字段、阻塞原因和验收清单。查依赖按 id 追踪；需要全局诊断时用任务索引。估时用 `get_logs(kind="task_transition", n=50)`，只返回配对后的样本数和中位数。示例见相邻技能 `../project-next/codex-read.md`。不能预处理时用相同的读工具逐项核对。

## 2. 判断
- 在做什么：以 in_progress 的任务为准。current_focus 未过期且与最新状态一致才附 summary，冲突时说明差异。
- 卡在哪：
  - notes 里写着"受阻"的任务，附原因；
  - next_task_blocked_reason 不是 none 或 all_done 时，说明是哪种；
  - 依赖被 cancelled 的任务；
  - 只因依赖还在等用户验收而不能开始的任务。
- 等用户验收：awaiting_manual_acceptance 的任务，逐个列 review_checklist（第一条压成"风险 中，改用户级文件 否"这样一行）。`<项目>/.autoskills/acceptance/` 下有当天的 HTML 验收包时，在这一段末尾给出它的路径。
- 预计还要多久（估计）：
  - 从 task_transition 日志算最近完成的任务从 →in_progress 到 →auto_verified 的时长，取中位数，乘以还没完成的 todo 和 in_progress 任务数；
  - 等用户验收的时间不算在内，单独写"另有 n 个等你验收"；
  - 样本少于 3 个时写"样本不足，暂不估计"；
  - 一律标"估计"，写明样本数和方法，不当承诺。

## 3. 输出（一屏能看完，不超过约 20 行）
```
<项目名> 进度：done 18/25（raw 72%，active 86%）
在做：T3.2 导出接口（in_progress）
卡住：T3.4 受阻：缺测试账号 | T3.6 依赖 T3.5 等验收
等你验收（2）：
  T3.1 设置页面  风险 中，改用户级文件 否
    - 窄屏下表单不溢出
    - 深色模式对比度
预计还要：约 3 小时（估计：最近 6 个任务的中位数 × 4 个未完成任务）
建议：先验收 T3.1、T3.5（回复如"T3.1、T3.5 通过"）
```
- 两个完成率相等时只写一个；cancelled、superseded 不为 0 时，在第一行末尾加计数。
- 每段最多列 5 个任务，多出的写"另有 n 个"；某段为空就整段省略。
- 只报读到的数字和 id，读不到的写"未核实"。
