#!/bin/sh
set -eu
repo="$(git rev-parse --show-toplevel)"
work="$(mktemp -d)"
sdk="$work/sdk"
mkdir -p "$sdk/feeds/luci"
fetch() {
	curl -fsSL --retry 3 --max-time 300 "$1" -o "$2"
	printf '%s  %s\n' "$3" "$2" | sha256sum -c -
}
fetch 'https://downloads.openwrt.org/releases/24.10.5/targets/x86/64/openwrt-sdk-24.10.5-x86-64_gcc-13.3.0_musl.Linux-x86_64.tar.zst' "$work/sdk.tar.zst" \
	d3e8ea62fc1c12f93a9c808c2ef4c01b6e149ee240bcd5a74d15bebcbc385bdd
tar --zstd -xf "$work/sdk.tar.zst" -C "$sdk" --strip-components=1
fetch 'https://raw.githubusercontent.com/openwrt/luci/d88390be4ec9722cb427fee03368fc8c8582627d/luci.mk' \
	"$sdk/feeds/luci/luci.mk" 4914a1ab69f5d98089aa2b7fc01de2ffc0f17d87e7c4ae99ccd9d96bcb96ed15
pkg=luci-app-openclash-rules
mkdir -p "$sdk/package/$pkg"
for path in Makefile root htdocs; do
	if [ -e "$repo/$path" ]; then
		cp -a "$repo/$path" "$sdk/package/$pkg/"
	fi
done
cd "$sdk"
make defconfig
make -j2 "package/$pkg/compile" V=s
ipk="$(find "$sdk/bin" -name "${pkg}_*_all.ipk" -print -quit)"
test -n "$ipk"
python3 "$repo/scripts/verify_ipk.py" "$sdk/staging_dir/host/bin/opkg" "$ipk"
mkdir -p "$repo/dist"
cp "$ipk" "$repo/dist/"
printf 'SDK workspace %s\n' "$work"
