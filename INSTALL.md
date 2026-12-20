# 安装 AutoSkills（写给代理）

使用者对你（Claude Code 或 Codex）说“帮我从 https://github.com/SuperRedHat/AutoSkills 部署这个项目”或者“装 AutoSkills”时，照这一页做。全程不用使用者自己敲命令。要他动手的只有三件：回答你的权限提示；缺前提时同意安装；装完以后在 Codex 里信任一次钩子。以后要在 Codex 里推送到 GitHub 的，另有两件只能他自己做：登录一次 GitHub，每次推送时点确认窗，见第 5 节。只有你自己也下载不了便携 Node 这种极少见的情况，才请他用浏览器下载，见第 4 节。

仓库根目录的 `AGENTS.md` 和 `CLAUDE.md` 是开发 AutoSkills 本身的项目契约，只管在维护者电脑上开发它的会话，不管安装。装 AutoSkills 照本页做。

## 会改什么

动手前用一两句话告诉使用者下面三点，然后接着做。他已经让你部署了，不用再等他确认：

- 在用户目录写 AutoSkills 的共用契约、7 个 `project-*` 技能、守卫钩子和两个平台的设置片段，位置是 `~/.claude`、`~/.codex`、`~/.agents`、`~/.workflow-core`。还会向 Claude Code 和 Codex 注册账本服务 project-manager。
- 部署前自动备份，出错自动回滚，装完给一条回滚命令。
- 克隆目录的上一级当作项目根目录。那下面有远端的 git 仓库会被设上 `pushurl = no_push`，防止代理绕过确认窗推送。

## 1. 前提

只支持 Windows。要有：

| 要什么 | 怎么查 | 缺了怎么办（先征得使用者同意） |
|---|---|---|
| git | `git --version` | `winget install Git.Git` |
| Node.js 20 以上 | `node -v` | `winget install OpenJS.NodeJS.LTS` |
| npm | `npm -v` | 随 Node.js 一起装；缺了就重装 Node.js LTS，同上一行 |
| Windows PowerShell（`powershell.exe`） | `where.exe powershell` | Windows 自带，一般不缺；PATH 里找不到时告诉使用者，不要装别的版本顶替 |
| Claude Code 或 Codex 的命令行，至少一个 | `where.exe claude`、`where.exe codex` | 照各自的官方说明装好命令行 |

刚用 winget 装的程序，你当前的终端可能还找不到，因为 PATH 没刷新。这时可以用完整路径调用，Node 一般在 `C:\Program Files\nodejs\node.exe`；也可以请使用者重开你这个会话，再接着做。

## 2. 克隆

**克隆目录的完整路径只能有英文字母、数字和 `_`、`.`、`-`、`+`、`~`，不能有空格、括号、引号，也不能有中文这类非英文字符。** 守卫钩子用的便携 Node 就放在克隆目录下面，Codex 的钩子命令开头不加引号地写着它的路径，路径里有别的字符，钩子就起不来。

使用者没指定位置时，先看用户目录（PowerShell 里 `$env:USERPROFILE`）合不合这条规则。

合的话，放在 `%USERPROFILE%\projects\AutoSkills`：

```powershell
git clone -c core.autocrlf=input https://github.com/SuperRedHat/AutoSkills.git "$env:USERPROFILE\projects\AutoSkills"
```

不合的话（用户名是两个词或中文时，用户目录里就有空格或中文），放在系统盘的 `projects\AutoSkills` 下，一般就是 C 盘；别的盘上同样写法的位置也行：

```powershell
git clone -c core.autocrlf=input https://github.com/SuperRedHat/AutoSkills.git "$env:SystemDrive\projects\AutoSkills"
```

- Git Bash 里这两个目标分别写 `~/projects/AutoSkills` 和 `"$SYSTEMDRIVE/projects/AutoSkills"`。`-c core.autocrlf=input` 让检出的换行和仓库里一致，不要省。
- 放在系统盘的 `projects` 这类位置时，使用者自己的项目多半不在它下面，第 3 步记得加 `--projects-root`。
- 按 Windows 的默认权限，盘符根目录下新建的文件夹，这台电脑上别的账户也能改里面的文件。多人共用的电脑，请使用者指定一个只有他自己能写、路径又合规则的位置。
- 使用者指定的位置不合规则时，告诉他原因，请他换一个。位置选错了安装器也会拦住：它在下载之前停下，退出码 2，见第 4 节。

已经克隆过的就是升级：在克隆目录里跑 `git pull --ff-only`，再照第 3 步装一次。

## 3. 安装

在克隆目录里跑一条命令，PowerShell 和 Git Bash 都行：

```powershell
node scripts/install.mjs
```

**这条命令要跑几分钟，比你的命令工具默认等的时间长。** 它要下载约 38 MB 的便携 Node、跑 `npm install`、构建，再预演、部署和检查；网慢或杀毒软件在扫文件时会超过 10 分钟。

- Claude Code：Bash 工具默认 2 分钟就终止命令，最长 10 分钟。把超时设到最长，或者放到后台跑、等它结束再读输出。不要同时起第二个安装。
- Codex：把这条命令的等待时间放到允许的最长，或者放到后台跑。
- 命令被中途终止了，就原样再跑一次：下载并校验过的便携 Node 不会再下，已经部署到位的文件不会重写；构建那一步（`npm install`）每次都重跑，所以再跑一遍仍要几分钟。再跑时如果部署那一步报错，把 `install stopped:` 那一行告诉使用者，不要自己删文件。
- 在第 2 步下载或解压时被终止的那一次，会在运行区（`_private/rt`）留下一个临时目录 `.install-<进程号>`，下一次安装在第 2 步把它删掉，输出里有一行 `[done] removed …`。如果那一行是 `[note] … stays`，说明有个同号的进程还在：先确认没有另一个安装在跑，再删它点名的那一个目录，别的不要动。如果那一行是 `[note] could not remove …`，是没删掉：安装照常往下做，把这一行告诉使用者，那个目录由他手动删。

它按顺序做下面 6 步，每步开头打印一行 `--- install n/6: … ---`，出错时看停在第几步：

1. 检查前提。
2. 先看便携 Node 要放的路径合不合第 2 节的规则，不合就停在这里，什么都不下载。然后下载便携 Node 24.22.2，约 38 MB，按仓库里写死的 SHA-256 校验通过后才解压。已经有了就跳过。连不上、连接中断，或者服务器答 5xx、408、429 时它自己再试，一共最多试 3 次；别的 4xx（比如 404）只试一次。
3. 写本地配置 `_private/kit-local.json`，这个文件不进 git。
4. 构建并注册 project-manager。这一步要跑 `npm install`，需要联网。
5. 部署：先预演，计划里没有冲突再正式部署。
6. 健康检查。

几点注意：

- 想先看计划，就跑 `node scripts/install.mjs --dry-run`，什么都不写。
- 开着别的 Claude Code、Codex 会话也照样部署。安装器会把它们列出来；装完它们要重开，才读得到新套件。
- 不要加 `--home`、`--skip-register`、`--runtime`、`--local-config`，那是测试用的。
- 使用者的项目不放在克隆目录的上一级时，加 `--projects-root <他的项目目录>`，`pushurl = no_push` 就设在那下面的仓库上。

## 4. 看退出码

- **0**：装好了，接着做第 5 步。
- **2**：缺前提，或者克隆位置不合用，都是什么也没改就停下的。
  - `[missing]` 开头的行写了缺什么、怎么装。征得同意装上以后，重跑第 3 步。
  - `[path]` 开头的行是说便携 Node 要放的路径里有空格、中文这类字符，行里列出了是哪些。照第 2 节换一个位置重新克隆，在新目录里跑第 3 步。原来那个克隆目录用不上了，告诉使用者，删不删由他定。如果那一行说的是本地配置（`_private/kit-local.json`）里已经指名的便携 Node，行尾写的是 `Move the portable Node …`：照它说的把便携 Node 挪到普通路径、改配置里的 `portable_node`，不用重新克隆。
- **1**：某一步失败，看最后 `install stopped:` 那一行。如果是部署那一步失败，deploy-kit 已经自动回滚。常见的几种：
  - **下载便携 Node 失败**（`install stopped:` 后面是 `cannot download` 或 `download failed`）。这一行的后半句分两种：
    - 写着 `run this same command again first`：网络错误、超时，或者服务器答了 5xx、408、429。先原样重跑第 3 步的命令，不改参数。连接中断这类偶发错误，重跑一般就成。重跑还是同样失败，多半是网络或代理在挡（安装器不读 `HTTPS_PROXY`），再照下面自己下载。
    - 写着 `running this same command again will get the same answer`：服务器明确拒绝了，比如 404、403。重跑没有用，直接照下面自己下载。
    - 自己下载：`curl.exe -L -o <临时目录里的文件> https://nodejs.org/dist/v24.22.2/node-v24.22.2-win-x64.zip`，再跑 `node scripts/install.mjs --node-zip <那个文件>`，照样会校验哈希。你自己也下载不了，才请使用者用浏览器下载同一个地址，把文件放到你读得到的位置。浏览器里这个地址也打不开，就把 `install stopped:` 那一行原样告诉他。
  - **SHA-256 对不上**：下载不完整，或者文件被改过。重新下载。**不要绕过校验，不要改脚本里的哈希。**
  - **`npm install` 或构建失败**：多半是网络或代理，看上面 npm 的报错。
  - **预演报冲突（conflict）**：用户目录里有套件不认识的同名文件。按输出里列的处理，或者交给使用者决定。

健康检查里有几行 heartbeat 是 FAIL，这是正常的：钩子还没在新会话里跑过。

## 5. 告诉使用者

把安装器最后 “Left for you” 下面几条转告他，再加上回滚命令：

1. 退出并重开 Claude Code 和 Codex：要把应用退出，不是只关窗口。装之前开着的会话，包括你自己这个，看不到新技能、钩子和账本工具。
2. 用 Codex 的：打开 `/hooks`，信任 AutoSkills 的钩子。不信任的话，守卫在 Codex 上不运行。这一步只能他自己点。
3. 在一个项目文件夹里说“规划”就能开始用。别的说法见 README 的“五分钟上手”。
4. 要在 Codex 里把分支推到 GitHub 的（只在 Windows 的交互会话里）：
   - 他本人先在普通终端里登录一次 GitHub。推送入口不弹登录窗，也不替他登录；你不要代他输密码，不要复制凭据文件。Git for Windows 自带的凭据管理器有登录命令 `git credential-manager github login`；旧版 Git 没有这条命令时，请他在普通终端里自己推一次，让登录窗弹出来。
   - 要推的仓库，`origin` 得是 `https://github.com/<用户或组织>/<仓库>` 这样的地址，用 `git remote get-url origin` 看。SSH 地址（`git@github.com:…`）入口不接受。
   - 在那个仓库的根目录开 Codex 交互会话，说“把当前分支推到 GitHub”。屏幕上弹出 Windows 确认窗，列着本地仓库、GitHub 地址、分支、完整提交号和所用 Git 的位置。他本人核对后点“是”才推；点“否”或两分钟没点就不推。每次推送点一次，你不能代点。
   - 直接的 `git push` 在 Codex 里照旧被拦。其余的限制见 README 的“怎么推送和发布”。
5. 两个平台各调用过一次工具以后，再跑一次健康检查，命令在安装器的最后一条里（`node "<克隆目录>/scripts/check-kit.mjs"`）：第 4 节说的 heartbeat 那几行这时应当不再是 FAIL。

另外把部署 id 和回滚命令告诉他，也就是安装器打印的 `roll back with` 那一行，在克隆目录里跑。

## 升级和卸载

- **升级**：在克隆目录里跑 `git pull --ff-only`，再跑 `node scripts/install.mjs`。没变的东西不会重复下载或改写。
- **卸载**：在克隆目录里，按部署 id 从新到旧逐个跑 `node scripts/deploy-kit.mjs --rollback <部署 id>`。部署 id 在 `_private/deploy/` 下。
  - 回滚时如果有 Claude Code 或 Codex 进程在跑，它会拒绝。所以最好请使用者关掉所有会话后，在普通终端里跑。从会话里跑要加 `--allow-running`，先征得同意。
  - 回滚不撤销账本服务的注册。要撤销，再跑 `claude mcp remove project-manager -s user` 和 `codex mcp remove project-manager`。
  - 细节见 [docs/deploy.md](docs/deploy.md)。
