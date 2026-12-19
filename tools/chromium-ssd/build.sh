#!/bin/bash
# Split the verified upstream IPK into an internal launcher and an SSD payload.
set -euo pipefail
here=$(dirname "$(realpath "$0")")
src=$(realpath "${1:?pass the upstream IPK}")
mkdir "${2:?pass a new output directory}"
cd "$2"
echo "613dced7405d2719acff841bb31634a1786f222d021b51f77d2fb085089b66a7  $src" | sha256sum -c -
mkdir data control ChromiumSSD
ar p "$src" data.tar.gz | tar -xzC data
ar p "$src" control.tar.gz | tar -xzC control
ar p "$src" debian-binary > debian-binary
id=hu.winben.chromiumssd
app=data/usr/palm/applications/$id
mv data/usr/palm/applications/io.github.sarahahzub.chromium "$app"
mv "$app/browser" ChromiumSSD/1.1.26
(cd ChromiumSSD/1.1.26 && sha256sum *.* chrome chrome_crashpad_handler locales/*) > "$app/browser.sha256"
sed -i "s/io.github.sarahahzub.chromium/$id/;s/Chromium Browser/Chromium SSD/" "$app/appinfo.json" control/control
sed -i -e "/^B=\\\$D\/browser$/r $here/storage.sh" \
  -e '/^B=\$D\/browser$/d' \
  -e 's|--disk-cache-dir="$S/cache"|--disk-cache-dir="$CACHE"|' "$app/bin/run.sh"
sh -n "$app/bin/run.sh"
sed -i "s/^Installed-Size:.*/Installed-Size: $(du -sk data | cut -f1)/" control/control
tar --owner=0 --group=0 -czf control.tar.gz -C control control
tar --owner=0 --group=0 -czf data.tar.gz -C data usr
# webOS 4 needs plain member names without GNU ar's trailing slash.
python3 - <<'PY'
from pathlib import Path
with open('chromium-ssd.ipk', 'wb') as out:
    out.write(b'!<arch>\n')
    for name in ('debian-binary', 'control.tar.gz', 'data.tar.gz'):
        data = Path(name).read_bytes()
        out.write(f'{name:16}{1760000000:<12}{0:<6}{0:<6}100644  {len(data):<10}`\n'.encode())
        out.write(data)
        if len(data) % 2:
            out.write(b'\n')
PY
