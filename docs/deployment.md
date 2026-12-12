# 预览、应用与恢复

此功能处于实验阶段。仅适配 opkg 或 apk 能确认的 OpenClash 0.48.002。集成依据是该版本的[模块登记逻辑](https://github.com/vernesong/OpenClash/blob/v0.48.002/luci-app-openclash/luasrc/controller/openclash.lua#L6122)和[启动顺序](https://github.com/vernesong/OpenClash/blob/v0.48.002/luci-app-openclash/root/etc/init.d/openclash#L3844)。请先在隔离设备上验证。保存草稿不会重启服务。

## 一次性登记

1. 备份配置，在 OpenClash 的覆写模块中新建本地文件 `openclash-rules`，只绑定当前一个订阅。若同名文件已有内容，先停止操作，不要覆盖。
2. 文件只写一行 `# openclash-rules:v1`，末尾保留换行。启用该模块。插件不会自动修改 OpenClash 的 UCI 登记、原始订阅或自定义脚本。
3. 启动 OpenClash。保存插件草稿后点击「查看应用差异」。分组会生成 select 组，按 include-all 收录节点。避免与已有组或代理同名。
4. 核对前后分组和规则顺序，维护窗口内再点「确认应用并重启 OpenClash」。只启用的规则会写入模块前置列表，未命中时继续原有规则。

## 应用与回退

应用前在锁内重算指纹，包括草稿、选中订阅、原始与运行配置、OpenClash 设置和旧模块。发现变化需重新预览。相同内容不会重新写入。模块临时文件与备份在同一目录，写入成功才替换。重启后检查进程、运行文件的分组及规则顺序，失败时恢复原文件并尝试再启动一次。检测只覆盖进程和文件，实际出口需用连接记录另外核实。

- 成功后不保留历史版本。如需撤回全部插件规则，可先在 OpenClash 停用专用模块并重启，确认恢复后再删除插件。
- 出现断电、挂起或超时，先检查 `/var/run/openclash-rules.state`、运行配置和 OpenClash 日志。服务可能仍在恢复，勿连续重试。
- 若模块目录遗留 `openclash-rules.rollback` 或 `openclash-rules.new`，下一次应用会停止。确认任务已结束并另行备份后，核对旧模块，再恢复有效文件。若恢复启动仍失败，停用专用模块后排查其他覆写。不要公开原始日志或订阅。
