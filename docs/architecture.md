# 目录与权限边界

LuCI 页面通过系统 uci RPC 访问 `openclash_rules.draft.data`，只授予本配置的读写权限。草稿使用不超过 32 KiB 的 JSON，在规则上额外保存 enabled。页面保存前对比上次读取的原文，能发现已提交的变更，不能避免两个窗口同时写入的竞争。未安装启动任务，也不修改用户订阅。

浏览器测试在安装 Chrome 和 Playwright 1.50.0 后运行 `python tests/browser_editor.py`，用模拟 RPC 验证界面。测试不替代设备端 ACL 和服务联调。

## 本地策略格式

[示例](../examples/local-policy.yaml) 是一个不超过 256 KiB 的 UTF-8 YAML 文档。解析器只接受字符串、数组和映射，按文本读取标量。禁止重复键、显式类型标签、锚点、别名和额外字段。

- `version` 目前只支持 1。
- `groups` 是可引用的分组名称数组，允许中文和内部空格，名称区分大小写。无需声明内置目标 DIRECT 和 REJECT。
- `rules` 按原始顺序处理。每项包含 type、domain 和 target。DOMAIN 只匹配完整域名，DOMAIN-SUFFIX 同时匹配根域名和子域名。输入 ASCII 域名，国际域名需预先转成 Punycode。

match 的结果用制表符分隔命中类型、从 1 开始的序号和规则。只要有候选项，首条优先，后面的条目仅供分析。render 输出的片段不定义节点、不创建分组、不追加兜底规则。输入错误返回状态码 2，标准输出为空。

| 目录 | 职责 |
| --- | --- |
| `htdocs/luci-static/resources/view/openclash-rules/` | LuCI 分组与草稿编辑页面 |
| `root/usr/share/openclash-rules/` | 公开规则目录、渲染器和校验器 |
| `root/usr/libexec/rpcd/openclash-rules` | [覆写部署](deployment.md)入口，plan 和 status 只读，apply 单独授权 |
| `root/etc/config/openclash_rules` | UCI 草稿，仅持有插件自身选项 |
| `scripts/`、`tests/` | 开发机工具与合成测试数据，不随包安装 |

外部规则和导入文件都不可信。解析前限制大小和来源，禁止执行远程代码。输出先写临时文件并校验，确认差异后原子替换插件自己的文件。失败时保留上次有效状态。

验收覆盖重复应用、中文组名、精确例外先于后缀、缺失分组和下载失败。设备适配器单独测试。两套 OpenWrt SDK 的安装、升级、卸载和重装范围见[兼容性检查](compatibility.md)。
