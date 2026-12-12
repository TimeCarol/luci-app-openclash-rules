include $(TOPDIR)/rules.mk

LUCI_TITLE:=OpenClash Rules Manager
LUCI_DEPENDS:=+luci-app-openclash +ruby +ruby-yaml +ruby-json +ruby-digest +ruby-ipaddr +curl
LUCI_PKGARCH:=all
# Ship the same view exercised by the browser tests, including on SDKs without jsmin.
LUCI_MINIFY_JS:=0

PKG_VERSION:=1.0.0_rc1
PKG_RELEASE:=1

define Package/luci-app-openclash-rules/conffiles
/etc/config/openclash_rules
endef

# OpenWrt scan.mk discovers the call BuildPackage made by luci.mk.
include $(TOPDIR)/feeds/luci/luci.mk
