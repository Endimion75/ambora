# Soundboard Guide

The campaign soundboard keeps one-shot effects such as thunder, bells,
footsteps, doors, and weapon sounds available throughout a session. It belongs
to the campaign rather than a climate, so changing the active climate does not
change the available effects.

## Add sounds

Open a campaign and find **Soundboard** at the bottom of the window.

- Select **Add sound** to choose one or more local audio files.
- Select **Add folder** to import supported audio files from a folder and its
  subfolders. Other file types are ignored.
- Drag audio files onto the soundboard to import them directly.

Imported sounds use the filename as their initial name. Rename them in the
expanded soundboard; hovering the name shows the original filename.

Soundboard files remain in their original location unless you run **Collect Media**
or restore a portable `.ambora.zip` backup. Moving, renaming, or deleting a file
outside Ambora will make that sound unavailable until you relink it, restore the
file (and switch campaigns or click **Refresh media availability**), or run
**Relocate media library**. Use **Show in folder** on a sound row to reveal its
local file in your file manager.

## Assign a keyboard shortcut

Select the circular key at the left of a sound, then press the letter you want
to assign. Each letter can belong to only one sound in a campaign.

- Press the letter to play at the configured sound volume.
- Press Shift plus the letter to play at 100% sound volume.
- Select the circular key again to replace its assignment.

Shortcuts follow the character produced by the current keyboard layout. They
are letter-based rather than tied to the physical position of a key. Numbers
are not supported in this version.

Shortcuts remain available while the soundboard is compact or hidden. They do
not fire while typing in a text field, navigating campaign search, or
interacting with modal dialogs.

## Choose repeated-trigger behaviour

The playback-mode selector controls what happens when a sound is triggered
again before it finishes:

| Mode         | Behaviour                                                         |
| ------------ | ----------------------------------------------------------------- |
| **Ignore**   | Ignores new triggers until the sound finishes.                    |
| **Stop**     | Stops the playing sound without starting it again.                |
| **Restart**  | Stops it and plays again from the beginning. This is the default. |
| **Multiple** | Starts another instance, allowing sounds to overlap.              |
| **Loop**     | Loops continuously; trigger it again to fade out and stop.        |

Use **Ignore** for long announcements, **Restart** for effects that should react
immediately, **Stop** for sounds that may need cancelling, and **Multiple** for
effects such as impacts or footsteps. Use **Loop** for continuous sounds such as
rain, machinery, alarms, or drones. A loop remains illuminated while active and
shows a rotating half-ring until it is stopped. The animation becomes a static
arc when reduced motion is enabled. Loops fade out over 400ms when stopped.

## Set volume, icon, color, and background ducking

Use the volume slider on each expanded row to set its normal playback volume.
This scales with Ambora Personal's **Master** and **SFX** mixer levels.

Enable **Duck background audio** on a sound row to temporarily lower background
music (local and YouTube) and ambient layers while that sound plays, with
independent **Music**, **Ambience**, and **Fade** controls. Live mixer and
climate settings are never overwritten, and overlapping ducking sounds use the
strongest reduction per bus before restoring smoothly.

Select the icon button to search the bundled Lucide icon collection. A sound
can use the default accent, a campaign preset color, or a custom color. If no
icon is selected, its assigned letter remains in the center of the circle; if
neither an icon nor a letter is assigned, a generic audio icon is displayed.

The circular border shows playback progress. In **Multiple** mode, a badge shows
the number of active instances and the progress ring follows the newest one.

Use the **Pitch ±** slider from 0–20% to give every trigger a slightly different
pitch and speed. For example, 10% chooses a fresh playback rate between 0.90× and
1.10×. The original audio file is never modified.

For a Loop sound, Ambora draws one pitch when the loop starts and keeps it stable
while that activation repeats, avoiding an audible jump at the loop boundary.
Stop and start it again to draw a new pitch. Finite sounds draw a new pitch on
every trigger, including every voice created by **Multiple**.

Ambient Layers provide the same **Pitch ±** slider in their expanded settings.
Random, One-shot, and Sequence layers draw a fresh value for every clip, so a
small set of files—such as mine drips—can produce more natural variation.
Ambient Loop layers use one stable randomized pitch per activation, just like
Soundboard loops. The configured value is shown in the collapsed layer row when
it is above 0%.

## Change the soundboard layout

The soundboard remembers its last layout:

- **Expanded** shows all editing controls and uses two columns when space allows.
- **Compact** shows all campaign sounds in order as circular pads (using icon →
  shortcut letter → generic audio icon fallback) with each sound's name beneath
  the pad.
- **Hidden** leaves only the soundboard header visible.

When hidden, use the grid button to open it directly in compact mode or the
expand button to open the full editor.

## Use the browser remote

> **Ambora Personal `0.10.0-personal.1` note:** Phone and tablet LAN remote
> access over WiFi is **disabled** in this release. The local Express +
> WebSocket server binds strictly to IPv4 loopback (`127.0.0.1`), so the
> browser remote is only reachable from a browser on the same host computer
> (`http://127.0.0.1:3000` in packaged production, `http://127.0.0.1:3100` in
> development).

Open the browser remote URL on the host computer to control playback from a
browser window. All soundboard sounds from the active campaign appear in order
in a collapsible pad above Now Playing (regardless of whether an icon or
shortcut is assigned), displaying their icon, shortcut letter, or generic audio
icon fallback along with the sound name.

Click or tap a circle to trigger it. The circle lights in its configured color,
displays playback progress, and turns off when playback finishes. The browser
remote also reflects sounds triggered from the desktop or keyboard.

The remote soundboard can be expanded or collapsed from its header. Its open
state is remembered, and the expanded pad wraps into rows instead of requiring
horizontal scrolling.

Sound files never travel over the remote interface. The remote sends the
command to the desktop app, and the desktop plays the local file.

## Export and import

Ambora Personal supports two campaign export modes:

- **Configuration only (`.ambora`)** preserves sound names, order, shortcut
  assignments, volume, playback mode, pitch variation, background ducking
  settings, icons, and colors. With **Preserve local audio file paths** checked
  (enabled by default in the Export dialog), local paths are retained for local
  backups and checked on import; unchecking it produces a path-stripped sharing
  export where sound rows are recreated with warnings to relink their files.
- **Complete campaign (`.ambora.zip`)** creates a self-contained portable ZIP
  archive bundling deduplicated soundboard, ambient, and music audio files
  alongside campaign configuration, restoring them into Ambora Personal's
  managed storage on import.

See [Fork Comparison](FORK_COMPARISON.md#6-campaign-format--data-compatibility)
for details on format compatibility with upstream Ambora `0.10.0`.

## Design reference

For technical decisions, data structures, audio architecture, and deferred
work, see [RFC: Campaign Soundboard](RFC-soundboard.md).
