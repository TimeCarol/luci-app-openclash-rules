# 服务规则目录

在 LuCI 的规则库中搜索服务名、来源或格式。为多份清单选择同一去向即可绑定。分组改名时同步引用，仍有引用时不能删除分组。保存仅保存关联，不会发起下载。在线来源须先同步才允许应用。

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
