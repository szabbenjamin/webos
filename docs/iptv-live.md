# Live TV startup on LG webOS

## Upcoming programmes on Back in 1.7.3

Press **Vissza** during live TV to see the current programme and the
next three shows on the highlighted channel. Each row shows the title
and airtime. **Holnap** marks shows starting tomorrow. The four rows
fit above the video preview, with the channel actions beside it.

- Use **↑ / ↓** in the channel list to browse another station's schedule
  while the same video keeps playing. Press **Vissza** again to expand it.
- Press **→** to enter the programme list and **↓** to select a later
  show. **OK** on an upcoming show opens the recording dialog when a
  [recording target](iptv-recordings.md#sweettv-recording-targets-in-172)
  is available. The selection follows that show when the guide updates.
- Choose **Műsorújság** for the full guide. **Elejéről** and
  **Visszanézés** appear when the station offers replay.

The preview uses the existing SWEET.TV catalogue or the Dispatcharr
guide during a relay outage. If fewer than three upcoming entries are
available it shows those it has and checks again within a minute while
the list is open.

## SWEET.TV channel list and autoplay in 1.7.2

**Élő TV** and **Műsorújság** show only the SWEET.TV channels returned
by the private TV server, in provider order. Numbers start at 1 without
gaps. The number keys, **P+**, **P−** and **0** use this same list.
The old Dispatcharr import order and the private `channelOrder` setting
no longer affect the TV.

On launch or return to the foreground, the app opens the last SWEET.TV
station that played. It prefers the saved provider ID and can map an old
numeric ID to a current station. With no match it opens the first station.
On 2027-01-01 the server returned 168 stations starting with RTL HD, TV2 HD
and Film+ HD. TV Paprika moved from 58 to 120. Numbers can change when
SWEET.TV changes its lineup.

Live playback uses the relay. The only alternative is the same station's
[dedicated SWEET.TV buffer](iptv-proxy.md#dispatcharr-0341). Old imports
and channels with mixed sources cannot supply live video or rewind. If
both attempts fail, the list reopens and the last working station stays
saved. Replay still requires the relay.

If the catalogue request fails, the TV can list the dedicated SWEET.TV
channels in Dispatcharr order. A successful empty catalogue stays empty.
Use **Élő TV** to retry. [Saved recordings](iptv-recordings.md) remain
available even without a live channel list. The older source selection
and pairing notes below describe previous releases.

## Previous channel on 0 in 1.7.1

Press **0** on its own to return immediately to the previous channel.
For example, after watching RTL and switching to TV2, **0** opens RTL
live. Press **0** again to return to TV2. The small player stays small.
With only one channel watched, **0** leaves it playing.

The TV remembers the last two distinct stations across app restarts.
A station counts once playback starts. Browsing the list, retrying a
source or replaying a programme on the same station keeps the previous
channel intact. During a channel change or after a failed start, **0**
returns to the last station that played. If the destination is missing
from the current list, the key has no effect.

After another digit, **0** is still part of the channel number, as in
**10** or **100**. Recording forms keep their usual number input.

## Server playback in 1.7.0

The LG IPTV app needs **no SWEET.TV pairing**. Open **Élő TV** and select
a station. The [server](iptv-proxy.md) owns the only provider login used
by this app. The separate official SWEET.TV app is unaffected. On upgrade
the IPTV app forgets its old local device ID and tokens without sending a
logout. It keeps the last channel and the Dispatcharr login.

The TV requests the guide, live HLS and **Visszanézés** from the private
relay. Even the audio, variant playlists and video segments come from
the LAN. The server verifies replay availability and returns local paths.
**Elejéről** restarts the viewed programme when available. The TV can
still fall back to the same station's Dispatcharr buffer on live startup.
An archive failure never switches to live TV. Other stations use
Dispatcharr from the start. The IPTV app no longer reads a public M3U,
direct replacement URLs or a DASH license server.

The live player starts with the short seekable HLS window while the
Dispatcharr worker builds its two-hour sliding window. **OK** pauses
or resumes. **◀** rewinds 30 seconds. **Élő adás** returns to the edge.
If the worker is unavailable the player can use the short window as
long as the relay is working. Without the relay, a working independent
Dispatcharr source can still play. Selecting **Élő TV** retries loading
a missing catalogue. The old dual-login instructions below describe
earlier versions only.

On 2026-12-29 at 13:37 the previous client tried RTL without a local
login. Dispatcharr could not reach the proxy host and both backups
timed out. At 18:01 the 18:00 news timer also failed with zero bytes.
The server session renewed at 18:02. A working catalogue alone does not
verify playback. Check the media and the worker separately.

In an isolated Chromium check with hls.js 1.6.13 on 2026-12-29, the
1.7.0 client loaded 255 stations and opened live RTL at 1920×1080.
After 48 seconds, one **◀** press moved from 12 seconds behind live to
42 seconds behind live on the 72-second Dispatcharr window. Playback
held for 2.1 seconds and resumed. **Élő adás** returned within three
seconds of the edge. **Elejéről** opened the news from the beginning.
The browser contacted only local services. FFprobe also verified H.264
1080p and Hungarian stereo AAC for live RTL, TV2 and the news archive.
The browser check used a test instance of the server and the real
Dispatcharr worker. It did not interrupt the official app on the TV.

## Rewind when the server has no video in 1.6.7

On 2026-12-25 the paired LG was playing TV2 directly at 1920×1080.
The background worker had been running for 46 minutes with `ready: false`
and no refusal. The [proxy needed pairing](iptv-proxy.md#session-renewal).
Each rewind could spend another 40 seconds waiting. At inspection the
48-second TV window had already moved past the displayed frame.

On the same LG with 1.6.7 and the server still unpaired, the TV2
player moved from 69.085 to 44.000 seconds, the start of its 44–92
second window. The first reading at the new position was 53 ms after
the press. Playback advanced to 51.218 seconds with 1920×1080 video
and an enabled audio track. All 11 installed files matched the package.

On direct SWEET.TV playback with a seekable TV window, **◀** and resume
now use that window on the first reply reporting a worker still without
usable media after 40 seconds. For a new, missing or slow worker, the
player allows 2.5 seconds for the status and playlist together. This
includes one more scheduled poll. Further presses accumulate without
extending the wait. The old reply cannot move the player after fallback.
The message **Csak a tévé puffere érhető el.** shows the local limit.
**A puffer eleje** means the TV cannot go back further on its own.

The background request stays active. Press **◀** again to check for
recovery. During a channel change the [slot handover](#fast-sweettv-channel-changes-in-164)
still applies. While holding a pause or without a native range, the
player can still wait up to 40 seconds. A missing part of the broadcast
cannot be reconstructed from a new buffer. Use **Elejéről** or
**Visszanézés** where provider replay is available.

## Programme details during rewind in 1.6.6

The player overlay follows the programme at the playback position. Its
title, description, start and end times, elapsed minutes and progress bar
change together when a seek or normal playback crosses a programme
boundary. **Elejéről** restarts that programme when SWEET.TV permits
replay. **Élő adás** returns to the live guide position. The channel list,
the guide tab and **Felvétel** still refer to the broadcast schedule.
Starting a recording captures the live channel from now on.

The player treats playback within eight seconds of the seekable end as
live. On rewind it estimates broadcast time from the distance to that end,
then tracks the video clock. HLS updates the end in steps, so a paused
frame keeps its programme and elapsed time as the buffer grows. Switching
from the TV to Dispatcharr starts a new media timeline. The player
recalculates the offset after the seek settles. Broadcast delays and
inaccurate guide times can shift the apparent boundary.

The short SWEET.TV catalogue contains only one preceding programme.
If the viewed time falls outside the available entries, the player
requests the selected station's schedule, including shows without replay.
It can also query the preceding two hours of Dispatcharr guide data.
The result is cached for the current channel. A late reply is checked
against the current viewing position. If the guide has a gap the player
hides the programme details and retries at most once per minute.

On the LG 55SK9500PLA on 2026-12-25 the RTL overlay showed 96 of 120
minutes before rewind, 95 minutes at 1:07 behind live, and 97 minutes
after returning to live across the next minute boundary. Playback stayed
at 1920×1080. This device check was within one programme. The
[browser tests](../tests/dispatcharr-tv/sweet.test.cjs) simulate crossing
between shows in both directions, a pause across a schedule change, an
older show without replay, and a delayed guide response after going live.

## Rewind from the first picture in 1.6.5

The [Dispatcharr profile](iptv-proxy.md#capturing-the-first-picture-in-165)
now starts further back in the provider's live playlist. This covers the
wait for the previous channel to release the server slot. The TV can keep
starting direct video immediately. During that handover **◀** rewinds in
the TV's own window straight away. It leaves the new server buffer
scheduled. Press **◀** again later to reach further back.

The LG holds back three target durations from the live end of HLS.
For example, the tested 52-second playlist exposed only 40 seconds on
webOS 4.4. Before switching sources the player subtracts this margin
from complete segments in an open playlist. It keeps the TV window
when that can reach further towards the requested time. Once the server
video loads, the player uses the decoder's actual range.

When using the TV as a fallback, the controls show the native window
length. **A puffer eleje** follows the current position. If the moving
window has passed the frame still playing, the player skips the seek
to the new window start that used to jump ahead.

On 2026-12-25 the old server feed on TV2 started four 4-second segments
after the first picture shown on the LG. Matching the video keyframes
across the direct and server feeds confirmed the new server window
started 8 seconds before that picture on TV2 and 8–12 seconds before it
on RTL. This check compares video content independently of the timestamps
assigned by the server.

On the installed 1.6.5 build, TV2 started in 1.151 seconds and RTL in
1.159 seconds. Both opened at 1920×1080 with the Hungarian track enabled.
A 30-second rewind about 2.3 seconds after each channel change used the
TV immediately. Both server windows included eight seconds before the
first picture. On TV2 the LG kept playing at 32.745 seconds when its
native window had advanced to 36–84 seconds. Another rewind no longer
forced a seek to 36 seconds.

After 106.7 seconds on TV2, three left presses reached the server window.
Further presses reached its start, 112 seconds from the edge. On RTL a
five-second pause resumed on the server. At 64.2 seconds after tuning, the
LG could seek to the beginning of a 64-second window. Both returned to
live playback.

## Fast SWEET.TV channel changes in 1.6.4

The TV and the [Dispatcharr proxy](iptv-proxy.md#session-renewal) have
separate logins. Pair the TV under **SWEET.TV-fiók** for fast direct
playback. The server can still supply the full guide without that pairing.
Seeing the channels in the guide does not establish that the TV is signed
in. On server-only startup the player suggests pairing for faster changes.

While the app is running, the TV now checks the saved renewal deadline
once a minute, including while browsing and watching other sources. It
shares any in-flight renewal with live requests. It opens no stream for
this check. A suspended or powered-off TV cannot rely on this timer.
If the provider rejects the login, pair the TV again.

When switching between two channels that use the same single-slot proxy,
the TV releases the old server buffer first. It gives Dispatcharr 6.5
seconds after the release request finishes before requesting a different
proxy buffer. Direct live playback starts independently. A second channel
change cancels the queued buffer. A cold start, a return to the same UUID
or a channel with an independent primary stream needs no extra wait.
An unpaired TV has to wait for the server playlist to start playback.
See [server timing](iptv-proxy.md#switching-between-live-channels).

### LG 55SK9500PLA measurements on 2026-12-25

Each row starts at the channel change. Live time ends at the first
`playing` event. Buffer time ends at the first observed server playlist
with eight seconds of video. Dispatcharr picked the preferred SWEET.TV
stream on the first attempt in all four cases.

| Switch | Live picture | Buffer ready | Dispatcharr stream |
| --- | ---: | ---: | ---: |
| RTL → TV2 | 1.162 s | 16.07 s | 175 |
| TV2 → RTL | 1.205 s | 14.96 s | 174 |
| RTL → TV2 | 1.068 s | 13.80 s | 175 |
| TV2 → RTL | 1.141 s | 14.61 s | 174 |

With **P+** followed by **P−** after 2.2 seconds, TV2 started in 1.098 s
and RTL in 1.100 s. Only RTL requested a new buffer. All six starts
reported 1920×1080 with the Hungarian (`hu`) audio track enabled.

## Dispatcharr rewind for SWEET.TV in 1.6.3

The paired TV starts live HLS directly at the selected quality. At the
first frame it also schedules the Dispatcharr buffer, including
channels that advertise catch-up. The server keeps a rolling window of up
to two hours from tuning, subject to available storage and stream slots.
Channel changes release the previous window. Opening the small player
keeps it.

- **◀** rewinds 30 seconds per press in the server buffer, even across a
  programme boundary. Presses during startup add up from the instant of
  the first press, including time spent waiting for media. The first seek can
  take a few seconds while the server produces its first segments. The
  earliest possible target is the oldest available segment. **Puffer**
  shows both the distance from live and the total available duration.
  **A puffer eleje** marks the oldest available position.
- **OK** pauses the direct video while the server keeps receiving it.
  Resume or rewind switches to the server playlist. The TV estimates
  the target using the direct player's live delay and the time paused.
  The two feeds can differ by several seconds. **Élő adás** resumes
  playback near the live edge, including from a paused buffer.
- For earlier material use **Elejéről** or **Visszanézés**. These open
  [provider replay](#sweettv-replay) separately and release the live
  buffer. Archive availability and seeking restrictions still apply.

The TV checks the worker URL and counts complete HLS segments before it
replaces direct playback. If a new buffer covers less of the requested
rewind than the TV itself, the TV uses its native range. It also uses
that range on refusal or after 40 seconds, even if a reply is still
pending. **▶** can move forward in that range and **◀** retries the
server. Retuning and returning to live cancel pending direct seeks.

During a direct pause the TV keeps the frozen frame and periodically
reads the server playlist for its duration. After switching to the server
it reads the native seekable range every second while the paused controls
are visible. This keeps the position and bar current on webOS 4.4 even
when media events stop. A changed worker URL preserves the pause and
restores the distance from live within the new window.

Without a registered server channel, the paired player retains its native
window and eligible programme replay. DASH stays on the device player.
See [server setup](iptv-proxy.md) and [recording limits](iptv-recordings.md).

In 1.6.2 on 2026-12-24 the RTL buffer was ready after eight seconds in a separate
server check. During the LG test Dispatcharr abandoned the preferred feed
after eight seconds without data and tried two unavailable backups. The
first rewind used the TV's native window. A later request reached the
recovered server feed at 1920×1080 with an enabled audio track. While
paused on webOS 4.4 the seekable range grew past 13 minutes but the last
displayed buffer duration stayed at 44 seconds. Check the actual range
and advancing playlist when diagnosing a stalled position display. See
[1.6.3 startup measurements](iptv-proxy.md#startup-measurements).

For 1.6.3 a separate Chromium check used generated silent H.264 segments,
simulated APIs and hls.js 1.6.13 for the growing server playlist. Three
presses moved playback from a 48-second native window into a 170-second
playlist about 90 seconds further back. Over a 65.5-second pause the
playback position stayed at 74.902 seconds while the display changed from
2:50 to 3:58 available. Resume advanced three seconds in three seconds.
Another rewind held the pause and **Élő adás** returned within three
seconds of live. All 11 installed LG files matched the package.

### LG playback check on 2026-12-24

On webOS 4.4 the time from channel selection to the first `playing` event
was 1.21 seconds for TV2 and 1.32 seconds for RTL. Both direct streams
decoded at 1920×1080 with an enabled `hu` audio track. These are tune
times with the app open. The first server attempt required a new
[proxy pairing](iptv-proxy.md#session-renewal) while direct playback worked.

After pairing, Dispatcharr used RTL HD stream 174. With 128 seconds in
the server playlist and 48 seconds in the direct window, three consecutive
left key events switched the LG to the server HLS stream at 1920×1080.
The first reported delay was 1:32. The native player exposed 1:56 of
seekable media at that point. The TV kept an enabled audio track and the
segments contained stereo AAC without a language tag.

During a 66.2-second pause the frame stayed at 28.421 seconds. The
displayed delay advanced from 1:36 to 2:44 and the available duration
from 2:04 to 3:12. The timeline moved from 22.9% to 14.8%. Resume
advanced to 33.485 seconds in about five seconds. A second pause and
rewind moved from 43.521 to 13.521 seconds and held there. **Élő adás**
resumed within five seconds of the buffer edge. The automated test
also covers a programme boundary.

### Hungarian audio and repeat rewind on 2026-12-25

The viewer confirmed Hungarian speech on RTL both after rewinding and
after resuming from a 66.3-second pause. Dispatcharr was already playing
RTL HD stream 174. Three consecutive left key events moved the LG from
127.617 to 37.617 seconds in the same 128-second window. The picture
stayed at 1920×1080 with an enabled stereo AAC track. The remuxed audio
still had no language tag, so the listening check mattered.

The pause held at 56.873 seconds as the displayed delay grew from 1:31
to 2:35 and the available duration from 2:28 to 3:32. Five seconds after
resume, the position was 61.819 seconds. **Élő adás** returned to the
live RTL buffer and playback continued.

## SWEET.TV picture quality in 1.6.1

Open the playback controls with **↓** to see the decoded video size beside
the playback position. The numbers come from the video element, independent
of the channel name, player size and the app's 1920×1080 canvas. They
disappear during a source change and update when the decoder changes size.

The TV reports the physical panel dimensions from webOS device information
when pairing. On the 55SK9500PLA this is 3840×2160. An existing pairing
with different dimensions refreshes its session with the same installation
ID. If the early refresh fails, the current login remains usable until
expiry. The separate [Dispatcharr proxy](iptv-proxy.md) keeps its original
device profile and selects a rendition for FFmpeg independently.

For live and replay HLS the TV reads the provider's master playlist without
the account authorization header. It opens the HTTPS video variant with the
most pixels within the known panel dimensions, breaking ties by peak
bandwidth. A 4K channel name alone does not establish that the account gets
a 2160p stream. The provider has to include it and the TV must decode it.
For DASH the packaged player starts at the top video representation with
adaptive switching enabled.

If the playlist cannot be read in 2.5 seconds (1.5 before 1.6.3) or lacks usable variants,
the native player gets the original address. On a playback error or two
consecutive three-second checks without progress, the player tries the
next variant, then the original adaptive playlist when the list runs out.
Pausing, seeking and switching to the server buffer suspend the stall check.
If the variant has no audio track or misses its startup deadline, the
player goes straight to the original playlist. Each fallback gets eight
seconds to start. Replay keeps its programme and restores the position
where seeking is permitted. Retuning tries the best available quality again.

On 2026-12-24 the LG on webOS 4.4 stayed at 854×480 on RTL HD for several
minutes, even with a high [HLS starting bitrate](https://webostv.developer.lge.com/develop/guides/mediaoption-parameter).
Opening the 1920×1080 variant produced 50 frames per second with an enabled
Hungarian track. FFprobe also confirmed in-band Hungarian AAC on the
1080p variants of RTL HD and TV2 HD. After installing 1.6.1 the LG
started RTL automatically at 1920×1080 with Hungarian audio enabled.

The provider rejected the previous session's refresh token with HTTP 401
even with the old screen dimensions. Pairing again saved the 3840×2160
profile and returned 168 channels. With that profile the TV ranked
1920×1080, 1280×720 and 854×480 in that order for RTL HD live and replay,
TV2 HD, Fireplace 4K and Aquarium 4K. None of these playlists offered
2160p. A simulated playlist covers UHD selection in the browser tests.

For troubleshooting, compare the decoded size to the current master and
verify the selected media playlist advances. Keep signed URLs and session
data private.

## One channel list in 1.6.0

**Élő TV** and **Műsorújság** use the same channels. **SWEET.TV-fiók**
only handles pairing, refreshing the signed-in catalogue and signing out.
The [catalogue](../tools/dispatcharr-tv/webos/channels.js) keeps the
original M3U numbers and groups equivalent names across Dispatcharr,
its [proxy](iptv-proxy.md) and the paired device. It ignores case,
spacing, accents and trailing resolution labels. Explicit aliases cover
renamed stations. Channel numbers, language variants and the plus sign
remain significant. Old duplicate numbers still tune their station.
**P+ / P−** steps through distinct rows. New stations follow the original
numbers in proxy order. A previous numeric or `sweet-<id>` selection
still starts the same station.

On 2026-12-24 the LG showed 255 rows from 160 original channels and 168
proxy channels. There were 71 shared stations and two duplicate original
names. RTL, TV2, M1 and Duna retained numbers 1–4. **Vissza** opens the
preview over the bottom right of the guide at 40% of the screen width.
Focusing a covered button scrolls it above the video. A second **Vissza**
on the live list expands the same stream.

A configured direct replacement takes priority, followed by the paired
device and remaining Dispatcharr channels. An unavailable source, a
decoder error or a start timeout automatically selects the next source.
Each attempt owns its playback and buffer requests. The TV only saves a
station after playback starts. Server channels with the same streams
are tried once. A failed replay stays on the selected programme.
The LG played TV2 at 1920×1080 with audio via the server after simulating
failure of the TV's direct provider request.

In 1.6.0 and 1.6.1 only registered live-only SWEET.TV HLS channels used
the Dispatcharr rolling buffer for pause and rewind. Since 1.6.2 this
also covers channels with provider replay. The server and device
sign in independently. Without Dispatcharr the paired device can still
play its catalogue. Without TV pairing the registered server entries
remain available. See [DVR and rights](iptv-recordings.md).

## SWEET.TV replay

On a channel with replay, press **↓** on the video and choose **Elejéről** to
restart the programme shown in the player. From the list, move right
and down past the programmes to **Elejéről** or **Visszanézés**. The latter shows available
programmes newest first. **OK** opens one, **Élő adás** returns to the
live channel and **Vissza** leaves the list of past programmes.

The app requests an authorized stream for the selected programme ID.
For a programme still airing, webOS may open the live edge. The first
playing event positions the player at the requested time. On paired
channels without a server buffer, pressing **◀** past the short native
window can switch to the current programme's replay
at an estimated offset when the provider permits seeking there. The
estimate uses the scheduled start, wall clock and live latency. On
channels that block fast-forward, use **Elejéről** or choose a programme
from **Visszanézés**. Replay starts at the beginning on those channels.
The app only offers programmes flagged as available, within the channel's
replay period. The provider can still deny an individual request.

The archive requires a TV login. The provider issues the replay stream.
On 2026-12-24, 143 channels advertised replay and 25 offered live only. 12 of the 143
blocked fast-forward. RTL HD started an earlier programme and restarted a
programme still airing from its beginning. TV2 HD continued over 80 seconds
behind live after repeated rewinds crossed the 48-second native window.
Both returned to live via **Élő adás**.

## SWEET.TV pairing and live playback since 1.4.0

Select **SWEET.TV-fiók → Párosítókód kérése**. Sign in at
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
programmes where provided. **OK**, number keys and **P+ / P−** tune
within the combined list.

This is an unofficial client. Provider availability, entitlements, stream
formats, device limits and license approval can change. A channel being
listed does not guarantee playback. The TV opens a fresh stream on each
tune, using native HLS or the packaged dash.js player. For Widevine DASH,
the TV's encrypted media implementation requests the provider's license.
Unsupported protection and rejected requests can only fall back to another
available source. Before version 1.5, seeking was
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
tries the next live source or the server buffer. Regular server startup
has a 20-second deadline. Proxy-backed server channels get 35 seconds
for FFmpeg and the first playable HLS segments. The paired device gets
eight seconds when a fallback is present, otherwise 20 seconds.
The controls remain visible during startup. The first `playing` event
cancels the deadline and saves the channel for the next launch. A failed
tune releases the buffer and returns to the list. Rewind has its own
[deadline](#rewind-when-the-server-has-no-video-in-167).

## Diagnosing a channel that will not start

1. Check the actual media for the selected channel. A working M3U download
   only confirms that the catalogue is available. Follow the HLS master
   to a media playlist and verify advancing segments, video and audio.
   A provider can return an HTTP 200 playlist that repeats an outage notice.
2. Compare the Dispatcharr TS proxy's selected stream and byte count with
   the LG worker's `lg_dispatcharr_timeshift` state. A worker can be running
   with `ready: false` while the proxy is stuck connecting. If a separate
   channel works through the buffer, check the upstream source first.
3. Check the relay's configured TV peer and dedicated key. For a live
   issue verify that the server returns a local media playlist with
   advancing segments. The TV must never receive provider URLs.
4. For 1.7.2 and later, check the dedicated Dispatcharr row with the
   matching `sweet-<id>`. Verify it contains only the provider stream
   and delivers actual TS bytes. Restart the app to reload updated rows.
   No external URL belongs in the TV package.

On 2026-12-24 the M3U was available while several shared media servers
timed out. The LG played M1, M2, M4 Sport, M5, Duna, Duna World, Euronews,
Sorozat+, Ozone TV, Life TV and Dikh TV using replacement sources. Duna
also passed pause, resume and a 30-second rewind through Dispatcharr.
RTL and TV2 still lacked a working feed in the configured provider at
the time of this check.

## Build and verification

Package with Bash and the webOS CLI. Use private paths for both arguments.
The script stages the client and the supplied [Dispatcharr configuration](iptv-recordings.md#build-and-test).
Keep the IPK private. The server-side provider code is outside the package.

```sh
tools/dispatcharr-tv/package-webos.sh "$CONFIG_JS" "$PRIVATE_OUTPUT_DIR"
node --test tests/dispatcharr-tv/*.test.cjs
```

Run the tests with Node.js 22, Playwright Chromium and FFmpeg.
The [relay tests](../tests/dispatcharr-tv/relay.test.cjs) simulate the
upstream service. The [browser tests](../tests/dispatcharr-tv/sweet.test.cjs)
check that the player only requests local services, including after an
upgrade, a failure, a channel change and a rewind. For an actual check,
verify the decoded video, advancing playback, audio and network destinations.

On 2026-12-24 the LG on webOS 4.4 loaded 160 Dispatcharr channels with
1.4.0 installed. The TV displayed a SWEET.TV pairing code while the
Dispatcharr mini-player continued. The browser accepted the Widevine key
system request. A separate Chromium test played a generated clear DASH
sample through the packaged player. The Widevine API check does not
establish that a provider will grant a license.
