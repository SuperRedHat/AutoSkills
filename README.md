# AutoSkills

AutoSkills 让 Claude Code 和 Codex 共用一份项目账本。你先确认目标、任务和验收标准，之后可以说“把剩下的做完”。主会话逐项实现、验证、提交并记录进度。换会话后说“继续”，它会先核对 Git 和账本。

**套件 3.4.0** · Windows · [版本记录](CHANGELOG.md) · [安装](INSTALL.md) · [升级与回滚](#更新已有部署) · [账本服务 1.5.1](mcp/project-manager/README.md)

## 让代理一键部署

在 Windows 上，把下面这句话发给 Claude Code 或 Codex。

> 帮我从 https://github.com/SuperRedHat/AutoSkills 部署这个项目

代理按 [INSTALL.md](INSTALL.md) 克隆仓库，运行安装器并给出回滚命令。准备好 Git、Windows PowerShell、Node.js 20 或更高版本、npm，以及至少一个平台的命令行工具。也可以在 PowerShell 里自己安装。

```powershell
git clone -c core.autocrlf=input https://github.com/SuperRedHat/AutoSkills.git
Set-Location AutoSkills
node scripts/install.mjs --dry-run
```

**先看部署范围。** 首次安装还没有本地配置时，预演只列步骤概要。默认以克隆目录的上级目录为项目根目录。部署会更新用户级契约、技能、钩子和设置，注册账本服务，并给该范围内符合条件的 Git 仓库设置 `pushurl = no_push`。确认目录和计划后运行 `node scripts/install.mjs`。安装程序会校验下载的便携 Node。安装完成后重开已安装的客户端，在 Codex 的 `/hooks` 里信任钩子，再按[部署和检查](#部署和检查)验证。

## 3.4.0 的变化

- **对外发送要你说过才发。** 共用契约改成：在浏览器里提交表单、发消息、挂商品，发邮件，共享文件，发日历邀请，你说过代理才可以发；说过要发的不用再请示，没说过的代理先问你。照旧没有任何拦截，只靠契约文字。详见[共用契约](#共用契约)和[残余风险](#残余风险)。
- **客户数据不再单独设防。** 契约里的“不访问客户数据”和它背后的机制一起拿掉：部署不再生成客户数据目录的 Read deny 规则，以前写进去的在部署时去掉；项目契约模板不再有“不得访问的数据目录”一项。只读目录的保护没有变。升级前请看[版本记录](CHANGELOG.md)。
- **权限被拒之后，你允许时可以换路径。** 契约原来写的是遇到权限拒绝一律不换路径绕过，现在加了“在未经用户允许的情况下”：你允许时，代理可以换一条路径去做。禁止的动作照旧不自动重试；推送和发布照旧是没弹窗或被拒绝就照实说，不换写法重试，不看“用户允许”。
- **3.3.0 的内容都还在**：Codex 在 Windows 交互会话里逐次确认后推送当前分支，Claude Code 的 `ledger` 和 `verify` 两条仓库命令，加固过的安装器，守卫读得出更多写法。详见[版本记录](CHANGELOG.md)。

| 操作 | Claude Code | Codex |
|---|---|---|
| 规划、执行、恢复和验收 | 支持，例 `/project-next` | 支持，例 `$project-next` |
| 驱动在新会话中逐个执行任务 | 支持“起长跑” | 用当前会话的 `/goal` 持续执行，未提供长跑驱动 |
| 代理推送和发布 | 交互会话须本人逐次点同意 | 直接推送和发布由守卫拒绝，无法弹出这类确认窗；Windows 交互会话另有专用入口，本人逐次确认后推送当前分支，见[怎么推送和发布](#怎么推送和发布) |

默认按顺序执行。需要多个独立窗口时可按[手动并行指南](docs/manual-parallel.md)划分范围。

---

## 目录

- [前提](#前提)
- [五分钟上手](#五分钟上手)
- [共用契约](#共用契约)
- [7 个技能](#7-个技能)
- [Codex 如何执行任务](#codex-如何执行任务)
- [仓库命令](#仓库命令)
- [护栏](#护栏)
- [两个平台的设置](#两个平台的设置)
- [部署和检查](#部署和检查)
- [更新已有部署](#更新已有部署)
- [怎么推送和发布](#怎么推送和发布)
- [残余风险](#残余风险)
- [目录说明](#目录说明)
- [文档索引](#文档索引)

---

## 前提

- **系统**：原生 Windows。套件只在 Windows 上部署和测过；钩子的命令行和便携 Node 都按 Windows 写。macOS 和 Linux 上只有 `scripts/bootstrap.sh`（构建和注册 project-manager），套件的其余部分没有在那里跑过。
- **平台**：Claude Code，或 Codex，或两个都装。长跑驱动、验收包和发布的确认窗只在 Claude Code 上有；推送两个平台都能做（Codex 上的入口从 3.3.0 起有），确认的方式不同，见[怎么推送和发布](#怎么推送和发布)。
- **工具**：Git、Windows PowerShell、npm、系统 Node 20 以上（跑 project-manager 和仓库里的脚本）、Git for Windows 带的 Git Bash（跑 `tests/kit`）。钩子用的是放在运行区里的便携 Node 24.22.2，和系统 Node 分开：安装器 `scripts/install.mjs` 自动下载它，按仓库里写死的 SHA-256 校验后才解压（[INSTALL.md](INSTALL.md)）。
- **一个 Windows 账户**：护栏只防误操作，不做隔离（见[残余风险](#残余风险)）。

---

## 五分钟上手

1. **装**：跟 Claude Code 或 Codex 说一句“帮我从 https://github.com/SuperRedHat/AutoSkills 部署这个项目”（见上面的[让代理一键部署](#让代理一键部署)），或者自己克隆后在仓库目录里跑 `node scripts/install.mjs`。装完重开 Claude Code 和 Codex；用 Codex 的在 `/hooks` 里信任一次钩子。
2. **立项**：在你的项目目录里开一个会话，说“规划”。project-plan 起草一页设计（目标、非目标、验收标准、任务拆分），你确认一次；之后它写账本和项目契约。
3. **做**：说“把剩下的做完”。project-next 按顺序取任务、实现、验证、提交、记录，一直做到停点，不用每个任务说一次“继续”。
4. **验收**：到了要你看的地方它会停下，列出等你验收的任务。你点名回一句，比如“T3.1–T3.5 通过，T3.3 按钮错位”。
5. **断了接着做**：新开会话说“继续”。
6. 在 Claude Code 里说“起长跑”，或在普通终端用 [`run` 和 `accept`](#仓库命令) 执行任务、生成验收包。Codex 用户可复用规划时生成的 `/goal`。
7. 在 Claude Code 的交互会话里请求推送或发布，在确认窗核对地址和目标后点同意。Codex 用户请看[怎么推送和发布](#怎么推送和发布)。

想随时看进度，说“进度”（只读，不改任何东西）。

---

## 共用契约

两个平台读同一份契约（`templates/global-AGENTS.md`），部署到 `~/.claude/AGENTS.md` 和 `~/.codex/AGENTS.md`；`~/.claude/CLAUDE.md` 只写 `@AGENTS.md` 加几行 Claude 专属内容（`templates/global-claude-CLAUDE.md`）。要点：

- **优先级**：平台约束和零例外规则（不改只读目录）最先；对外发送（在浏览器里提交表单、发消息、挂商品，发邮件，共享文件，发日历邀请）你说过代理才可以发：说过要发的不用再请示，没说过的代理先问你，无人值守的会话只发你说过要发的，登录和付钱（下单购买、付款、转账）由你自己来；推送和发布（gh 对仓库、版本、PR、workflow 的写操作，带写方法的 gh api，npm publish）默认不做，你说了才发起，要你本人在确认窗里点同意才执行；别的 gh 写操作（issue、secret、gist 等）守卫不认、不弹窗，同样是你说了才做；其余按本轮指令 > 项目契约 > 本契约 > 技能步骤。
- **执行循环**：取就绪任务 → 实现 → 按风险验证 → 提交 → 记录 → 取下一个，直到停点。
- **停点只有五种**：本轮做完；只剩用户本人能定的事；真的卡住；预算或截止时间到；用户说暂停或控制器出错。
- **证据**：只认本会话里实际执行的命令，写明命令、退出码和日志位置；提交号从 git 读取，不得编造。
- **验收**：待验收改成完成，只能在处理用户本人的验收消息时做（project-feedback），并逐字记下原话。
- **子代理**：只有主会话（Codex 里是根线程）写账本、认领任务、提交和记录验收；子代理只读，不调 `set_project_dir`，不调 project-* 技能。
- **账本**：根线程开始时用主检出的绝对路径调一次 `set_project_dir`，再用 `get_server_info` 核对。

各项目自己的规则写在项目根目录的 `AGENTS.md` / `CLAUDE.md`，由 project-plan 按 `templates/repo-AGENTS.md` 生成。需要长跑时，project-plan 最后输出一段能直接粘贴的 `/goal`（模板 `templates/goal.txt`）。

---

## 7 个技能

Claude Code 里用 `/<技能名>`，Codex 里用 `$<技能名>`，也可以直接说触发说法。保留 `project-` 前缀，是为了不和两个平台内置的 `/plan`、`/status`、`/resume`、`/feedback` 撞名。

| 技能 | 用途 | 触发说法 |
|---|---|---|
| **project-plan** | 项目级规划：目标、非目标、验收标准、本人验收点、风险等级和任务拆分；新项目顺带写 PRD、架构和项目契约，需求变了就评估影响、改任务；最后输出 `/goal` | “规划”“立项”“拆任务”“需求变了”“改计划” |
| **project-next** | 按契约**循环做到停点**：取就绪任务、实现、验证、提交、记录，再取下一个；不再一次只做一个任务 | “自动完成这个项目剩下的所有任务”“做下一个任务”“做 T3.1–T3.5” |
| **project-resume** | 新会话或中断后：先对一遍 git 和账本，补记已提交但账本没记的，接着按循环做 | “继续”“继续项目”“接着上次的做”“resume” |
| **project-feedback** | 处理你本人的验收和反馈，可以批量；逐字记下原话、会话 id 和时间，处理完接着做 | “T3.1–T3.5 通过”“T3.3 不行”“验收”“驳回” |
| **project-status** | 只读看进度：完成率、在做什么、卡在哪、等你验收的任务、预计还要多久（标明是估计） | “进度”“状态”“看板”“还剩多少”“status” |
| **project-consult** | 要外部第二意见时，在项目文件夹里写一份自包含的提示词，由你自己复制过去；你把回答贴回来后逐条核实再记进账本 | “问问 Pro”“要个第二意见”“写个咨询提示词” |
| **project-quick** | 小事快修：不碰门禁和接口、一次提交就能回滚、不需要重型套件时用；超出就转成正式任务 | “顺手修一下”“小改一下”“快修” |

高风险任务和阶段门需要独立校验。Claude Code 使用只读的 `project-verifier`，Codex 交给独立的只读校验者。校验者按原始标准检查改动和证据，主会话核对结果。需要你亲自确认的任务会停在待验收，直到你明确通过或驳回。旧技能的退役记录见 [ADR-006](docs/adr-006-autoskills-3-batch1-serial-kit.md)。

## Codex 如何执行任务

### 用 GPT-6.3 Astra 做多阶段任务

在桌面端的模型选择器里选 GPT-6.3 Astra。CLI 可用 `/model`，列表中有该模型时也可用 `codex -m gpt-6.3-astra` 启动。先用默认推理强度，再根据任务难度调整。AutoSkills 不替你切换模型。参见 [Codex 模型选择](https://learn.chatgpt.com/docs/models?surface=cli)。

支持[持续模式](https://learn.chatgpt.com/docs/long-running-work?surface=app)的桌面端可以用 `/persistent` 或规划生成的 `/goal`。也可在设置的通用选项里打开 Persistent mode，再选模型旁的 ∞。持续模式下推理强度固定，用量可能明显增加。CLI 可用 `/goal` 进入目标模式。只做单项时直接说任务编号即可。

例如，已有任务 T3.1 到 T3.5 时，可以输入下面的目标。

```text
/goal 完成 T3.1–T3.5，逐项运行账本中的验证，核对交付物并提交。保留人工验收，遇阻先做范围内其他任务。全部完成、只剩本人决定、确实受阻或预算到期时报告，收到暂停就保存进度。
```

途中问“进度如何”会得到简报，原任务继续。修正要求后会重验受影响项。恢复时先核对 Git、账本和未结束的工具调用。持续模式沿用当前权限和阶段门，不会启动 Claude Code 的长跑驱动。

### 任务入口

| 你说的话 | 先做什么 |
|---|---|
| “自动完成这个项目剩下的所有任务” | 进入 [project-next](skills/project-next/SKILL.md)，检查运行锁、工作区和任务状态。发现中断或未对账提交时先恢复 |
| “继续上次的任务” | [project-resume](skills/project-resume/SKILL.md) 对照提交与账本，复验中断任务，把已核实的结果交回执行循环 |
| “T3.2 进度如何” | [project-status](skills/project-status/SKILL.md) 只查该任务。需要看全局时先读简报，再补查相关任务和依赖 |

支持工具编排的客户端可把独立查询放在同一轮。验证命令逐条运行，等上一条实际退出并保留证据后才继续。检查失败、输出截断且缺少完整日志、账本回复含糊时，先查明原因再推进。客户端无法编排时逐步执行。

[大账本读取示例](skills/project-next/codex-read.md)和[验证与记账示例](skills/project-next/codex-batch.md)按需读取。实际用量受恢复次数、任务难度、模型和工具输出影响。减少某个步骤的模型调用次数，不能直接推算整项任务能节省多少额度。

---

<a id="三条命令"></a>

## 仓库命令

从 AutoSkills 仓库根目录运行以下命令，脚本保留在仓库里。`run`、`stop`、`accept` 用普通 PowerShell 窗口，长跑驱动仅支持 Claude Code。也可以在 Claude Code 里说“起长跑”，让主控在新窗口里启动驱动。

`ledger`、`verify` 可以直接在会话里用。重新部署后，Claude Code 的 SessionStart 提示会在找到脚本时给出“套件命令”和绝对路径。在其他项目里用这条路径替换下面的 `node scripts/autoskills.mjs`。没有这行提示时，技能仍能用原来的工具查账、逐条验证。

| 命令 | 作用 | 说明 |
|---|---|---|
| `node scripts/autoskills.mjs run <项目目录>` | 长跑驱动：每个任务开一个全新的无头会话去做，会话结束后在提交好的代码上把任务的验证命令再跑一遍，到停点就停，留一份报告 | [docs/run.md](docs/run.md) |
| `node scripts/autoskills.mjs stop <项目目录>` | 让正在跑的驱动做完手上的任务后停 | 同上 |
| `node scripts/autoskills.mjs accept <项目目录>` | 验收包：把等你验收的任务排成一页 HTML，不起会话，不花 token | [docs/accept.md](docs/accept.md) |
| `node scripts/autoskills.mjs ledger <主检出> brief` | 只读查进度、下一项和估时。也可用 `index` 选任务，或用 `range <首>..<尾>` 核对区间 | [查账与验证](docs/run.md#查账与验证) |
| `node scripts/autoskills.mjs verify <主检出> --task <id>` | 依次运行任务的验证命令，首个失败后停止，打印命令、退出码和日志位置。用 `--checkout <目录>` 指定实际工作树 | 同上 |

**查账。** `index` 默认 `--open`，可改用 `--range <首>..<尾>` 或 `--ids <a,b>`。`index` 和 `brief` 仅在项目允许待验收任务放行下游时加 `--awaiting-pass`，阶段关卡始终阻挡。这个选项不区分契约允许的范围，就绪行要按契约再核对。三个视图都支持 `--json`。退出码 0 表示成功，1 表示账本、任务或区间读取失败，2 表示用法错误。

**验证。** 临时检查用 `--name <简名> --cmd "命令"` 代替 `--task <id>`，可重复传入 `--cmd`。可指定 `--shell powershell` 或 `--shell bash`、单条超时 `--timeout-min <分钟>` 和本次名称 `--label <新名称>`。复核时去掉 `--label`，加 `--check`，只核对最新证据。退出码 0 表示全部通过或证据仍有效，1 表示验证失败、无可用命令、账本不可读或证据缺失、过期，2 表示用法错误，3 表示守卫或部署检查拦下了整批命令。两条命令都支持 `--help`。

- 驱动和验收包都**只读账本**。任务状态仍由会话里的技能改；验收仍要你本人在会话里点名任务说通过或驳回。
- 驱动跑着的时候，不要在同一个项目里另开会话记账：账本没有锁，两边同时写会丢更新。直接执行、恢复和处理验收的入口都会检查运行锁。驱动自己启动的会话按无人值守规则执行。
- 想让一个阶段里互不相干的几块同时做，见 [docs/manual-parallel.md](docs/manual-parallel.md)：规划时点名并行，主控拆好块、给出每个窗口的启动命令，你开窗口，做完由主控逐块验证、合并、记账。

---

## 护栏

同一个 Windows 账户下，护栏只防误操作，不承诺隔离（见[残余风险](#残余风险)）。

- **守卫钩子** `hooks/guard.mjs`（PreToolUse，两个平台共用）：
  1. 推送和发布：git push 的各种写法、gh 的写操作（repo、release、pr、workflow 里读以外的子命令）、带写方法的 gh api、npm publish。Claude 上六种权限模式（default、acceptEdits、plan、跳过权限 bypassPermissions、自动模式 auto、dontAsk）守卫都回“询问”，由 Claude Code 弹出确认窗，你点同意才执行（开着窗口时只有跳过权限的模式有人看过弹窗；dontAsk 按它的设计多半会把要问的调用直接拒掉）；读不出模式时、长跑驱动起的会话里、Codex 上，照旧拒绝（Codex 上要推送不写这些命令，走专用入口，见[怎么推送和发布](#怎么推送和发布)）。删仓库、改可见性这类撤不回来的操作也在里面，窗里的命令请看清再点；
  2. 拦写进登记只读目录的 Edit、Write、NotebookEdit（Codex 是 apply_patch），按真实路径比较；
  3. 拦子代理（带 agent_id 的调用）调账本写工具和 `set_project_dir`；
  4. 在本仓库拦带 `-x` 或 `-X` 的 git clean（保护 `_private/` 里的运行区和部署备份）。

  **守卫运行时报错。** 守卫会把原因写入 stderr。Claude 上退出 2，按 `onFailure: "block"` 拦下这次调用；Codex 上输出拒绝 JSON（理由写明守卫出错和原因）并退出 0，Codex 照 JSON 拦下。Codex 上不靠退出 2，是因为 Windows PowerShell 5.1 的 `-Command` 会把退出 2 改成 1，而 Codex 只在退出 2 时拦。守卫自身报错和运行时无法启动有不同后果，见[残余风险](#残余风险)。恢复方法见 [docs/deploy.md](docs/deploy.md#钩子运行时缺失时怎么恢复)。每次运行写一行心跳（只记时间、平台、事件和决定），检查脚本据此确认钩子真的跑过。
- **SessionStart 钩子** `hooks/session-start.mjs`（只在 Claude 注册）：startup、resume、compact 时注入几行提示和会话 id。配置里的套件路径有效时会附上 `ledger` 和 `verify` 的调用入口。
- **Claude 的 deny 规则**：设置片段（`config/claude/settings.fragment.json`）里一条也没有；只读目录的 Edit 规则由部署脚本按本地配置生成；客户数据目录的 Read 规则 3.4.0 起不再生成，以前写进去的在部署时去掉（见本条末尾）。推送和发布没有 deny 规则：deny 规则先于守卫的询问，留着就弹不了确认窗，这些命令由守卫管。对外发送类的 MCP 工具（Gmail 发信、回复、转发，Drive 共享，日历建事件、改事件、回复邀请）2026-11-23 起也没有 deny 规则，工具本身不被拦；契约写的是你说过代理才可以发。部署时会把以前写进去的那 107 条去掉（git push 10 条，gh 的写操作和 npm publish 90 条，对外发送 7 条），预演的理由里逐条列出。你自己另加的规则不动；只是你要是自己再写回这 107 条里的某一条，下次部署还会把它去掉。本地配置里还留着 `customer_data_dirs` 的，部署时也把以前按它写进去的 `Read(//<路径>/**)` 去掉，同样在预演的理由里逐条列出；别的路径的 Read 规则不动。想自己留着某个目录的 Read 规则，先把这个目录从本地配置的 `customer_data_dirs` 里删掉。
- **Codex 的规则**（`config/codex/rules/autoskills.rules`）：`prefix_rule` 拦简单形式的 git push、gh 写操作、npm publish。规则只匹配简单命令，**只当提醒**，由钩子和 pushurl 兜底。
- **pushurl**：部署时给项目根目录下所有有远端的仓库设 `pushurl = no_push`（`scripts/set-pushurl.mjs`，先记原值，可恢复），登记的只读目录跳过。

钩子由运行区 `_private/rt/` 里的便携 Node 24.22.2 启动；project-manager 仍用系统 Node。

---

## 两个平台的设置

片段里不含本机路径，用 `<home>`、`<runtime>`、`<node>` 占位，由部署脚本合并；合并只动套件的键，其余内容保留。

- **Claude**（`config/claude/settings.fragment.json`）：`subagentPromptCacheTtl: "1h"`；`worktree.baseRef: "head"`；`CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=6`；两个钩子（deny 规则只有部署时按本地配置生成的目录规则）。**不设** `CLAUDE_CODE_EFFORT_LEVEL`：设了任何值都会盖过子代理定义里的 effort，检查脚本会查它。
- **Codex**（`config/codex/config.fragment.toml`、`config/codex/hooks.json`）：`model_reasoning_effort = "medium"`（只管 CLI 和默认值）；`[desktop] followUpQueueMode = "steer"`（运行中说“暂停”能及时送达）；不设 `agents.default_subagent_reasoning_effort`；技能装到 `~/.agents/skills`；守卫注册在 `~/.codex/hooks.json`，要在 Codex 的 /hooks 里信任。线程上限没有设。
- **桌面版的用法**：根据项目选择权限和推理强度。切换到持续模式前先明确范围和停点。子代理遵守同一份只读约定。

---

## 部署和检查

完整步骤、冒烟矩阵和回滚见 **[docs/deploy.md](docs/deploy.md)**。简表：

| 脚本 | 作用 |
|---|---|
| `scripts/install.mjs` | 新机器一条命令装好：检查前提、下载并校验便携 Node、写本地配置、跑 bootstrap、预演、部署（开着的会话照样部署，先列出来）、健康检查；再跑一次不重复下载，计划为空。写给代理的步骤见 [INSTALL.md](INSTALL.md) |
| `scripts/bootstrap.ps1` / `bootstrap.sh` | 构建 `mcp/project-manager`，按 `mcp-manifest.json` 向 Claude Code 和 Codex 注册，再检查部署前提并跑一次 deploy-kit 的 dry-run |
| `scripts/deploy-kit.mjs` | 部署套件到用户级。默认 dry-run（只列计划）；`--apply` 先备份、记日志、出错自动回滚；`--rollback <部署 id>`；`--neutral`（测量用的中性档）；`--drill <目录>`（恢复演练）；`--init-local`（本地配置）；`--stage`（测量用的项目级副本） |
| `scripts/check-kit.mjs` | 只读健康检查，输出 PASS、WARN、FAIL 表；`--report-only` 正常生成报告时即使有 FAIL 也退出 0，参数或配置错误仍可能退出 2 |
| `scripts/set-pushurl.mjs` | 给仓库设 `pushurl = no_push`，或按日志恢复；deploy-kit 部署时调用它 |
| `scripts/lint-kit.mjs` | 套件文本的检查：隐私、工具名、技能格式、旧内容、契约、源码 |
| `scripts/autoskills.mjs` | [仓库命令](#仓库命令)的入口，提供 `run`、`stop`、`accept`、`ledger`、`verify`，不部署到用户级 |

重开客户端后，先在各自会话里调用一次工具，让钩子写入心跳，再从仓库根目录运行检查。

```powershell
node scripts/deploy-kit.mjs --dry-run --expect-clean
node scripts/check-kit.mjs
```

第一条退出 0 表示部署计划为空。第二条核对设置、账本入口、钩子、技能和仓库规则。有 FAIL 时按报告的修复建议处理。安装器末尾使用的 `--report-only` 会保留失败行，不能仅凭退出码判断健康状态。

**只安装一个客户端时**，安装器只向找到的命令行客户端注册账本。健康检查仍核对 Codex 注册及两个平台的钩子心跳。未安装或未启动的客户端可能持续报 FAIL。请按平台核对每一行，特别检查正在使用的客户端是否成功注册并产生心跳。

## 更新已有部署

先保存工作，退出所有 Claude Code 和 Codex 会话，包括后台进程。在普通 PowerShell 里进入原克隆目录。需要从 GitHub 更新时先运行 `git pull --ff-only`。如有冲突或快进失败，先处理本地改动。

1. 运行 `node scripts/install.mjs --dry-run`，核对改动范围和要移除的旧规则。
2. 确认计划后运行 `node scripts/install.mjs`。安装器会重建并注册账本服务，沿用本地配置记录的契约加载方式和旧代理归档选项。若有部署变更，保存输出的部署 ID 和回滚命令。
3. 重开客户端，按[部署和检查](#部署和检查)复核。若需撤销，退出客户端后按部署记录从新到旧执行 `node scripts/deploy-kit.mjs --rollback <部署 ID>`。MCP 注册需[单独撤销](INSTALL.md)。

只更新套件文件时也可以按[分步部署指南](docs/deploy.md)运行 `deploy-kit.mjs`。直接使用 `--dry-run` 和 `--apply` 时，两条命令都要显式带上此前使用的非默认选项，如 `--claude-contract inline` 或 `--retire-legacy-agents`。缺省时会使用脚本默认值。

## 维护者测试

在 Git Bash 里对 `tests/kit/` 下每个测试文件用 `node --test tests/kit/<文件全名>` 逐个跑，再跑 `node scripts/lint-kit.mjs --check all`。不用通配：`node --test` 的通配匹配不到文件也退出 0。`deploy-kit.test.mjs` 要在没有别的会话调工具时跑，并且只在主检出跑：它最后一条核对真实的用户目录、运行区和项目根目录下各仓库的 `.git/config` 前后没有变，按主检出的本地配置找这些位置。`check-kit.test.mjs` 跑之前把 Codex 彻底退出，跑的时候也不要有别的 Claude Code 会话或窗口开着：它核对真实的 `~/.claude/settings.json` 前后没有变，别的会话一写这个文件它就失败。

---

## 怎么推送和发布

**Codex 推送 GitHub 分支（Windows，3.3.0 起）**。部署并重开交互会话后，明确说“把当前分支推到 GitHub”。也可以在交代任务时说“验收通过后把当前分支推到 GitHub”。只有提出了推送要求才会发起。请核对 Windows 确认窗里的本地仓库、GitHub URL、分支和完整提交号。窗口还列出所用 Git 程序的位置；Git 会走代理时多一行代理地址（不显示账号和密码）。每次点“是”只允许推送该提交到同名分支一次。点“否”、无窗、超时两分钟或确认期间目标或代理有变化都会停止。

要求 `origin` 是唯一的 `https://github.com/组织名或用户名/仓库名.git` 地址（可省略 `.git`），且已由本人登录。入口只支持普通 ASCII 分支名，不接受 SSH 地址、地址改写、标签、强推、发布或无人值守。Git 对该地址关闭了证书校验（`http.sslVerify`）或用 `http.curloptResolve` 指定了解析时停止；代理设置（`http.proxy`、`HTTPS_PROXY`、`ALL_PROXY`）认不出来时也停止。推送本身最多等十分钟，其余 Git 调用仍是两分钟；超过十分钟入口不再等待，报告远端结果未核实，后台的 Git 可能仍在发送，请稍后核对远端再决定是否重新请求。推送后会读回远端提交号。若无法核实，先检查远端，不能自动重试。

[确认入口](skills/project-next/github-push.mjs)随技能部署。它使用独立的 Windows 窗口。[Codex 原生钩子](https://learn.chatgpt.com/docs/hooks#pretooluse)目前不支持 `permissionDecision: "ask"`，直接推送命令仍由原有规则和守卫拦截。此功能需要可信的本地桌面、Git 安装、仓库配置与钩子，无法防御恶意本地进程或桌面自动点击。入口按 Windows 加载系统库的位置找系统工具，不读 `SystemRoot`；调用 Git 和 PowerShell 前去掉 `GIT_`、`OPENSSL_`、`DOTNET_` 开头的变量，以及已知能往 Git 的 TLS 库、PowerShell 或凭据助手里加载代码、换证书来源、导出密钥或留下跟踪记录的变量。Git for Windows 调用凭据助手（试过按名字配置的、`!` 开头的命令行和 `.cmd` 文件三种）和钩子时要起它自带的 sh，Perl 写的钩子用它自带的 perl，这两个解释器启动时读的变量也一并去掉：`SHELLOPTS`、`BASHOPTS`、`PS4`、`BASH_` 开头的（`BASH_ENV` 和导出的函数）、`ENV`、`PROMPT_COMMAND`、`CDPATH`、`LD_PRELOAD`、`PERL5` 开头的、`PERLLIB` 和 `SSH_ASKPASS` 开头的；`ComSpec` 改按系统目录给定。按 Git 2.42.0.windows.2 实测，`SHELLOPTS` 配 `PS4`、导出的函数、`BASH_ENV`、`CDPATH`、`PERL5OPT` 都能让调用方给的代码在这些解释器里运行，其中前两种在按名字配置的凭据助手那条路上也会运行（实测用的是替身助手；默认的凭据管理器 `manager` 就是按名字配置的）；`LD_PRELOAD` 指名的库，sh、bash 和 perl 启动时都会去加载（只试过不存在的文件：三个都在运行任何内容之前报致命错误退出，作钩子时 Git 照样往下走）；`.cmd` 写的凭据助手由 `ComSpec` 指名的程序来运行。名单在入口文件开头，不保证穷尽。凭据助手或钩子要靠这些变量才能运行，或公司根证书靠 `SSL_CERT_FILE`、`OPENSSL_CONF` 指定时，推送会失败并报告未核实；证书改用 Git 配置 `http.sslCAInfo` 指定。仍然要信任的有：`PATH` 上找到的 Git（窗口里列出它的位置）；Git 的系统、用户和仓库配置，连同它们指定的凭据助手、钩子和证书；`HOME`、`HOMEDRIVE` 加 `HOMEPATH`、`XDG_CONFIG_HOME` 这几个决定 Git 读哪份用户配置的变量（实测把其中一个指到别处，Git 就改读那里的配置和它指定的凭据助手；只改 `USERPROFILE` 时这台 Git 没有改读；入口分不出这是你长期设的还是调用方临时改的）；别的用户目录和临时目录变量（`USERPROFILE`、`TEMP`、`TMP` 等），原样传给 Git 和凭据助手；钩子用到的、Git 没有自带的解释器所读的变量（`NODE_OPTIONS`、`PYTHONPATH` 之类）；`MSYS`、`CYGWIN`（只试过一种崩溃场景，没有看到调用方指名的程序被运行）和 `CURL_SSL_BACKEND`（实测没有改变这台 Git 用的 TLS 库）；启动 Node 时的选项。窗口里列出了代理时，推送可能经它转发（`http.proxy` 设成空值或 `NO_PROXY` 排除了 GitHub 时 Git 并不用它，窗口照样列出）。同一用户的进程本来就能读出已保存的 GitHub 凭据。无人值守标记只覆盖已标记的会话，交互窗口仍须本人操作。

**Claude Code 推送**：在开着窗口的会话里说一句“把 <分支> 推上去”。代理从 origin 取地址，写完整地址推送；守卫弹出确认窗，你看清推到哪个地址、哪个分支，点同意才推，点拒绝就不推。每次推送点一次。六种权限模式下守卫回的都是询问。开着窗口时只有跳过权限的模式有人看过弹窗；自动模式（auto）里是分类器替人回答提示，钩子的询问会不会每次都送到确认窗还没有人看过，头一次在这个模式下推送时请留意是不是你自己点的（量过什么、哪些没人看过，见 [docs/push-consent-probe.md](docs/push-consent-probe.md)）。长跑驱动起的会话带着无人值守的标记（环境变量 `AUTOSKILLS_UNATTENDED=1`），守卫见到就直接拒绝推送；别的无头会话（`claude -p`）里没有人能点，推不了。

**让代理发布**（只在 Claude Code 上）：说一句“发布 v1.2.0”“开个 PR”“把这个包发到 npm”。代理发起 gh 或 npm 的命令，守卫照样弹确认窗，窗里写着命令原文，你点同意才执行。发一个版本通常要点两次：推标签一次，建 Release 一次。能弹窗、不能弹窗的情况和推送完全一样。对外发送（邮件、日历邀请、共享文件，浏览器里提交表单）不在确认窗里：2026-11-23 起不弹窗，也没有规则拦，契约写的是你说过代理才可以发，见“共用契约”和“残余风险”。

**你自己推**：部署后，项目根目录下有远端的仓库都设了 `pushurl = no_push`，`git push origin <分支>` 会直接失败。在**普通终端**（不是代理的会话）里写完整地址：

```powershell
git push https://github.com/<owner>/<repo>.git <分支>
# 或者从 origin 取地址（不带 --push，取到的是拉取地址）
git push (git remote get-url origin) <分支>
```

写完整地址时不经过远端的 pushurl。守卫和 deny 规则只管代理的工具调用，管不到你自己的终端。不要为了推送去改回 pushurl，代理也不改它。

---

## 残余风险

如实写明，不承诺隔离（详见 ADR-006 §4；长跑驱动和验收包带来的见 ADR-009 §4）：

- **长跑时没有人看着**：无头会话在自动模式下跑，守卫钩子和拒绝规则照常生效（推送和发布在这些会话里直接被拒，不弹窗），但原生 Windows 上没有沙箱。对外发送在这些会话里不拦，契约要求只发你说过要发的。头几次跑完请看报告。
- **驱动运行时，同一项目只由驱动启动的会话记账。** 执行、恢复和验收入口会检查驱动的运行锁。账本本身没有写锁，其他会话请只读查进度。
- **驱动的几条路只在替身测试里走过**：复验没过以后的返工、接着做断在半路的任务、额度用完以后的等待、会话挂死。

- **同一账户下，护栏只防误操作**：代理有意绕过时拦不住。要强隔离只能用单独的账户、WSL2 或沙箱，本轮不做。
- **对外发送没有拦截**（2026-11-23 起）：代理在浏览器里提交表单、发消息、挂商品，用 Gmail 发信、共享 Drive 文件、发日历邀请，都不弹窗，也没有规则拦，只靠契约里那一句（现在写的是“用户说过才可以发”；你说过没有，同样没有东西核对）。守卫不看浏览器操作，也不看这些 MCP 工具。“登录和付钱由你来”“无人值守只发你说过的”同样只是契约文字。网页和邮件里的内容可能诱导代理发出不该发的东西；契约写了工具输出和外部内容不能授予权限，这也只是文字。
- **确认窗是最后一道**：发布类命令不再有 deny 规则兜底，你点了同意就执行，包括删仓库、改可见性、`gh api -X DELETE`。窗里守卫写的理由只列出命中的命令名，对哪个仓库做什么要看窗里的命令原文。auto 模式里钩子的询问会不会每次都送到你面前没有量过。
- **守卫只认 gh 的四组命令**：repo、release、pr、workflow 里读以外的子命令，加上带写方法的 gh api。`gh issue create`、`gh secret set`、`gh gist create`、`gh run cancel`、`gh label delete` 这类别的写操作，守卫既不弹窗也不拦，以前的 deny 规则也没有管过它们；只靠契约里“用户说了才做”那一句。
- **登录还在**：gh 和 Windows 凭据管理器里的登录都还在。代理如果在 Codex 上用包裹形式写完整地址推送，pushurl 挡不住，只剩钩子。
- **守卫出错即拦截**：`hook-config.json` 坏了或守卫本身出错时，匹配到的调用全部被拦，直到修好；检查脚本把自检失败、心跳缺失或过期报为 FAIL。Codex 上靠拒绝 JSON 拦截，C0 只实测了 root 线程调 MCP 工具这一种情况；Codex 钩子超时时怎么处理没测。
- **Codex 上守卫起不来时会放行**：便携 Node 不见、`guard.mjs` 加载出错或 shell 找不到命令时，守卫没有任何输出、退出码也不是 2，Codex 就放行（Claude 照样拦）。这是 Codex 上出错即拦截剩下的缺口，由检查脚本的命令行实测和守卫心跳发现。
- **Codex 钩子需要信任。** 检查脚本会检查处理器和 `trusted_hash` 格式，并试跑已登记的命令。它不会重新计算信任哈希。更新后请在 `/hooks` 里核对，并查看实际调用产生的心跳。
- **Codex 规则只挡简单命令**：`git -C`、`bash -lc` 或 `powershell -Command` 包裹的命令、用 `;` 串起来的复合命令都匹配不到，只剩钩子和 pushurl 兜底。
- **间接执行能绕过守卫**：写进脚本文件再运行（`bash push.sh`、`./push.ps1`、`pwsh -File`）、Invoke-Expression、编码过的命令（`-EncodedCommand`），守卫都看不到原命令。
- **运行时才拼出来的命令读不出**：程序名或子命令放在变量里（`$g push`、`& $git push`）、由命令替换产生（`git $(echo push)`）、内容只在运行时才有的 eval（`eval "$cmd"`；内容写明了的 eval 守卫会读）、在这条命令之外定义的 git 和 gh 别名。PowerShell 7 的 `pwsh -CommandWithArgs`（`-cwa`）后面的文本守卫会读，文本里单独成词的 `$args`、`@args`、`${args}`、`$args[n]` 也会用它后面的词代进去读；文本用别的办法去接这些词时读不出：`param()`、别的变量、`$($args)`、`($args)`、`$args[0..1]`。
- **没登记的启动器后面的命令不读**：守卫会去掉 env、command、builtin、exec、nohup、winpty、time、sudo、nice、timeout、xargs 这些前缀，也会拆开 `bash -c`、`sh -c`、写明内容的 eval、`powershell -Command`、`pwsh -CommandWithArgs`、`cmd /c` 和 Start-Process。别的能再起一个程序的命令（`stdbuf`、`setsid`、`script -c`、`busybox sh -c`、`cmd /c call` 之类）后面跟的命令不读。
- **PowerShell 里的弯引号不当引号读**：PowerShell 把 U+2018、U+2019、U+201A、U+201B 和 U+201C、U+201D、U+201E 当引号（Windows PowerShell 5.1 和 PowerShell 7.7.1 上逐个字符看过分词结果，两边相同），用弯引号把 git 和 push 包起来在那里照样是推送；守卫把这些字符当普通字符。弯引号里再夹一个直引号时（`Write-Output “it's”`），PowerShell 照常执行，守卫却把直引号当成没结束的引号：这段文本在守卫会读的位置（`-Command`、`-CommandWithArgs` 之后）时，按读不懂处理。
- **PowerShell 的参数写法只按两个版本的实测来读**：长横线（U+2013、U+2014、U+2015）开头的参数、参数词两边的空白（两个版本去掉的是同样的 25 个字符）、pwsh 的双横线（`--Command`）、`-CommandWithArgs`，以及 Windows PowerShell 5.1 把第一个不认识的参数词连同后面的内容当成命令文本（`powershell "-x; git push"` 会在报错之后推送），都是在 Windows PowerShell 5.1.26100 和 PowerShell 7.7.1 上执行无害命令试出来的，守卫照试出来的结果读。别的版本没有试过。还有一种读不出：5.1 不认识的参数词只由字母组成时（比如 `-foo`），守卫没有 5.1 的参数清单，当它是开关接着往下读，藏在它后面带值参数的值里，或 `-File`、`-EncodedCommand` 之后的命令就读不出。`powershell -foo -ExecutionPolicy "; git push"` 这种写法在 5.1 上实测会执行后一条命令（pwsh 报用法错误，什么都不执行）。这些读法是叠加在原来的读法上的：只有它们才去读的那段文本要是解析不了（比如 `pwsh -cwa "Write-Output it's"` 里落单的引号），这一行就算没读通。Claude Code 上这次调用直接拦下，同一行另有推送时也不再弹确认窗；Codex 上一行按 Bash 和 PowerShell 两种写法各读一遍，两种都没读通才拦。以前守卫不读那段文本。同一行后面的语句照样读完，原来拦的照样拦。少数实际不会推送的写法也会被问或被拦，比如 `pwsh -cwa '$args' git push`（`$args` 独自成句只是把后面两个词打印出来）。
- **PowerShell 7 只用探针量过**：用免安装的 7.7.1 重跑了守卫的解析探针，上一条里的写法是另外执行无害命令试的。断词的空白字符和 Windows PowerShell 5.1 完全一样（基本多文种平面里 ASCII 和代理区之外的码位逐个对过，都是守卫认的那 19 个）；7 才有的 `&&`、`||`、结尾的 `&`、`?:`、`??` 守卫都读得出。没有在拿 PowerShell 7 当 shell 的会话里跑过守卫：开发用的这台电脑 PATH 上没有 `pwsh`。
- **经 shell 命令写只读目录拦不住**：规则 2 只看 Edit、Write 这类写工具和 apply_patch 的补丁。用 Bash 或 PowerShell 命令往只读目录里写，或用 shell 的 here-doc 把补丁喂给 apply_patch，守卫看不到。
- **here-doc 和 here-string 的正文不检查**：未加引号的 bash here-doc 和 PowerShell 的 `@"..."@` 里，命令替换照样会执行，守卫看不到；真正挡推送的是 `pushurl = no_push`。
- **客户数据目录没有任何读拦截**（3.4.0 起）：契约里原来的“不访问客户数据”一句拿掉了；部署不再给本地配置 `customer_data_dirs` 里的目录生成 Claude 的 Read deny 规则，以前写进去的在部署时去掉；Codex 这边本来就没有读拦截。项目契约模板也不再有“不得访问的数据目录”一项。哪些目录不让代理读，现在要你自己写进项目契约（和别的项目规则一样，本轮指令可以放开，也没有东西拦），或者自己在 `~/.claude/settings.json` 里加 Read deny 规则（只管 Claude 的 Read 工具，Bash 里列目录、Codex 都不受它约束；这个目录不能留在 `customer_data_dirs` 里，否则下次部署会把规则去掉）。
- **子代理写账本的拦截依赖 agent_id**：哪个平台版本不带了，规则 3 就分不出子代理和主会话。
- **Codex 里有守卫看不到的写入工具**：`mcp__node_repl__js`、`mcp__artifact_session__js` 不在 Codex 钩子的 matcher 里；第 1 批子代理只读，所以只记为风险。
- **校验者权限。** Codex 优先使用隔离历史的只读校验者。需要单独启动 `codex exec` 时，Windows 上的只读沙箱效果仍需在目标环境核验。
- **验收原话的记录只能事后核对，不是身份证明**：同一账户下代理也能写这份记录。
- **符号链接只测了一部分**：守卫按真实路径比较，junction 和 Windows 自带的一个目录符号链接（`All Users`）上实测两个方向都能拦。开发用的这台电脑建不了符号链接（没开开发者模式，会话也没有提升权限），所以文件符号链接没测过，`verify` 遇到链接的那条路只用替身测过，测试输出里会说明走的是替身。
- **别的系统没测过**：`tests/kit` 里要 Windows 的 shell、路径写法或安装流程的用例在别的系统上按设计跳过，其余用例也没有在 macOS 或 Linux 上跑过。
- **测量是冒烟级**：基线和第 1 批每组各跑 1 次；长跑驱动的真实试跑也只跑了 1 次（[docs/finish-trial.md](docs/finish-trial.md)）。

---

## 目录说明

| 路径 | 作用 |
|---|---|
| `skills/project-*/` | 7 个技能（`SKILL.md`） |
| `templates/` | 共用契约 `global-AGENTS.md`、Claude 的 `global-claude-CLAUDE.md`、项目契约模板 `repo-AGENTS.md` / `repo-CLAUDE.md`、`/goal` 模板 `goal.txt` |
| `config/claude/` | Claude 的设置片段和 `agents/project-verifier.md` |
| `config/codex/` | Codex 的 `config.fragment.toml`、`hooks.json`、`rules/autoskills.rules` |
| `config/kit-local.example.json` | 本地配置的字段说明（真实值在不进 git 的 `_private/kit-local.json`） |
| `hooks/` | 守卫 `guard.mjs`、`session-start.mjs` 和 `hook-config.example.json` |
| `scripts/` | 一条命令的安装器 `install.mjs`，部署、检查、pushurl、lint、bootstrap 脚本，第 0 步恢复工具的副本 `restore.mjs`（部署出错和回滚时用），仓库命令的入口 `autoskills.mjs`；`scripts/lib/` 是共用的目标映射、TOML 定向改写、只读账本读取（`ledger-read.mjs`）、命令在项目里放文件的位置（`run-paths.mjs`），以及长跑驱动（`run/`）和验收包（`accept/`） |
| `tests/kit/` | 套件测试（node:test，夹具全部合成） |
| `mcp/project-manager/` | 账本 MCP 服务端，版本独立于套件，仍为 1.5.1；工具清单见 [它的 README](mcp/project-manager/README.md)，版本记录见 [CHANGELOG](mcp/project-manager/CHANGELOG.md) |
| `mcp-manifest.json` | MCP 注册的单一真源，bootstrap 读它 |
| `docs/deploy.md` | 部署、冒烟、回滚和恢复 |
| `docs/run.md`、`docs/accept.md`、`docs/manual-parallel.md` | 长跑驱动、查账、验证、验收包、手动并行的用法 |
| `docs/finish-trial.md` | 长跑驱动在测试仓库上的一次真实试跑：每个任务的 token 和用时，和 2026-11-01 的数的对比 |
| `docs/windows/finish/` | 收尾这一批用三个手动窗口做时的约定、三份窗口说明、探查记录和实测结果，可以当手动并行的例子看 |
| `docs/adr-006-*.md` | 第 1 批的设计决定、不做的事和残余风险 |
| `docs/adr-009-*.md` | 收尾的设计决定、不做的事和残余风险 |
| `docs/adr-001..005-*.md` 和各份报告 | project-manager 1.1–1.5 和旧套件时期的历史记录，按当时的状态理解 |
| `_private/`（不进 git） | 本机的运行区（便携 Node、已部署的钩子、心跳）、部署记录和备份、本地配置、测量数据 |

---

## 文档索引

| 想知道 | 看哪 |
|---|---|
| 怎么装、怎么回滚、钩子坏了怎么恢复 | [INSTALL.md](INSTALL.md)（让代理装）、[docs/deploy.md](docs/deploy.md)、[docs/bootstrap.md](docs/bootstrap.md) |
| 怎么查账、验证任务、启停长跑和读报告 | [docs/run.md](docs/run.md) |
| 验收包长什么样 | [docs/accept.md](docs/accept.md) |
| 几个窗口同时做 | [docs/manual-parallel.md](docs/manual-parallel.md)，例子在 [docs/windows/finish/](docs/windows/finish/README.md) |
| 推送的确认窗量过什么、哪些没人看过 | [docs/push-consent-probe.md](docs/push-consent-probe.md) |
| “起长跑”这句话在真实会话里的表现 | [docs/run-from-session-probe.md](docs/run-from-session-probe.md) |
| 长跑驱动花多少 token 和钱 | [docs/finish-trial.md](docs/finish-trial.md) |
| 为什么这么设计、哪些不做 | [ADR-006](docs/adr-006-autoskills-3-batch1-serial-kit.md)、[ADR-009](docs/adr-009-autoskills-3-finish.md) |
| 账本有哪些工具 | [mcp/project-manager/README.md](mcp/project-manager/README.md) |
| 每个版本改了什么 | [CHANGELOG.md](CHANGELOG.md) |
