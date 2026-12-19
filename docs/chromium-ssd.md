# Chromium SSD on webOS 4.4

The LG 55SK9500PLA has a separate **Chromium SSD** icon
(`hu.winben.chromiumssd`). It leaves the LG browser, link handling and web app
engine unchanged. The Samsung NTFS drive must be mounted before launch.
Exit Chromium before unplugging the drive. The first launch can take tens of
seconds while the TV verifies files and starts Chromium.

The [upstream port](https://github.com/sarahahzub/WebOS-Chromium/releases/tag/v1.1.26)
runs Chromium 151 without Chromium's sandbox. Use trusted drives and sites.
Avoid sensitive accounts. The shared USB cache can contain browsing data.
The internal profile on this TV is in `/media/developer/hu.winben.chromiumssd`.
The SSD holds the browser and its 32 MiB disk cache. If the cache directory
is unwritable the launcher uses temporary storage.

## Rebuild on Linux

Download the ARM IPK from the linked release. Run from the repository root.

```sh
bash tools/chromium-ssd/test.sh
bash tools/chromium-ssd/build.sh io.github.sarahahzub.chromium_1.1.26_arm.ipk /tmp/chromium-build
```

Use a new output directory. Copy its ChromiumSSD directory to the drive root,
preserving executable permissions. Install chromium-ssd.ipk through the webOS
developer installer. The launcher checks the SSD files against internal
SHA-256 hashes at startup. Check `/tmp/hu.winben.chromiumssd/ssd.log` on
the TV for failures. Upgrading requires rebuilding both parts with a reviewed
release and updated checksum. The standard Homebrew package has a different ID.

Verified on 2026-12-19 with MDN Web Docs in the foreground, the executable
and disk cache on USB, and 239 MiB free internally after exit.
