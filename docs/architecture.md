# 目录与权限边界

当前只提供包骨架和空规则目录。未注册菜单、RPC 或启动任务。

| 目录 | 职责 |
| --- | --- |
| `htdocs/luci-static/resources/view/openclash-rules/` | 后续 LuCI 页面，只调用受限 RPC |
| `root/usr/share/openclash-rules/` | 公开规则目录、渲染器和校验器 |
| `root/usr/libexec/rpcd/openclash-rules` | 后续 RPC 入口，分别授权读写操作 |
| `root/etc/config/openclash_rules` | 后续 UCI 配置，仅持有插件自身选项 |
| `scripts/`、`tests/` | 开发机工具与合成测试数据，不随包安装 |

外部规则和导入文件都不可信。解析前限制大小和来源，禁止执行远程代码。输出先写临时文件并校验，确认差异后原子替换插件自己的文件。失败时保留上次有效状态。

验收应覆盖重复应用、中文组名、精确例外先于后缀、缺失分组和下载失败。设备适配器单独测试。发布前需要在匹配的 OpenWrt SDK 构建并验证安装、升级、卸载，现阶段尚未完成。
