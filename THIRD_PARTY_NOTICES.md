# Third-party notices

This application packages the yt-dlp download engine and the FFmpeg tools.
It does not modify their licenses. This file records what is redistributed,
where the license texts are, and which programs the platform provides.

## Upstream project

| Project | Version | Source | License |
|---|---|---|---|
| yt-dlp | 2026.11.23, commit `6f73a8d1664a58cdef8c25f01ffb5ab9cf730408` | https://github.com/yt-dlp/yt-dlp | Unlicense |

`upstream/yt-dlp/` is a Git submodule pinned to that commit. The repository
`LICENSE` is the upstream Unlicense text. Copyright in the upstream project
remains with the yt-dlp authors.

## Bundled runtime programs

`scripts/fetch-binaries.sh` downloads these files, checks their SHA-256, and
copies them to `public/bin/`. The build includes them in the package under
`web/bin/`, with the license texts under `web/licenses/`.

| Program | Version | Source | SHA-256 | License |
|---|---|---|---|---|
| yt-dlp | 2026.11.23 | https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_linux | `249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d` | Unlicense |
| ffmpeg | n8.1.3-1018-g945159fc5b | https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n8.1.3-1018-g945159fc5b-linux64-lgpl-8.1.tar.xz | `254dbd9798cfd2248168239121a3385f06c6d41919051ebe11a5317c2ac2af5e` | LGPL v3 |
| ffprobe | n8.1.3-1018-g945159fc5b | same archive as ffmpeg | same as ffmpeg | LGPL v3 |

License texts shipped in the package:

- `public/licenses/yt-dlp-LICENSE.txt`: yt-dlp Unlicense.
- `public/licenses/yt-dlp-THIRD_PARTY_LICENSES.txt`: components inside the
  PyInstaller yt-dlp executable, including Python (PSF-2.0). Upstream
  publishes this file with the release.
- `public/licenses/ffmpeg-LICENSE.txt`: LGPL v3 text from the BtbN build.

The FFmpeg build is the `lgpl-8.1` variant. It contains no GPL components.
Source for that build is available from BtbN/FFmpeg-Builds at the URL above,
as LGPL v3 requires.

## Platform-provided runtime

The application runs on the Dopame OS `acde` runtime and on the Bun or
Node.js runtime that the platform supplies. This repository does not
redistribute those runtimes, so their license texts are not included here.
The JavaScript SDK `@acde/api` is installed from the official package URL
pinned in `package.json`.

## Test media

Files in the test harness media directory (`$TMPDIR/ytdlp-vm-media` by
default, or `VM_E2E_MEDIA_DIR`) are generated locally from FFmpeg `lavfi`
sources. They are not committed and are not part of a release package.
