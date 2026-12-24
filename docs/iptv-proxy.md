# Private SWEET.TV proxy for Dispatcharr

The [proxy](../tools/dispatcharr-tv/proxy/proxy.cjs) provides a live M3U
playlist, XMLTV metadata and stable channel URLs for Dispatcharr. It uses
the [same client](../tools/dispatcharr-tv/webos/sweet.js) as the LG, with
its own device ID and login. The [LG](iptv-live.md) works independently.
Pairing this server counts as another device on the subscription.

The server caches metadata for five minutes. Every tune requests a fresh
stream for a channel in the account's available list and redirects Dispatcharr
to the signed HTTPS HLS address. It rejects DASH and license-bearing
streams. Dispatcharr runs FFmpeg to deliver its TS output. This service
does not store video. Use the provider's replay feature for past programmes.
Keep the server and Dispatcharr outputs private. This is an unofficial
integration, subject to the [provider terms](https://sweet.tv/hu-hu/terms-of-use).

## Deployment

Docker Compose runs the service as `sweet-dispatcharr` on the AIDE host.
The private deployment directory is `~/.local/share/sweet-dispatcharr`.
Copy the following files from the repository root for a fresh deployment.
Use a private LAN address reachable by Dispatcharr and the actual source
address of the Dispatcharr host. Set `PROXY_SUBNET` if the default Docker
subnet conflicts with another network.

```sh
umask 077
dir="$HOME/.local/share/sweet-dispatcharr"
mkdir -p "$dir/state"
cp tools/dispatcharr-tv/proxy/{proxy.cjs,compose.yaml} tools/dispatcharr-tv/webos/sweet.js "$dir/"
cd "$dir"
if [ ! -f .env ]; then
  printf 'PROXY_UID=%s\nPROXY_GID=%s\nPROXY_IP=%s\nDISPATCHARR_IP=%s\nPROXY_KEY=%s\n' \
    "$(id -u)" "$(id -g)" "${PROXY_IP:?}" "${DISPATCHARR_IP:?}" "$(openssl rand -hex 32)" > .env
fi
docker compose config --quiet
docker compose run --rm -T --no-deps proxy node /app/proxy/proxy.cjs pair
docker compose up -d
```

Confirm the code at [SWEET.TV](https://sweet.tv/addDevice) within five
minutes. The account may identify the client as Android TV. Do not copy
TV tokens. Keep `.env`, the private `state` directory, URLs containing the
key and any Dispatcharr backups out of source control. The proxy checks
the connecting IP and a 64-digit hexadecimal key. It ignores forwarded
headers. LAN HTTP is intended for a trusted private network only.

To update, copy the three files again and run `docker compose up -d
--force-recreate` from the deployment directory. Keep the existing key
and session. If the provider rejects the refresh token, stop the service
and repeat pairing when the local session has been cleared. To retire the
service, disable its two Dispatcharr sources first, run `docker compose down`
and remove that device from the SWEET.TV account.

## Dispatcharr 0.34.1

Use the base address `http://<PROXY_IP>:19218/<PROXY_KEY>` for these
private sources. If configured, substitute `PROXY_PORT` for 19218.

1. Add **SWEET.TV** as a standard M3U account with `/playlist.m3u`, one
   concurrent stream and a six-hour refresh interval. Leave VOD off.
2. Add **SWEET.TV** XMLTV at `/epg.xml` with the same refresh interval.
   Wait for the guide IDs to load.
3. Enable automatic channel sync for the **SWEET.TV** group, in provider
   order with fixed numbering from 1001 to 1999. Select this XMLTV source
   and **Nuvio HLS HD** as the FFmpeg profile. See [profile details](iptv-live.md).
4. Refresh the M3U account and then the EPG source. The latter needs mapped
   channels before it imports programme data. Verify the `sweet-<id>` matches
   and actual audio and video in Dispatcharr. A playlist download alone
   does not verify playback.

On 2026-12-24 the separate group held 168 channels numbered 1001–1168
with 168 exact EPG matches. The 160 original channels were preserved.
167 of the new channels had current programmes during verification. The
provider had a gap on MEGA HIT HD. FFprobe on the Dispatcharr TS endpoints
identified 1920×1080 H.264 and stereo AAC for RTL HD and TV2 HD.

Run `node --test tests/dispatcharr-tv/proxy.test.cjs` with Node.js 22.
These tests use a local mock provider and do not need a subscription.
