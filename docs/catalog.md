# 服务规则目录

在 LuCI 的规则库中搜索服务名、来源或格式。为多份清单选择同一去向即可绑定。分组改名时同步引用，仍有引用时不能删除分组。保存仅保存关联，不会发起下载。

## 设备同步

1. 按[部署说明](deployment.md)登记专用覆写模块。保存来源绑定，点击「立即同步」。首次下载成功的来源显示「待应用」。
2. 查看应用差异。核对分组和规则顺序后再确认重启。个人规则优先，在线规则集按绑定顺序追加，最后仍由原订阅兜底。域名预览目前只检查本地条目。
3. 已生效的规则集只在内容改变时请求本机 Mihomo 刷新。修改绑定、增删来源属于结构变化，需要重新预览和应用。每个来源使用独立文件，禁用后保留缓存。
4. 按需勾选「每日 04:20」并保存。定时同步依赖已启用的 openclash-rules 服务，使用路由器本地时间。默认不下载，关机期间错过的任务不补跑。插件不写入 crontab。

下载使用固定 HTTPS 地址，不跟随重定向。连接限时 5 秒，单源总时限 20 秒。更新后条数少于旧值一半或超过三倍时保留旧缓存。单源失败不影响其余来源。刷新失败会尝试恢复旧文件并重新刷新，仍需检查运行状态。页面上次成功时间使用浏览器所在时区显示。

目录只包含来源元数据和本地补充，不分发第三方清单内容。MetaCubeX 仓库采用 GPL-3.0，数据遵循各自上游授权。v2fly 社区采用 MIT。OpenAI 语音地址用于连通性配置，未声明开放许可。引用见 [MetaCubeX](https://github.com/MetaCubeX/meta-rules-dat)、[v2fly](https://github.com/v2fly/domain-list-community)、[OpenAI 网络建议](https://help.openai.com/en/articles/9247338-network-recommendations-for-chatgpt-errors-on-web-and-apps)。

## 离线验证

运行 `ruby root/usr/share/openclash-rules/catalog.rb merge`，从标准输入传入合成数据。

```json
{
  "local": ["DOMAIN,login.game.example"],
  "previous": ["DOMAIN,old.example"],
  "sources": [{"id":"games","format":"domain","data":"+.game.example"}]
}
```

结果按个人例外、来源输入顺序保留第一条，origins 列出贡献同一规则的所有来源。added 和 removed 以 previous 为基准。domain 将 +. 前缀映射为后缀，其他项精确匹配。community 将域名映射为后缀，忽略广告标记并按目录排除。ip 支持规范 IPv4 和 IPv6 网段，voice 仅接收 IPv4。classical 接收域名和 IP 规则，不接受远端指定出口或兜底。单份来源上限 1 MiB、两万条。
