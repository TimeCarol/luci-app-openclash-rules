# 目录与权限边界

当前支持离线预览。未注册菜单、RPC 或启动任务。

## 本地策略格式

[示例](../examples/local-policy.yaml) 是一个不超过 256 KiB 的 UTF-8 YAML 文档。解析器只接受字符串、数组和映射，按文本读取标量。禁止重复键、显式类型标签、锚点、别名和额外字段。

- `version` 目前只支持 1。
- `groups` 是可引用的分组名称数组，允许中文和内部空格，名称区分大小写。无需声明内置目标 DIRECT 和 REJECT。
- `rules` 按原始顺序处理。每项包含 type、domain 和 target。DOMAIN 只匹配完整域名，DOMAIN-SUFFIX 同时匹配根域名和子域名。输入 ASCII 域名，国际域名需预先转成 Punycode。

match 的结果用制表符分隔命中类型、从 1 开始的序号和规则。只要有候选项，首条优先，后面的条目仅供分析。render 输出的片段不定义节点、不创建分组、不追加兜底规则。输入错误返回状态码 2，标准输出为空。

| 目录 | 职责 |
| --- | --- |
| `htdocs/luci-static/resources/view/openclash-rules/` | 后续 LuCI 页面，只调用受限 RPC |
| `root/usr/share/openclash-rules/` | 公开规则目录、渲染器和校验器 |
| `root/usr/libexec/rpcd/openclash-rules` | 后续 RPC 入口，分别授权读写操作 |
| `root/etc/config/openclash_rules` | 后续 UCI 配置，仅持有插件自身选项 |
| `scripts/`、`tests/` | 开发机工具与合成测试数据，不随包安装 |

外部规则和导入文件都不可信。解析前限制大小和来源，禁止执行远程代码。输出先写临时文件并校验，确认差异后原子替换插件自己的文件。失败时保留上次有效状态。

验收应覆盖重复应用、中文组名、精确例外先于后缀、缺失分组和下载失败。设备适配器单独测试。发布前需要在匹配的 OpenWrt SDK 构建并验证安装、升级、卸载，现阶段尚未完成。
