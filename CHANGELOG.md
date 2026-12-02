# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0-personal.1] - 2026-12-02

First accepted personal Windows production release of **Ambora Personal** (source checkpoint `8e2cd42`), forked from upstream Ambora `0.10.0` at commit `25ae39d` (`upstream-baseline-0.10.0`, which already included upstream post-tag PRs [#79](https://github.com/xetorthio/ambora/pull/79), [#80](https://github.com/xetorthio/ambora/pull/80), and [#81](https://github.com/xetorthio/ambora/pull/81) for release pruning, remote layout controls, and climate duplication).

### Added

- **Named ambience presets** _(original fork feature)_: Save, load, switch, overwrite, and delete named ambient layer configurations per climate without duplicating audio files, keeping authored `Default`, saved presets, in-memory working drafts (`Modified` indicator with switch guards), and temporary live overrides separate; accessible from `ClimateDetail` and `ClimateCard`
- **Individual music track enable/disable toggles** _(original fork feature)_: Persistent per-track switches in `ClimateDetail` that exclude disabled tracks from sequential/shuffle playback, resume snapshots, and remote track counts while seamlessly advancing or stopping music-only without interrupting ambient layers
- **Complete portable campaign backups (`.ambora.zip`)** _(original fork feature)_: Self-contained streaming ZIP/ZIP64 archives built on Node.js built-ins (`node:zlib`) with versioned `manifest.json` (`ambora-campaign-archive` v1), SHA-256/CRC-32 content-deduplicated local audio assets, preserved YouTube references, preflight missing-file reporting (with explicit incomplete-backup opt-in), managed-storage restoration, and safe failure cleanup
- **Campaign-level media library relocation** _(original fork feature)_: **Relocate media library** action with live dry-run preview, strict directory-boundary and Windows case/separator normalization, non-destructive path-only updates, and automatic missing-audio diagnostic refresh
- **Global 4-channel audio mixer & Live workspace** _(adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer`)_: Master, Music, Ambient, and SFX bus faders with stereo and per-bus Web Audio level meters, **Reset bus levels**, `Campaigns` / `Live` sidebar tabs, real-time **Active Sounds** monitor, **Reset saved positions**, per-climate music volume (`Climate.musicVolume`), mouse-wheel fine slider control (`WheelSlider`), and a synchronized browser remote `MIXER` panel
- **Climate card playback & ambient controls** _(adapted from [@elettrico](https://github.com/elettrico) `feature/climate-card-controls`, [PR #82](https://github.com/xetorthio/ambora/pull/82))_: Direct Play/Stop buttons, ambient layer toggle/trigger/stop popover, drag-and-drop climate reordering, and missing-audio warning badges on climate cards
- **Sequential ambient playback mode & clip reordering** _(sequential mode adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer`; clip reordering original fork feature)_: Manual-trigger `Sequence` ambient mode playing each playable clip once back-to-back with zero delay and clean completion, plus drag-and-drop and keyboard (`ArrowUp`/`ArrowDown`) ambient clip reordering shared across presets without interrupting live playback
- **Soundboard background ducking** _(adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer`)_: Optional per-sound background attenuation (`duckBackground`, `duckMusicLevel`, `duckAmbientLevel`, `duckFadeSec`) independently ducking local music, YouTube music (with Windows `YouTubeAGC` gain-hold), and ambient buses using strongest-wins overlap rules and subtle Live `D` indicators
- **Per-climate music Play-once mode** _(adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer`)_: Optional `Play once` climate playback mode playing each enabled track once without wrapping or retrying failed tracks, showing `"Music finished"` and one-click **Replay** (without restarting ambience) on desktop and browser remote
- **Media management helpers** _(selectively adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer` and `feature/climate-card-controls`)_: Custom destination folder selection in **Collect Media**, **Show in folder** reveal actions for local music tracks, ambient clips, and soundboard sounds, persistent remembered native audio picker directory (`last-audio-directory.txt`), and automatic/manual **Refresh media availability**
- **Active-campaign search & audio checking progress** _(selectively adapted from [@elettrico](https://github.com/elettrico) `feature/general-controls-and-mixer` and `feature/climate-card-controls`)_: Collapsible sidebar **Search campaign** (`Ctrl+F` / `Cmd+F`) indexing climates, tracks, ambient layers/clips, ambience presets, soundboard sounds, and filenames/paths with soundboard shortcut suppression, plus per-campaign sidebar audio checking progress bars backed by unified availability probing
- **Independent personal fork identity & profile isolation** _(original fork feature)_: Separate `Ambora Personal` identity (`io.github.endimion75.ambora`), isolated `%APPDATA%\ambora-personal` (production) and `%APPDATA%\ambora-dev` (development, window title `Ambora Personal (DEV)`) profiles with symlink/junction protection, and fail-closed early startup bootstrap

### Changed

- **Runtime & dependency upgrades** _(improvement over upstream)_: Upgraded Electron from `39.7.0` to exact `45.5.0` (Chromium M156, Node 24.x) and updated compatible dependencies (`express` 5.3.0, `ws` 8.23.1, `electron-updater` 6.8.11, `vite` 7.3.8, `electron-builder` 26.18.0, `eslint` 9.39.5), bringing production `npm audit --omit=dev` vulnerabilities to 0
- **Enhanced `.ambora` configuration exports** _(improvement over upstream)_: Extended the Export dialog to offer **Configuration only (`.ambora`)** with optional `"Preserve local audio file paths"` (enabled by default in UI; unchecking produces legacy path-stripped sharing exports) alongside **Complete campaign (`.ambora.zip`)**, keeping `AMBORA_FILE_VERSION = 5` with optional fork-specific fields
- **Per-climate music track order** _(improvement over upstream)_: Replaced the global Shuffle toggle with persistent per-climate `Track order` (`In order` / `Shuffle`, defaulting to `Shuffle`) in `ClimateDetail`
- **Music track row controls & active indicator** _(improvement over upstream)_: Upgraded per-track row buttons to toggle Play/Pause/Resume with active-row highlighting and a separate animated playing equalizer indicator
- **Soundboard compact & remote pad visibility** _(improvement over upstream)_: Removed the icon/shortcut visibility filter in desktop compact mode and the browser remote so all campaign sounds appear in order with icon → shortcut letter → generic audio icon fallback and visible sound names beneath each pad
- **Reset saved positions confirmation** _(improvement adapted from [@elettrico](https://github.com/elettrico))_: Added an `AlertDialog` confirmation step explaining that saved playback positions and play-once history reset without interrupting active playback
- **Acknowledged campaign persistence** _(improvement over upstream)_: Changed `data:save-campaigns` from fire-and-forget IPC to acknowledged `ipcMain.handle` with bounded save coalescing, toast error surfacing, and shutdown save-failure error dialogs
- **Side-by-side Windows packaging identity** _(fork deployment change)_: Configured `ambora-personal`, `Ambora Personal`, `io.github.endimion75.ambora`, `ambora-personal.exe`, `ambora-personal-0.10.0-personal.1-setup.exe`, and `deleteAppDataOnUninstall: false` so Windows installs coexist cleanly alongside upstream Ambora

### Fixed

- **Ambient-to-music crossfade duration mismatch** ([xetorthio/ambora#84](https://github.com/xetorthio/ambora/issues/84)): Switching from an actively playing ambient-only climate to a music climate now applies the destination climate's configured `crossfadeDuration` consistently across ambient layers, incoming music, and fade animations (deferring `YouTubeAGC` start until fade completion) instead of fading music over fixed `1 s`, while keeping `1 s` fade-in on cold start or resume from pause
- **Audio, AGC, and crossfade resource leaks** ([xetorthio/ambora#85](https://github.com/xetorthio/ambora/issues/85)): Disposed previous `NormalizationChain` nodes when replacing channel players in `AudioEngine`, added `startSeq` cancellation across pending `getDisplayMedia()` in `YouTubeAGC`, and cleaned up completed `CrossfadeManager.activeFades` entries
- **Ambient layer drag-and-drop reordering** _(pre-existing upstream bug)_: Wired the previously non-interactive grip handle in `AmbientLayerRow` / `AmbientLayerList` to `campaignStore.reorderAmbientLayers()` with drag-and-drop and keyboard (`ArrowUp`/`ArrowDown`) reordering isolated from external file drop zones
- **Deleted soundboard shortcut assignment cleanup** _(adapted from [@elettrico](https://github.com/elettrico) commit `7c5ed3f`)_: Cleared active shortcut capture state when its target soundboard sound is deleted
- **Active climate deletion & ambience-only track activation** _(adapted from [@elettrico](https://github.com/elettrico))_: Stopped playback cleanly when deleting the currently active climate and fixed track-click activation from ambience-only state
- **Stale missing-audio indicators after restoring files**: Automatically revalidated previously unavailable local assets on campaign switch and cleared stale probe/missing-file playback diagnostics and `AudioEngine.failedTrackIds` when files become readable again
- **Electron 45 local music CORS silence**: Set `crossOrigin = 'anonymous'` on `LocalPlayer` and `getLocalFileDuration()` before `src` assignment and validated `local-audio://` requests via Electron 45's native `request.initiatorOrigin` so Web Audio `MediaElementAudioSourceNode` output is not zeroed under Chromium M156
- **Collect Media `EEXIST` collision cleanup bug**: Prevented destination collision errors during exclusive copy from deleting an existing file at the destination path

### Security

- **Renderer sandboxing & least-privilege preload** (related to [xetorthio/ambora#26](https://github.com/xetorthio/ambora/issues/26)): Enabled `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and `webviewTag: false`; removed unused `window.electron` exposure and non-context-isolated fallback; replaced `node:crypto` in preload with Web Crypto APIs
- **Exact-origin `local-audio://` protocol validation**: Replaced wildcard `Access-Control-Allow-Origin: *` with authoritative `request.initiatorOrigin` exact-origin checks, conflicting `Origin` header rejection, and strict `GET`/`HEAD`/`OPTIONS` method filtering prior to token lookup or filesystem access
- **Window navigation, popup, permission & display-media hardening**: Denied all popups (removing unvalidated `shell.openExternal()`), blocked `will-attach-webview`, restricted main-frame navigation/redirects to the trusted desktop origin (and `/desktop` route when packaged), defaulted session permissions to deny except Windows main-frame `'display-capture'`, and added pre/post-async frame revalidation to `setDisplayMediaRequestHandler`
- **IPC sender validation, local audio path validation & bounded FFmpeg execution**: Guarded all `ipcMain` channels against untrusted frames/origins; enforced platform-aware local audio path validation (blocking protocol URIs, direct UNC shares, device namespaces, NTFS ADS, reserved Windows device names, and unsupported extensions); restricted bundled FFmpeg with `-protocol_whitelist file`, `-format_whitelist mp3,wav,ogg,flac,mov,aac,matroska`, `shell: false`, timeouts, concurrency/queue caps, and stderr bounds
- **Campaign, archive, Collect Media & YouTube metadata integrity**: Added shared structural/size/nesting validation for persistence and import/export; bounded file reads and ZIP/ZIP64 anti-Zip-Slip, anti-bomb, and SHA-256 verification; symlink/junction-safe `lstat`/`realpath`, `O_EXCL | O_NOFOLLOW`, and single-use opaque destination/import/restore tokens; and strict YouTube host allowlisting with `5 s` timeout and `64 KiB` cap on oEmbed metadata requests
- **Hardened loopback-only remote server**: Enforced IPv4 loopback binding (`127.0.0.1`), `Host` header validation against DNS rebinding, strict WebSocket same-origin `Origin` and `/` path validation against CSWSH, concurrent client/payload/rate/heartbeat/buffer limits, restrictive remote CSP separated from packaged `/desktop/`, and DOM/attribute/CSS escaping in `remote/remote.js`

### Removed / Disabled

- **Disabled LAN / phone / tablet WiFi remote access**: Locked production (`127.0.0.1:3000–3009`) and development (`127.0.0.1:3100–3109`) servers strictly to IPv4 loopback (removing the `AMBORA_DEV_ALLOW_LAN` opt-in) until LAN pairing/authentication is designed
- **Disabled automatic updates & automated release publishing**: Set `AUTO_UPDATE_ENABLED = false` in `src/main/autoUpdate.ts`, `publish: null` in `electron-builder.yml`, `--publish never` on `dist*` scripts, and disabled `.github/workflows/release.yml`
- **Removed global Shuffle toggle**: Removed global Shuffle from `NowPlayingBar`, the browser remote, `PlaybackState` (`isShuffled`), and `RemoteCommand` (`toggle-shuffle`) in favour of per-climate `musicTrackOrder`
- **Removed unused packages**: Removed unused `uuid`, `@types/uuid`, and `@electron-toolkit/preload` dependencies

## [0.10.0] - 2026-10-13

### Added

- Update Ambora from GitHub Releases: a new version downloads in the background
  and installs the next time you quit, with **Restart now** in the sidebar if
  you'd rather not wait. Ambora never restarts on its own. Works on macOS, the
  Windows installer, and the Linux AppImage; this version needs one manual install

### Fixed

- List both macOS architectures in the update manifest; each build used to
  overwrite the other's, so only arm64 was listed

### Changed

- Say in the README that macOS builds are signed and notarized

## [0.9.0] - 2026-10-12

### Added

- Collect Media: copy a campaign's local tracks, ambient clips, and soundboard
  sounds into the campaign's own media folder, leaving the originals untouched
- Reorder tracks in a climate by dragging their grip, or with the arrow keys
  when the grip is focused

### Changed

- Remove the 16-climate limit per campaign; once every preset colour and icon
  is in use, new climates cycle through them
- Key the loudness cache by file content instead of path, so moved or collected
  files keep their measurement, and apply cached corrections as soon as a track
  starts
- Recompute the OKLCH values in `docs/DESIGN.md` from the shipped hex colours
- Bump electron-builder to 26.16.1

### Fixed

- Save a climate's resume point under the outgoing climate when switching
  between playing climates, instead of the incoming one
- Resume the right track after a climate's tracks are reordered
- Stop the soundboard accepting internal track drags

## [0.8.1] - 2026-09-14

### Fixed

- Open the desktop window when the preferred port is already in use, walking to
  the next free port instead of leaving the app running with no window
- Report missing local audio files in the soundboard and ambient layers instead
  of failing with a raw HTTP error
- Silence the ambient audition on fade-to-silence and go-idle
- Discard ambient layer triggers superseded by a re-arm
- Synchronise the active climate's runtime state
- Soundboard follow-ups from the missing-file work: surface a phone-initiated
  retry failure on the desktop, stop the ambient copy promising a relink that
  does not exist, and re-read playback diagnostics after the probe completes

### Changed

- Make colour tokens swappable at runtime, so a second palette can override them
- Add `docs/DESIGN.md` documenting the design system and how the tokens are wired

## [0.8.0] - 2026-08-28

### Added

- Campaign-wide soundboard with keyboard shortcuts, configurable retrigger modes,
  circular playback indicators, Lucide icons, bulk audio import, and phone remote controls
- Toggle-based Soundboard Loop mode with synchronized desktop/phone activity,
  a rotating infinite indicator, and a fixed 400ms stop fade
- Random 0–20% pitch/speed variation for Soundboard sounds and Ambient Layers,
  including persisted campaign export/import settings
- Playback progress indicator in the Now Playing bar

## [0.7.3] - 2026-08-07

### Fixed

- Defer ambient random-delay validation until the edit completes
- Harden packaging, the remote protocol, and campaign persistence
- Skip the shared `builder-debug.yml` when uploading release artifacts

## [0.7.2] - 2026-08-05

### Fixed

- Probe imported audio with FFmpeg on Apple Silicon

## [0.7.1] - 2026-08-05

### Fixed

- Resolve local-audio tokens under standard URL parsing

## [0.7.0] - 2026-08-05

### Changed

- Move LUFS analysis to FFmpeg and harden local audio import
- Document ambient layers and signed macOS builds on the website

### Fixed

- Harden local-audio loads, climate probes, and YouTube bootstrap

## [0.6.0] - 2026-08-04

### Fixed

- Stop requesting screen recording, camera, and microphone permissions on macOS

### Changed

- Build macOS for Intel as well, and bound release job runtimes

## [0.5.0] - 2026-08-04

### Added

- Ambient sound layers with random events

### Changed

- Sign and notarize macOS builds, install the Apple Developer ID G2 intermediate,
  and fail the build when signing or notarization is missing

### Fixed

- Resolve duration for VBR MP3s with no Xing header
- Allow `fetch()` of the local-audio protocol
- Don't ad-hoc re-sign a properly signed macOS app

## [0.4.0] - 2026-07-31

### Added

- Surface unplayable tracks in the UI

### Fixed

- Resilient local-file playback (#9)

## [0.3.0] - 2026-07-23

### Added

- Per-track play button in climate detail (#7)

### Fixed

- Disable YouTube AGC on Linux to stop screen-capture prompts (#6)

## [0.2.2] - 2026-07-20

### Added

- Crossfade between tracks within a climate; quiet rapid-skip

### Fixed

- Produce a valid ad-hoc macOS signature for unsigned builds

## [0.2.1] - 2026-07-16

### Changed

- Reduce redundant disk I/O for local track normalization
- Bump electron-builder to 26.15.3

### Fixed

- Honor HTTP Range requests in the local-audio protocol handler

## [0.2.0] - 2026-03-02

### Added

- Campaign export/import (`.ambora` files)
- Show the app version in the window title

## [0.1.1] - [0.1.8] - 2026-03-02

### Fixed

- macOS packaging: ad-hoc signing, entitlements, and hardened runtime to resolve
  DMG launch crashes
- Release workflow: draft-release creation, artifact upload, and generated notes

## [0.1.0] - 2026-03-02

### Added

- Initial project scaffolding with electron-vite + React + TypeScript
- Tailwind CSS v4 dark theme with design system
- shadcn/ui component library
- ESLint, Prettier, Husky + lint-staged tooling
- CI/CD workflows for GitHub Actions
- Data layer with JSON persistence, IPC bridge, and Zustand stores
- Desktop UI shell with sidebar, campaign management, climate grid, and now-playing bar
- Audio engine with dual-channel crossfade and local file playback
- Express + WebSocket server and phone remote UI with climate grid and playback controls
- YouTube playback integration
- Automatic audio normalization and dynamic compression
- Shuffle mode, per-climate playback position resume, and mute toggle
- QR code connection panel for phone remote
- Starter campaign with 15 RPG climates and verified YouTube tracks
- Ambora logo, brand assets, and landing page
