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
case "${1:-ipk-24.10}" in
ipk-24.10)
format=ipk
manager=opkg
luci=d88390be4ec9722cb427fee03368fc8c8582627d
digest=4914a1ab69f5d98089aa2b7fc01de2ffc0f17d87e7c4ae99ccd9d96bcb96ed15
fetch 'https://downloads.openwrt.org/releases/24.10.5/targets/x86/64/openwrt-sdk-24.10.5-x86-64_gcc-13.3.0_musl.Linux-x86_64.tar.zst' "$work/sdk.tar.zst" \
	d3e8ea62fc1c12f93a9c808c2ef4c01b6e149ee240bcd5a74d15bebcbc385bdd
;;
apk-25.12)
format=apk
manager=apk
luci=a82301f7a96de8fa1e0ec120e63d83d0657477dc
digest=9716c9a7a1c276b867df5887558e2b63b78f7d3695915adb7fcd0a7f0182ed0d
fetch 'https://downloads.openwrt.org/releases/25.12.0/targets/x86/64/openwrt-sdk-25.12.0-x86-64_gcc-14.3.0_musl.Linux-x86_64.tar.zst' "$work/sdk.tar.zst" \
	9f371906ce6d2f95418f69fac06df58bf9df0ffc4abed6206c30f1b547fcfc12
;;
*) exit 2 ;;
esac
tar --zstd -xf "$work/sdk.tar.zst" -C "$sdk" --strip-components=1
fetch "https://raw.githubusercontent.com/openwrt/luci/$luci/luci.mk" "$sdk/feeds/luci/luci.mk" "$digest"
pkg=luci-app-openclash-rules
mkdir -p "$sdk/package/$pkg"
for path in Makefile root htdocs; do
	if [ -e "$repo/$path" ]; then
		cp -a "$repo/$path" "$sdk/package/$pkg/"
	fi
done
cd "$sdk"
sed -i 's/^PKG_VERSION:=.*/PKG_VERSION:=0.9.0/' "package/$pkg/Makefile"
printf '\n# previous default\n' >> "package/$pkg/root/etc/config/openclash_rules"
make defconfig
make -j2 "package/$pkg/compile" V=s
old="$(find "$sdk/bin" -name "$pkg*0.9.0*.$format" -print -quit)"
test -n "$old"
cp "$old" "$work/"
cp "$repo/Makefile" "package/$pkg/Makefile"
cp "$repo/root/etc/config/openclash_rules" "package/$pkg/root/etc/config/"
make "package/$pkg/clean"
make -j2 "package/$pkg/compile" V=s
package="$(find "$sdk/bin" -name "$pkg*.$format" ! -name '*0.9.0*' -print -quit)"
test -n "$package"
python3 "$repo/scripts/verify_ipk.py" "$sdk/staging_dir/host/bin/$manager" "$work/$(basename "$old")" "$package"
mkdir -p "$repo/dist"
cp "$package" "$repo/dist/"
printf 'SDK workspace %s\n' "$work"
