# Private SWEET.TV proxy for Dispatcharr

## Server login and media relay in 1.7.0

The [proxy](../tools/dispatcharr-tv/proxy/proxy.cjs) supplies M3U, XMLTV
and live streams to Dispatcharr. The [TV relay](../tools/dispatcharr-tv/proxy/relay.cjs)
runs in the same process using the same [provider client](../tools/dispatcharr-tv/proxy/sweet.js).
Only this server signs in to SWEET.TV. The TV and Dispatcharr have
different IP allowlists and independent keys. The TV key cannot read
the Dispatcharr source playlist or access pairing and renewal.

The TV uses `/tv/<TV_KEY>/catalogue`, `schedule/<channel>` and
`open/<channel>[/<programme>]` under the same prefix. The server checks
the subscription and replay permissions. The returned HLS references
are opaque, session-local paths. The server fetches the provider
playlists, rewrites audio, video and initialization URLs, and forwards
media bytes without forwarding cookies or authorization headers.
The relay never accepts a viewer-supplied upstream URL. It rejects
redirects, DRM, DASH and unsupported URI extensions. The older
Dispatcharr-only FFmpeg path can still use signed CDN links.

A matching Dispatcharr worker can reuse the TV's live open once within
30 seconds. A new tune or replay gets a new open. The relay holds
up to six sessions with a two-hour idle limit and bounded URL maps in RAM.
Video is streamed without a disk copy. Dispatcharr owns the longer
rewind buffer and DVR. Keep both services private. This is an unofficial
integration, subject to the [provider terms](https://sweet.tv/hu-hu/terms-of-use).

## Deployment

Since 2026-12-29, Docker Compose runs `sweet-dispatcharr` in
`/srv/sweet-dispatcharr` **on the IPTV server alongside Dispatcharr**.
Both LAN endpoints in the private LG configuration use this machine.
The development host has no running instance. Use key-based SSH to
administer the IPTV server. Keep the private key on the administration
machine and all login state outside the repository.

Bind `PROXY_IP` to the IPTV server's reserved LAN address. The LG's
actual source is its reserved `TV_IP`. When the Dispatcharr container
connects via the published port on the same host, the proxy sees its
Docker bridge gateway as the source. On this deployment that makes
`DISPATCHARR_IP` the gateway of the default `10.215.90.0/28` proxy
network. Verify the actual peer after changing networks. Set
`PROXY_SUBNET` if the default subnet conflicts with another network.

For a fresh deployment stage the four files below on the IPTV server.
The container runs as UID and GID 65534. Only the state directory must
be writable by that account. The application files must be readable by
it. The deployment directory and environment file stay private.

```sh
umask 077
dir=/srv/sweet-dispatcharr
mkdir -p "$dir/state"
cp tools/dispatcharr-tv/proxy/{proxy.cjs,relay.cjs,sweet.js,compose.yaml} "$dir/"
cd "$dir"
chmod 644 proxy.cjs relay.cjs sweet.js
chown 65534:65534 state
if [ ! -f .env ]; then
  printf 'PROXY_UID=%s\nPROXY_GID=%s\nPROXY_IP=%s\nDISPATCHARR_IP=%s\nPROXY_KEY=%s\n' \
    65534 65534 "${PROXY_IP:?}" "${DISPATCHARR_IP:?}" "$(openssl rand -hex 32)" > .env
fi
if [ -n "${TV_IP:-}" ] && ! grep -q '^TV_KEY=' .env; then
  printf 'TV_IP=%s\nTV_KEY=%s\n' "${TV_IP:?}" "$(openssl rand -hex 32)" >> .env
fi
docker compose config --quiet
if [ ! -s state/sweetTV.session ]; then
  docker compose run --rm -T --no-deps proxy node /app/proxy/proxy.cjs pair
fi
docker compose up -d
```

Confirm the code at [SWEET.TV](https://sweet.tv/addDevice) within five
minutes. The account may identify the client as Android TV. Do not copy
TV tokens. Keep `.env`, the private `state` directory, URLs containing the
key and any Dispatcharr backups out of source control. The proxy checks
the connecting IP and a 64-digit hexadecimal key. It ignores forwarded
headers. LAN HTTP is intended for a trusted private network only.

Set `TV_IP` to the LG's reserved address. Configure `relay` in the
[private TV configuration](iptv-recordings.md#build-and-test) with the
TV key. For a Dispatcharr-only deployment leave both TV settings unset.
Only run the interactive pairing command for a new or revoked server
login. Never run two renewal processes against the same session.

To update, preserve the existing secrets and state, add the two TV
settings once, copy all four files and run `docker compose up -d
--force-recreate` from the deployment directory. Keep the existing key
and session. To retire the service, disable its two Dispatcharr sources
first, run `docker compose down` and remove that device from the SWEET.TV
account.

### Moving the service without changing channel IDs

Stop the old Compose project before transferring the protected device
and session files. Preserve the two independent keys. Check the TV feed
from the LG and the M3U and XMLTV feeds from inside Dispatcharr before
changing the sources. The M3U account uses the URL for stream identity.
Update its source, the XMLTV source, each existing stream URL and the
corresponding Dispatcharr `Stream.generate_hash_key` value together in
a transaction before refreshing the account. Check the original hashes
and target uniqueness first. Changing only the playlist address risks
creating replacement streams and breaking manual links.

The old deployment was moved to a root-only `previous-host.tar` on
the IPTV server and verified against the original. It contains secrets.
Always use the latest live session when moving the service again.

The production refresh processed all 168 streams without creating,
removing or marking any stale. XMLTV imported 10,632 programmes with
zero unmapped channels. The 328 visible Dispatcharr rows retained their
IDs, UUIDs, numbers and ordered stream lists. The old proxy was stopped
throughout verification. Docker starts both services after reboot.

All eight installed LG files matched the 1.7.0 package. With the old
proxy stopped, a request from the LG retrieved the RTL playlist and a
video segment. In a separate Chromium run of the packaged client with
hls.js, relay requests went through the LG to the production server.
RTL played at 1920×1080. One 30-second rewind reached 51 seconds behind
live in the 80-second Dispatcharr window. Playback held for 2.1 seconds,
resumed and returned to three seconds behind live. Restarting RTL Híradó
opened the archive and released the buffer. The client made no external
requests. The official SWEET.TV app stayed in the foreground on the LG.

## Session renewal

The renewal rules below still apply to the server. References to an
independent LG login and direct playback describe versions before 1.7.0.

At 11:02 local time on 2026-12-25 a scheduled renewal failed. The saved
proxy session disappeared and subsequent TV2 requests logged
`SWEET.TV pairing required`. The LG was still paired. The original
response was not logged, so the reason for the failed renewal is unknown.
Before 1.6.7 a single renewal response without an access token could
delete the login and request a remote logout.

In 1.6.7 the shared TV and proxy client keeps the saved login after
such an early response. It tries the current access token on the next
API request and backs off scheduled renewal for 30 seconds in memory.
An explicit authentication rejection on the API call triggers an
immediate refresh. Only an explicit authentication rejection of that
refresh clears the local pairing. Only signing out requests a remote
logout. A previously deleted pairing still requires a new device code.
The [TV fallback](iptv-live.md#rewind-when-the-server-has-no-video-in-167)
keeps short rewinds usable while the server recovers.

After pairing the server again at 12:38 on 2026-12-25, the running
proxy served both TV2 and RTL. On both channels the first and last
segments checked contained 1920×1080 H.264 and stereo AAC. TV2 marked
the audio as Hungarian. RTL had no language tag. On a repeat RTL start
the worker had 16 seconds of video after 4.1 seconds and 40 seconds
after 17 seconds.

On TV2 the worker's playlist grew from 36 to 144 seconds. In an
isolated Chromium run of the 1.6.7 player, hls.js played this real
Dispatcharr feed while the LG remained on another app. Three **◀**
presses moved playback from 132.01 to 42.88 seconds. During a nine-second
pause the frame stayed at 42.88 seconds as the window grew to 156 seconds.
Playback resumed to 45.89 seconds in three seconds and **Élő adás**
returned to within 3.01 seconds of the edge. The test released its
temporary worker request. This check covers server playback. The
[LG test](iptv-live.md#rewind-when-the-server-has-no-video-in-167)
covered fallback while unpaired.

The first scheduled renewal after pairing was due at 15:20:16 local time
on 2026-12-25. The running proxy saved the renewed session at 15:21:04
without another pairing or container restart. The new access token
returned 168 channels. A separate check used the TV2 HD row with only
SWEET.TV stream 175 to rule out playback through a backup. After 7.3
seconds the worker had 20 seconds of video. The playlist grew to 132
seconds with 1920×1080 H.264 and Hungarian-tagged stereo AAC. In Chromium,
three **◀** presses moved playback from 120.00 to 30.85 seconds. The
frame held for nine seconds and playback resumed from there. **Élő
adás** returned within four seconds of the edge. The [proxy tests](../tests/dispatcharr-tv/proxy.test.cjs)
also simulate two successive renewals and the next stream request.

When checking duration, count only segments with a URI. Dispatcharr
can put `#EXT-X-PROGRAM-DATE-TIME` between `#EXTINF` and that URI.
The [browser tests](../tests/dispatcharr-tv/sweet.test.cjs) also cover
resuming a paused TV frame after the server recovers with this format.

At startup and once a minute the proxy checks the local renewal time.
The shared client sets it at 90% of the access token lifetime. When due,
a small guide request triggers normal renewal even if the TV is idle.
This uses no live stream slot. A network failure leaves the session
available for another attempt. The provider can still revoke a login.

If the relay or Dispatcharr returns HTTP 502, check `docker compose
logs --tail 20 proxy` on the IPTV server. A `SWEET.TV pairing required`
message means the server needs pairing. From the deployment directory run
`docker compose run --rm -T --no-deps proxy node /app/proxy/proxy.cjs pair`
and approve the code as above. The running proxy reads the new session
on the next authorized request and drops the former guide cache.
If Dispatcharr is still trying fallback streams, retune after pairing
and check that the preferred stream is active and the playlist advances.

On 2026-12-24 the first LG trial found this failure after a period of
inactivity. Dispatcharr tried RTL HD three times, then two unavailable
backups. Pairing again restored the buffer. The reason for the rejected
renewal was not established. After deployment, a separate check brought
the renewal deadline forward in memory. The provider issued a new access
token and the guide request succeeded while buffered RTL kept playing.
The [proxy tests](../tests/dispatcharr-tv/proxy.test.cjs) simulate
renewal during a tune, an offline retry and a replacement login.

The proxy kept running overnight. On 2026-12-25 the stored session
had renewed at 08:20 local time. At 10:07 Dispatcharr was using RTL HD
stream 174 for the [LG audio check](iptv-live.md#hungarian-audio-and-repeat-rewind-on-2026-12-25)
without another pairing.

## Dispatcharr 0.34.1

Use the base address `http://<PROXY_IP>:19218/<PROXY_KEY>` for these
private sources. If configured, substitute `PROXY_PORT` for 19218.

1. Add **SWEET.TV** as a standard M3U account with `/playlist.m3u`, one
   concurrent stream and a six-hour refresh interval. Leave VOD off.
2. Add **SWEET.TV** XMLTV at `/epg.xml` with the same refresh interval.
   Wait for the guide IDs to load.
3. Enable automatic channel sync for the **SWEET.TV** group, in provider
   order with fixed numbering from 1001 to 1999. Select this XMLTV source
   and [SWEET.TV HD timeshift](#capturing-the-first-picture-in-165)
   as the FFmpeg profile.
4. Refresh the M3U account and then the EPG source. The latter needs mapped
   channels before it imports programme data. Verify the `sweet-<id>` matches
   and actual audio and video in Dispatcharr. A playlist download alone
   does not verify playback.

For [LG client 1.7.2](iptv-live.md#sweettv-channel-list-and-autoplay-in-172)
keep exactly one SWEET.TV stream on each auto-synced row. The client
matches the relay's provider ID to the row's `tvg_id` and uses its UUID
for rewind and its numeric ID for new timers. Rows with multiple streams
are ineligible for both. The older manual links below can stay in place
for existing timers and other clients. Changing their order has no effect
on the LG's live playback.

On 2026-12-24 the separate group held 168 channels numbered 1001–1168
with 168 exact EPG matches. The 160 original channels were preserved.
167 of the new channels had current programmes during verification. The
provider had a gap on MEGA HIT HD. FFprobe on the Dispatcharr TS endpoints
identified 1920×1080 H.264 and stereo AAC for RTL HD and TV2 HD.

## Capturing the first picture in 1.6.5

Use the [SWEET.TV HD timeshift profile](../tools/dispatcharr-tv/proxy/timeshift-profile.json)
in Dispatcharr for the SWEET.TV auto-sync group and for manual channels
whose **first** stream is its proxy. The JSON contains the fields for a
Dispatcharr stream profile. Keep the existing profile on channels with
independent primary sources. The profile belongs to Dispatcharr. Updating
the LG or restarting the proxy alone will leave the old setting in place.

The LG opens a 15-segment window and starts playback about four segments
behind the provider edge on the tested channels. The server opens its
own playlist several seconds later, after the previous slot is free.
The former `-live_start_index -2` could start well ahead of the first
picture on the TV. With `-live_start_index -8` before `-i`, FFmpeg reads
up to eight available segments at startup and then follows the live feed.
For four-second segments this gives an extra 24 seconds of initial
coverage. It also applies to a DVR stream opened on the same channel.
The exact margin depends on segment length, provider retention and startup
time. A prolonged outage or recording conflict can still leave a gap.

On 2026-12-25 the group refresh updated 168 automatic rows. We applied
the same profile to 61 manual rows using SWEET.TV first. All 328 channel IDs
remained present. The other 99 channels retained their existing profiles.
The [FFmpeg test](../tests/dispatcharr-tv/timeshift-profile.test.cjs)
uses a synthetic sliding playlist. For an LG check, compare the first
displayed video segment with the first segments of the server playlist.
The worker's start time and playlist length alone cannot establish
which part of the broadcast is present.

## Source order for the LG in 1.6.0

Keep the auto-synced group for stable channel identifiers, streams and
guide data. The [LG](iptv-live.md) merges the rows in the client. A TV
login stays independent of the proxy. The LG never receives the proxy
key. For a shared station attach its proxy stream to the existing manual
Dispatcharr channel as well. Keep verified direct replacements first,
then the proxy, then the original imported streams. Preserve the channel
ID, UUID, number and EPG link. Choose the [profile](#capturing-the-first-picture-in-165)
by the primary stream. This order also applies to new timers.
Check the order after replacing or re-importing the M3U account.

On 2026-12-24 the 71 shared stations had linked sources on their primary
manual rows. The two EWTN entries were also linked. All 328 server rows
were retained. The two legacy aliases also have the remaining streams
as backups after their original sources. Existing timers keep their IDs
and times. The old RTL Klub row produced H.264 video and AAC audio in
42 seconds with both original streams unavailable. Allow for a late
start while the server tries them. For playback limits and recording
permissions see
[recordings](iptv-recordings.md).

Run `node --test tests/dispatcharr-tv/proxy.test.cjs` with Node.js 22.
These tests use a local mock provider and do not need a subscription.

## Live rewind in 1.6.3

The [TV](iptv-live.md#dispatcharr-rewind-for-sweettv-in-163) requests a
Dispatcharr rolling buffer for registered live SWEET.TV HLS even when
programme replay is available. The TV can be playing directly while
the server uses the proxy's single stream slot. The TV releases that
background buffer for a different [scheduled recording](iptv-recordings.md)
that needs the slot. The Dispatcharr worker writes the temporary HLS segments.

The proxy allows 1.5 seconds to read the signed HTTPS master without API
credentials or redirects. For supported playlists it returns one variant
ranked by pixel count and peak bitrate, with absolute HTTPS links. For a
separate audio group it keeps the matching Hungarian track, then prefers
the default or first track if Hungarian is unavailable. In-band audio
stays with the video. On a timeout, an unsupported manifest or missing
audio group it redirects FFmpeg to the original signed URL as before.
Only the master is filtered. Segment requests go directly to the provider.

When the first stream on a shared row belongs to the proxy, the TV uses
the shared UUID for the buffer. If a replacement has precedence but the
player has fallen back to SWEET.TV, the TV requests the proxy row's UUID
for rewind and retains the original recording target. For a slow start,
check the stream ID and byte count in Dispatcharr and the worker's
`ready` flag. The server may already have switched to another upstream
before the TV's 40-second wait expires.

### Switching between live channels

On 2026-12-25 the proxy was paired and the LG was signed out. The
Dispatcharr profile still showed one connection out of one in use
when the next buffer requested its stream. At 10:11:55 TV2 started
on stream 2 and reached 175 about 17 seconds later. At 10:12:35 RTL
started on stream 1, tried 142 and reached 174 about 34 seconds later.
The LG had already released its request when RTL became active. Both
channels had the correct priority order.

The worker checks for new requests every 300 ms and allows up to two
seconds for FFmpeg to exit. The TS client can linger until further data
arrives. The [1.6.4 client](iptv-live.md#fast-sweettv-channel-changes-in-164)
allows for these intervals and a four-second segment. This is a timing
margin. The standard TV account cannot inspect the TS connection count.
The stream limit, other viewers, recordings and backup sources are
unchanged. To diagnose a slow switch, compare the worker stop, the last
TS client disconnect and the new profile assignment in the server log.

### Startup measurements

On 2026-12-24 the provider open call took 64–238 ms and fetching the master
added 11–71 ms in a local test using the Nuvio HLS HD FFmpeg settings.
Times to the first TS bytes include those calls. The selected feeds were
1920×1080 with AAC marked Hungarian. The sample shows fewer media opens.
It cannot establish the sole cause of the earlier eight-second timeout.

| Channel | Original master | One variant, two runs | FFmpeg opens before / after |
| --- | --- | --- | --- |
| RTL HD | 2053 ms | 1150 / 786 ms | 12 / 4 |
| TV2 HD | 1229 ms | 822 / 526 ms | 6 / 2 |

Six separate cold starts on Dispatcharr 0.34.1 kept the preferred stream
without switching to a backup. Times below are seconds from requesting
the buffer to observing an active stream and to fetching a playable
playlist. FFprobe found 1920×1080 H.264 and stereo AAC on both channels.
The remuxed TV2 stream retained the Hungarian tag. RTL lost the language
tag during remuxing.

| Channel | Server row | Selected stream | Active | First playlist |
| --- | --- | --- | --- | --- |
| RTL | shared | RTL HD (174) | 4.6 / 1.5 | 10.3 / 8.7 |
| TV2 | shared | TV2 HD (175) | 1.6 / 1.5 | 6.2 / 6.1 |
| RTL HD | proxy only | RTL HD (174) | 1.6 | 5.7 |
| TV2 HD | proxy only | TV2 HD (175) | 1.6 | 5.1 |
