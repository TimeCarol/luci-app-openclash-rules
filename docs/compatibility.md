# 兼容性检查

| SDK | 架构 | 包管理器 | 自动检查 |
| --- | --- | --- | --- |
| OpenWrt 24.10.5 | x86/64，包标记 all | opkg | IPK 安装、升级、卸载、重装 |
| OpenWrt 25.12.0 | x86/64，包标记 noarch | apk | APK 安装、升级、卸载、重装 |

按提交查看 [OpenWrt package 工作流](https://github.com/TimeCarol/luci-app-openclash-rules/actions/workflows/ipk.yml)。清单只代表对应提交两项均通过时的包管理验证。使用 Ubuntu 24.04 上的 SDK、临时根目录、合成依赖和旧版 0.9.0。升级前修改 UCI 配置，升级后逐项检查文件、权限和配置。卸载检查其他应用的配置是否保留，再重新安装。

实机、真实依赖、其他架构与发行版待测。运行配置写入仅支持使用 opkg 且检测到 OpenClash 0.48.002 的环境。APK 环境可验证包管理和草稿界面，当前不支持部署、同步及内核观测。未知版本不允许应用。

在独立 Linux 工作目录运行 `sh scripts/build-ipk.sh ipk-24.10` 或 `sh scripts/build-ipk.sh apk-25.12`。SDK 和 luci.mk 的版本与 SHA-256 固定在脚本中。
