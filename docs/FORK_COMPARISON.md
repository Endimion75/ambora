# Ambora Personal vs. Upstream Ambora 0.10.0

This document compares **Ambora Personal `0.10.0-personal.1`** (accepted source checkpoint `8e2cd42`, production acceptance documented at `56456bb`) against upstream **Ambora `0.10.0`**.

> **Exact baseline:** Ambora Personal branched from upstream `main` at commit `25ae39d` (tagged `upstream-baseline-0.10.0`). That baseline corresponds to upstream Ambora `0.10.0` (`019a548`) plus three post-tag upstream merges already present before this fork began: [PR #79](https://github.com/xetorthio/ambora/pull/79) (release pruning), [PR #80](https://github.com/xetorthio/ambora/pull/80) (remote layout controls by [@elettrico](https://github.com/elettrico)), and [PR #81](https://github.com/xetorthio/ambora/pull/81) (climate duplication by [@elettrico](https://github.com/elettrico)). Every change documented below was implemented on top of `25ae39d`.

---

## Summary by Functional Area

| Functional Area                                                                        | Classification                                                | Key Tasks / References                                    |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| [Live Workspace & Audio Mixer](#1-live-session-workspace--audio-mixer)                 | Adapted community contribution + fork refinement              | Tasks 004, 008-D (`62d2821`, `2b77f5e`)                   |
| [Climate Playback & Music Controls](#2-climate-playback--music-controls)               | Adapted community contributions + original features + bug fix | Tasks 003, 005-B, 008-B, 009-B (PR #82, Issue #84)        |
| [Ambient Soundscapes & Presets](#3-ambient-soundscapes--presets)                       | Original fork features + adapted contribution + bug fix       | Tasks 003, 005, 006 (`cdbf1c8`, `9b44830`, `55ab3a4`)     |
| [Campaign Soundboard](#4-campaign-soundboard)                                          | Adapted community contribution + fork usability fixes         | Tasks 004, 008-A, 008-A-R1 (`3d6da3e`, `b34ec94`)         |
| [Campaign Backup & Media Management](#5-campaign-portability-backup--media-management) | Original fork features + selectively adapted helpers          | Tasks 007, 008-C, 008-D (`3a8768a`, `c86f756`, `5eb3e92`) |
| [Campaign Format Compatibility](#6-campaign-format--data-compatibility)                | Original fork design preserving v5 `.ambora` import           | Tasks 005–008-B                                           |
| [Remote Control & Network Posture](#7-remote-control--network-posture)                 | Security hardening + intentional LAN deferral                 | Tasks 001, 009-A, 009-B (`8dbc926`, `08cda36`, `8e2cd42`) |
| [Security, Runtime & Stability](#8-security-runtime--stability)                        | Runtime upgrade + security hardening + leak fixes             | Tasks 002, 009-B (Issues #26, #85)                        |
| [Identity, Packaging & Updates](#9-independent-identity-packaging--updates)            | Independent personal fork deployment                          | Tasks 001, 009-A, 009-C, 009-D (`08cda36`, `56456bb`)     |

---

## 1. Live Session Workspace & Audio Mixer

### 1.1 Global 4-Channel Audio Mixer, Level Meters & Per-Climate Music Volume

- **Upstream behaviour:** Provides a single global Master volume slider and mute toggle in the Now Playing bar and phone remote. Music, ambient layers, and soundboard sounds have no independent global bus faders, no level metering, and no per-climate music volume multiplier.
- **Ambora Personal behaviour:** Adds a 4-channel **Audio Mixer** (**Master**, **Music**, **Ambient**, and **SFX** buses, `0–100%`) with one-click **Reset bus levels**, stereo L/R and per-bus post-mixer Web Audio peak level meters, mouse-wheel fine adjustment (`WheelSlider`) across audio sliders, and a persistent per-climate music volume slider (`Climate.musicVolume`, default `100%`). Effective gain scales multiplicatively (`Master × Music × climate.musicVolume` for music, `Master × Ambient` for ambient layers, and `Master × SFX` for soundboard). Device-local mixer levels persist in `localStorage` without mutating `campaigns.json`.
- **Practical user benefit:** Lets the GM rebalance music, ambient atmosphere, and sound effects on the fly during a session without altering carefully authored campaign defaults.
- **Limitations:** YouTube playback responds to Master, Music bus, and per-climate volume changes, but its audio bypasses the Web Audio analysers and therefore does not drive the Music or Master level meters (deferred as backlog item `F13`). The Live mixer's `AudioLevelMeter` runs a 60 fps `requestAnimationFrame` loop while visible.
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commits `ba1069d`, `790425f`, `0fff9f2`), preserving Ambora Personal's security boundaries and preload surface.
- **References:** Task 004 (`62d2821`).

### 1.2 Live Sidebar Workspace & Active Sounds Monitor

- **Upstream behaviour:** The sidebar lists campaigns and the QR code connection panel; there is no dedicated live session dashboard summarizing active crossfades, playing ambient clips, or active soundboard voices.
- **Ambora Personal behaviour:** Adds persistent **Campaigns** and **Live** sidebar tabs (with an active sound counter) plus collapsible **Campaigns** and **Connect Phone** sections. The **Live** workspace houses the **Audio Mixer** and an **Active Sounds** monitor displaying active/crossfading climates, current music progress, active ambient layers (with live runtime toggles, active clip titles, progress bars, and Play/Stop triggers), and active soundboard voices. Live adjustments remain temporary runtime state and never overwrite authored campaign defaults.
- **Practical user benefit:** Gives the GM a single glanceable control surface during play without navigating away from the campaign grid or editing panels.
- **Limitations:** Live ambient controls in **Active Sounds** expose on/off toggles and one-shot/sequence triggers; temporary live per-layer volume sliders and live interval/probability sliders remain deferred (`F01`, `F02`) in favour of named ambience presets.
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`).
- **References:** Task 004 (`62d2821`).

### 1.3 Reset Saved Positions with Confirmation

- **Upstream behaviour:** Ambora saves per-climate playback resume points automatically, with no UI action to clear all saved positions for a fresh session.
- **Ambora Personal behaviour:** Adds **Reset saved positions** (`AudioEngine.resetClimatePositions()`) wrapped in an `AlertDialog` confirmation explaining that saved playback positions and Play-once history will be cleared without interrupting currently playing audio.
- **Practical user benefit:** Lets the GM start a new session cleanly without manually restarting climates, while guarding against accidental clicks mid-session.
- **Limitations:** Resets saved positions across the current session rather than per individual climate.
- **Origin & attribution:** Position reset and confirmation dialog selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`).
- **References:** Tasks 004 (`62d2821`) and 008-D (`2b77f5e`, backlog `F14`).

---

## 2. Climate Playback & Music Controls

### 2.1 Climate Card Playback, Ambient Popover, Reordering & Missing-Audio Badges

- **Upstream behaviour:** Climate cards act primarily as navigation/activation tiles; toggling ambient layers or triggering one-shots requires opening climate details or using the remote, climate order cannot be dragged on the grid, and missing local audio is only surfaced inside detailed editors.
- **Ambora Personal behaviour:** Adds a persistent Play/Stop button on each climate card (stopping via smooth fade-to-silence and resuming paused climates), a `+` popover for direct ambient layer toggling and one-shot/sequence triggering or stopping (`AmbientEngine.stopTriggeredLayer()`), drag-and-drop climate reordering across the grid (isolated from external file drops), and a missing-audio warning badge summarizing unavailable local music tracks and ambient clips per climate.
- **Practical user benefit:** Reduces clicks during live play by making play/stop, ambience control, and missing-file visibility immediate from the main campaign view.
- **Limitations:** Climate cards remain arranged in a flat grid; collapsible categories and compact list views remain unapproved backlog proposals (`F21`–`F23`).
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/climate-card-controls`, [PR #82](https://github.com/xetorthio/ambora/pull/82)), omitting unrelated debug-logging IPC and blocking loading overlays.
- **References:** Task 003 (`cdbf1c8`).

### 2.2 Individual Music Track Enable/Disable Toggles

- **Upstream behaviour:** Every track in a climate participates in playback; temporarily excluding a track requires deleting it from the climate.
- **Ambora Personal behaviour:** Adds a persistent per-track enable/disable switch (`Track.enabled?: boolean`, defaulting to enabled when omitted) to each music track row. Disabled tracks are visually muted, excluded from sequential/shuffle selection, resume snapshots, manual playback, and remote track projections. Disabling the currently playing track crossfades smoothly to the next eligible track without restarting ambient layers; disabling all tracks stops music only while keeping ambience running; re-enabling a track on an active climate resumes music cleanly.
- **Practical user benefit:** Allows GMs to tailor a climate's playlist between sessions (or mute an ill-fitting track mid-campaign) without deleting tracks or losing ordering.
- **Limitations:** Track enable/disable state is per-climate and is not captured by named ambience presets (extending presets to music settings is deferred as `F19`).
- **Origin & attribution:** Original fork development.
- **References:** Task 005-B (`c738662`, backlog `F20`).

### 2.3 Per-Climate Music Play-Once Mode & Per-Climate Track Order

- **Upstream behaviour:** Music playlists always loop continuously, and track order is controlled by a single global Shuffle toggle shared across all climates and exposed in the Now Playing bar and remote.
- **Ambora Personal behaviour:**
  - Adds a persistent per-climate **Playback** selector (`Loop playlist` / `Play once`, `Climate.musicPlaybackMode`, defaulting to `'loop'`). In `Play once` mode, every enabled playable track (local or YouTube) plays once with crossfades between tracks and a natural final ending without wrapping or retrying failed tracks. When finished, music stops cleanly while leaving ambience and soundboard untouched, displays `"Music finished"` with a one-click **Replay** control (without restarting ambience) on desktop and browser remote, and preserves unfinished runs across pause/resume and climate switches.
  - Replaces the global Shuffle toggle with a persistent per-climate **Track order** selector (`In order` / `Shuffle`, `Climate.musicTrackOrder`, defaulting to `'shuffle'`) in `ClimateDetail`, removing global Shuffle from `NowPlayingBar` and the browser remote.
- **Practical user benefit:** Supports dramatic one-pass intros, fanfares, or fixed-order playlists per scene alongside shuffled exploration playlists, without manually toggling global shuffle on every climate change.
- **Limitations:** Played-track history for `Play once` is session-only (ephemeral) and resets on app restart or **Reset saved positions**. Introductory sequential tracks followed by repeating shuffle (`F25`) remain a separate unapproved proposal.
- **Origin & attribution:** `Play once` mode selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `a95054d`); per-climate `Track order` replacement of global Shuffle is a fork usability refinement driven by owner runtime testing.
- **References:** Tasks 008-B and 008-B-R1 (`3190218`, backlog `F08`).

### 2.4 Active Track Row Play/Pause/Resume & Indicator

- **Upstream behaviour:** Per-track play buttons start the clicked track, without toggling pause/resume on the active track or providing an animated playing equalizer beside the active row.
- **Ambora Personal behaviour:** Highlights the active track row with the climate accent colour, displays a separate animated equalizer indicator while playing, and updates row buttons to toggle **Play / Pause / Resume** cleanly without restarting the track or resetting `Play once` history.
- **Practical user benefit:** Makes it obvious which track is currently active inside a climate and allows quick pausing/resuming directly from the track list.
- **Limitations:** Local audio tracks still have no scrubbable timeline/seeking control in the UI (HTTP Range streaming remains intact for demuxing).
- **Origin & attribution:** Original fork usability refinement.
- **References:** Tasks 005-B (`c738662`) and 008-B-R1 (`3190218`).

### 2.5 Ambient-to-Music Crossfade & Climate Lifecycle Fixes

- **Upstream behaviour:** Switching from an actively playing ambient-only climate to a music climate faded ambient layers over `climate.crossfadeDuration` while fading incoming music over fixed `1 s` (`FADE_IN_DURATION`) and starting `YouTubeAGC` immediately ([Issue #84](https://github.com/xetorthio/ambora/issues/84)). Additionally, deleting an active climate or clicking a track in an ambience-only state had playback edge cases.
- **Ambora Personal behaviour:** Transitions from an actively playing, non-fading ambient-only climate to a music climate now apply the destination `climate.crossfadeDuration` consistently across ambient layers, incoming music, and fade animations, deferring `YouTubeAGC` start until fade completion, while keeping `1 s` fade-in for cold start from idle or resume from pause. Deleting the active climate stops playback cleanly, and clicking a track from ambience-only activates properly.
- **Practical user benefit:** Eliminates abrupt 1-second music jumps when moving from quiet environmental scenes into scored scenes.
- **Limitations:** Crossfade durations remain configured per destination climate rather than per transition pair.
- **Origin & attribution:** Ambient-to-music crossfade fix is an original fork bug fix addressing upstream [Issue #84](https://github.com/xetorthio/ambora/issues/84); active-climate deletion and ambience-only track activation fixes were adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`).
- **References:** Tasks 004 (`62d2821`) and 009-B (`8e2cd42`, backlog `T07`, upstream [Issue #84](https://github.com/xetorthio/ambora/issues/84)).

---

## 3. Ambient Soundscapes & Presets

### 3.1 Named Ambience Presets

- **Upstream behaviour:** Each climate holds a single ambient layer configuration. Creating weather or intensity variations (e.g., Calm Forest vs. Stormy Forest) requires duplicating the entire climate or manually toggling/re-adjusting layers during play.
- **Ambora Personal behaviour:** Adds named **Ambience Presets** (`Climate.ambientPresets?: AmbientPreset[]`) storing non-structural layer parameters (`enabled`, `volume`, `mode`, `minDelaySec`, `maxDelaySec`, `pitchVariation`, `clipOrder`) keyed by stable `AmbientLayer.id` while sharing all audio clips and layer order on the climate. Enforces clean 4-state separation:
  1. **Authored `Default`** (persisted directly when `Default` is active),
  2. **Saved named presets** (explicit save/overwrite/delete with confirmation),
  3. **In-memory working drafts** (`Modified` badge with `Cancel` / `Discard Changes` / `Save & Switch` guards; resets to `Default` on app restart), and
  4. **Temporary Live overrides** (card/Active Sounds/remote runtime changes that never overwrite defaults or presets).
     Switching presets smoothly ramps volume/enable changes via `AmbientEngine.applyPresetLayers()` without interrupting unchanged layers. Accessible from `AmbientPresetToolbar` in `ClimateDetail` and quick-select controls on `ClimateCard`.
- **Practical user benefit:** Enables instant, click-free scene variations (such as calm vs. storm or quiet vs. crowded tavern) without duplicating climates or audio files.
- **Limitations:** Presets capture ambient layer playback settings only (not music tracks or climate music volume; see deferred `F19`), and up to `64` presets are permitted per climate. Climates always initialize to `Default` after an application restart.
- **Origin & attribution:** Original fork development.
- **References:** Task 005 (`9b44830`, backlog `F03`).

### 3.2 Sequential Ambient Playback Mode

- **Upstream behaviour:** Ambient layers support `Loop`, `Random`, and `One-shot` modes. There is no mode that plays a multi-clip sequence end-to-end once on demand.
- **Ambora Personal behaviour:** Adds `mode: 'sequence'` (`Sequence`). Fires only on explicit manual trigger (climate card popover, **Active Sounds**, browser remote trigger pad, or editor Preview), never auto-starting on climate activation. Plays every playable clip in the layer once back-to-back with `0 s` inter-clip delay and zero overlap (defaulting `Pick` to `In order`, while retaining `Shuffle` and `Random` pick options), skips unplayable clips so one missing file does not stall the sequence, and stops cleanly upon completion. Fully supported by named ambience presets and stoppable via `stopTriggeredLayer()`.
- **Practical user benefit:** Supports scripted multi-part sound effects or staged environmental cues (e.g., creaking gate → footsteps → door slam) with a single click.
- **Limitations:** `Sequence` is a fork-specific ambient mode; upstream Ambora `0.10.0` does not recognize `'sequence'` and falls back to `'loop'` if such an `.ambora` file is imported upstream (see [Section 6](#6-campaign-format--data-compatibility)).
- **Origin & attribution:** Adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `f8cb1a1`) and extended to integrate with Ambora Personal's presets, stop controls, and validation.
- **References:** Task 006 (`55ab3a4`, backlog `F06`).

### 3.3 Ambient Layer & Ambient Clip Reordering

- **Upstream behaviour:** Music tracks supported drag-and-drop and keyboard reordering, but `AmbientLayerRow`'s `<GripVertical>` handle was non-interactive (pre-existing bug — `reorderAmbientLayers()` was never wired) and ambient clips had no reordering handle or store action at all.
- **Ambora Personal behaviour:** Fixes ambient layer reordering by wiring `<GripVertical>` to drag-and-drop and `ArrowUp`/`ArrowDown` keyboard reordering (`campaignStore.reorderAmbientLayers()`), and adds drag-and-drop plus `ArrowUp`/`ArrowDown` keyboard reordering for ambient clips (`campaignStore.reorderAmbientClips()`). All internal reorder drags (`TRACK_DRAG_TYPE`, `AMBIENT_LAYER_DRAG_TYPE`, `AMBIENT_CLIP_DRAG_TYPE`) are isolated from external file drop zones and never interrupt live audio playback; clip order is shared across ambience presets without dirtying drafts.
- **Practical user benefit:** Essential for ordering `Sequence` ambient clips and keeping complex multi-layer scenes neatly organized.
- **Limitations:** Reordering applies within a single layer/climate; dragging clips between different layers is not supported.
- **Origin & attribution:** Ambient layer drag-and-drop fix is a pre-existing upstream bug fix discovered during Task 003 testing; ambient clip reordering is an original fork development.
- **References:** Tasks 003 (`cdbf1c8`) and 006 (`55ab3a4`, backlog `F07`).

---

## 4. Campaign Soundboard

### 4.1 Per-Sound Background Ducking

- **Upstream behaviour:** Soundboard effects play on top of music and ambient layers at full background volume.
- **Ambora Personal behaviour:** Adds optional per-sound background ducking (`duckBackground`, `duckMusicLevel`, `duckAmbientLevel`, `duckFadeSec`, defaulting to `20%` music, `20%` ambient, `1.0 s` fade, configurable `0–100%` and `0–5 s`) via a progressive-disclosure **Duck background audio** toggle in each soundboard row. Multiplicatively attenuates local music, YouTube music (without reloading the player, while holding Windows `YouTubeAGC` loudness estimation steady during ducking), and ambient layers independently without overwriting mixer or climate levels. Overlapping ducking voices apply strongest-reduction-wins per bus and restore cleanly on natural end, stop, failure, or reset. Displays subtle per-bus `D` indicators in the Live **Audio Mixer** and **Active Sounds** while active.
- **Practical user benefit:** Lets dramatic spoken cues, horns, thunderclaps, or alarm stings cut cleanly through loud combat music and automatically swell background audio back in afterward.
- **Limitations:** Soundboard SFX voices themselves are not ducked by other soundboard voices. Ducking fields are fork-specific optional fields ignored by upstream Ambora `0.10.0`.
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `a95054d`), with independent multiplicative bus routing and YouTube AGC hold added for Ambora Personal.
- **References:** Task 008-A (`3d6da3e`, `b34ec94`, backlog `F05`).

### 4.2 Compact & Remote Soundboard Visibility and Labels

- **Upstream behaviour:** Desktop compact soundboard mode only displayed sounds with an assigned keyboard shortcut, and the remote soundboard hid sounds that lacked both an icon and a keyboard shortcut (displaying a desktop warning about sounds hidden from the phone). Pads had no visible text labels beneath them.
- **Ambora Personal behaviour:** Removes both visibility filters so **all** active-campaign soundboard sounds appear in ascending order in both desktop compact mode and the browser remote, using a consistent 3-tier visual fallback (assigned Lucide icon → uppercase shortcut letter → generic `Volume2` audio icon) with the sound name displayed beneath each pad in a responsive multi-row grid. Removes the obsolete "hidden from the phone remote" desktop warning while preserving missing-file relink warnings.
- **Practical user benefit:** Imported soundboard libraries are immediately usable in compact mode and the browser remote without forcing the GM to assign a letter shortcut or custom icon to every effect first.
- **Limitations:** None beyond standard multi-row scrolling for very large soundboards.
- **Origin & attribution:** Original fork usability fix driven by owner acceptance testing.
- **References:** Task 008-A-R1 (`3d6da3e`, `b34ec94`).

### 4.3 Shortcut Cleanup & Input Suppression

- **Upstream behaviour:** Deleting a soundboard sound while actively capturing a shortcut key could leave shortcut-assignment state stale; search/dialog keyboard interactions did not exist for campaign search.
- **Ambora Personal behaviour:** Clears pending shortcut assignment when a targeted sound is deleted, allows letter shortcuts when checkboxes/sliders have focus, and suppresses soundboard hotkeys (`shouldSuppressSoundboardShortcut()`) while typing in text fields, navigating campaign search, or interacting with modal dialogs.
- **Practical user benefit:** Prevents accidental soundboard playback while searching campaigns or confirming dialogs.
- **Limitations:** Keyboard shortcuts remain Unicode letter-based only (numbers and modifier chords remain unimplemented as in upstream).
- **Origin & attribution:** Deleted-sound shortcut cleanup adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `7c5ed3f`); search/modal shortcut suppression is original fork work.
- **References:** Tasks 004 (`62d2821`), 008-A (`3d6da3e`), and 008-D (`2b77f5e`).

---

## 5. Campaign Portability, Backup & Media Management

### 5.1 Configuration Backups (`.ambora`) & Complete Portable Archives (`.ambora.zip`)

- **Upstream behaviour:** Export produces a JSON `.ambora` (v5) configuration file that always strips all local audio file paths; local music tracks, ambient clips, and soundboard items must be manually re-added after import. No portable archive format exists.
- **Ambora Personal behaviour:** Replaces the single export action with an **Export Campaign** dialog offering two distinct workflows:
  1. **Configuration only (`.ambora`):** Keeps `AMBORA_FILE_VERSION = 5` and adds a `"Preserve local audio file paths"` checkbox (enabled by default in the UI) that retains local music, ambient, and soundboard file paths for local backups and reports missing paths on import without discarding them. Unchecking reproduces legacy path-stripped sharing exports.
  2. **Complete campaign (`.ambora.zip`):** Streams a self-contained PKWARE ZIP / ZIP64 archive (using Node.js built-in `node:zlib` with zero added npm dependencies) containing a compressed `manifest.json` (`ambora-campaign-archive` v1) and `STORE`'d, SHA-256/CRC-32 content-deduplicated local audio files under `media/{music,ambient,sfx}/`, referenced by portable `mediaAssetId`s with zero absolute paths. Preflight aborts if any local files are missing unless the user explicitly opts into `"Export partial backup anyway"`. Importing inspects the archive safely without writing to disk, extracts deduplicated assets into a fresh managed campaign directory under `<userData>/ambora-data/campaigns/<newCampaignId>/media/`, validates checksums and campaign integrity, awaits persistence, and rolls back/cleans up safely if anything fails.
- **Practical user benefit:** Provides both lightweight config backups that keep local paths intact and truly portable campaign archives that transfer cleanly across machines or serve as full backups.
- **Limitations:** YouTube tracks are preserved as URLs/IDs and are never downloaded into archives. Complete `.ambora.zip` archives are subject to safety bounds (maximum archive/entry sizes, entry counts, and campaign media limits) and cannot be opened by upstream Ambora `0.10.0`.
- **Origin & attribution:** Original fork development.
- **References:** Tasks 007 and 007-R1 (`3a8768a`, `c86f756`, backlog `F04-A` and `F04-B`).

### 5.2 Campaign-Level Media Library Relocation

- **Upstream behaviour:** Moving an external audio library folder or changing drive letters breaks every local path in a campaign, requiring manual re-import or per-sound relinking.
- **Ambora Personal behaviour:** Adds **Relocate media library** to the campaign menu. Provides original/replacement folder selection (with quick-pick detected folders), a live dry-run preview showing matched, found, still-missing, and unchanged counts plus per-item before → after paths, strict directory-boundary matching (preventing false prefix matches like `RPG Audio` matching `RPG Audio 2`), Windows case/separator normalization, cross-OS POSIX → Windows support, non-destructive metadata-only path updates, and automatic missing-audio diagnostic refresh.
- **Practical user benefit:** Repairs an entire campaign in seconds after moving an audio folder, switching external drives, or importing a path-preserving `.ambora` backup on another Windows machine.
- **Limitations:** Operates on folder prefixes rather than individual per-track/per-clip relinking (individual relinking for music tracks and ambient clips remains proposed as `F24`). Never moves, copies, or deletes audio files on disk.
- **Origin & attribution:** Original fork development.
- **References:** Task 007 (`3a8768a`, backlog `F04-C`).

### 5.3 Custom Collect Media Destination, Show in Folder & Remembered Audio Picker

- **Upstream behaviour:** **Collect Media** always copies files into Ambora's fixed managed folder; there is no way to reveal a referenced audio file in Windows Explorer/Finder; file pickers use browser `<input>` elements without remembering the last audio folder.
- **Ambora Personal behaviour:**
  - **Custom Collect Media destination (`F09`):** Extends the Collect Media dialog with **Ambora managed folder** (default) and **Choose destination folder**, backed by a native main-process directory picker, single-use campaign-bound destination tokens, collision-safe dedicated campaign folders (`<Campaign> - Media` with `music`, `ambient`, `soundboard` subfolders), and profile-isolation guards preventing collection into any Ambora profile directory.
  - **Show in folder (`F11`):** Adds **Show in folder** actions on local music tracks (omitted for YouTube), ambient clips, and soundboard sounds via a guarded `audio:show-in-folder` IPC handler invoking `shell.showItemInFolder()` only after strict path and regular-file validation.
  - **Remembered native audio picker (`F12`):** Replaces browser `<input>` audio pickers with guarded native main-process file/folder pickers (`audio:pick-files`, `audio:pick-folder`) persisting the last audio directory in `<userData>/ambora-data/last-audio-directory.txt` (excluded from exports/backups, untouched by cancellation or import/export/collect dialogs, with clean fallback to OS Music/Home if the folder disappears) and bounded recursive soundboard folder import (`maxDepth: 16`, `maxEntriesVisited: 10,000`, `maxFiles: 500`, symlink-safe).
- **Practical user benefit:** Speeds up campaign prep when organizing large local RPG audio libraries and lets GMs keep collected copies in their own folder hierarchy.
- **Limitations:** Direct UNC network paths (`\\server\share`) are rejected by local audio path validation; users on NAS storage can map a drive letter instead.
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer` and `elettrico/feature/climate-card-controls`) and redesigned around Ambora Personal's guarded IPC, token authorization, and filesystem safety boundaries.
- **References:** Task 008-C (`5eb3e92`, backlog `F09`, `F11`, `F12`).

### 5.4 Media Availability Recovery & Sidebar Audio Checking Progress

- **Upstream behaviour:** Once a file failed an availability probe or playback check in a session, diagnostics could remain stuck as unavailable even after a temporarily disconnected drive or renamed folder was restored, until app restart. Multiple UI views also ran separate mount-time probe loops without progress feedback.
- **Ambora Personal behaviour:** Unifies campaign availability probing in `mediaAvailability.ts`, automatically revalidates previously unavailable local assets on campaign switch, adds a manual **Refresh media availability** campaign menu action with summary toast feedback, and clears stale probe and missing-file playback diagnostics (plus `AudioEngine.failedTrackIds`) while preserving genuine decode-error diagnostics — all without interrupting live playback. Displays an unobtrusive bottom progress bar inside each sidebar campaign row reflecting actual deduplicated `completed / total` probe counts without blocking the UI.
- **Practical user benefit:** Lets GMs reconnect an external drive or restore a folder mid-prep and recover missing-audio status immediately without restarting Ambora.
- **Limitations:** Does not run continuous background filesystem watchers; recovery runs on campaign switch or manual refresh.
- **Origin & attribution:** Media availability recovery is an original fork bug fix discovered during Task 008-C testing; per-campaign checking progress was selectively adapted from **Elettrico** (`elettrico/feature/climate-card-controls`) without adopting blocking loading overlays.
- **References:** Tasks 008-C-R1 (`5eb3e92`) and 008-D (`2b77f5e`, backlog `F15`).

### 5.5 Active-Campaign Search (`Ctrl+F` / `Cmd+F`)

- **Upstream behaviour:** No in-app search exists; finding a specific track, ambient layer, clip, or soundboard sound requires browsing climates manually.
- **Ambora Personal behaviour:** Adds a collapsible **Search campaign** panel in the sidebar (available in both `Campaigns` and `Live` modes) triggered by `Ctrl+F` (`Cmd+F` on macOS), supporting keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`) and two-step `Escape` (clear then close). Searches climates, music tracks, ambient layers, ambient clips, named ambience presets, soundboard sounds, and local filenames/paths (plus YouTube URLs/IDs) in the active campaign using case-insensitive multi-term matching (3-character minimum, grouped categories, `40`-result cap with truncation notice, disambiguating context). Selecting a result navigates to and highlights the target item without starting audio, changing the active playback climate, modifying settings, or applying presets.
- **Practical user benefit:** Makes navigating large RPG campaigns with dozens of climates and hundreds of audio files fast during both prep and live play.
- **Limitations:** Scoped strictly to the currently selected campaign (no cross-campaign search and no remote search). Requires at least 3 characters per query.
- **Origin & attribution:** Selectively adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `d957bda`) with expanded coverage for named ambience presets, keyboard accessibility, and soundboard shortcut protection.
- **References:** Task 008-D (`2b77f5e`, backlog `F10`).

---

## 6. Campaign Format & Data Compatibility

Ambora Personal is designed to preserve compatibility with existing campaigns while clearly separating lightweight configuration exports from self-contained portable archives. **Universal backwards compatibility and lossless round trips through older upstream versions are not guaranteed.**

### 6.1 Configuration Exports (`.ambora`) vs. Complete Portable Archives (`.ambora.zip`)

| Aspect                                   | Configuration only (`.ambora`)                                                                  | Complete campaign (`.ambora.zip`)                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Format & version**                     | JSON envelope, `ambora.version: 5`                                                              | PKWARE ZIP / ZIP64, `manifest.json` (`ambora-campaign-archive` v1, `version: 5`) |
| **Local audio files included?**          | **No**                                                                                          | **Yes** (deduplicated under `media/{music,ambient,sfx}/`, verified via SHA-256)  |
| **Local file paths**                     | Optional: preserved when `"Preserve local audio file paths"` is checked; omitted when unchecked | Replaced by portable internal `mediaAssetId` references (zero absolute paths)    |
| **YouTube tracks**                       | Preserved (URLs / video IDs)                                                                    | Preserved (URLs / video IDs; audio is never downloaded)                          |
| **Import into Ambora Personal**          | Supported (v1–v5); preserves paths when present and warns about missing files                   | Supported; extracts into isolated managed campaign storage with integrity checks |
| **Import into upstream Ambora `0.10.0`** | **Partial / lossy** (see details below)                                                         | **Unsupported** (upstream only reads JSON `.ambora` files)                       |
| **Best suited for**                      | Fast local config snapshots, sharing YouTube-based templates, Git/text diffs                    | Full campaign backups, moving campaigns between computers, archiving local media |

### 6.2 Optional Fork-Specific Fields in `.ambora` (v5) and `campaigns.json`

Ambora Personal retains `AMBORA_FILE_VERSION = 5` and stores fork-specific settings as optional properties (omitting default values on export where applicable):

- `ambora.preserveLocalPaths` and item-level `localFilePath` on tracks, ambient clips, and soundboard sounds (only when `"Preserve local audio file paths"` is enabled)
- `Climate.musicVolume` (optional number `0–100`, defaults to `100`)
- `Climate.musicPlaybackMode` (`'loop' | 'once'`, omitted when `'loop'`)
- `Climate.musicTrackOrder` (`'sequential' | 'shuffle'`, omitted when `'shuffle'`)
- `Climate.ambientPresets` (array of named presets mapped by `layerIndex` in exports, omitted when empty)
- `Track.enabled` (optional boolean, defaults to `true`)
- `AmbientLayer.mode: 'sequence'` (additional value alongside upstream `'loop' | 'random' | 'oneshot'`)
- `SoundboardSound.duckBackground`, `duckMusicLevel`, `duckAmbientLevel`, `duckFadeSec` (omitted when ducking is disabled)

### 6.3 Compatibility Matrix & Round-Trip Caveats

- **Upstream Ambora (`v1`–`v5` `.ambora`) → Ambora Personal `0.10.0-personal.1`:** Supported. All omitted fork-specific fields default cleanly (`musicVolume: 100`, `musicPlaybackMode: 'loop'`, `musicTrackOrder: 'shuffle'`, `Track.enabled: true`, no presets, ducking disabled).
- **Ambora Personal `.ambora` → Upstream Ambora `0.10.0`:** **Not lossless.** Because the envelope remains `version: 5`, upstream Ambora `0.10.0` can parse the JSON file, but it will:
  - silently ignore and drop `musicVolume`, `musicPlaybackMode`, `musicTrackOrder`, `Track.enabled`, `ambientPresets`, and soundboard ducking settings,
  - ignore preserved `localFilePath` fields and import local ambient clips / soundboard sounds with empty paths (`''`), and
  - convert any `mode: 'sequence'` ambient layer into `'loop'`.
    Re-exporting from upstream Ambora `0.10.0` and importing back into Ambora Personal will therefore **not** preserve fork-specific settings.
- **Ambora Personal `.ambora.zip` → Upstream Ambora `0.10.0`:** Not supported; upstream Ambora does not read `.ambora.zip` archives.
- **Direct `campaigns.json` profiles:** Ambora Personal stores its own `campaigns.json` inside `%APPDATA%\ambora-personal` (production) or `%APPDATA%\ambora-dev` (development) and never reads, migrates, or modifies upstream `%APPDATA%\Ambora`. Copying an upstream `campaigns.json` into Ambora Personal loads cleanly, whereas copying an Ambora Personal `campaigns.json` back into upstream Ambora `0.10.0` is unsupported.

---

## 7. Remote Control & Network Posture

### 7.1 Loopback-Only Server & Disabled LAN Access

- **Upstream behaviour:** Binds Express + WebSocket to `0.0.0.0` (all network interfaces) on ports `3000–3009` without authentication, displaying a LAN IP and QR code for phones/tablets on local WiFi.
- **Ambora Personal behaviour:** Locks both packaged production (`127.0.0.1:3000–3009`) and development (`127.0.0.1:3100–3109`) strictly to IPv4 loopback (`allowLan: false`, removing the earlier `AMBORA_DEV_ALLOW_LAN` dev opt-in). The browser remote interface remains usable from a browser on the **same host machine** (`http://127.0.0.1:<port>`), while LAN/phone/tablet WiFi remote access is intentionally disabled.
- **Practical user benefit:** Eliminates unauthenticated LAN exposure of playback control and campaign metadata while preserving a secondary host-browser remote UI.
- **Limitations:** Physical phones and tablets on WiFi cannot connect in `0.10.0-personal.1` (the sidebar's **Connect Phone** panel still renders a loopback URL/QR code, which is intentionally unreachable from external devices). LAN pairing/authentication remains deferred (`T01`).
- **Origin & attribution:** Original fork security decision (informed by upstream [Issue #26](https://github.com/xetorthio/ambora/issues/26)).
- **References:** Tasks 001 (`8dbc926`), 009-A (`08cda36`), and 009-B (`8e2cd42`, backlog `T01`).

### 7.2 Remote Protocol Hardening & UI Updates

- **Upstream behaviour:** No `Host` header validation, no WebSocket `Origin` validation, no restrictive remote Content-Security-Policy, no per-client rate or connection caps, and minor attribute/CSS interpolation gaps in `remote/remote.js`.
- **Ambora Personal behaviour:**
  - Enforces strict loopback `Host` header validation (`127.0.0.1:<port>` or `localhost:<port>`, `403` on mismatch; `trust proxy: false`; `x-powered-by` disabled) to mitigate DNS rebinding.
  - Validates WebSocket upgrades via `{ noServer: true, maxPayload: 16384 }` requiring exact `/` path, approved `Host`, and exact same-origin browser `Origin` (`http://<host>`) to mitigate Cross-Site WebSocket Hijacking (CSWSH), plus `MAX_WS_CLIENTS = 8`, sliding-window rate limiting (`40` messages / `1000 ms`), `30 s` ping/pong heartbeats, and `1 MiB` outbound `bufferedAmount` backpressure protection.
  - Serves a restrictive remote CSP (`default-src 'none'`, `script-src 'self'`, `connect-src 'self' ws://<host>`, `frame-ancestors 'none'`) plus `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, kept strictly separate from the packaged desktop renderer at `/desktop/`.
  - Hardens `remote/remote.js` escaping (`escapeAttr`, `escapeCssValue`, `safeColor`, numeric/property guards) and updates the remote UI with the synchronized `MIXER` panel, all-soundboard-pad visibility + labels, `Play once` `"Music finished"` + tap-to-replay, `sequence` ambient trigger pads, and removal of the obsolete global Shuffle control.
- **Practical user benefit:** Protects the local server against drive-by browser attacks from untrusted tabs while keeping the local browser remote aligned with new desktop playback features.
- **Limitations:** `Origin` validation protects against browser-based cross-site attacks; it is not an authentication mechanism for non-browser local processes or untrusted LAN clients.
- **Origin & attribution:** Hardening is original fork work (informed by [Issue #26](https://github.com/xetorthio/ambora/issues/26)); remote `MIXER` panel adapted from **Elettrico** (`elettrico/feature/general-controls-and-mixer`).
- **References:** Tasks 004 (`62d2821`), 006 (`55ab3a4`), 008-A-R1 (`b34ec94`), 008-B (`3190218`), and 009-B (`8e2cd42`).

---

## 8. Security, Runtime & Stability

### 8.1 Electron 45.5.0 Upgrade, Dependencies & Local-Audio CORS Fix

- **Upstream behaviour:** Ships on Electron `39.7.0` (end-of-life May 2026) with multiple dependency advisories; `LocalPlayer` loads `local-audio://` without `crossOrigin = 'anonymous'`, and the `local-audio://` handler returns wildcard `Access-Control-Allow-Origin: *`.
- **Ambora Personal behaviour:** Upgrades Electron to exact `45.5.0` (Chromium M156, embedded Node 24.x, supported through April 2027), removes unused `uuid`/`@types/uuid`/`@electron-toolkit/preload`, updates compatible dependencies (`express@5.3.0`, `ws@8.23.1`, `electron-updater@6.8.11`, `vite@7.3.8`, `electron-builder@26.18.0`, `eslint@9.39.5`) achieving **0 production vulnerabilities** (`npm audit --omit=dev`), sets `crossOrigin = 'anonymous'` on `LocalPlayer` and `getLocalFileDuration()` to resolve Electron 45 Web Audio CORS zeroing, and validates every `local-audio://` request against Electron 45's authoritative `request.initiatorOrigin` before token lookup or filesystem access.
- **Practical user benefit:** Moves the desktop runtime onto a supported Chromium/Electron baseline with zero known production dependency advisories and tighter media protocol isolation.
- **Limitations:** 10 dev/build-only `npm audit` advisories (`vitest`, `cross-spawn`, `tar`, `minimatch` under `electron-builder`) remain unshipped in devDependencies (`T05`). Electron 42+ fetches its binary lazily on first `npm run dev`/build, requiring internet access on first local setup.
- **Origin & attribution:** Original fork maintenance and security engineering.
- **References:** Tasks 002-B (`58eb511`), 002-C2 (`ffa9b2c`), and 009-B (`8e2cd42`, backlog `T05`).

### 8.2 Desktop Electron Hardening, IPC Validation & Bounded FFmpeg

- **Upstream behaviour:** Main `BrowserWindow` ran with `sandbox: false`, exposed unused `window.electron` (`@electron-toolkit/preload`) with a non-context-isolated fallback, forwarded `setWindowOpenHandler` directly to `shell.openExternal()`, lacked session permission/navigation/IPC sender guards, ran FFmpeg without protocol/format whitelists or concurrency/queue bounds, and saved campaigns via fire-and-forget IPC.
- **Ambora Personal behaviour:**
  - Enables `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and `webviewTag: false`; fails closed if `!process.contextIsolated`; exposes only the scoped `window.api` preload bridge using Web Crypto APIs.
  - Denies all popups (removing `shell.openExternal()`), blocks `will-attach-webview`, restricts main-frame navigation/redirects to the trusted desktop origin (and `/desktop` route when packaged), defaults all session permissions to deny except Windows main-frame `'display-capture'`, and revalidates frames before/after async `desktopCapturer.getSources()` in `setDisplayMediaRequestHandler`.
  - Guards all `ipcMain` channels with sender/frame/origin checks, validates campaign persistence and import/export against shared structural/size/nesting limits (`16 MiB` library, `8 MiB` import/export) with acknowledged `ipcMain.handle` saves and shutdown error dialogs, enforces strict local audio path validation, bounds YouTube oEmbed fetches (`youtube.com`/`youtu.be` allowlist, `5 s` timeout, `64 KiB` cap, no redirects), and restricts bundled FFmpeg (`ffmpeg-static` 6.1.1) with `-protocol_whitelist file`, `-format_whitelist mp3,wav,ogg,flac,mov,aac,matroska`, `shell: false`, timeouts, concurrency/queue caps, and stderr caps.
- **Practical user benefit:** Substantially shrinks the attack surface of an Electron app that loads third-party YouTube IFrame scripts and processes arbitrary local media files, while catching persistence failures reliably instead of failing silently.
- **Limitations:** Renderer origin/IPC guards cannot defend against compromised JavaScript executing inside the trusted main desktop frame itself (including third-party `youtube.com/iframe_api` scripts). Userland `lstat`/`realpath` + `O_EXCL | O_NOFOLLOW` checks narrow filesystem symlink races but cannot replace kernel-atomic directory-handle resolution on Windows.
- **Origin & attribution:** Original fork security engineering (addressing many items raised in upstream [Issue #26](https://github.com/xetorthio/ambora/issues/26)).
- **References:** Tasks 002-C1 (`0d51f37`), 002-D1 (`78d4bf5`), 002-D2-B (`a778f32`), 002-D2-C (`6df307c`), and 009-B (`8e2cd42`, backlog `T02`, `T09`).

### 8.3 Memory Stability Investigation & Resource Leak Fixes

- **Upstream behaviour:** Upstream [Issue #85](https://github.com/xetorthio/ambora/issues/85) reported significant idle memory growth on Linux. Inspection of the audio engine identified three uncleaned resource lifecycles: `NormalizationChain` nodes left connected on channel player replacement, uncancelled `YouTubeAGC` `getDisplayMedia()` acquisitions racing with `stop()`, and completed `CrossfadeManager.activeFades` entries retained until the next fade.
- **Ambora Personal behaviour:** Fixes all three narrow leaks (`AudioEngine.loadAndPlayOnChannel()`, `YouTubeAGC.start()`/`stop()` `startSeq` cancellation, and `CrossfadeManager.fadeChannel()` cleanup) while keeping intentional deduplicated `AudioBuffer` caches and the `YouTubePlayer.orphanedContainers` cleanup boundary intact. Passed short Windows runtime memory testing across idle and repeated playback.
- **Practical user benefit:** Prevents gradual Web Audio node, loopback media-stream, and controller reference accumulation across repeated climate and track transitions.
- **Limitations:** **Long-duration (e.g., 24-hour) soak testing has not been performed.** Optional `AudioBuffer` cache memory budgets remain deferred (`T08`).
- **Origin & attribution:** Original fork investigation and fix in response to upstream [Issue #85](https://github.com/xetorthio/ambora/issues/85).
- **References:** Task 009-B (`8e2cd42`, backlog `T08`).

---

## 9. Independent Identity, Packaging & Updates

### 9.1 Independent Identity & Three-Way Profile Isolation

- **Upstream behaviour:** Uses package name `ambora`, `appId: com.ambora.app`, `productName: Ambora`, Windows AUMID boilerplate `com.electron`, and `%APPDATA%\Ambora` (colliding on Windows case-insensitive filesystems with unpackaged dev runs).
- **Ambora Personal behaviour:** Establishes an independent identity (`ambora-personal@0.10.0-personal.1`, `appId: io.github.endimion75.ambora`, `productName: Ambora Personal`, `ambora-personal.exe`, `ambora-personal-0.10.0-personal.1-setup.exe`, `deleteAppDataOnUninstall: false`) installing into `%LOCALAPPDATA%\Programs\ambora-personal\`. Synchronously isolates packaged production storage (`%APPDATA%\ambora-personal`) and development storage (`%APPDATA%\ambora-dev`, window title `Ambora Personal (DEV)`) before `app.whenReady()`, rejecting symlinks/Windows junctions and failing closed (`app.exit(1)`) on any profile-isolation error.
- **Practical user benefit:** Allows Ambora Personal, upstream Ambora, and local development builds to coexist on the same Windows machine with zero risk of overwriting installations, shortcuts, registry entries, or campaign data.
- **Limitations:** If pre-`ready` profile isolation fails, the process logs to `stderr` and exits with code `1` without a GUI dialog (deferred startup error dialog).
- **Origin & attribution:** Original fork engineering.
- **References:** Tasks 001 (`8dbc926`), 009-A (`08cda36`), 009-C, and 009-D (`56456bb`, backlog `T03`, `T04`).

### 9.2 Disabled Automatic Updates, Manual Packaging & Verified Scope

- **Upstream behaviour:** Checks GitHub Releases (`xetorthio/ambora`) on startup and every 4 hours, downloads updates in the background, installs on quit, and builds signed/notarized macOS, Windows, and Linux artifacts via `.github/workflows/release.yml`.
- **Ambora Personal behaviour:** Disables automatic updates completely (`AUTO_UPDATE_ENABLED = false` in `src/main/autoUpdate.ts` — `electron-updater` is never instantiated at runtime), sets `publish: null` in `electron-builder.yml` (emitting zero `app-update.yml` / `latest.yml` manifests), adds `--publish never` to all `dist*` npm scripts, and disables `.github/workflows/release.yml` with read-only permissions. Verified on Windows x64 via locally built unsigned NSIS installer (`9/9` installed runtime acceptance categories passed).
- **Practical user benefit:** Guarantees a personal fork installation will never silently overwrite itself with an upstream release or trigger accidental public GitHub release uploads.
- **Limitations:** No publicly downloadable installers are published; updates require manual local rebuild and installation; Windows binaries are unsigned (SmartScreen prompt expected); **macOS and Linux packaging and runtime verification remain untested (`T06`)**.
- **Origin & attribution:** Original fork deployment decision.
- **References:** Tasks 009-A (`08cda36`), 009-C, and 009-D (`56456bb`, backlog `T03`, `T06`).

---

## 10. Attribution Summary

Ambora Personal preserves the original MIT license and copyright of **Jonathan Leibiusky ([@xetorthio](https://github.com/xetorthio))** and distinguishes clearly between the origins of changes since `upstream-baseline-0.10.0` (`25ae39d`):

| Origin Category                          | Included Changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Adapted community contributions**      | Selectively adapted from **Elettrico ([@elettrico](https://github.com/elettrico))**'s `feature/climate-card-controls` ([PR #82](https://github.com/xetorthio/ambora/pull/82)) and `feature/general-controls-and-mixer` branches: climate card controls & missing-audio badges (Task 003), global 4-channel audio mixer / Live workspace / Active Sounds / per-climate music volume / `WheelSlider` / Reset saved positions / remote `MIXER` panel / deleted-shortcut & climate-deletion fixes (Task 004), sequential ambient mode (Task 006), soundboard background ducking (Task 008-A), music `Play once` mode (Task 008-B), custom Collect Media destination / Show in folder / remembered audio picker (Task 008-C), active-campaign search / Reset confirmation / audio checking progress (Task 008-D). |
| **Original fork developments**           | Independent `Ambora Personal` identity & three-way profile isolation (Tasks 001, 009-A), Electron `45.5.0` upgrade & full desktop/IPC/FFmpeg/remote security hardening (Tasks 002, 009-B), named Ambience Presets (Task 005), individual music track enable/disable toggles & active track row controls (Tasks 005-B, 008-B-R1), ambient clip reordering (Task 006), path-preserving `.ambora` exports + complete portable `.ambora.zip` archives + **Relocate media library** (Task 007), all-soundboard compact/remote pad visibility & labels (Task 008-A-R1), per-climate `Track order` replacing global Shuffle (Task 008-B-R1), and automatic/manual media availability recovery (Task 008-C-R1).                                                                                                      |
| **Upstream bug fixes & audit responses** | Pre-existing ambient layer drag-and-drop reordering fix (Task 003), Collect Media `EEXIST` cleanup fix (Task 002-D2-C), Electron 45 local-audio CORS fix (Task 002-C2-R2/R4), ambient-to-music crossfade fix ([Issue #84](https://github.com/xetorthio/ambora/issues/84), Task 009-B), `NormalizationChain` / `YouTubeAGC` / `CrossfadeManager` leak fixes ([Issue #85](https://github.com/xetorthio/ambora/issues/85), Task 009-B), and security architecture responses informed by [Issue #26](https://github.com/xetorthio/ambora/issues/26).                                                                                                                                                                                                                                                             |
