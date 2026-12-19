B=
for dir in /tmp/usb/sd*/sd*/ChromiumSSD; do
    [ -x "$dir/1.1.26/chrome" ] || continue
    (cd "$dir/1.1.26" && sha256sum -c "$D/browser.sha256") > "$T/ssd.log" 2>&1 || continue
    B=$dir/1.1.26
    CACHE=$dir/cache
    mkdir -p "$CACHE" && [ -w "$CACHE" ] || CACHE=$T/cache
    export XDG_CACHE_HOME=$CACHE
    break
done
[ -n "$B" ] || { echo "Chromium SSD missing or invalid" > "$T/start-check.log"; exit 1; }
