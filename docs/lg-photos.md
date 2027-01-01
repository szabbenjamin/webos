# WebDAV photos on the LG 55SK9500PLA

[LG Photos](../tools/lg-photos/) runs separately from the players on the
rooted webOS 4.4 TV. Homebrew Channel starts it at boot. It uses LG's
screen saver window type and leaves the installed LG screen saver intact.

The watcher waits for **120 consecutive seconds** with the same foreground
app, active TV power, no remote input and no playing or starting player.
It listens to the application manager, TV power and ACB playback events
and checks fresh snapshots before showing photos. A pause counts as idle.
Remote input, an app switch, playback or losing a subscription ends the show.
The remote event can also reach the underlying app. HDMI and the built-in
TV tuner are excluded because these signals cannot establish their playback
state reliably. Apps that play without reporting a player to ACB may look idle.

On webOS 4.4, Stremio Origin can report both ACB states as `paused` while
the same pipeline still reports `mediaState: play`. While `tv.stremioorigin.app`
is in front, the watcher also checks `com.webos.media/getActivePipelines`
every two seconds and before opening the window. It matches by pipeline ID
or app ID. Every matching pipeline must report `pause` or `stop`, and every
ACB player must have a matching pipeline. Missing or uncertain data resets
the timer. The Stremio menu with no players can still show photos after
120 seconds. Avoid logging full pipeline replies as they include stream URLs.

At the start of each show the TV walks the entire configured folder tree
over HTTPS. Each depth-one PROPFIND requests resource types and accepts
only direct children on the same origin. A failed subfolder is skipped and
counted in the log. “Photos available” counts JPEG and PNG paths before
size, decoding and orientation checks. The TV shuffles all folders together
and downloads files on demand (16 MiB maximum). No video or redirects.

The private RAM file `/tmp/lg-photos/current.seen` records URL hashes after
Qt acknowledges each image. A minus sign marks a rejection. Interrupting
the show preserves the current round, including previously rejected photos
when there were successful displays. A preloaded image stays eligible until
acknowledged. After exhausting the queue the feed reshuffles, placing the
last displayed photo last. A full reboot clears this history. Identical
copies at different paths count as separate photos.

## Motion and transitions

The display fills the 1920 × 1080 screen, cropping the edges without
stretching. Only landscape photos are shown. Qt checks that width exceeds
height after automatic rotation, before revealing the image. Portrait and
square photos are skipped even when they are first in the queue. Each photo
pans in a random direction. A new transition starts every 17 seconds when
the next photo is ready. The incoming image fades in over the previous
one for two seconds while both continue moving. During a slow download
the current photo gently reverses direction.

The feed writes a different file for each image in the private RAM directory
`/tmp/lg-photos`. It publishes the number in `current` after the download
finishes. Qt preloads that file and writes its number to `current.ack` once
the transition completes. A negative number means the image failed to
decode or was not landscape. The feed drops it for the rest of the show.
If no images qualify, the window stays hidden and the feed exits.

To diagnose a stuck photo, compare the two numbers
over several transitions. The feed should be at most one image ahead of Qt
during normal playback. The watcher stops the show after 75 seconds without
a new download and clears the images and markers on exit.

## Installation and maintenance

Copy the two Python files and Photos.qml into the root-owned directory
`/var/lib/webosbrew/lg-photos` (0700). Put a private `source.json` there
(0600) with string fields `url` (percent-encoded HTTPS folder URL),
`username` and `password`. Use a dedicated read-only account where possible.
Keep this file outside Git. Copy `95-lg-photos` into
`/var/lib/webosbrew/init.d/` as root with mode 0700 and run it once.
An exclusive lock prevents duplicate watchers.

Check `/tmp/lg-photos/watch.log` and `/tmp/lg-photos/pid` on the TV.
To disable, remove execute permission on the hook, check the PID belongs to
this watch.py in the installation directory and send it SIGTERM.
Run `python3 -B tests/lg-photos/test_photos.py` from the repository root.

For a hidden rendering test, run the following from the repository root
with `TV` set to the TV address after installing the files. The test uses
temporary generated images and checks the pan, coverage, crossfade,
orientation filtering, decode failure and reuse of the first layer without
accessing WebDAV.

```sh
ssh "root@$TV" 'cd /var/lib/webosbrew/lg-photos && python -B -' <tests/lg-photos/renderer.py
```
