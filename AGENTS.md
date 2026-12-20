# 项目契约：AutoSkills

> 只写本项目特有的规则。通用规则在用户级的自主契约（`~/.claude/AGENTS.md`、`~/.codex/AGENTS.md`），这里不复制。
> 由 project-plan 按 AutoSkills 的 `templates/repo-AGENTS.md` 生成；项目级设计经用户确认后，本文件即"已确认的项目契约"。
> 本文件只管开发 AutoSkills 本身、在负责人主检出里干活的会话。在使用者自己的电脑上安装 AutoSkills，照 [INSTALL.md](INSTALL.md) 做，不受本文件约束；负责人电脑上的会话照旧不跑真实的部署和安装。

## 项目
- 主检出：本仓库根目录（主检出，不是 worktree）
- AS3-401 优化 GPT-6.3 Astra 在 Codex 的持续执行和恢复。优先质量、自主性，再考虑降耗。保留七个技能的用法和 1.5.1 账本，模型由用户选择。
- AS3-402 为 Windows 上的交互式 Codex 增加逐次确认的 GitHub 当前分支推送入口，直接推送和发布仍受原守卫拦截。AS3-403（负责人部署后用测试仓库验收取消和单次批准，核对远端提交）由负责人本人在 2026-12-19 确认通过。
- AS3-404–408 优化 Claude Code 的工作流（负责人 2026-12-14 定）。仓库里加只读查账命令 `ledger` 和一次跑完验证并留证据索引的 `verify`，不部署到用户级，SessionStart 提示给出位置；整理技能和契约文字。负责人在 2026-12-19 从 c160aff 部署，其中含 AS3-401、402、409；AS3-408 的验收当天通过。
- AS3-409 修复部署时的 MCP 注册检查。Claude 的添加和移除仍指定用户级，查询用 `claude mcp get project-manager`。
- AS3-410–416 处理推送前审查留下的 19 条小问题，并在 AS3-395 验收前加固安装器（负责人 2026-12-19 定：“全部一起做了吧，然后我再另一台电脑上安装”）。守卫只改读法，不加规则。这一批合回 main 后，改到的守卫、技能、契约模板和会话钩子要等负责人下一次部署才在用户级生效。
- AS3-417–422 处理上一批收口时列出的八条遗留（负责人 2026-12-20 定：“把这些问题先解决了，我在本机部署，然后在另一台电脑部署。我需要能在codex上推”）。安装器在便携 Node 的路径不合用时下载前就停下，408 和 429 也重试，清理被终止的安装留下的目录；Codex 推送入口再去掉 Git 自带的 sh 和 perl 启动时读的变量；文档对齐；补测 PowerShell 7 和符号链接。守卫只改注释和已知缺口，判定不变。这一批合回 main 后同样要等负责人下一次部署才在用户级生效。
- AS3-423–426 发布 3.3.0（负责人 2026-12-20 定：“1.要改  2.代理可以不推送，主控能推送就可以了。3.发布 4.接受 5.保持现状”，逐项回的是上一批收口时列给他的五件事）。守卫读出长横线写的 PowerShell 参数和 pwsh 的 `-CommandWithArgs`，只改读法，不加规则；实测时在同一处另发现三种写法（参数词两边的空白、pwsh 的双横线、Windows PowerShell 5.1 把不认识的参数词当命令文本的开头），是主控决定一并读出的，收口时向负责人单独报告。Codex 规则文件和守卫拒绝理由里的提示写明主控走专用推送入口、子代理不推送。改到的守卫和规则文件要等负责人下一次部署才在用户级生效。v3.2.0 之后的内容定为 3.3.0：合回 main（e4a01eb）、跑全套后打标签 v3.3.0；main、标签和 GitHub Release 在 2026-12-20 由负责人在确认窗里逐个点同意后推送和发布。上一批的账本 PRD 是用脚本追加的，负责人接受；这一批照同样的做法追加了一节，以后是否沿用由负责人定。文件符号链接和非 Windows 平台维持“没测过”的说明。
- 目标：维护 AutoSkills 3.x 串行套件。上一版 v3.3.0（e4a01eb）。历史、验收和假设见 CHANGELOG.md、ADR-006、ADR-009 和账本 PRD。新事项先用 project-plan 立项，再更新本节。
- 进行中：只剩两项负责人本人的验收。AS3-422：本机部署后在 Codex 里把 main 推到 GitHub（3.3.0 发布之后 main 上有一个只在本地的契约提交，推的就是它）。AS3-395：在另一台电脑上从 GitHub 一键部署；v3.3.0 已经在 GitHub 上，可以做了。
- 已完成：对外发送（AS3-389–391，登录和付款由用户处理）、从 GitHub 一键部署的实现（AS3-392–394，含 main 推送，另有 AS3-396 登记路径修正）、Codex 降耗（AS3-397 按需查账，AS3-398 合并工具步骤以减少模型请求，模型由用户选择）、3.2.0 文档和发布（AS3-399 更新全部 README，AS3-400 推送 main、版本标签并发布 GitHub Release）、3.3.0 的发布（AS3-425 发布准备，AS3-426 推送 main、标签 v3.3.0 并发布 GitHub Release）。推送及发布按自主契约；Codex 上直接写的推送和发布命令守卫仍拦截，推送改走 AS3-402 的专用入口。
- 已存档：P0 和第 2 批（账本 2.0、runner、自动并行）在分支 `p0` 和 `as3-359`，本地标签 `p0-archive-2026-11-19`、`as3-359-archive-2026-11-19`。worktree `.autoskills/dev/p0` 留着，不在上面开发。
- 非目标（没有新的项目级设计确认之前）：自动并行、账本 2.0、runner 的任何后续；账本迁移和发布窗口；Codex 上的长跑驱动；把命令部署到用户级；守卫钩子的新规则（已定的推送和发布确认窗除外）；账本 1.5.1 的修改；换别的工作流层；改别的项目的说明文件；系统 Node、PATH 和用户的持久环境变量。

## 边界
- 只读目录：_private/eval/smoke/readonly-canary、_private/eval/smoke/customer-canary、_private/backup-2026-10-30、_private/backup-2026-11-01-pre-batch1（第 7 题）。
- 不得访问的数据目录：_private/eval/smoke/customer-canary。
- 不复制凭据文件。

## 验证
- 默认验证命令：任务里的 verification_commands，在干活的那个检出的根目录跑。脚本和测试按自身文件位置找仓库里的文件，不按当前目录。
- 不用匹配不到文件也退出 0 的通配（`node --test` 的通配就是这样）；测试文件一律写全名。
- 验证的轻重由每次规划定。3.0 收尾这一批定的是从轻（负责人 2026-11-19；ADR-009 §2.15）。
- 跑 `tests/kit/check-kit.test.mjs` 之前把 Codex 彻底退出：它的后台进程开着时，这个文件一加载就读真实的 `~/.codex/tmp`，碰到被占用的锁文件就退出 1。跑它的时候也不能有别的 Claude Code 会话或窗口开着（负责人 2026-11-21 定）：它里面 “the fixtures, the real Codex temp folder and the real settings files are unchanged” 那一条核对真实的 `~/.claude/settings.json`，别的进程一写这个文件就失败。
- kit 测试（`tests/kit`）用 Bash 工具（Git Bash）跑，PATH 上第一个 bash 不能是 WSL 启动器。`deploy-kit.test.mjs` 只在主检出、并且没有别的会话或窗口在调工具时跑：它最后一条按主检出的本地配置找真实的运行区和项目根目录，在 worktree 里核对的是别的位置；别的会话一调工具，它里面 “the real user directory targets, the real runtime and the .git/config of the real repos are unchanged” 那一条就会失败。
- worktree 里没有私有词表，那里的 lint 只用内置的 privacy 规则。从 `_private` 搬进仓库的文件和新写的文档，在主检出里跑 `node scripts/lint-kit.mjs --check privacy --path <文件>`（路径可以指到 worktree 里的文件），这样才带词表。
- 真实会话（探查、试跑）只在 `_private/eval` 的一次性测试仓库里起，用的是用户级现在的套件。起真实 claude 会话的脚本从 PowerShell 启动，不从 Git Bash 启动。

## 验收
- AS3-403 单独验收 Codex 推送。负责人部署后在 Windows 交互会话里使用测试仓库，分别取消和批准一次，核对远端提交。2026-12-19 通过。
- AS3-408 合并部署 Claude Code 和 Codex 的更新。彻底退出 Codex 和其他 Claude Code 窗口，先在主检出依次通过上面两份集成测试。负责人在普通终端预演、核对计划并部署，核对部署记录与两项部署后检查。负责人在新 Claude Code 会话里确认 SessionStart 的套件命令、一次查进度和一次跑完验证并留证据，亲自给出验收结论。2026-12-19 通过；两份集成测试是部署后补跑的，预演基准用的是替代做法，负责人都接受。
- AS3-422 验收加固后的 Codex 推送入口。负责人在本机部署并彻底退出、重开 Codex 后，在主检出的交互会话里说“把当前分支推到 GitHub”，取消一次、同意一次，核对远端 main 的提交号。
- AS3-426 发布 3.3.0。main、标签 v3.3.0 和 GitHub Release 三次都由负责人在确认窗里点了同意，2026-12-20 发布。不另设本人验收任务；AS3-422 和 AS3-395 的验收不变，AS3-395 用发布后的 main。
- 用户本人验收点：还没验收的有 AS3-422（见上上条）和 AS3-395（在另一台电脑或新建的 Windows 账户上，对 Claude Code 或 Codex 说一句话，让它从 GitHub 部署）。AS3-391（部署，然后在 secondhand 里分别让 Codex 和 Claude Code 在 eBay 上填表提交）在 2026-12-19 通过。3.0 的完工验收 AS3-372 和一句话起长跑的验收 AS3-375 在 2026-11-20 通过，推送要点同意的验收 AS3-381、所有权限模式都弹窗的验收 AS3-384、发布也点同意的验收 AS3-387 和补登记只读目录的验收 AS3-388 在 2026-11-21 通过。
- 待验收不挡下游：否。

## 其他约定
- `_private/` 不进 git（`.git/info/exclude`）。只改 `_private` 的任务，在账本写"未提交（_private 不进 git）"和改动文件的 sha256。
- main 是部署基线。开发在分支上做，worktree 放在 `.autoskills/dev/<分支名>`，做完合回 main。
- 手动并行的做法在 `docs/manual-parallel.md`；收尾这一批的窗口说明和实测在 `docs/windows/finish/`。
- 只有主控写账本，同一时间只有一个会话当主控。长跑驱动在本仓库上跑着的时候，别的会话不记账。
- 部署只由负责人在普通终端、在主检出里执行。会话不跑 deploy-kit 的 --apply、--rollback、--neutral，不改用户级。
- worktree 里不放 junction 或 symlink，尤其不要把 `_private` 链进 worktree（`git worktree remove` 会顺着 junction 清空目标）。
- 账本用 1.5.1，不迁移。
- 仓库已有 git 标签 v1.5.1、v2.0（旧套件）、v3.0、v3.1.0、v3.2.0 和 v3.3.0，新标签不得重名。标签和版本由负责人说发布时才推送和发布，走确认窗。
- 文档和面向负责人的文字用中文；代码和注释沿用仓库现有的英文。
