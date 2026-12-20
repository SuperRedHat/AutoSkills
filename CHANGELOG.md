# 版本记录

AutoSkills 套件的版本记录。账本服务端 project-manager 有自己的一份：[mcp/project-manager/CHANGELOG.md](mcp/project-manager/CHANGELOG.md)。

## 3.3.0（2026-12-20）

本版让 Codex 在 Windows 的交互会话里逐次确认后推送当前分支，给 Claude Code 加了查账和验证两条仓库命令，加固安装器，并让守卫读出更多写法。账本服务端保持 1.5.1，无需迁移。仓库里的命令可以直接运行。要让新技能、契约和钩子生效，需要重新部署并重开客户端。升级前请先用 `node scripts/install.mjs --dry-run` 核对计划。

- **Codex 持续执行和恢复（AS3-401）。** 精简共用指令，恢复工作时先核对未结束的调用、提交与账本，减少重复执行。保留七个技能的用法和 1.5.1 账本，模型仍由用户选择。
- **Codex 推送（AS3-402）。** Windows 交互会话可按明确请求推送当前 GitHub 分支。每次由本人核对仓库、分支和提交并在窗口点同意。取消、超时、无窗口或目标变动都会停止。直接推送命令和发布仍受拦截。
- **Claude Code 查账与验证（AS3-404、405）。** 新增 `ledger`，可只读查看进度、候选任务和区间。新增 `verify`，可按顺序运行验证，列出命令、退出码和日志，并在提交后核对证据。两条命令都保留在仓库里，详见[查账与验证](docs/run.md#查账与验证)。
- **会话和技能（AS3-406）。** Claude Code 的 SessionStart 可提示套件命令。执行、验收、查进度和快速任务按需调用，缺少提示时沿用原有工具。恢复时核对后台工作，修复后可让原校验者复审。Codex 推送细节移入按需读取的说明。
- **安装（AS3-409）。** 修复 PowerShell 和 Bash 两个安装入口给 `claude mcp get` 传入不支持的作用域参数而中断的问题。注册和移除仍指定用户级，任一客户端查询失败都会停止安装。
- **安装器下载重试（AS3-410）。** 下载便携 Node 时连不上、连接中断或服务器答 5xx 会自动再试，一共最多试三次；用完十分钟时限的那一次和校验不符不重试（4xx 怎么处理见下面 AS3-417）。[INSTALL.md](INSTALL.md) 写明安装命令要给足时间，以及下载失败后怎么办。
- **读账本更稳（AS3-411）。** 账本损坏（任务不是对象、依赖或检查清单不是列表、日志文件结构不对）时，`ledger` 只报一行原因并退出 1；长跑驱动、验收包和 `verify` 读账本时同样按账本不可读处理，写坏的依赖不再被当成没有依赖。主检出路径带反斜杠、是 `//?/` 这类设备路径，或在 Windows 上既没有盘符也不是网络共享（`//server/share`）时，SessionStart 不再给出套件命令。
- **验证更稳（AS3-412）。** `verify` 启动前也拦分组写法里的部署命令；验证命令留下后台进程时不再等到超时（长跑驱动里的验证同样），`verify` 的索引标明日志提前截止；两遍验证不会写进同一个证据目录；`--check` 遇到读不到内容的改动（子模块、自带仓库的目录、链接）一律判过期，证据仍然有效时写出还没提交的文件数；名称不接受 Windows 设备名和以点结尾的写法，`--timeout-min` 超过 35791 算用法错误。详见[查账与验证](docs/run.md#查账与验证)。
- **守卫的读法（AS3-413）。** `cmd //c`、`eval` 后面写出的文本、`winpty`，以及 PowerShell 里用不间断空格等空白隔开的写法（当时只按 Windows PowerShell 5.1 实测；PowerShell 7 在下面的 AS3-420 用解析探针补测，结果相同），现在同样读得出推送和发布。没有新增规则；`eval` 和 `cmd //c` 后面引号或括号不成对的文本现在按读不懂拦下，PowerShell 里个别原先被这类空白误判的命令不再拦。
- **Codex 推送入口加固（AS3-414）。** 入口不再按 `SystemRoot` 找系统工具，调用 Git 和 PowerShell 前去掉 `GIT_`、`OPENSSL_`、`DOTNET_` 开头等变量：调用方设的 `GIT_` 变量不再生效，靠 `SSL_CERT_FILE` 或 `OPENSSL_CONF` 指定公司根证书的环境要改用 `http.sslCAInfo`。Git 对该地址关闭证书校验、指定解析或代理认不出来时不推送；确认窗另列所用 Git 和代理。经链接路径启动照常运行。推送本身最多等十分钟，超时报告未核实。
- **文字修正（AS3-415）。** 技能补回“仍可继续时”才取下一项的条件，写明没有区间时怎么查账、`--awaiting-pass` 的适用范围要另核对、压缩后复用证据前怎么核对快照（已提交且工作区干净，Claude Code 用 `verify --check`）。用户级契约指明 Codex 上的推送走专用入口。
- **安装器收尾（AS3-417）。** 服务器答 408、429 也自动再试。404 这类重跑也得到同样答复的 4xx 只试一次，提示不再叫人先原样重跑，直接给手动下载的做法。安装被强行终止时留在运行区的临时目录 `.install-<进程号>`，下一次安装会删掉；同号的进程还在时留着并提示。便携 Node 要放的路径里有空格、括号、引号或中文这类字符时（比如 Windows 用户名是两个词），安装器在下载之前就停下，退出码 2，并说明换到哪里克隆；以前要跑到部署预演才报冲突。[INSTALL.md](INSTALL.md) 写明克隆位置怎么选、两种下载失败提示怎么读，以及在 Codex 里推送前要本人做的事；安装器结尾的提示加了同一条。
- **Codex 推送入口再去掉一批变量（AS3-418）。** Git for Windows 调用凭据助手和钩子时起它自带的 sh，Perl 写的钩子用它自带的 perl。按 Git 2.42.0.windows.2 实测，调用方设的 `SHELLOPTS` 配 `PS4`、导出的函数、`BASH_ENV`、`CDPATH`、`PERL5OPT` 都能让它给的代码在这些解释器里运行，前两种在按名字配置的凭据助手那条路上也会运行（默认的凭据管理器就是按名字配置的）；`LD_PRELOAD` 指名的库，sh、bash 和 perl 启动时都会去加载（只试过不存在的文件，三个都报致命错误退出）；`.cmd` 写的凭据助手由 `ComSpec` 指名的程序来运行。入口现在把这些连同 `ENV`、`BASHOPTS`、`PROMPT_COMMAND`、`PERL5LIB`、`PERLLIB`、`SSH_ASKPASS` 一起去掉，`ComSpec` 改按系统目录给定。钩子或自写的凭据助手靠这些变量才能运行时，推送会失败并报告未核实。`HOME`、`XDG_CONFIG_HOME` 这类决定 Git 读哪份用户配置的变量，以及用户目录、临时目录、代理和 Git 没有自带的解释器的变量照旧保留并信任，README 的“怎么推送和发布”写明了哪些仍然要信任。这一条要等下一次部署才在用户级生效。
- **文档对齐（AS3-419）。** [docs/deploy.md](docs/deploy.md) 的“怎么推送”补上 Codex 的专用入口，不再写 Codex 上推不了；README 的“前提”和守卫规则 1 两处也指到“怎么推送和发布”。README 的残余风险按守卫文件头的已知缺口补了四条：运行时才拼出来的命令、没登记的启动器、PowerShell 里的弯引号、经 shell 命令写只读目录。下面 3.2.0 的标题补上发布日期。
- **补测 PowerShell 7 和符号链接（AS3-420）。** 守卫的判定没有改，只改注释、测试和说明。用免安装的 PowerShell 7.7.1 重跑解析探针：断词的空白字符与 Windows PowerShell 5.1 逐个码位相同，7 才有的 `&&`、`||`、结尾的 `&`、`?:`、`??` 守卫都读得出，测试钉住。新发现两处守卫当时读不出的写法（下面的 AS3-423 已经读出）：PowerShell 7 的 `-CommandWithArgs`（`-cwa`），以及两个版本都当成参数前缀的长横线（U+2013、U+2014、U+2015，例如用长横线写的 `powershell –Command "…"`）；弯引号的清单补上 U+201B。符号链接：本机建不了，改用 Windows 自带的目录符号链接核对了只读目录规则；有两个用例要建链接：建不出时，一个在测试输出里说明走的是替身，另一个说明那一部分没有跑。非 Windows 平台没有测，README 照实写明。
- **守卫读出 PowerShell 参数的更多写法（AS3-423）。** 上一条记下的两处缺口，负责人定要改。只改读法，没有新增规则。现在读得出：用长横线（U+2013、U+2014、U+2015）开头的参数，在 `powershell`、`pwsh` 自己的命令行上和 PowerShell 文本里 Start-Process、Set-Location 的参数位置都算；PowerShell 7 的 `pwsh -CommandWithArgs`（`-cwa`），后面的文本照读，文本里单独成词的 `$args`、`@args`、`${args}`、`$args[n]` 用它后面的词代入。实测时还发现同一处的另外三种写法，一并读出：参数词两边带空白（两个版本去掉的是同样的 25 个字符，U+FEFF、U+180E 这类不去掉）；pwsh 的双横线（`--Command`）；Windows PowerShell 5.1 把第一个不认识的参数词连同后面的内容当成命令文本，`powershell "-x; git push"` 会在报错之后推送。每一条都先在 Windows PowerShell 5.1.26100 和 PowerShell 7.7.1 上用无害命令试过：整个基本多文种平面里只有这三个长横线被当成参数前缀；带长横线的词传给 git、gh、bash 时原样不变，它们不当选项，所以 git 和 gh 的选项读法没有动。原来的读法保留，新读法叠加在上面，以前拦的照样拦：新旧两版在 30 万条生成的命令行上按三种读法（PowerShell、Bash、Codex 的两种都读）各读一遍，没有一条是旧版拦而新版不拦的，不含这些写法的命令行两版结果完全相同。只有新读法才去读的那段文本要是解析不了（比如 `pwsh -cwa "Write-Output it's"` 里落单的引号），这一行就算没读通：Claude Code 上这次调用直接拦下，同一行另有推送时也不再弹确认窗；Codex 上要 Bash 和 PowerShell 两种读法都没读通才拦。以前守卫不读那段文本。同一行后面的语句照样读完。新读法也会多问或多拦少数实际不会推送的写法，测试钉住了这两条：`pwsh -cwa '$args' git push`（`$args` 独自成句只是把后面两个词打印出来）和 `powershell ––Command "git push"`（用两个长横线写；Windows PowerShell 5.1 遇到双横线什么都不执行）。仍读不出的两种，记在已知缺口里并由测试钉住：`-CommandWithArgs` 的文本不用单独成词的 `$args`、`@args`、`${args}`、`$args[n]`，而用别的办法去接后面的词（`param()`、别的变量、`$($args)`、`($args)`、`$args[0..1]`）；Windows PowerShell 5.1 不认识的参数词只由字母组成（如 `-foo`），而命令藏在它后面带值参数的值里，或 `-File`、`-EncodedCommand` 之后（`powershell -foo -ExecutionPolicy "; git push"`，5.1 上实测会执行后一条）。这一条要等下一次部署才在用户级生效。
- **Codex 上推送被拦时的提示（AS3-424）。** 直接写的 `git push` 照旧被拦，判定没有改，只改提示的文字。Codex 规则文件里那一条原来写“代理不推送；需要推送时由用户本人在普通终端里做”，现在写明：用户明确要求把当前分支推到 GitHub 时，主控走 project-next 技能的专用推送入口，由用户本人在确认窗里点同意，子代理不推送。守卫的拒绝理由补了同一句，原有的句子没有动。这一条要等下一次部署才在用户级生效。

## 3.2.0（2026-12-12）

本版新增 Windows 一键安装，优化 Codex 的任务执行流程，并调整对外发送规则。账本服务端保持 1.5.1，无需迁移。升级前请留意对外发送和仓库推送设置的变化。

### Codex 任务执行

- “自动完成这个项目剩下的所有任务”和 `$project-next` 共用入口。检查运行锁和工作状态，遇到中断时先对账，已核实且没有变化的结果可以复用。
- [按需读取账本](skills/project-next/codex-read.md)。单项查询按 ID 查详情，范围选择先筛选任务和依赖，进度问题先看简报。精简常驻契约和技能描述。
- [连续执行工具步骤](skills/project-next/codex-batch.md)。支持编排的客户端可在同一轮完成独立查询、顺序等待验证或逐步记账。失败、结果含糊或缺证据时中止后续步骤。独立校验、阶段门和本人验收要求保留。
- 主模型由用户选择。子代理按用户明确指定的模型运行，未指定时采用会话默认。整项任务的模型调用次数与用量取决于实际执行路径。

### 修复与文档

- 修复健康检查在新机器上只查旧构建位置导致的误报。旧位置缺失时，检查器会沿 Claude Code 或 Codex 注册的路径查找账本脚本，报告中会标明来源。
- 更新[使用指南](README.md)、[账本说明](mcp/project-manager/README.md)、[手动并行实例](docs/windows/finish/README.md)和测试样例说明。

### 新增：从 GitHub 一键部署

- **一条命令的安装器 `scripts/install.mjs`**。克隆后在仓库目录里跑 `node scripts/install.mjs`，它依次完成：检查前提（Windows、Windows PowerShell、Node 20 以上、npm、Git，以及 Claude Code 或 Codex 的命令行）→ 下载便携 Node 24.22.2（按写死的 SHA-256 校验通过才解压，也可以用 `--node-zip` 指定已下载的文件）→ 写本地配置 → 构建并注册 project-manager → 预演 → 部署 → `check-kit --report-only`，最后列出剩下要你做的事和回滚命令。开着的 Claude Code、Codex 会话照样部署（`--allow-running`），安装器先把它们列出来。再跑一次不会重复下载，计划为空。`--dry-run` 只看计划，什么都不写。
- **写给代理的 [INSTALL.md](INSTALL.md)**。对 Claude Code 或 Codex 说“帮我从 https://github.com/SuperRedHat/AutoSkills 部署这个项目”，代理照它克隆、安装、转告装完要做的事。README 开头加了这一段。
- **恢复工具收进仓库**：`scripts/restore.mjs`，是第 0 步原件的逐字节副本。`deploy-kit --init-local` 新生成的配置指向它；已有配置里的 `restore_tool` 不改。以前新机器缺它就部署不了。
- **`.gitignore` 加 `/_private/`**，新克隆里的本地配置、运行区和部署记录不会被误提交。
- 项目契约（根目录的 AGENTS.md、CLAUDE.md）开头写明只管开发 AutoSkills 的会话，装 AutoSkills 照 INSTALL.md 做。

已知的限度：只在 Windows 上；装完要你自己重开 Claude Code 和 Codex，用 Codex 的还要在 `/hooks` 里信任一次钩子；账本服务的注册不在部署的备份里，回滚不撤销（INSTALL.md 写了撤销命令）；下载不读 `HTTPS_PROXY`，有代理时用浏览器下载后加 `--node-zip`。

### 放开对外发送：变了的行为

- **对外发送不再是零例外规则**。共用契约里新加一条：在浏览器里提交表单、发消息、挂商品，发邮件，共享文件，发日历邀请，代理可以自己做，任务需要就做，不用另外请示；无人值守的会话只发你说过要发的；登录和付钱（下单购买、付款、转账）由你自己操作，要登录时代理停下来等你，不输入密码，不复制凭据文件；挂商品时平台自动收的费用不算付钱。零例外规则只剩“不改只读目录；不访问客户数据”。
- **用户级设置里对外发送的 7 条 deny 规则在部署时去掉**：Gmail 发信、回复、转发，Drive 共享，日历建事件、改事件、回复邀请。设置片段里不再有 deny 规则；只读目录和客户数据目录的规则照旧由部署脚本生成，你自己另加的规则不动；只是你要是自己再写回这 7 条（或以前去掉的推送、发布那 100 条）里的某一条，下次部署还会把它去掉。预演的理由里单独列出这 7 条。
- **检查脚本**：不再检查“对外发送的 deny 规则都在”；用户级设置里还留着这 7 条时报 WARN（重新部署就去掉）。

没有变的：推送和发布照旧要你在确认窗里点同意；守卫钩子没有改；Codex 的规则文件没有改；`pushurl = no_push` 照旧设。

### 升级

已有部署请先更新本地代码。退出所有 Claude Code 和 Codex 会话后，在主检出的普通 PowerShell 里预览改动，核对无误后再应用。

```powershell
node scripts/install.mjs --dry-run
node scripts/install.mjs
```

安装器会沿用已记录的契约加载方式和旧代理归档选项。若有部署变更，保存输出的部署 ID 和回滚命令。重开客户端并确认 Codex 的钩子信任状态，各调用一次工具后，运行 `node scripts/deploy-kit.mjs --dry-run --expect-clean` 和 `node scripts/check-kit.mjs`。如需同时归档旧代理，先看[部署范围与回滚说明](docs/deploy.md)。

### 已知的限度

- 对外发送没有任何拦截，只靠契约文字；守卫不看浏览器操作和这些 MCP 工具。网页和邮件里的内容可能诱导代理发出不该发的东西。
- “登录和付钱由你来”“无人值守只发你说过的”也只是契约文字，没有程序检查。
- Claude Code、Codex 和浏览器扩展自己的安全规则不归套件管，模型仍可能对某些发送先问你一句。

## 3.1.0（2026-11-21）

3.0 之后的四个小项。账本服务端没有改，仍是 1.5.1。

### 新增

- **一句话起长跑**（2026-11-20）。在 Claude Code 会话里跟主控说一句“起长跑”（可以带截止时间、任务个数、模型和档位），它先把自己的记账收尾，然后在新开的 PowerShell 窗口里起长跑驱动。驱动还在跑的时候，起它的会话、说“继续”的会话和处理验收的会话都只读，不写账本。会话不自己删驱动的锁。只改了技能文字：project-next（新加 `long-run.md`）、project-resume、project-feedback。用法见 [docs/run.md](docs/run.md)，真实会话里的表现见 [docs/run-from-session-probe.md](docs/run-from-session-probe.md)。
- **长跑驱动给它起的会话打无人值守标记**。环境变量 `AUTOSKILLS_UNATTENDED=1`，守卫见到就拒绝推送，不看权限模式。
- **检查脚本多了两条现场探查**：推送（Claude 上询问、Codex 上拒绝）和带无人值守标记的推送（两边都拒绝）；另有一行报告用户级设置里点名 `git push` 的规则。

### 变了的行为

- **推送不再一律被拒，改成要你点同意**。代理发起的 `git push`，守卫在 Claude Code 上回“询问”，由 Claude Code 弹出确认窗，你点同意才执行。每次推送点一次。
  - 六种权限模式（default、acceptEdits、plan、bypassPermissions、auto、dontAsk）守卫回的都是询问。
  - 读不出权限模式、带无人值守标记的会话、Codex、守卫出错时，照旧拒绝。
  - 对外发送（邮件、日历邀请、共享文件这类 MCP 工具）照旧拒绝。
- **发布也改成要你点同意**（负责人 2026-11-21 定）。gh 的写操作（repo、release、pr、workflow 里读以外的子命令）、带写方法的 gh api、npm publish，守卫在 Claude Code 上回“询问”，能弹窗和不能弹窗的条件与推送完全一样；和推送写在同一条命令里也是一次询问。删仓库、改可见性这类撤不回来的操作也在里面。
- **共用契约里推送和发布从零例外规则里拿了出来，单列一条**：默认不做，你说了才发起；推送时代理从 origin 取地址、写完整地址推送，不向你要地址，不改 pushurl；推不推由你本人在确认窗里点同意决定，文字里的“已同意”不算数。
- **用户级设置里推送和发布的 100 条 deny 规则在部署时去掉**：`git push` 10 条，gh 的写操作和 `npm publish` 90 条（Bash 和 PowerShell 各一半）。deny 规则先于钩子的询问，留着就弹不了窗。对外发送类 MCP 工具、只读目录和客户数据目录的 deny 规则不动，你自己另加的规则不动，`pushurl = no_push` 照旧设。
- **检查脚本**：现场探查里 `npm publish` 从“要被拒绝”改成和推送一样（Claude 上询问、Codex 上拒绝）；不再有 Bash 和 PowerShell 两行 deny 规则的检查；用户级设置里还留着点名 gh 或 npm publish 的 deny 规则时报 WARN。

### 升级

在主检出里、关掉所有 Claude Code 和 Codex 会话以后：

```powershell
node scripts/deploy-kit.mjs            # 先看计划
node scripts/deploy-kit.mjs --apply
node scripts/check-kit.mjs
```

以前部署时带过 `--retire-legacy-agents` 的，这次也带上。回滚见 [docs/deploy.md](docs/deploy.md)。

### 已知的限度

- 开着窗口的会话里，只有跳过权限的模式（bypassPermissions）下的确认窗有记录在案的观察。auto 模式里是分类器替人回答提示，钩子的询问会不会每次都送到确认窗，没有量过；头一次在这个模式下推送时请留意是不是你自己点的。
- dontAsk 模式按它的设计多半会把要问的调用直接拒掉，所以这个模式下大概还是推不了。
- “点拒绝以后确实没有推出去”没有留下证据。
- 守卫只认 gh 的 repo、release、pr、workflow 四组和 gh api。`gh issue`、`gh secret`、`gh gist`、`gh run` 这类别的写操作既不弹窗也不拦，这一点和以前一样。
- 发布类命令不再有 deny 规则兜底，确认窗是最后一道。窗里守卫写的理由只列出命中的命令名，对哪个仓库、哪个包做什么要看窗里的命令原文。
- 确认窗里守卫写的那句理由不带推到哪个地址和分支，要看窗里显示的命令原文。
- 守卫看不到的写法（写进脚本再运行、编码过的命令、here-doc 的正文）不会弹窗；真正兜底的是 `pushurl = no_push`。

量过什么、怎么量的，见 [docs/push-consent-probe.md](docs/push-consent-probe.md)。

## 3.0（2026-11-19）

本地标签 `v3.0`。由两部分组成：

- **第 1 批**（2026-11-01 部署）：串行的共用契约、7 个 `project-*` 技能、守卫钩子和 SessionStart 钩子、两个平台的设置片段、部署和检查脚本。旧套件的其余技能和 CouncilFlow 退役。设计决定见 [ADR-006](docs/adr-006-autoskills-3-batch1-serial-kit.md)。
- **收尾**：长跑驱动（`scripts/autoskills.mjs run`、`stop`）、验收包（`accept`）、手动并行的技能文字。设计决定见 [ADR-009](docs/adr-009-autoskills-3-finish.md)。

自动并行、账本 2.0 和 runner 做到试点为止，存档在分支 `p0` 和 `as3-359`，不接着做。

## 更早

`v2.0` 和 `v1.5.1` 是旧套件时期的标签。那一段的记录在 `docs/` 下的各份报告和 ADR-001 到 ADR-005 里，按当时的状态理解。
