# 健康检查样例 · 正常部署

[check-kit.test.mjs](../../check-kit.test.mjs) 在系统临时目录中构造用户目录、钩子运行区、项目根目录和本地配置。严格模式应退出 0，无 FAIL。只读目录 `projects/demo/frozen` 跳过远端设置，合成的账本构建与正式构建哈希不同，这些情况会产生 WARN。

## 副本如何生成

[fixture.json](fixture.json) 的 `kit` 列出从仓库装入的组。若有 `base`，先铺底层样例，再覆盖本层文件。测试只补齐样例未提供的套件文件。

| 内容 | 在临时目录中的处理 |
|---|---|
| `contract`、`skills` | 写入两端的契约和 7 个技能，保留样例自带的覆盖项 |
| `agents`、`hooks` | 补齐 Claude 的独立校验者和运行区的两个钩子 |
| `git-remotes.json` | 创建 Git 仓库，按定义设置远端和可选的 `pushurl`，移除标记文件 |
| `<home>`、`<runtime>`、`<projects>` | 替换为临时路径。`<projects-posix>` 使用 Claude 路径规则所需的格式 |
| `<node>`、`<node-word>`、`<recent>` | 分别表示当前 Node、首段无空格的 Node 路径和一小时前的时间。命令实测需要无空格的临时路径 |

## 维护注意事项

- 默认补写合成的 `home/.claude/mcp-project-manager/dist/index.js`。新机器用例省略旧位置的构建，检查能否通过客户端注册找到脚本。
- `home/.codex/config.toml` 中的信任表对应 `home/.codex/hooks.json` 的 `pre_tool_use:0:0`。检查器匹配处理器并检查 `trusted_hash` 的格式，不重新计算哈希。
- `home/.codex/rules/autoskills.rules` 是[套件规则](../../../../config/codex/rules/autoskills.rules)的副本，改规则时需同步。保留 `runtime/hooks/hook-config.json` 的配置字段和钩子命令的路径引号。

## 对照样例

[部署不完整](../home-missing/README.md) · [重复技能](../home-dup/README.md) · [推理档位覆盖](../home-effort/README.md) · [中性档](../home-neutral/README.md) · [缺少校验者](../home-noverifier/README.md)

运行前请看[维护者测试](../../../../README.md#维护者测试)。
