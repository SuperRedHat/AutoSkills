---
name: project-resume
description: 说"继续""继续项目""接着上次的做""resume"或需恢复中断时先对账。明确要求完成剩余任务从 project-next 进入。
---

# /project-resume — 对账后接着做

恢复只是循环的入口：对完账就进入 project-next 的同一个循环，不停在摘要上。循环、停点和证据规则以自主契约为准。

## 1. 核对项目
- 先核对用户最新指令、暂停状态、范围和截止时间。上下文压缩摘要只用于定位。切换账本或写入前等原调用结束：Claude 核对后台命令和还在跑的子代理，Codex 按 project-next 目录的 `codex-batch.md`。无法确认旧调用是否仍会写入时停止写入，不能重发或切换项目。结束后刷新受影响的账本和 Git 状态。
- 本会话已核对同一主检出就复用；首次或项目切换时用主检出绝对路径调 `set_project_dir`，再用 `get_server_info` 核对 state_files。没有账本时，1.5.1 会返回"run /project-init""Run /project-design first"这类提示：这些已过时，一律改用 project-plan。 <!-- lint-kit: allow-legacy 原样引用 1.5.1 返回的过时提示，紧接着说明改用 project-plan -->
- 核对仓库、分支、worktree 和本轮目标；复用已加载的项目契约，缺失或变更时补读根目录 AGENTS.md。用户给了范围、预算或截止时间，一并记下。

## 2. 对账（git 和账本）
- 驱动自己起的会话（提示词里写着"这是无人值守的运行"）不做下面两条。
- 先看有没有长跑在跑（和下面读 git 的命令一起查）：`<主检出>/.autoskills/run.lock` 不在，就没有。在的话，照 project-next 目录的 `long-run.md` 里“核对锁”一段核对。`driver alive True`（或者一直是 `Unknown`）：本会话只读，不写账本，不改工作目录，不接着做任务；告诉用户运行名和开始时间（`Unknown` 时说锁读不清楚），看进度、停下它的做法也在那一页。`driver alive False`：驱动已经不在了，这是它被强行结束时留下的锁；告诉用户，不删它，照常对账。用户说删，照那一页“核对锁”一节的规矩先再核对一次。
- 长跑停了以后第一次对账：`.autoskills/runs/` 下最新一次驱动的运行目录（名字是时间）里的 `report.md` 比账本最后一条日志新，就读一遍，把复验没过的、受阻的照实告诉用户，并用 `add_log` 记下读过的运行名。那个目录里没有 `report.md` 的，是驱动被强行结束了：它留在工作目录里的半截改动，照下面“不是本轮产生的未提交改动”那一条处理。
- 读 `get_project_context(max_recent_events=1)`，取进行中任务、最近日志、状态统计和下一任务。Codex 只输出对账所需的字段。按状态补查 auto_verified，按 id 补任务和依赖。比对提交时按需扩查 `get_logs`，一条日志不能证明某提交没记过。
- 读 git：`git status --short`，以及说明里带任务 id 的提交（如 `git log --oneline -n 50`）。Codex 在锁检查允许后同轮查账、查 git，复用入口已核实的同一快照。只有计数非零或未知时才按状态补查。
- 有提交但账本没记的（提交说明里有任务 id，notes 和日志里都没有这个提交号），用 `add_log` 补记提交号和对应任务；状态不跟着改，证据要在本会话重新验证后才算。
- 工作区里不是本轮产生的未提交改动，不丢弃、不覆盖；记下来，和当前任务无关的就不动。
- 账本和 git 对不上又无法判断的，记下差异，按"真的卡住"处理受影响的任务，其余照做。

## 3. 接着做
- 只恢复本轮范围内的任务。范围外的依赖只读。
- 同一会话压缩且执行未中断时，复用能从本会话日志核实、快照未变的证据，接着做未完成的步骤。快照未变要当场核对，不凭压缩摘要认定：验证后已提交、提交号记在账本或日志里的，`git rev-parse HEAD` 仍是它、`git status --short` 没有输出才算；验证后还没提交的改动证明不了没变，从第一条起重跑验证命令。真正中断或对不上，按卡在 in_progress、auto_verified 的两条复验。
- Claude：有套件命令时改用 project-next 第 3 步的 verify 加 `--check`：按文件内容比对，未提交的改动也算得出，退出 0 才复用。
- 卡在 in_progress 的任务接着做（1.5.1 不允许 in_progress→todo）：先在本会话重跑它的 verification_commands，按结果补实现或往下推进。notes 里写着"受阻"的，阻塞没解除就跳过。
- 卡在 auto_verified 的任务（会话在 auto_verified 和 done 或 awaiting_manual_acceptance 之间中断）也接着处理：在本会话重跑它的 verification_commands；通过就按验收字段推进，规则同 project-next 第 6 步；不通过按 project-next 的"受阻"处理，任务留在 auto_verified（1.5.1 不允许退回 in_progress）。
- 写 notes 前先用 `get_task_by_id` 读出原内容，把新的一段接在后面整段传入：1.5.1 的 `edit_task`、`update_task_status` 会整段覆盖 notes，不能丢掉已记的假设、受阻原因和提交号。
- 将当前范围、已核实的索引、未变快照的验证结果和阻塞项带入 project-next 的循环，按同样的规则只在五种停点停下。已恢复的任务直接进入对应步骤，避免重新走入口。
- 状态迁移只用 1.5.1 允许的：todo→in_progress→auto_verified→done 或 awaiting_manual_acceptance；awaiting_manual_acceptance 之后只交给 project-feedback。
- 子代理只做只读工作，它的报告只算线索；重型套件只由主会话跑，一次一个。

## 4. 汇报
用户只问进度时，简短回答当前在做什么、做完了什么、在等什么，然后继续。停下时按 project-next 的停点汇报：哪一种停点、每个任务的状态、提交号（从 git 读出）、验证命令和退出码、需要用户做的决定。
