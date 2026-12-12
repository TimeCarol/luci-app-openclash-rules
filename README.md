# OpenClash 规则管理器

[![CI](https://github.com/TimeCarol/luci-app-openclash-rules/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/TimeCarol/luci-app-openclash-rules/actions/workflows/ci.yml)

面向 OpenWrt LuCI 的 OpenClash 规则管理插件。计划支持多来源规则、策略分组、优先级诊断与跨设备迁移。

在「服务 → OpenClash 规则管理」中编辑分组、调整匹配顺序和预览域名去向。保存只更新草稿。实验性[应用与恢复](docs/deployment.md)需要单独确认并重启 OpenClash。尚无正式发行版。进度见 [提案 #4](https://github.com/TimeCarol/luci-app-openclash-rules/issues/4)。

## 离线预览

用带 YAML 支持的 Ruby 3 在仓库根目录运行以下命令。示例仅使用保留域名。

```sh
ruby root/usr/share/openclash-rules/preview.rb match login.game.example < examples/local-policy.yaml
ruby root/usr/share/openclash-rules/preview.rb render < examples/local-policy.yaml
```

第一条命令会列出两条候选规则。登录主机先命中第 1 条直连，随后才是第 2 条域名后缀。换成 `api.game.example` 就只会命中游戏组。

```text
FIRST   1   DOMAIN,login.game.example,DIRECT
LATER   2   DOMAIN-SUFFIX,game.example,游戏 香港
```

`FALLTHROUGH` 表示本地规则未命中，后续去向由订阅决定。第二条命令生成仅含 `rules` 的 YAML 片段。预览不读取真实订阅，也不连接或修改路由器。输入约束见[策略格式](docs/architecture.md)。

## 参与开发

先在 [Issues](https://github.com/TimeCarol/luci-app-openclash-rules/issues) 描述需求和验收条件，再从 `master` 创建分支并提交 PR。

- [贡献与测试](CONTRIBUTING.md)
- [公开规则目录与定时同步](docs/catalog.md)
- [安装目录和权限边界](docs/architecture.md)
- [AI 编码约束](AGENTS.md)
- [私密漏洞报告](SECURITY.md)
