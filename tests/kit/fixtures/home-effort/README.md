# 健康检查样例 · 推理档位被环境变量覆盖

[fixture.json](fixture.json) 独立声明四组套件文件，没有设置 `base`。占位符和构建文件的生成方式见[正常部署](../home-ok/README.md)。

本样例在 `home/.claude/settings.json` 和 `projects/demo/.claude/settings.local.json` 两处设置 `CLAUDE_CODE_EFFORT_LEVEL`。[检查用例](../../check-kit.test.mjs)还会控制子进程环境，以区分两个来源。

| 子进程环境 | 预期 FAIL |
|---|---|
| 同时设置该变量 | `effort.process` 和 `effort.settings`，后者列出两份文件 |
| 未设置该变量 | 仅 `effort.settings` |

变量值是测试用的哨兵值，文本和 JSON 报告都不得输出它。严格模式退出 1。`--report-only` 退出 0，仍保留失败行。
