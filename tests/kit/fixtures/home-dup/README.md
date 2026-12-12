# 健康检查样例 · 重复技能与旧文件

[fixture.json](fixture.json) 以[正常部署](../home-ok/README.md)为底层，保留旧同步脚本可能留下的目录和一份手动修改的技能。[检查用例](../../check-kit.test.mjs)验证失败项目和清理建议能够区分。

## 应报 FAIL 的 7 项

- `home/.agents/skills` 中的 `project-next` 与仓库副本不同。Claude 的套件技能仍通过。
- `home/.claude/skills` 和 `home/.agents/skills` 各有退役技能。
- 在 `home/.codex/skills`、`home/.gemini/skills`、`home/.codex/agents/skills` 和 `home/.workflow-core/skills` 各发现旧位置的技能。

## 只报 WARN 的情况

花括号展开失败留下的目录和旧模板会给出删除建议。旧代理建议通过 `--retire-legacy-agents` 处理。`projects/legacy/` 下的项目规则则按行给出替换建议，保留仍有效的技能和 `set_project_dir` 引用。检查本身不改文件。
