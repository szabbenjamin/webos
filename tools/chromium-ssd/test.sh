#!/bin/bash
# Exercise the exact startup fragment with a simulated removable drive.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT
D=$tmp T=$tmp
payload=$tmp/sda/sda1/ChromiumSSD/1.1.26
sed "s|/tmp/usb/|$tmp/|" storage.sh > "$tmp/check"
if (source "$tmp/check"); then exit 1; fi
mkdir -p "$payload"
echo original > "$payload/chrome"
chmod +x "$payload/chrome"
(cd "$payload" && sha256sum chrome) > "$D/browser.sha256"
source "$tmp/check"
[[ $B == "$payload" && -d $CACHE && $CACHE == "${payload%/*}/cache" ]]
echo changed >> "$payload/chrome"
if (source "$tmp/check"); then exit 1; fi
echo 'SSD selection, cache and integrity checks passed'
