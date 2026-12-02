# Ambora Personal

**Atmospheric music, ambient soundscape, and soundboard manager for tabletop RPG sessions — maintained as an independent personal fork of [Ambora](https://github.com/xetorthio/ambora).**

[![CI](https://github.com/Endimion75/ambora/actions/workflows/ci.yml/badge.svg)](https://github.com/Endimion75/ambora/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Release status:** **Ambora Personal `0.10.0-personal.1`** is accepted for **personal Windows production use** (source checkpoint `8e2cd42`; 543 automated unit tests across 59 test files; 9/9 installed Windows runtime acceptance categories passed). A **feature freeze** is currently in effect while priorities are evaluated through real tabletop RPG sessions.

---

## Why This Fork Exists

Ambora Personal starts from upstream Ambora `0.10.0` (commit `25ae39d`, tagged `upstream-baseline-0.10.0`) with three goals:

1. **Tabletop session usability** — integrate and refine practical GM workflows such as named ambience presets, a 4-channel live mixer, per-climate music controls, soundboard background ducking, portable campaign archives, and campaign search.
2. **Security, stability, and runtime maintenance** — upgrade off end-of-life Electron 39 to Electron `45.5.0`, enable Chromium renderer sandboxing, harden IPC/FFmpeg/protocol/remote boundaries, and resolve upstream playback and resource-cleanup bugs.
3. **Safe side-by-side deployment** — give the fork its own Windows identity, installation directory, and isolated profile storage (`%APPDATA%\ambora-personal` and `%APPDATA%\ambora-dev`) so it coexists cleanly with an existing upstream Ambora installation without overwriting data or contacting upstream update feeds.

See [Fork Comparison](docs/FORK_COMPARISON.md) for a detailed functional, compatibility, and security comparison with upstream Ambora `0.10.0`.

---

## Major Improvements Over Upstream Ambora 0.10.0

### Tabletop Playback & Soundscape Control

- **Live Workspace & 4-Channel Audio Mixer** — Dedicated `Campaigns` / `Live` sidebar workspace with an **Active Sounds** monitor, independent **Master**, **Music**, **Ambient**, and **SFX** bus faders, stereo and per-bus level meters, mouse-wheel fine adjustment, and per-climate music volume.
- **Named Ambience Presets** — Save, load, switch, and delete named ambient layer configurations per climate without duplicating audio assets, keeping authored defaults, saved presets, unsaved working drafts, and temporary live overrides cleanly separated.
- **Expanded Music Controls** — Individual music track enable/disable toggles, per-climate **Loop playlist / Play once** playback mode (with `"Music finished"` indicator and one-click **Replay** that leaves ambience running), per-climate **In order / Shuffle** track ordering, active-track Play/Pause/Resume row controls, and a confirmation dialog for **Reset saved positions**.
- **Climate Card Controls & Ambient Sequences** — Play/Stop buttons, direct ambient layer popovers, one-shot stop controls, drag-and-drop climate and ambient layer/clip reordering, missing-audio warning badges, and a manual-trigger **Sequence** ambient playback mode.
- **Soundboard Background Ducking & Visibility** — Optional per-sound background attenuation for Music and Ambient buses (including YouTube with Windows AGC gain-hold), plus full soundboard pad visibility with fallback icons and labels in desktop compact mode and the browser remote.

### Campaign Portability & Media Management

- **Complete Portable Campaign Backups (`.ambora.zip`)** — Self-contained streaming ZIP/ZIP64 campaign archives bundling deduplicated local audio files alongside configuration, with preflight verification and managed-storage restoration.
- **Enhanced Configuration Backups (`.ambora`)** — Optional `"Preserve local audio file paths"` export (enabled by default in the Export dialog) alongside legacy path-stripped sharing exports.
- **Media Library Tools** — Campaign-level **Relocate media library** with dry-run preview, custom destination folder selection for **Collect Media**, **Show in folder** reveal actions, remembered native audio picker directory, automatic/manual **Refresh media availability**, per-campaign sidebar audio checking progress, and `Ctrl+F` (`Cmd+F`) active-campaign search.

### Security, Stability & Independent Deployment

- **Modern Hardened Runtime** — Upgraded to Electron `45.5.0` (0 production `npm audit` vulnerabilities), enabled `sandbox: true` and least-privilege `window.api` preload bridge, enforced exact-origin `local-audio://` validation, strict window navigation/popup/permission guards, IPC sender/argument validation, and bounded/whitelisted FFmpeg execution.
- **Hardened Loopback Remote** — Local Express + WebSocket server locked to IPv4 loopback (`127.0.0.1`) with strict `Host` and same-origin `Origin` validation, restrictive remote CSP, connection/payload/rate/buffer bounds, and DOM escaping.
- **Playback & Stability Fixes** — Fixed ambient-to-music crossfade duration mismatch (upstream [#84](https://github.com/xetorthio/ambora/issues/84)) and resolved narrow audio/AGC/crossfade resource leaks identified during memory investigation (upstream [#85](https://github.com/xetorthio/ambora/issues/85)).
- **Independent Identity & Profile Isolation** — Distinct `Ambora Personal` app identity (`io.github.endimion75.ambora`), separate `%APPDATA%\ambora-personal` (production) and `%APPDATA%\ambora-dev` (development) profiles, and disabled automatic updates/publishing.

---

## Current Scope & Known Limitations

Ambora Personal `0.10.0-personal.1` is **intended for personal Windows production use** and is built locally from source. There are **no publicly downloadable prebuilt installers** published for this release.

Please note the following intentional constraints and verified boundaries:

- **Windows x64 verified only** — Installation, coexistence with upstream Ambora, packaged FFmpeg probing/LUFS normalization, YouTube playback with Windows AGC, and backup/restore have been verified on Windows x64. **macOS and Linux packaging and runtime behaviour remain unverified.**
- **Phone/tablet LAN remote access is disabled** — Both production (`127.0.0.1:3000–3009`) and development (`127.0.0.1:3100–3109`) bind strictly to IPv4 loopback. The browser remote interface is accessible on the same computer (`http://127.0.0.1:<port>`), but cannot be reached from phones or tablets over WiFi until dedicated LAN authentication/pairing is designed.
- **Automatic updates are disabled** — In-app update checks and automated GitHub release publishing are intentionally turned off (`AUTO_UPDATE_ENABLED = false`, `publish: null`). Future updates are built and installed manually.
- **Unsigned Windows binaries** — Local Windows installers and bundled executables are unsigned; Windows SmartScreen will display an unknown-publisher warning on first run (**More info → Run anyway**).
- **Extended soak testing not yet performed** — Short Windows idle/playback memory testing passed, but long-duration (e.g., 24-hour) soak stability has not been verified.

---

## Building & Running From Source

### Prerequisites

- [Node.js](https://nodejs.org/) **22.12.0 or later** (Node.js 22 LTS or 24 recommended; required by Electron `45.5.0`)
- **npm** 10.x or later
- **Git**

### Run in Development Mode

Development runs automatically isolate all user data under `%APPDATA%\ambora-dev` (with window title `Ambora Personal (DEV)` and loopback remote server on `127.0.0.1:3100–3109`), leaving any installed upstream Ambora or Ambora Personal production profile untouched.

```bash
# Clone this fork
git clone https://github.com/Endimion75/ambora.git
cd ambora

# Install dependencies
npm install

# Start in isolated development mode
npm run dev
```

> **Note:** Starting with Electron 42+, the Electron binary is downloaded lazily on first launch (or via `npx install-electron`), so internet access is required the first time you run `npm run dev` or build a distributable.

### Build & Package a Local Windows Installer

```bash
# Typecheck and create a production bundle
npm run build

# Run the automated test suite (543 unit tests across 59 files)
npm test

# Build a local, unsigned Windows x64 NSIS installer (publishing is disabled)
npm run dist:win -- --x64
```

The generated installer is written to `dist/ambora-personal-0.10.0-personal.1-setup.exe` and installs per-user into `%LOCALAPPDATA%\Programs\ambora-personal\` with isolated production storage under `%APPDATA%\ambora-personal`.

> **macOS / Linux:** `npm run dist:mac` and `npm run dist:linux` scripts remain defined with `--publish never`, but packaging and runtime behaviour on macOS and Linux have **not** been tested or verified for this fork.

---

## Quick Usage Overview

1. **Create or import a campaign** — Start a new campaign or import an existing `.ambora` configuration file or `.ambora.zip` portable archive from the **Campaigns** sidebar.
2. **Build climates** — Create scenes (such as Tavern, Forest, or Combat), add local audio files (`.mp3`, `.wav`, `.ogg`, `.oga`, `.opus`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`) or YouTube URLs, and configure per-climate volume, playback mode (`Loop playlist` / `Play once`), and track order (`In order` / `Shuffle`).
3. **Layer ambience & presets** — Add local ambient layers (`Loop`, `Random`, `One-shot`, or `Sequence`), reorder layers or clips, and save named **Ambience Presets** for quick scene variations.
4. **Configure the soundboard** — Import one-shot effects via **Add sound**, **Add folder**, or drag-and-drop; optionally assign letter shortcuts, icons, playback modes, pitch variation, and **Duck background audio**.
5. **Run your session** — Switch to the **Live** sidebar workspace to monitor **Active Sounds**, adjust the 4-channel **Audio Mixer** (Master, Music, Ambient, SFX), toggle ambient layers or presets from climate cards, or open `http://127.0.0.1:3000` in a local desktop browser if you want a secondary host-browser control panel. Use `Ctrl+F` (`Cmd+F` on macOS) to jump quickly to any item in the active campaign.
6. **Back up or move media** — Use **Export** for either configuration-only `.ambora` backups or self-contained `.ambora.zip` portable archives, **Collect Media** to copy local files into a managed or custom folder, and **Relocate media library** if your audio folders move.

---

## Documentation

| Document                                           | Description                                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| [docs/FORK_COMPARISON.md](docs/FORK_COMPARISON.md) | Detailed comparison between upstream Ambora `0.10.0` and Ambora Personal      |
| [CHANGELOG.md](CHANGELOG.md)                       | Complete release history including `0.10.0-personal.1` and upstream changelog |
| [docs/SOUNDBOARD.md](docs/SOUNDBOARD.md)           | Campaign soundboard usage, shortcuts, ducking, compact view, and export notes |
| [BACKLOG.md](BACKLOG.md)                           | Completed items, deferred work, and unapproved community/future proposals     |
| [SECURITY.md](SECURITY.md)                         | Security policy and Ambora Personal local hardening posture                   |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)       | Process model, audio/ambient engine design, and directory layout              |
| [docs/DESIGN.md](docs/DESIGN.md)                   | Visual design system and colour/typography tokens                             |
| [PROJECT_LOG.md](PROJECT_LOG.md)                   | Engineering log of tasks, decisions, reviews, and runtime acceptance          |
| [CONTRIBUTING.md](CONTRIBUTING.md)                 | Development workflow and coding standards                                     |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)   | Bundled FFmpeg subprocess notice and license information                      |

---

## Tech Stack

- **Desktop**: Electron `45.5.0` + React 19 + TypeScript
- **Styling**: Tailwind CSS v4 + shadcn/ui + Radix UI
- **Audio**: Web Audio API + YouTube IFrame API + bundled FFmpeg (`ffmpeg-static`)
- **State**: Zustand
- **Local Remote Server**: Express 5 + WebSocket (`ws`) on IPv4 loopback (`127.0.0.1`)
- **Build & Test**: electron-vite + electron-builder + Vitest

---

## License & Acknowledgments

Ambora Personal is licensed under the [MIT License](LICENSE), preserving the original copyright of **Jonathan Leibiusky ([@xetorthio](https://github.com/xetorthio))**.

Bundled FFmpeg binaries are separate subprocesses with their own licenses — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Upstream & Community Credits

- **Jonathan Leibiusky ([@xetorthio](https://github.com/xetorthio))** — Creator and maintainer of upstream [Ambora](https://github.com/xetorthio/ambora).
- **Elettrico ([@elettrico](https://github.com/elettrico))** — Author of the upstream-merged and unmerged community contributions (`feature/climate-card-controls` / [PR #82](https://github.com/xetorthio/ambora/pull/82) and `feature/general-controls-and-mixer`) selectively adapted into Ambora Personal (climate card controls, global mixer and Live workspace, sequential ambient playback, soundboard ducking, music play-once mode, media management helpers, campaign search, reset confirmation, and audio checking progress).
- **Upstream Issue Reporters & Auditors** — Community reports including [Issue #26](https://github.com/xetorthio/ambora/issues/26), [Issue #84](https://github.com/xetorthio/ambora/issues/84), and [Issue #85](https://github.com/xetorthio/ambora/issues/85) that informed security hardening and stability fixes.
- **Core Open-Source Libraries** — [shadcn/ui](https://ui.shadcn.com/), [Lucide](https://lucide.dev/), [electron-vite](https://electron-vite.org/), and [FFmpeg](https://ffmpeg.org/).
