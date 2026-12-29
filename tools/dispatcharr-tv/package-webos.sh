#!/bin/bash
# Build the private IPK without adding credentials or generated dependencies to the source tree.
set -euo pipefail
umask 077
config=${1:?Usage: package-webos.sh PRIVATE_CONFIG_JS OUTPUT_DIR}
out=${2:?Missing private output directory}
src=$(cd "$(dirname "$0")" && pwd)/webos
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work/app"
cp "$src"/{appinfo.json,icon.png,index.html,channels.js,relay.js,tv.css,tv.js} "$work/app/"
cp "$config" "$work/app/config.js"

ares-package --no-minify -o "$out" "$work/app"
