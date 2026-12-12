# 贡献指南

## 变更流程

1. 先建 Issue，写清目标和验收条件。私密漏洞走 [安全报告](SECURITY.md)。
2. 从最新 `master` 建立 `feat/编号-说明`、`fix/编号-说明` 或 `chore/编号-说明` 分支。
3. 在可信的本地克隆里安装工具并启用钩子。先用测试复现问题，再改实现。
4. 提交前检查暂存差异。使用简明的 Conventional Commits 标题。
5. 向 `master` 提交 PR，正文独立一行写 `Closes #123`，替换为本仓库的真实 Issue 编号。Dependabot 更新由机器人建立，免除此项。
6. 检查全部通过并解决讨论后，由维护者审核并 squash 合并。回退也通过 PR。

## 本地验证

开发工具需要 Git、Python 3.10+ 及 x86_64 Windows 或 Linux。脚本下载并核对固定版本工具的 SHA-256，只写入忽略的 `.tools/`。执行仓库脚本或启用钩子前请先检查来源。

完整测试还需要带 YAML 支持的 Ruby 3。默认从 PATH 运行 `ruby`，也可以将环境变量 `RUBY` 指向本地解释器。Windows 上没有 Ruby 时可在 WSL 运行完整测试。

Windows 原生 PowerShell 可运行以下命令。

```powershell
python scripts/tools.py
git config --local core.hooksPath .githooks
python scripts/check.py test
python scripts/check.py scan
```

Linux 或 WSL 可复现完整检查。两个系统共用一个克隆时，分别安装对应平台的工具。

```sh
python3 scripts/tools.py
git config --local core.hooksPath .githooks
python3 scripts/check.py lint
python3 scripts/check.py test
python3 scripts/check.py scan
```

`lint` 检查跟踪文件、安装范围、JSON、Shell 语法、Ruff 和 actionlint。`test` 在临时仓库验证钩子。`scan` 检查本地可达 Git 历史，CI 使用完整检出。提交钩子另行扫描暂存区。提交新文件前应先暂存，再运行检查。

## 维护检查

工具版本或校验和变更，应对照发布者的原始制品，分别复测 Windows 和 Linux。GitHub Actions 使用完整提交 SHA。调整 CI 名称时，同步更新 master 上的必需检查，避免出现永远待定的状态。
