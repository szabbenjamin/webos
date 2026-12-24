# Dispatcharr DVR playback on LG webOS

The [IPTV client](../tools/dispatcharr-tv/webos/) opens an in-progress
recording through Dispatcharr's HLS playlist and a finished recording
through its file endpoint. **OK / Enter** pauses or resumes playback.
**◀ / ▶** moves by 30 seconds. **Vissza** closes the recording.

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
configuration to include the SWEET.TV DASH player. For SWEET.TV use
[provider replay](iptv-live.md#sweettv-replay-and-dispatcharr-in-151)
on supported programmes. This tab does not offer server recordings.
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
