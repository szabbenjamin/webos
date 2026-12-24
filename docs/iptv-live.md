# Live TV startup on LG webOS

The [IPTV client](../tools/dispatcharr-tv/webos/) asks Dispatcharr to build
the rewind buffer when a channel is selected. Where a direct HLS link is
available, the TV can play it while the buffer fills. Pause and rewind use
the server buffer. [DVR playback](iptv-recordings.md) has its own recovery
logic.

## Selecting a source in 1.3.9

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

Run the browser tests with Node.js 22, Playwright Chromium and FFmpeg.
The live tests simulate native media events and the Dispatcharr API.

```sh
node --test tests/dispatcharr-tv/*.test.cjs
```
