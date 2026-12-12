# 健康检查样例 · 缺少独立校验者

[fixture.json](fixture.json) 继承[正常部署](../home-ok/README.md)的目录，并只安装 `contract`、`skills` 和 `hooks`。省略 `agents` 组后，临时目录缺少 `home/.claude/agents/project-verifier.md`。

[检查用例](../../check-kit.test.mjs)验证两种故障。

- 文件缺失时，只有 `agents.project-verifier` 报 FAIL。严格模式退出 1，报告给出重新部署建议。`--report-only` 退出 0，仍有这一项 FAIL。
- 在另一个正常部署的临时副本中改写文件内容，同一行也必须报 FAIL，并明确指出文件与仓库副本不同。
