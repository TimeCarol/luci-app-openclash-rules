# 兼容性检查

| SDK | 架构 | 包管理器 | 自动检查 |
| --- | --- | --- | --- |
| OpenWrt 24.10.5 | x86/64，包标记 all | opkg | IPK 安装、升级、卸载、重装 |
| OpenWrt 25.12.0 | x86/64，包标记 noarch | apk | APK 安装、升级、卸载、重装 |

按提交查看 [OpenWrt package 工作流](https://github.com/TimeCarol/luci-app-openclash-rules/actions/workflows/ipk.yml)。清单只代表对应提交两项均通过时的包管理验证。使用 Ubuntu 24.04 上的 SDK、临时根目录、合成依赖和旧版 0.9.0。升级前修改 UCI 配置，升级后逐项检查文件、权限和配置。卸载检查其他应用的配置是否保留，再重新安装。

## APK 运行时验证

从 1.0.0_rc1-r2 起，opkg 读取本地 control，APK 用 apk query 离线核对已安装的包名和版本。只接受 luci-app-openclash 0.48.002。查询失败或结果不唯一时停止部署和同步。

在 WSL Ubuntu 22.04 的独立网络、挂载和进程空间中，使用 [OpenWrt 25.12.0 x86/64 文件系统](https://downloads.openwrt.org/releases/25.12.0/targets/x86/64/)、官方软件源依赖、[OpenClash 0.48.002 APK](https://github.com/vernesong/OpenClash/releases/tag/v0.48.002) 和 [Mihomo 1.19.35](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35) 验证。LuCI 登录返回插件页面，只读会话不能应用或同步，可写会话能提交和回读 UCI。静态节点计数、预览以及本地连接的 DIRECT 观测通过。空闲时内核返回 null，显示为无记录。

测试用合成设备信息代替 system.board，合成下载结果生成 7 条规则，再模拟断网核对缓存。用必定失败的重启命令验证旧覆写按字节恢复。未执行真实 OpenClash 服务重启、生产下载、防火墙操作或设备启动流程。其他架构与实机仍待测。

在独立 Linux 工作目录运行 `sh scripts/build-ipk.sh ipk-24.10` 或 `sh scripts/build-ipk.sh apk-25.12`。SDK 和 luci.mk 的版本与 SHA-256 固定在脚本中。
