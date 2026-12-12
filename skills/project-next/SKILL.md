---
name: project-next
description: 点名任务、说"自动完成这个项目剩下的所有任务""做下一个任务""做 T3.1–T3.5""把剩下的做完"时直接进入执行循环。也处理"起长跑""挂着跑""跑到几点"。
---

# /project-next — 循环做到停点

循环、停点、证据和提交规则以自主契约为准，这里只写在 project-manager 1.5.1 上的具体做法。不要做完一个任务就结束回合。

## 开始
1. 本会话已核对同一主检出就复用；首次或项目切换时用主检出绝对路径调 `set_project_dir`，再用 `get_server_info` 核对 state_files。没有账本时，1.5.1 会返回"run /project-init""Run /project-design first"这类提示：这些已过时，一律改用 project-plan。 <!-- lint-kit: allow-legacy 原样引用 1.5.1 返回的过时提示，紧接着说明改用 project-plan -->
2. 复用已加载的项目契约，缺失或变更时补读根目录 AGENTS.md。记下范围、验证命令、本人验收点和"待验收不挡下游"一项。
3. 用户点名了任务或范围，就只在范围内做。给了截止时间，用命令看一次当前时间。
4. 一句话执行和点名本技能走同一入口。除驱动发起的“这是无人值守的运行”会话外，查任务前先按 project-resume 第 2 步核对主检出的锁。驱动存活（True）或始终 Unknown 时只读并停止执行。停跑后按该步核对运行报告。已从恢复流程进入的复用结果。
5. 检查分支、工作区、最近提交和范围内状态。如有交接、未对账提交或中断的 in_progress、auto_verified，先按 project-resume 核对和恢复。阻塞未解除就跳过。

Codex 支持工具编排时，把能确定的步骤连续做完再返回模型。独立读取一起发起、逐项检查，有依赖的操作顺序等待。查锁时可同轮查 git 和契约缺项，允许继续才查任务。多条验证、收尾记账可按需查同目录 `codex-batch.md` 的对应片段。不能编排时逐步执行。

## 循环（每个任务）

### 1. 取就绪任务
- 先限定范围。单项用 `get_task_by_id`，只沿必要依赖和替代链补读。未限定范围且待验收挡下游时用 `get_next_task`，已有同一快照的 next_task 就复用。
- 点名区间、需比较多个候选或契约允许待验收放行时，按账本创建顺序选范围，范围外的依赖只读。Codex 能先处理结果时，在工具内对 `get_all_tasks` 做筛选，只返回候选项及相关依赖的索引（大账本示例见同目录 `codex-read.md`），只展开选中任务的全文。其他环境按状态和 id 补查，确需全局顺序时核对完整列表。
- 选 todo，依赖须为 done，或沿 superseded 的 replacement_task_id 链到 done。仅契约明示“待验收不挡下游：是”且在适用范围时，awaiting_manual_acceptance 且 stage_gate=false 也满足。cancelled、缺失、循环均不满足。priority 高的优先，同分按创建顺序。
- 同一轮复用已核实的索引和详情。写入后按成功结果更新，重新判断就绪和阻塞，不能沿用旧的 next_task。部分失败、并发变化或恢复时重查受影响项，切换项目时丢弃旧索引。取不到就绪任务时只补缺项，截断、错误或信息不足不能当作完成。

### 2. 开始并实现
- `update_task_status(id, "in_progress")`，然后按任务的描述、验收标准和 files 实现。
- 常规选择用合理默认并在 notes 里记下假设；不为单个任务、提交或步骤交接请求确认。
- 1.5.1 的 `edit_task`、`update_task_status` 会整段覆盖 notes。每次写 notes 前用 `get_task_by_id` 读最新全文，追加后整段传入，保留假设、受阻原因和提交号。能在工具内拼接就直接拼接。纯状态迁移省略 notes。

### 3. 验证（证据）
- 在仓库根目录逐条照原样执行 verification_commands，不改写、不拼接、不跳过。Codex 同轮依次调用并等到每条实际退出，长任务用工具等待，避免频繁询问模型。条目是 PowerShell 写法时，Claude 上用 PowerShell 工具执行。
- 每条都打印：命令、退出码、日志位置。长输出完整写到 `<项目>/.autoskills/runs/`，只回传摘要、失败位置和必要上下文，保留原退出码；第一次使用时把 `.autoskills/` 加进 `.git/info/exclude`。
- 再逐条核对验收标准：命令覆盖不到的，自己读 diff 或运行交付物确认。
- 失败就修，修完从第一条起重跑。同一根因连续两次没有实质进展，按"受阻"处理（见下）。
- 重型套件只由主会话跑，一次一个；子代理只做只读工作，它的报告只算线索，记完成前主会话自己重跑验证命令。

### 4. 独立校验（只对有风险的任务）
- 触发条件：review_checklist 第一条写"风险：高"，或 stage_gate=true。其余任务跳过这一步。
- 在改成 auto_verified 之前交给只读校验者。只给原始标准和证据：任务描述、验收标准、review_checklist、diff、本会话的命令输出和日志位置；不给实现总结，也不说"已经通过"。
- Claude：用 project-verifier 子代理。
- Codex：用独立只读校验者，支持时设 `fork_turns="none"`，按需查 diff 和证据日志。无法隔离历史时，用桌面版自带的 codex.exe 跑只读的 `codex exec`。主线程再核对原始证据，结论由主线程记账。
- 验收标准里只有用户本人才能确认的条目（要用户亲自看、亲自确认的），任务做完会停下等用户验收时（第 6 步改成 awaiting_manual_acceptance 的那两种），留给本人验收，不因为缺用户的确认判失败；任务做完不会停下的，照旧判失败。条目里能核对的部分和其余条目照旧核对。
- 结论用 `add_log` 记下：违反哪条标准、怎么复现、实际影响，分 blocker、major、minor。
- blocker 和 major 判失败：修复，重跑第 3 步，再校验；最多修 2 轮，仍不过就按"受阻"处理。minor 记下，便宜的顺手修，不自动建新任务。

### 5. 提交
- Conventional Commits，说明里带任务 id，例如 `feat(api): add export endpoint (T3.2)`。
- 只 `git add` 本任务 files 里列出的、在仓库里的路径（括号里的说明不是路径；标了删除的路径照样 add，用来暂存删除）。不用 -A，不用 `.`，也不用 -f。
- 实现确实需要改 files 之外的文件时，把它们逐个点名一并提交，并在提交说明和 notes 里写明是哪些文件、为什么改；不留下未提交又没记录的改动。
- 循环里不推送、不发布。用户本人说了才发起，做法照自主契约的推送和发布条款：推送从 origin 取地址、写完整地址，不向用户要地址，不改 pushurl；没弹确认窗或被拒绝就照实说。
- 暂存后核对范围，提交成功才用 `git rev-parse HEAD` 读提交号，写进 notes 或 `add_log`。Codex 可在同轮按顺序核对这些结果。只改了 `_private/` 等不进 git 的路径时，在 notes 写"未提交：<原因>"。

### 6. 推进状态，取下一个
- 看到实际验证、必要审查和提交结果后，Codex 可同轮顺序记账。每步核对工具错误和返回正文，失败先回读，不能预写成功。先 `update_task_status(id, "auto_verified")`，成功后按验收字段：
  - acceptance_mode=auto，或 milestone_manual 且 stage_gate=false：改成 done；
  - acceptance_mode=manual，或 milestone_manual 且 stage_gate=true：改成 awaiting_manual_acceptance，把 review_checklist 和证据位置列给用户。
- 只用这些迁移：todo→in_progress→auto_verified→done 或 awaiting_manual_acceptance。awaiting_manual_acceptance 之后只交给 project-feedback 处理用户本人的验收，这里不改它。
- 收尾后核对停点。仍可继续时同轮按第 1 步取下一候选，带回需要的详情。等待验收只影响相关依赖，不能越过阶段门或本轮范围。
- 给了截止时间时，每做完一个任务用命令看一次当前时间；来不及做完的不开始。

## 受阻
- 1.5.1 没有 blocked 状态：任务保持 in_progress，用 `edit_task` 在 notes 写"受阻：<原因、已试过什么、需要什么>"，并 `add_log`。
- 然后继续做不受它影响的任务，不在这里结束回合。

## 手动并行
仅当用户点名某个阶段并行时，读同目录的 `manual-parallel.md`，照它分块和收尾。

## 长跑（用户说"起长跑""挂着跑""跑到几点"时）
- 把循环交给长跑驱动：它每个任务开一个新的无头会话，会话结束后在提交好的代码上重跑验证命令。只在 Claude Code 上有；Codex 上照实说没有，改用 project-plan 第 6 步的 /goal。
- 做法在本技能目录的 `long-run.md`：读了照做，不凭记忆起。驱动自己起的会话（提示词里写着"这是无人值守的运行"）不走这一节。

## 停点（只有这五种）
1. 本轮做完：范围内的任务都已 done。
2. 只剩用户本人能定的事：没有就绪任务，剩下的任务要么在等用户验收，要么依赖还在等验收的任务，要么在等项目级决定，要么是块任务在等用户开的窗口做完（它的备注写着"受阻"，也算这一种，不算第 3 种）。
3. 真的卡住：没有就绪任务，剩下的都受阻并已记录，或依赖被 cancelled。
4. 预算或截止时间到。
5. 用户说暂停，或控制器、账本出错。

停下时说明是哪一种，列出每个任务的状态、提交号（从 git 读出）、验证命令和退出码，以及需要用户做的决定。不是这五种之一，就回到第 1 步继续。
