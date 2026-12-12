#!/bin/sh
# Use the router's local clock, including timezone changes after boot.
while :; do
	now="$(date +%Y%m%d-%H%M)"
	case "$now" in
		*-0420)
			if [ "$last" != "$now" ]; then
				last="$now"
				/usr/libexec/rpcd/openclash-rules daily
			fi
			;;
	esac
	sleep 30
done
