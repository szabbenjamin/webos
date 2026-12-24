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
cp "$src"/{appinfo.json,icon.png,index.html,channels.js,sweet.js,tv.css,tv.js} "$work/app/"
cp "$config" "$work/app/config.js"

# The 4.x distribution targets older Chromium engines, including webOS 4.x.
curl --fail --silent --show-error --max-time 90 --retry 2 \
  https://registry.npmjs.org/dashjs/-/dashjs-4.7.4.tgz -o "$work/dash.tgz"
echo "62a9c283837fc4600e35d54cac7dfd73361e779ea657e894f8d7cae5d3ba78ed  $work/dash.tgz" | sha256sum -c -
tar -xzf "$work/dash.tgz" -C "$work" package/dist/dash.all.min.js package/dist/dash.all.min.js.LICENSE.txt package/LICENSE.md
cp "$work"/package/dist/dash.all.min.js* "$work/app/"
cp "$work/package/LICENSE.md" "$work/app/dash.LICENSE.md"
ares-package --no-minify -o "$out" "$work/app"
