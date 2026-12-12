include $(TOPDIR)/rules.mk

LUCI_TITLE:=OpenClash Rules Manager
LUCI_DEPENDS:=+luci-app-openclash +ruby +ruby-yaml +curl
LUCI_PKGARCH:=all

PKG_RELEASE:=1

include $(TOPDIR)/feeds/luci/luci.mk
