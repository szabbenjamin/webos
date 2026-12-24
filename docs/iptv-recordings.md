# Dispatcharr DVR playback on LG webOS

The [IPTV client](../tools/dispatcharr-tv/webos/) opens an in-progress
recording through Dispatcharr's HLS playlist and a finished recording
through its file endpoint. **OK / Enter** pauses or resumes playback.
**◀ / ▶** moves by 30 seconds. **Vissza** closes the recording.

## Scheduling from the combined list in 1.6.0

On live TV, **Felvétel** opens the confirmation dialog. **REC** (webOS
key 416) starts a recording immediately until the current show ends,
or for 60 minutes when no programme is known. Select the next show,
an entry in **Műsorújság**, or **Felvétel időpont szerint** to schedule
on the server. Dispatcharr runs timers even when the TV is off.

The client uses a numeric server channel ID for recording. A paired
device alone has no DVR target. Original channels with linked streams
retain their server IDs. Existing timers and files keep their original
IDs, including aliases. The TV resolves them to one station for badges,
duplicate checks and **Ugrás a felvétel elejére**. Timed recordings can
have an automatically assigned programme ID without times. The TV then
matches the actual recording interval. If the server reports an interrupted
zero-byte recording, a leftover file URL can still appear in the API.
The client treats it as missing. A failed recording without a file
can offer **Visszanézés keresése** for the same station and time if the
paired service offers replay. Availability and expiry depend on the
provider. This action opens its archive and leaves the DVR entry unchanged.
An active recording gets 15 seconds to produce its playlist before the
same fallback on HTTP 404. The client never substitutes live video for
an unavailable past programme.

Only record sources you have permission to record. The standard
[SWEET.TV terms](https://sweet.tv/hu-hu/terms-of-use) restrict copying
and archiving in section 2.11. Use [provider replay](iptv-live.md#sweettv-replay)
for those programmes. A server channel or a visible button does not grant
recording rights. The private proxy has a one-stream limit. A different
concurrent recording or live buffer may require another source.

Since 1.6.3, while paired live HLS plays directly, the TV checks the
recording list for another channel whose first stream uses the proxy.
Within 15 seconds of the scheduled start, or during that recording, it
releases the background buffer and uses the short native seek range.
It requests a fresh buffer when the conflict ends. The same Dispatcharr
UUID can share its stream. Timers on independent primary streams leave
the buffer running. If the TV is already playing from the server buffer
it keeps that stream and Dispatcharr may need a backup for the recording.
This behavior was tested with simulated timers.

On 2026-12-24 the LG scheduled a one-minute M1 recording on the independent
replacement stream. Dispatcharr completed it and remuxed 31,303,880 bytes.
A separate REC test played from the beginning during capture at 1920×1080
with audio. Both test entries were removed. The LG also opened the
18:00 news from the provider archive after both original feeds on the
old RTL Klub timer failed and Dispatcharr reported zero bytes. The
original file could not be recovered.

## Resuming a recording in 1.3.8

The native video player requests the next part of a recording using the
access token in the URL it originally opened. Refreshing API requests in
the background leaves that URL unchanged. On the tested Dispatcharr 0.34.1
installation, access tokens last 30 minutes from issuance. The client
refreshes its API token after 25 minutes. A recording may start partway
through that interval, so even a short pause can cross the expiry time.

On resume or seek the client checks whether the URL still uses the current
token and the right endpoint. If either has changed or the token needs
refreshing, the player reloads the recording and seeks to the requested
time before playing. This also handles a recording that finished during a
pause once the recording list shows the completed file. A seek while paused
leaves the player paused. Routine API refreshes leave uninterrupted playback
alone.

The TV reports a media error without the HTTP status when a range request
fails. The client can retry with renewed access using the last playback
position or a pending seek. If that request also fails, playback closes
with an error instead of repeatedly reloading. Leaving the player cancels
recovery. Positions are held in memory for the open player only. Opening a
recording again after **Vissza** starts a new session.

## Build and test

Copy `tools/dispatcharr-tv/webos` to a private staging directory. Add a
`config.js` defining `window.IPTV_CONFIG` with `base` (the Dispatcharr URL),
`username`, `password` and optionally `playlist` (the source M3U URL for
channel order and direct HLS startup). The live rewind feature also needs
the matching server-side buffer worker. From 1.4.0, use
[`package-webos.sh`](iptv-live.md#build-and-verification) with this private
configuration to include the SWEET.TV DASH player.
Keep both the configuration and the resulting IPK
private. See [live TV startup](iptv-live.md) for preferred HLS streams,
source outages and the live player tests.

Run the browser regression tests from the repository root with Node.js 22,
Playwright with Chromium, and FFmpeg with libvpx and libx264 available.

```sh
node --test tests/dispatcharr-tv/recordings.test.cjs
```

The tests generate short video and HLS samples locally. A simulated
Dispatcharr server serves byte ranges and can reject a token with HTTP 403.
The browser clock advances through the refresh interval without a real
30-minute wait. No TV, channel subscription or user account is needed.
