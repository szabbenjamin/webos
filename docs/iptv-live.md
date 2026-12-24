# Live TV startup on LG webOS

On **Élő TV** the [IPTV client](../tools/dispatcharr-tv/webos/) asks Dispatcharr to build
the rewind buffer when a channel is selected. Where a direct HLS link is
available, the TV can play it while the buffer fills. Pause and rewind use
the server buffer. [DVR playback](iptv-recordings.md) has its own recovery
logic.

## SWEET.TV replay and Dispatcharr in 1.5.1

The **SWEET.TV** tab still streams directly from the paired TV. On a
channel with replay, press **↓** on the video and choose **Elejéről** to
restart the current programme. From the list, move right to **Műsor
indítása az elejéről** or **Visszanézés**. The latter shows available
programmes newest first. **OK** opens one, **Élő adás** returns to the
live channel and **Vissza** leaves the list of past programmes.

The app requests an authorized stream for the selected programme ID.
For a programme still airing, webOS may open the live edge. The first
playing event positions the player at the requested time. Pressing **◀**
past the short native window switches to the current programme's replay
at an estimated offset when the provider permits seeking there. The
estimate uses the scheduled start, wall clock and live latency. On
channels that block fast-forward, use **Elejéről** or choose a programme
from **Visszanézés**. Replay starts at the beginning on those channels.
The app only offers programmes flagged as available, within the channel's
replay period. The provider can still deny an individual request.

The [local proxy](iptv-proxy.md) supplies a separate live channel group
and XMLTV guide to Dispatcharr. The LG filters the reserved `sweet-<id>`
entries from **Élő TV** so it keeps the original numbering. No SWEET.TV
account token is shared between the server and the TV. The replay feature
uses the provider's archive and makes no local recordings.

On 2026-12-24 the TV kept 160 original channels and 168 SWEET.TV entries.
143 channels advertised replay and 25 offered live only. 12 of the 143
blocked fast-forward. RTL HD started an earlier programme and restarted a
programme still airing from its beginning. TV2 HD continued over 80 seconds
behind live after repeated rewinds crossed the 48-second native window.
Both returned to live via **Élő adás**.

## SWEET.TV pairing and live playback since 1.4.0

Select **SWEET.TV → Párosítókód kérése**. Sign in at
[SWEET.TV device pairing](https://sweet.tv/addDevice) on a phone or computer
and confirm the code on the TV. The app waits up to five minutes. Choose
**Új kód kérése** if the code expires. Leaving the tab cancels the wait.
**SWEET.TV-fiók → Kijelentkezés** removes the local session and requests
logout from the provider. The TV stores session tokens in the app's local
storage. Keep those, the pairing code and temporary playback URLs private.

Version 1.4.1 uses the [community Kodi integration's device-code format](https://github.com/david-hazi/plugin.video.sweettv)
after the provider returned HTTP 500 on the original Smart TV status
request following confirmation. The device may appear as Android TV in
the account. The TV keeps a random installation ID across attempts. It
retries temporary status errors three times with the same code. Phone
confirmation alone does not establish a session. Check that the TV
loads the channel list before leaving the pairing screen.

On the Hungarian subscription, 1.4.1 completed pairing on the LG and loaded
168 available channels. RTL HD and TV2 HD returned signed HLS addresses
without a file extension. The TV stayed at zero decoded width when given
those addresses directly, even though the master and variant playlists
loaded correctly. Starting in 1.4.2 the app uses an explicit HTML
`source` with `type="application/x-mpegURL"` for SWEET.TV HLS and removes
it on tune or exit. Source errors return to the list. The login survived
the update and the TV started TV2 HD automatically.

On 2026-12-24 the installed 1.4.2 app tuned all 168 channels on this
account sequentially on the LG. All returned HLS, with a nonzero video
width, advancing media time and an enabled audio track. Median time from
selection to the playback check was 2.75 seconds, including the check for
more than 0.65 seconds of media progress. This short test does not verify
audible output, sustained playback or 4K resolution. On RTL HD the clock
held during pause, resumed, moved back 30 seconds and returned to live.
The available range was about 48 seconds at that point. It varies with
the provider playlist.

The TV requests the entire list returned for the paired account, skips
unavailable entries and duplicate IDs, and shows current and upcoming
programmes where provided. **OK**, number keys and **P+ / P−** tune within
that list. **Vissza** toggles the mini-player as on the **Élő TV** tab.
Each provider keeps its own numbering. A successful tune saves the channel
with a provider-specific ID for startup. Select **SWEET.TV** again to reload
the list. Dispatcharr can be offline during SWEET.TV playback.

This is an unofficial client. Provider availability, entitlements, stream
formats, device limits and license approval can change. A channel being
listed does not guarantee playback. The TV opens a fresh stream on each
tune, using native HLS or the packaged dash.js player. For Widevine DASH,
the TV's encrypted media implementation requests the provider's license.
Unsupported protection and rejected requests return to the list. There is
no Dispatcharr buffer or DVR for this tab. Before version 1.5, seeking was
limited to the native media range. See the [provider terms](https://sweet.tv/hu-hu/terms-of-use)
and [LG streaming and DRM support](https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm).

## Selecting a Dispatcharr source in 1.3.9 and later

The private `window.IPTV_CONFIG.directStreams` object can map a Dispatcharr
**stream ID** to an HTTP(S) HLS URL ending in `.m3u8`, optionally with a
query string. The TV uses the entry only when that ID is first in the
channel's ordered `streams` list. For example, with `[99, 1]` the key is
`"99"`. Reordering to `[1, 99]` disables the override for stream 99.
Keep this mapping and the configured IPK private. The TV account does not
need administrative access to stream URLs.

Without a matching override, a single-stream channel can start directly
from the M3U entry with the same `tvg-id`. Other channels use Dispatcharr.
The M3U also sets the channel order. If unavailable, the client sorts by
the oldest attached stream ID so a newly added replacement does not push
the channel to the end of the list.

After a direct playback error or eight seconds without playback, the TV
tries the server buffer. Startup has a single 20-second deadline across
both paths, including a playlist that is marked ready but never plays.
The controls remain visible during startup. The first `playing` event
cancels the deadline and saves the channel for the next launch. A failed
tune releases the buffer and returns to the list. The separate 40-second
wait for a rewind buffer during direct playback still applies.

## Diagnosing a channel that will not start

1. Check the actual media for the selected channel. A working M3U download
   only confirms that the catalogue is available. Follow the HLS master
   to a media playlist and verify advancing segments, video and audio.
   A provider can return an HTTP 200 playlist that repeats an outage notice.
2. Compare the Dispatcharr TS proxy's selected stream and byte count with
   the LG worker's `lg_dispatcharr_timeshift` state. A worker can be running
   with `ready: false` while the proxy is stuck connecting. If a separate
   channel works through the buffer, check the upstream source first.
3. Add a verified replacement as a custom stream on the existing channel
   and put it first. Keep the imported stream attached for later recovery.
   This preserves the channel ID, guide links and recording schedules.
   Use a stable playlist endpoint instead of a temporary CDN redirect.
   For adaptive feeds, the deployed **Nuvio HLS HD** profile lets FFmpeg
   select video and audio automatically with `-sn -dn -c copy`. Explicit
   `-map 0:v:0` selected the lowest resolution on the tested MTVA feeds.
4. Verify the proxy produces bytes. To enable fast direct startup as well,
   add the new stream ID and URL to the private mapping and rebuild the
   IPK. Restart the app after changing stream priority so it reloads the
   channel list. To revert, restore the previous stream priority and
   profile, then remove the unused private mapping on the next build.

On 2026-12-24 the M3U was available while several shared media servers
timed out. The LG played M1, M2, M4 Sport, M5, Duna, Duna World, Euronews,
Sorozat+, Ozone TV, Life TV and Dikh TV using replacement sources. Duna
also passed pause, resume and a 30-second rewind through Dispatcharr.
RTL and TV2 still lacked a working feed in the configured provider at
the time of this check.

## Build and verification

Package with Bash, curl, sha256sum, tar and the webOS CLI. Use private
paths for both arguments. The script stages the client, the supplied
[Dispatcharr configuration](iptv-recordings.md) and a checksum-verified
copy of dash.js 4.7.4 with its licenses. Keep the resulting IPK private.

```sh
tools/dispatcharr-tv/package-webos.sh "$CONFIG_JS" "$PRIVATE_OUTPUT_DIR"
```

Run the browser tests with Node.js 22, Playwright Chromium and FFmpeg.
The live tests simulate native media events and both APIs. The SWEET.TV
tests inspect the player configuration with a simulated license endpoint.
To check an actual subscription, pair the TV, open channels from the
account and check for decoded video, advancing playback and audio. Confirm
that switching back to **Élő TV** restores the original channel list.

```sh
node --test tests/dispatcharr-tv/*.test.cjs
```

On 2026-12-24 the LG on webOS 4.4 loaded 160 Dispatcharr channels with
1.4.0 installed. The TV displayed a SWEET.TV pairing code while the
Dispatcharr mini-player continued. The browser accepted the Widevine key
system request. A separate Chromium test played a generated clear DASH
sample through the packaged player. The Widevine API check does not
establish that a provider will grant a license.
