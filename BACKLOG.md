# Ambora Development Backlog

This document tracks planned, deferred and proposed functionality.
Deferral does not mean rejection.

## Working principles

- Prioritize functionality useful during actual RPG sessions.
- Reuse community contributions where practical.
- Preserve existing campaign compatibility.
- Keep persistent defaults separate from live adjustments.
- Record completed items rather than silently deleting them.
- Reassess priorities based on actual usage.

## Planned core functionality

| ID  | Feature                                                    | Priority | Status                                                                                      |
| --- | ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------- |
| F03 | Save, load and reset climate variations (Ambience presets) | High     | Implemented - Task 005 (manual acceptance passed)                                           |
| F20 | Individual music track enable/disable toggles              | High     | Implemented - Task 005-B (manual acceptance passed)                                         |
| F06 | Sequential ambient playback mode                           | High     | Implemented - Task 006 (manual acceptance passed)                                           |
| F07 | Ambient clip reordering                                    | High     | Implemented - Task 006 (manual acceptance passed)                                           |
| F04 | Portable campaign backup including audio assets            | High     | Implemented - Task 007 (`3a8768a`, manual acceptance passed; R1 review corrections applied) |
| F05 | Soundboard background ducking                              | High     | Implemented - Task 008-A / 008-A-R1 (`b34ec94`, manual acceptance passed)                   |
| F08 | Music playlist play-once mode                              | Medium   | Implemented - Task 008-B / 008-B-R1 (`3190218`, manual acceptance passed)                   |
| F09 | Custom Collect Media destination                           | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed)                   |
| F11 | Show audio file in Explorer                                | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed)                   |
| F12 | Remember last audio picker directory                       | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed)                   |
| F10 | Campaign search and keyboard shortcut                      | Medium   | Implemented - Task 008-D (`dev/usability-polish`, pending manual acceptance)                |
| F14 | Reset saved positions confirmation                         | Low      | Implemented - Task 008-D (`dev/usability-polish`, pending manual acceptance)                |
| F15 | Campaign audio checking progress indicator                 | Low      | Implemented - Task 008-D (`dev/usability-polish`, pending manual acceptance)                |

## Deferred functionality

| ID  | Feature                                   | Priority | Implementation source                                   |
| --- | ----------------------------------------- | -------- | ------------------------------------------------------- |
| F01 | Live individual ambient layer volume      | Medium   | Deferred in favour of named ambience presets (Task 005) |
| F02 | Live interval and probability adjustments | Medium   | Deferred in favour of named ambience presets (Task 005) |
| F13 | YouTube audio level metering              | Medium   | Investigate existing AGC mechanism                      |
| F16 | Remote synchronization coalescing         | Low      | Elettrico climate controls branch                       |
| F17 | Light theme and contrast improvements     | Low      | Elettrico mixer branch                                  |
| F18 | Development latency diagnostics           | Low      | Elettrico climate controls branch                       |
| F19 | Extend presets to include music settings  | Medium   | Deferred follow-up to Task 005 / Task 005-B             |

## Feature notes

### F03 - Climate variations

Save alternative configurations of the same climate without
duplicating its audio assets. Support loading variations,
temporary live changes and restoring authored defaults.

### F19 - Extend presets to music settings

Deferred follow-up to Ambience Presets (Task 005) and Music Track
Toggles (Task 005-B): consider allowing climate presets to capture
music configuration such as enabled/disabled tracks and per-climate
music volume alongside ambient layer settings.

### F04 - Portable campaigns

Implemented in Task 007 (`dev/campaign-backup`) via three related workflows:

- **F04-A**: Configuration-only `.ambora` export with a `"Preserve local audio file paths"` toggle (enabled by default in the Export dialog) retaining local music, ambient, and soundboard references on import and reporting missing files without discarding saved paths, while preserving legacy sharing exports when unchecked.
- **F04-B**: Self-contained portable `.ambora.zip` campaign backup and restoration using streaming ZIP/ZIP64 I/O (`node:zlib` + `node:fs`), versioned `manifest.json`, content-deduplicated local audio assets, preserved YouTube references, preflight missing-file reporting, independent managed-storage restoration, and safe cleanup on failed/interrupted imports.
- **F04-C**: Campaign-level `"Relocate media library"` action with dry-run preview, strict directory-boundary and Windows case/separator normalization, found/missing counts, non-destructive path-only updates, and automatic missing-audio indicator refresh.

### F05 - Background ducking

Implemented in Task 008-A (`dev/soundboard-ducking`, adapted from Elettrico's
`elettrico/feature/general-controls-and-mixer`, commit `a95054d`): individual
soundboard sounds support optional background ducking (`duckBackground`,
`duckMusicLevel`, `duckAmbientLevel`, `duckFadeSec`) with progressive
disclosure in the soundboard editor and subtle per-bus Live mixer / Active
Sounds indicators. Attenuates local music, YouTube music (preserving Windows
`YouTubeAGC`), and ambient layers independently via multiplicative bus ramps
without overwriting mixer or climate levels, honours strongest-wins overlaps
per bus, restores cleanly on completion/stop/failure/cleanup, and persists
across restarts, `.ambora` config exports (with or without local paths), and
portable `.ambora.zip` archives. Follow-up Task 008-A-R1 removed the
pre-existing icon/shortcut visibility filter in both the phone remote and the
desktop compact soundboard pad view, adding icon → shortcut → generic audio
icon fallback rendering and compact sound names beneath every pad.

### F06/F07 - Sequential ambient playback

Implemented in Task 006 (`dev/ambient-sequences`, adapted from Elettrico's
`elettrico/feature/general-controls-and-mixer`): `sequence` mode plays every
playable clip in the layer once, back-to-back with zero delay and no overlap
when explicitly triggered (defaulting to `In order` list order, with `Shuffle`
and `Random` pick options preserved), then stops cleanly on completion.
Delayed repeating ordered playback remains handled by `Random` mode with
`Pick: In order`. Ambient clip rows support drag-and-drop and keyboard
reordering, persisted across sessions and shared across ambience presets.

### F08 - Music playlist play-once mode

Implemented in Task 008-B (`dev/music-play-once`, adapted from Elettrico's
`elettrico/feature/general-controls-and-mixer`, commit `a95054d`): climates
support an optional `musicPlaybackMode` (`'loop' | 'once'`, defaulting to
`'loop'`), configured via a compact `Playback` selector beside music volume in
`ClimateDetail`. In `Play once` mode, every enabled playable music track
(local or YouTube) plays once in sequential or shuffled order with crossfades
between tracks and a natural ending on the final track without wrapping or
retrying failed/played tracks. Upon completion, music stops cleanly while
leaving ambient layers and soundboard playback unaffected, clears progress,
displays a compact `"Music finished"` indicator with one-click `Replay`
(without restarting ambience) in desktop UI and accurate status/controls on
the phone remote, handles music-only climates cleanly, preserves unfinished
runs across pause/resume/snapshots, and persists `musicPlaybackMode` across
restarts, climate duplication, `.ambora` config exports, and `.ambora.zip`
portable backups (keeping playback history runtime-only). Follow-up Task
008-B-R1 replaced the global Shuffle toggle (desktop and browser remote) with
persistent per-climate `musicTrackOrder` (`'sequential' | 'shuffle'`, defaulting
to `'shuffle'`, editable beside `Playback` in `ClimateDetail`) and updated
individual music track row buttons to toggle Play / Pause / Resume with
conventional icons and a separate animated playing indicator.

### F09 / F11 / F12 - Media management improvements

Implemented in Task 008-C (`dev/media-management`, selectively adapted from
Elettrico's `elettrico/feature/general-controls-and-mixer`, commit `a95054d`,
and `elettrico/feature/climate-card-controls`):

- **F09 (Custom Collect Media destination)**: Extended the Collect Media dialog
  with `Ambora managed folder` (default) and `Choose destination folder`
  options, backed by a native main-process directory picker, opaque single-use
  destination authorization tokens, collision-safe dedicated campaign folders
  with `music`, `ambient`, and `soundboard` subdirectories, full containment
  and ownership safeguards, dev/prod profile isolation, pre-collection and
  summary path display, and no-op cancellation.
- **F11 (Show audio file in Explorer)**: Added unobtrusive `Show in folder`
  actions for local music tracks (excluded for YouTube tracks), ambient clips,
  and soundboard sounds via a guarded `audio:show-in-folder` IPC handler using
  `shell.showItemInFolder()` after strict local-audio path and regular-file
  validation, with graceful missing-file handling and preserved relink flow.
- **F12 (Remember last audio picker directory)**: Replaced browser `<input>`
  pickers with guarded native audio file/folder pickers persisted in
  `<userData>/ambora-data/last-audio-directory.txt` inside the isolated profile
  (excluded from campaign exports/backups and untouched by cancellation or
  import/export/collect dialogs), applied consistently across music, ambient
  clips, soundboard add/relink, and bounded recursive soundboard folder import
  with directory-link safety and preserved drag-and-drop.
- **Task 008-C-R1 (Media availability recovery)**: Added automatic
  revalidation of previously unavailable local audio assets on campaign switch
  and an explicit **Refresh media availability** campaign menu action with
  concise result feedback, clearing stale probe and missing-file playback
  diagnostics plus `AudioEngine.failedTrackIds` without interrupting live
  playback or modifying campaign paths, while preserving warnings for genuinely
  missing, inaccessible, or decode-unplayable files and keeping desktop and
  phone remote indicators synchronized.

### F10 / F14 / F15 - Final usability improvements

Implemented in Task 008-D (`dev/usability-polish`, selectively adapted from
Elettrico's `elettrico/feature/general-controls-and-mixer`, commit `d957bda`,
and `elettrico/feature/climate-card-controls`):

- **F10 (Search active campaign)**: Added a compact collapsible campaign search
  panel in the sidebar (available across both `Campaigns` and `Live` modes) with
  `Ctrl+F` (`Cmd+F` on macOS), keyboard navigation, two-step `Escape` (clear
  query then close), and soundboard shortcut suppression while typing or
  navigating search. Searches climates, music tracks, ambient layers, ambient
  clips, named ambience presets, soundboard sounds, and local filenames/paths
  within the selected campaign using case-insensitive multi-term matching, a
  3-character minimum query length, category grouping, bounded scrollable
  results (`40` max), and disambiguating context. Navigating opens the
  corresponding climate tab (`Music` or `Ambient`, expanding clip layers as
  needed) or soundboard content without starting audio, changing the active
  playback climate, modifying configuration, or applying presets automatically.
- **F14 (Confirm reset saved positions)**: Wrapped the existing **Reset saved
  positions** button in an `AlertDialog` explaining that saved playback
  positions and play-once history will be reset without interrupting currently
  playing audio. Cancel has no effect; Confirm reuses `resetClimatePositions()`
  unchanged.
- **F15 (Audio checking progress)**: Unified initial probing, campaign-switch
  unavailable revalidation, and manual **Refresh media availability** in
  `mediaAvailability.ts` (removing duplicate competing mount probes in
  `ClimateGrid`, `ClimateDetail`, and `Soundboard`) and added an unobtrusive
  per-campaign progress bar inside sidebar campaign rows using actual
  deduplicated `completed`/`total` counts without fabricating progress,
  blocking the UI, or emitting unnecessary remote sync updates, clearing
  reliably on completion, failure, cancellation, deletion, or supersession.

### F13 - YouTube metering

YouTube volume responds to the mixer, but its audio bypasses
the current Web Audio analysers. Investigate without weakening
existing security safeguards. Do not display fabricated levels.

## Deferred technical and release work

| ID  | Item                                                | Status                  |
| --- | --------------------------------------------------- | ----------------------- |
| T01 | WebSocket, HTTP and remote interface hardening      | Deferred - Task 002-D3  |
| T02 | Final security acceptance                           | Deferred - Task 002-E   |
| T03 | Independent fork identity and Windows installer     | Deferred                |
| T04 | Visible development application identity            | Deferred                |
| T05 | Remaining development dependency advisories         | Reassess before release |
| T06 | Outstanding platform-specific security verification | Deferred                |

Keep development access loopback-only until remote access
safeguards have been addressed. Do not install fork builds
until application identity and production isolation are verified.

## Community contribution references

- elettrico/feature/climate-card-controls
- elettrico/feature/general-controls-and-mixer

Preserve contributor attribution when adapting implementations.

## Backlog maintenance

For each new development task:

- Review relevant backlog entries.
- Record newly discovered features and deferred work.
- Mark implemented entries complete with task and commit references.
- Update priorities when justified.
