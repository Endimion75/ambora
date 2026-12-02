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

## Release status & feature freeze (2026-12-02)

- **Windows personal production release accepted**: **Ambora Personal `0.10.0-personal.1`** (built from accepted source checkpoint `8e2cd42`; installer `ambora-personal-0.10.0-personal.1-setup.exe`, SHA-256 `0D651D4DE9EDC1C979F6EF039B566A443099FAE336EEC7900B49ECE4ADF168AA`) passed all 9 installed Windows runtime acceptance categories across Tasks 009-C and 009-D. Subsequent Task 009-C/009-D commits are documentation-only (`PROJECT_LOG.md`, `BACKLOG.md`).
- **Feature freeze remains in effect**: all deferred (`F01`, `F02`, `F13`, `F16–F19`) and proposed (`F21–F36`) gameplay features remain **unapproved**.
- **Future priorities**: next development priorities will be informed by real campaign preparation and tabletop RPG gameplay experience with `0.10.0-personal.1`.
- **Remaining release limitations**: unsigned Windows binaries, disabled LAN remote access (loopback-only), manual updates only, unverified long-duration (24-hour) memory stability, and untested macOS/Linux packaging.

## Planned core functionality

| ID  | Feature                                                    | Priority | Status                                                                                                 |
| --- | ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| F03 | Save, load and reset climate variations (Ambience presets) | High     | Implemented - Task 005 (manual acceptance passed)                                                      |
| F20 | Individual music track enable/disable toggles              | High     | Implemented - Task 005-B (manual acceptance passed)                                                    |
| F06 | Sequential ambient playback mode                           | High     | Implemented - Task 006 (manual acceptance passed)                                                      |
| F07 | Ambient clip reordering                                    | High     | Implemented - Task 006 (manual acceptance passed)                                                      |
| F04 | Portable campaign backup including audio assets            | High     | Implemented - Task 007 (`3a8768a`, manual acceptance passed; R1 review corrections applied)            |
| F05 | Soundboard background ducking                              | High     | Implemented - Task 008-A / 008-A-R1 (`b34ec94`, manual acceptance passed)                              |
| F08 | Music playlist play-once mode                              | Medium   | Implemented - Task 008-B / 008-B-R1 (`3190218`, manual acceptance passed)                              |
| F09 | Custom Collect Media destination                           | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed; 12/12 categories, 514 tests) |
| F11 | Show audio file in Explorer                                | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed; 12/12 categories, 514 tests) |
| F12 | Remember last audio picker directory                       | Medium   | Implemented - Task 008-C / 008-C-R1 (`5eb3e92`, manual acceptance passed; 12/12 categories, 514 tests) |
| F10 | Campaign search and keyboard shortcut                      | Medium   | Implemented - Task 008-D (`2b77f5e`, manual acceptance passed; 6/6 categories, 525 tests)              |
| F14 | Reset saved positions confirmation                         | Low      | Implemented - Task 008-D (`2b77f5e`, manual acceptance passed; 6/6 categories, 525 tests)              |
| F15 | Campaign audio checking progress indicator                 | Low      | Implemented - Task 008-D (`2b77f5e`, manual acceptance passed; 6/6 categories, 525 tests)              |

## Deferred functionality

| ID  | Feature                                   | Priority | Classification / source                                                                   |
| --- | ----------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| F01 | Live individual ambient layer volume      | Medium   | Owner/design — deferred in favour of named ambience presets (Task 005)                    |
| F02 | Live interval and probability adjustments | Medium   | Owner/design — deferred in favour of named ambience presets (Task 005)                    |
| F13 | YouTube audio level metering              | Medium   | Owner/technical investigation — investigate existing AGC mechanism                        |
| F16 | Remote synchronization coalescing         | Low      | Community implementation — Elettrico `feature/climate-card-controls` branch               |
| F17 | Light theme and contrast improvements     | Low      | Community implementation — Elettrico `feature/general-controls-and-mixer` branch          |
| F18 | Development latency diagnostics           | Low      | Community implementation — Elettrico `feature/climate-card-controls` branch               |
| F19 | Extend presets to include music settings  | Low      | AI proposal (reassessed from Medium; reconsider only if a concrete gameplay need emerges) |

## Proposed & deferred future functionality (Community Review 2026-12-01)

> All priorities below are **provisional**. Every entry remains **proposed or deferred** until explicitly approved by the project owner.

| ID  | Feature                                                                 | Provisional priority | Estimated complexity | Status   | Origin / classification                                                                                                                     |
| --- | ----------------------------------------------------------------------- | -------------------- | -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| F21 | Climate grouping and collapsible organizational categories              | High                 | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #71](https://github.com/xetorthio/ambora/issues/71) |
| F22 | Compact climate list view                                               | High                 | Low–medium           | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #71](https://github.com/xetorthio/ambora/issues/71) |
| F23 | Stable climate positions and predictable navigation across window sizes | Medium               | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #71](https://github.com/xetorthio/ambora/issues/71) |
| F24 | Individual relinking of missing music tracks and ambient clips          | High                 | Medium               | Proposed | Community proposal — [Issue #45](https://github.com/xetorthio/ambora/issues/45)                                                             |
| F25 | Sequential introductory music followed by a shuffled repeating playlist | Medium–high          | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #72](https://github.com/xetorthio/ambora/issues/72) |
| F26 | Mutually exclusive ambient or soundboard groups                         | Medium               | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36)                                                             |
| F27 | Audio waveform visualization with playback position                     | Medium               | Medium–high          | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36)                                                             |
| F28 | Tablet and landscape remote layout                                      | Medium               | Medium               | Proposed | Community proposal — [Issue #75](https://github.com/xetorthio/ambora/issues/75)                                                             |
| F29 | Dedicated per-device remote views                                       | Medium               | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #73](https://github.com/xetorthio/ambora/issues/73) |
| F30 | Expanded remote playback and individual volume controls                 | Medium               | Medium               | Proposed | Community proposal — [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #73](https://github.com/xetorthio/ambora/issues/73) |
| F31 | Central reusable audio asset library                                    | Medium               | High                 | Proposed | Owner and AI design discussion                                                                                                              |
| F32 | Automated climate and preset transitions                                | Medium               | High                 | Proposed | AI proposal                                                                                                                                 |
| F33 | Advanced relationships between ambient layers and sounds                | Medium               | High                 | Proposed | AI proposal, related to [Issue #36](https://github.com/xetorthio/ambora/issues/36)                                                          |
| F34 | Self-contained working campaign directories                             | Low                  | High                 | Deferred | Community proposal — [Issue #40](https://github.com/xetorthio/ambora/issues/40)                                                             |
| F35 | External MIDI/OSC controller integration                                | Low                  | High                 | Proposed | Community proposal — [Issue #73](https://github.com/xetorthio/ambora/issues/73)                                                             |
| F36 | Desktop and remote localization                                         | Low                  | Medium–high          | Proposed | Community proposal — [Issue #57](https://github.com/xetorthio/ambora/issues/57)                                                             |

## Feature notes

### F03 - Climate variations

Save alternative configurations of the same climate without
duplicating its audio assets. Support loading variations,
temporary live changes and restoring authored defaults.

### F19 - Extend presets to music settings

AI-proposed deferred follow-up to Ambience Presets (Task 005) and Music Track
Toggles (Task 005-B) — not an inherited community contributor feature.
Reassessed from Medium to Low priority: consider allowing climate presets to
capture music configuration (such as enabled/disabled tracks and per-climate
music volume) alongside ambient layer settings only if a concrete gameplay
requirement emerges.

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

### F21 / F22 / F23 - Climate organization

Sources: [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #71](https://github.com/xetorthio/ambora/issues/71) (community proposals).

- Groups should initially be considered purely organizational rather than playback entities.
- Support collapsible categories, predictable ordering, stable climate positions across window sizes, and a compact list-view alternative to the existing card grid.
- Consider scalability on both desktop and phone/tablet remote views.
- Note: the upstream 16-climate limit has already been removed.

### F24 - Individual audio relinking

Source: [Issue #45](https://github.com/xetorthio/ambora/issues/45) (community proposal).

- Extend the existing soundboard relink concept to individual missing music tracks and ambient clips.
- Preserve asset identity, ordering, authored settings, and ambience preset references.
- Reuse the native audio picker (F12) and media availability recovery mechanisms (Task 008-C-R1).
- Inspect Elettrico's existing missing-media work before designing a new implementation.

### F25 - Introductory music followed by shuffle

Sources: [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #72](https://github.com/xetorthio/ambora/issues/72) (community proposals).

- Support designated introductory tracks that play in order once, followed by a repeating shuffled playlist.
- Consider interaction with existing Play once (F08), Loop, individual track enable/disable toggles (F20), climate snapshots, and per-climate track ordering (Task 008-B-R1).
- Exact playback semantics remain undecided.

### F26 - Mutually exclusive groups

Source: [Issue #36](https://github.com/xetorthio/ambora/issues/36) (community proposal).

- Starting one member automatically stops or fades out other members of the same group.
- Examples: weather intensity, crowd activity, and environmental machinery.
- Consider overlap with existing named ambience presets (F03).
- Exact scope and transition rules remain undecided.

### F27 - Waveform visualization

Source: [Issue #36](https://github.com/xetorthio/ambora/issues/36) (community proposal).

- Display the structure of the currently playing audio track alongside playback position.
- Intended for pacing narration and dramatic scenes.
- Local audio is the likely initial scope.
- Do not display fabricated waveform data.

### F28 / F29 / F30 - Tablet and dedicated remote views

Sources: [Issue #36](https://github.com/xetorthio/ambora/issues/36), [Issue #73](https://github.com/xetorthio/ambora/issues/73), [Issue #75](https://github.com/xetorthio/ambora/issues/75) (community proposals).

- Adapt remote layout to wider touchscreens and landscape orientation (F28).
- Consider dedicated climate, soundboard, ambience, and mixer views for different devices (F29), plus expanded remote playback and individual volume controls (F30).
- Preserve the existing lightweight browser remote architecture.
- Coordinate with remote security hardening (T01).

### F31 - Central reusable audio library

Origin: owner and AI design discussion.

- Reusable audio assets across campaigns and climates.
- Potential tags, categories, search, preview, and duplicate detection.
- Investigate reference ownership, backup portability (F04), and media relocation before implementation.

### F32 - Automated transitions

Origin: AI proposal.

- Potential climate or preset changes triggered by timers, playback completion, or explicit cues.
- Support prepared dramatic encounters without requiring constant manual intervention.
- Exact trigger and transition architecture remains undecided.

### F33 - Advanced soundscape relationships

Origin: AI proposal, related to [Issue #36](https://github.com/xetorthio/ambora/issues/36).

- Potential delayed responses, conditional triggers, mutually exclusive sounds, and gradual environmental changes.
- Example: lightning followed by thunder, or a creature call followed by a response.
- Avoid introducing unnecessary complexity into ordinary ambient layers.

### F34 - Self-contained working campaign directories

Source: [Issue #40](https://github.com/xetorthio/ambora/issues/40) (community proposal; deferred).

- Each campaign would have its own `campaign.json` and media directory, referenced by an application-level registry.
- Campaign-relative media paths and optional user-selected working directories.
- Distinct from existing portable `.ambora.zip` export/import functionality (F04).
- Requires careful migration, atomic persistence, and unavailable-directory handling; no concurrent editing or synchronization conflict resolution assumed.
- Deferred because current portable backup, custom Collect Media destination (F09), and media library relocation (F04-C) already address most owner requirements.

### F35 / F36 - External controllers and localization

- **F35 (External MIDI/OSC controller integration)** — [Issue #73](https://github.com/xetorthio/ambora/issues/73) (community proposal, Low provisional priority, High complexity).
- **F36 (Desktop and remote localization)** — [Issue #57](https://github.com/xetorthio/ambora/issues/57) (community proposal, Low provisional priority, Medium–high complexity).

## Deferred technical and release work

| ID  | Item                                                         | Priority | Status                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T01 | WebSocket, HTTP and remote interface hardening               | High     | Local loopback hardening implemented & accepted in dev (`8e2cd42`) and installed Windows production (Tasks 009-B/009-D); phone/tablet LAN access & pairing intentionally deferred                                        |
| T02 | Final security acceptance                                    | High     | Windows production acceptance completed - Tasks 009-B/009-C/009-D (`0.10.0-personal.1`, source `8e2cd42`, 543 tests, 9/9 installed runtime categories); reassess before any LAN, multi-platform, or public release       |
| T03 | Independent fork identity and Windows installer              | High     | Completed - Tasks 009-A/009-C/009-D (`0.10.0-personal.1`, source `8e2cd42`, SHA-256 `0D651D4DE9EDC1C979F6EF039B566A443099FAE336EEC7900B49ECE4ADF168AA`; 9/9 installed Windows coexistence & runtime categories passed)   |
| T04 | Visible development application identity                     | Low      | Implemented & accepted - Task 009-A (`08cda36`: `Ambora Personal (DEV)` window title & `page-title-updated` guard)                                                                                                       |
| T05 | Remaining development dependency advisories                  | Low      | Assessed & accepted for personal release - Task 009-B (`8e2cd42`: `0` prod vulns; `electron@45.5.0` clean; `ffmpeg-static` FFmpeg 6.1.1 local-only; `10` dev-only advisories)                                            |
| T06 | Outstanding platform-specific security verification          | Medium   | Windows-specific packaged runtime & FFmpeg acceptance completed - Tasks 009-C/009-D (`0.10.0-personal.1`, source `8e2cd42`); macOS/Linux packaging & verification remain untested/deferred                               |
| T07 | Investigate inconsistent ambient-to-music crossfade          | High     | Implemented & accepted - Task 009-B (`8e2cd42`; [Issue #84](https://github.com/xetorthio/ambora/issues/84))                                                                                                              |
| T08 | Investigate potential memory growth during idle operation    | High     | Investigated, narrow leak fixes accepted & short Windows memory test passed - Task 009-B (`8e2cd42`; 300→250→500→327 MB; long-duration stability unverified; [Issue #85](https://github.com/xetorthio/ambora/issues/85)) |
| T09 | Review remaining community architecture/security audit items | Medium   | Classified & accepted - Task 009-B (`8e2cd42`: no material release blockers; remaining items deferred/cross-referenced; [Issue #26](https://github.com/xetorthio/ambora/issues/26))                                      |

### Technical & stability investigation notes

#### T07 - Inconsistent ambient-to-music crossfade

Source: [https://github.com/xetorthio/ambora/issues/84](https://github.com/xetorthio/ambora/issues/84) (High — implemented and accepted in Task 009-B at `8e2cd42`).

- Reproduced in automated tests and fixed in `src/renderer/src/audio/AudioEngine.ts`: transitioning from an actively playing ambient-only climate to a music climate now uses the destination `climate.crossfadeDuration` consistently across ambient layers, incoming music, and fade animations (deferring `YouTubeAGC` start until fade completion), while preserving `1 s` `FADE_IN_DURATION` for cold-start from idle or from a paused ambient-only climate.

#### T08 - Potential memory growth during idle operation

Source: [https://github.com/xetorthio/ambora/issues/85](https://github.com/xetorthio/ambora/issues/85) (High — investigated and short-test accepted in Task 009-B at `8e2cd42`).

- An upstream Linux user reported significant memory growth after approximately 23 hours of idle operation.
- Task 009-B inspection distinguished intentional deduplicated session caches (`AmbientEngine.bufferCache`, `SoundboardEngine.buffers`) and the intentional `YouTubePlayer.orphanedContainers` boundary from three confirmed narrow resource leaks fixed in `AudioEngine.ts` (previous `NormalizationChain` disposal on channel player replacement), `YouTubeAGC.ts` (`startSeq` cancellation across pending `getDisplayMedia()`), and `CrossfadeManager.ts` (`activeFades` cleanup on completion).
- Owner short Windows runtime test (`8e2cd42`): initial idle `300 MB` → after 5 min idle `250 MB` → after repeated playback `500 MB` → after 2 min idle `327 MB` (no release-blocking memory growth observed). **Long-duration stability (24-hour soak) remains unverified.** Optional `AudioBuffer` memory budgets remain deferred.

#### T09 - Additional community audit recommendations

Source: [https://github.com/xetorthio/ambora/issues/26](https://github.com/xetorthio/ambora/issues/26) (classified and accepted in Task 009-B at `8e2cd42`; no material blockers remaining for personal local-only release).

Preserve the following deferred topics for future technical maintenance (already-addressed security/stability controls from Tasks 001, 002, 009-A, and 009-B are recorded in `PROJECT_LOG.md`):

- Remote LAN pairing/authentication (cross-reference **T01** — LAN access intentionally disabled/deferred).
- Decoded audio cache memory budgets (cross-reference **T08**).
- User-facing diagnostic export.
- Bounded resource and YouTube player lifecycles (cross-reference **T08** — proven leaks fixed in Task 009-B; `orphanedContainers` workaround retained until playback exit).
- Remote synchronization and IPC churn reduction (cross-reference **F16**).
- Cold-start performance measurement.
- Platform-specific FFmpeg packaging verification (cross-reference **T03**, **T06** — Windows x64 packaged CLI and installed runtime accepted in Tasks 009-C/009-D; macOS/Linux untested).
- Incremental `AudioEngine` maintainability improvements where justified.
- Minor future packaging hygiene: exclude benign non-runtime repository files (`docs/`, `tests/`, `website/`, root markdown files) from `electron-builder.yml` `files:` in a later release pass.

Do not assume that historical audit findings still apply to our current implementation; verify against the current codebase before acting.

Keep production and development remote access loopback-only until LAN authentication and transport security are explicitly implemented. `Ambora Personal 0.10.0-personal.1` (source `8e2cd42`) is accepted for personal Windows production use; future updates remain manual and macOS/Linux packaging remains untested.

## Community contribution references

- Upstream repository: [https://github.com/xetorthio/ambora](https://github.com/xetorthio/ambora) (upstream `main` at `25ae39d`)
- `elettrico/feature/climate-card-controls` ([PR #82](https://github.com/xetorthio/ambora/pull/82))
- `elettrico/feature/general-controls-and-mixer` ([BRANCH_IMPLEMENTATIONS.md](https://github.com/elettrico/ambora/blob/feature/general-controls-and-mixer/docs/BRANCH_IMPLEMENTATIONS.md))

Preserve contributor attribution when adapting implementations.

## Backlog maintenance

For each new development task:

- Review relevant backlog entries.
- Record newly discovered features and deferred work.
- Mark implemented entries complete with task and commit references.
- Update priorities when justified.
