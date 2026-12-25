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

The TV requests the top folder with a depth-one PROPFIND over HTTPS. JPEG
and PNG files up to 16 MiB are shuffled. The display checks for a new photo
every 17 seconds, fitting it without cropping. Slow downloads can repeat a
frame. The worker replaces one private file in RAM atomically and the watcher
clears it at stop. After 75 seconds without a download the watcher stops the
show and waits another idle period. No video, nested folders or redirects.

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
