# Desktop E2E in the Dopame guest

`acdev test --vm` stops at its automated login on the current image (issue #1). This adapter logs in with `acdev vm login` and falls back to the real greeter over VNC when the image rejects that login. It installs a package in the guest, drives the app with `acdev inspect/query/act/eval --session vm`, and calls the Actions with `acdev action --session vm`, which goes through the session manager to the real system agent. It does not mock the app, the downloads, the agent, or the media.

## What it checks

| Check | Evidence |
|---|---|
| F01 formats | HLS master lists 360p and 720p; the title is `master` |
| F02 progress and video | Select 360p, download, record real percent values, then ffprobe the file (640x360) |
| F02b webm | Download `sample.webm` and check the file size |
| F03 mp3 | Download MP3, then ffprobe reports `mp3` |
| F04 mp4 preview | Open the MP4 entry; the player converts it and `currentTime` advances |
| F04 webm direct | Open the WebM entry; `currentTime` advances |
| F04 mp3 direct | Open the MP3 entry; the audio `currentTime` advances |
| Actions inspect | `inspect_media` returns the title and formats through `acdev action`; the result is marked `untrusted` |
| Actions download | `download_media` reports real progress, and the file size and SHA-256 match the guest file |
| Actions audio | `download_audio` writes an MP3 and returns its SHA-256 |
| Actions open | `open_download` returns the play URL and the recorded SHA-256 for the video entry |
| Actions validation | Missing, unknown, and non-http arguments return `bad_args`; an unknown id returns `failed` |
| Actions cancel | SIGINT returns `cancelled`, the job is `cancelled`, only `.part` files remain, and no yt-dlp or ffmpeg process is left |
| N01 recovery | Start a slow download, close the app, relaunch without reset; the task is `Interrupted` with `Resume`, and resuming saves exactly one file and one history entry |
| N02 tags | Type tags with spaces and Chinese text; the saved history is trimmed, the filter lists every tag, and filtering shows one row |
| N03 integrity | Verify reports `Matched`; an appended byte reports `Changed`; a renamed file reports `File missing`; restoring it reports `Matched` again |
| N04 export | Export CSV through the system save dialog, then check the BOM, CRLF, header, one row per entry, the SHA-256 values, and formula-safe tags |
| Persistence | After a restart without reset, the history, tags, filter options, and exported CSV are still there |
| Online media | `inspect_media` and `download_media` on a licensed online file; BLOCKED when the guest cannot reach it |

Each scenario starts with a fresh app data directory. The script writes a screenshot for each check, `summary-run<N>.json` for each round, and the aggregate `summary.json` to the evidence directory. A failed check sets a non-zero exit code; a BLOCKED check is counted separately. `--only core,actions,n01,extras,online` selects scenarios. `--record` adds `guest-run.mp4` for flows that change over time.

## Requirements

- `acdev` 0.1.3 on the host, with a VM image that has the Dopame desktop.
- QEMU started with VNC: `acdev vm start --vnc`.
- `vncdotool` at `VNC_BIN` (default `/tmp/vncenv/bin/vncdotool`).
- `bun e2e/vm/media.mjs` running on the host. It generates the fixtures with the bundled FFmpeg and serves them to the guest at `10.0.2.2`:
  - fast server on port 8099: `sample.webm`, `sample.mp3`, `sample.mp4`
  - throttled server on port 8100: `long/master.m3u8` with 360p and 720p renditions

## Media

```sh
sh scripts/fetch-binaries.sh          # public/bin/ffmpeg
bun e2e/vm/media.mjs                  # generate and serve on 8099 and 8100
bun e2e/vm/media.mjs --generate-only  # fixtures only
```

The script reuses existing fixtures. Delete `VM_E2E_MEDIA_DIR` (default `ytdlp-vm-media` under the system temp directory) to regenerate them. The throttled server sends about 160 KB/s, so the 360p download reports real percentages.


## Run

```sh
export ACDEV_VM_TRANSPORT=tcp

# Install a GitHub Release and run three times.
bun e2e/vm/desktop-vm.mjs --tag v0.1.1 --runs 3

# Install a local build (for example the CI package) instead.
bun e2e/vm/desktop-vm.mjs --package .acde --runs 3

# Reuse the installed package.
bun e2e/vm/desktop-vm.mjs --skip-install --runs 1

# Full acceptance: every scenario, three consecutive rounds, with a recording.
bun e2e/vm/desktop-vm.mjs --package .acde --runs 3 --record
```

Options:

| Option | Meaning |
|---|---|
| `--tag TAG` | GitHub Release to download, verify, and install (default `v0.1.0`) |
| `--package DIR` | Install a local package directory instead of a release |
| `--skip-install` | Use the package already in the guest |
| `--runs N` | Consecutive rounds (default 1) |
| `--only LIST` | Comma-separated scenarios: `core`, `actions`, `n01`, `extras`, `online` |
| `--record` | Record the guest screen to `guest-run.mp4` (polls `acdev vm screenshot`, encodes with ffmpeg) |
| `--keep-vm` | Leave the VM and app running |
| `VM_E2E_MEDIA` | Fast media base URL (default `http://10.0.2.2:8099`) |
| `VM_E2E_SLOW_MEDIA` | Throttled media base URL (default `http://10.0.2.2:8100`) |
| `VM_E2E_EVIDENCE` | Evidence directory (default `evidence/` in the working tree) |
| `VM_E2E_FFPROBE` | ffprobe used on the host (default `ffprobe` on PATH) |
| `VNC_BIN` | vncdotool binary (default `/tmp/vncenv/bin/vncdotool`) |
| `ACDEV_VM_PASSWORD` | Guest password (default `dopame-dev`) |

## CI

| Workflow | Layer | Runs |
|---|---|---|
| `.github/workflows/check.yml` | Official check and build | Every push and PR |
| `.github/workflows/integration.yml` | Integration tests on `acdev test` | Every push and PR |
| `.github/workflows/desktop-e2e.yml` | Real desktop in the Dopame guest | Labeled PRs, successful Release runs, manual dispatch |

The desktop job runs on a self-hosted runner with labels `self-hosted, linux, x64, dopame-vm`. The runner needs KVM, the Dopame VM image, QEMU, acdev 0.1.3, Bun, vncdotool (set the repository variable `VNC_BIN` if it is not at the default path), and `gh` authenticated for release downloads. The job starts the media servers, runs the harness, uploads `evidence/` as an artifact, and stops the servers.

Fork PRs never reach the runner. A same-repo PR runs only after a maintainer adds the `desktop-e2e` label. Treat that label as the review gate: the job executes the PR's code on the private host.


## Limits

- The guest user is `tester` (uid 1001) with password `dopame-dev`. The script reads the password from `ACDEV_VM_PASSWORD`.
- `acdev vm login` may refuse the first attempt after a VM restart. The script retries it and then falls back to the real greeter. If the greeter layout changes, the Tab sequence needs an update.
- The desktop cache scans package manifests at login. The script restarts the session after it replaces the package.
