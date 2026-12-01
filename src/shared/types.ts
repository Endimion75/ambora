export interface Campaign {
  id: string
  name: string
  description?: string
  climates: Climate[]
  /** Campaign-wide one-shot effects, available regardless of the active climate. */
  soundboard?: SoundboardSound[]
  createdAt: string
  updatedAt: string
}

export interface SoundboardSound {
  id: string
  name: string
  localFilePath: string
  /** 0-100, relative to the app's master volume. */
  volume: number
  /** A single Unicode letter, normalized to lowercase. */
  shortcutKey?: string
  /** Lucide icon identifier displayed beside the shortcut letter. */
  icon?: string
  /** Optional CSS color for the selected icon. */
  iconColor?: string
  /** Behavior when triggered again while this sound is active. */
  playbackMode: SoundboardPlaybackMode
  /** Symmetric random playback-rate range, 0-20%. Changes pitch and speed together. */
  pitchVariation?: number
  /** Lower music and/or ambient audio while this sound is active. */
  duckBackground?: boolean
  /** Remaining music volume while ducking, 0-100 (100 = no reduction, 0 = silence). */
  duckMusicLevel?: number
  /** Remaining ambient volume while ducking, 0-100 (100 = no reduction, 0 = silence). */
  duckAmbientLevel?: number
  /** Fade duration in seconds when applying and restoring ducking. */
  duckFadeSec?: number
  duration?: number
  order: number
}

export type SoundboardPlaybackMode = 'ignore' | 'stop' | 'restart' | 'multiple' | 'loop'

export type MusicPlaybackMode = 'loop' | 'once'
export type MusicTrackOrder = 'sequential' | 'shuffle'

export interface Climate {
  id: string
  name: string
  /** Optional three-character code shown on the phone remote. */
  remoteLabel?: string
  color: string
  icon: string
  tracks: Track[]
  order: number
  crossfadeDuration: number
  /** Per-climate music level (0-100), persistent default relative to global master and music bus. */
  musicVolume?: number
  /** Loop the playlist (default) or stop its music after every enabled playable track has played once. */
  musicPlaybackMode?: MusicPlaybackMode
  /** Track selection order for this climate's music playlist. Omitted defaults to `'shuffle'`. */
  musicTrackOrder?: MusicTrackOrder
  /**
   * Optional so campaigns saved before ambient layers existed load unchanged —
   * treat `undefined` as an empty list everywhere.
   */
  ambientLayers?: AmbientLayer[]
  /**
   * Optional named ambience presets for this climate. Omitted or empty when
   * only the authored Default configuration exists.
   */
  ambientPresets?: AmbientPreset[]
}

export type AmbientMode = 'loop' | 'random' | 'oneshot' | 'sequence'

/** How a layer picks its next clip when it has more than one. */
export type AmbientClipOrder = 'shuffle' | 'random' | 'sequential'

/**
 * Configurable, non-structural playback parameters captured for a single
 * ambient layer inside a named preset. Kept flat and extensible so future
 * modes and layer parameters can be added without redesigning preset storage.
 */
export interface AmbientLayerPresetSettings {
  enabled: boolean
  volume: number
  mode: AmbientMode
  minDelaySec: number
  maxDelaySec: number
  pitchVariation?: number
  clipOrder: AmbientClipOrder
}

/**
 * Named ambience variation belonging to a single climate. References layers by
 * stable `AmbientLayer.id`; any layer omitted from `layers` inherits its
 * authored Default configuration.
 */
export interface AmbientPreset {
  id: string
  name: string
  layers: Record<string, AmbientLayerPresetSettings>
}

/**
 * Ambient clips are local files only. YouTube can't deliver short overlapping
 * clips — one iframe per player, seconds of load latency, no reliable one-shot.
 */
export interface AmbientClip {
  id: string
  title: string
  localFilePath: string
  duration?: number
  order: number
}

export interface AmbientLayer {
  id: string
  name: string
  mode: AmbientMode
  /** Default on/off state applied when the climate activates. */
  enabled: boolean
  /** 0-100, relative to the master volume. */
  volume: number
  /** Symmetric random playback-rate range, 0-20%. Changes pitch and speed together. */
  pitchVariation?: number
  clips: AmbientClip[]
  clipOrder: AmbientClipOrder
  /** Random mode only: delay bounds, measured from when the last clip ended. */
  minDelaySec: number
  maxDelaySec: number
  order: number
}

/**
 * Per-layer state for the *active* climate while it plays. Ephemeral: the GM's
 * session tweaks never write back to the stored layer, and re-activating the
 * climate restores the authored defaults.
 */
export interface AmbientLayerRuntime {
  enabled: boolean
  volume: number
  /** Epoch ms of the last one-shot trigger, for the remote's pad flash. */
  triggeredAt?: number
  /**
   * True while this layer actually has audio playing. A loop layer is sounding
   * continuously; a random layer only during a clip, so the GM can see it fire
   * rather than having to trust that the timer is running.
   */
  sounding?: boolean
  /** Currently playing clip id (desktop Live panel detail; omitted on phone remote). */
  activeClipId?: string
  /** Wall-clock ms when the current finite clip started (desktop Live panel progress). */
  playbackStartedAt?: number
  /** Effective duration in ms of the current finite clip (desktop Live panel progress). */
  playbackDurationMs?: number
}

export interface Track {
  id: string
  title: string
  source: 'youtube' | 'local'
  youtubeVideoId?: string
  youtubeUrl?: string
  localFilePath?: string
  duration?: number
  /** Whether this track is eligible for playback. Omitted/`undefined` is treated as enabled. */
  enabled?: boolean
  order: number
}

export interface AppState {
  activeCampaignId: string | null
  activeClimateId: string | null
  activeTrackId: string | null
  isPlaying: boolean
  volume: number
  isFadingToSilence: boolean
}

/** Result of loading campaigns from disk (main → renderer via IPC). */
export interface LoadCampaignsResult {
  campaigns: Campaign[]
  /** Primary file was corrupt; campaigns came from the last-known-good backup. */
  warning?: string
  /** Campaigns could not be loaded (corrupt primary and missing/bad backup). */
  error?: string
}

/** Result of persisting campaigns to disk (main → renderer via IPC). */
export interface SaveCampaignsResult {
  ok: boolean
  error?: string
}

/** A phone currently connected to the local remote server. */
export interface RemoteClientInfo {
  id: string
  label: string
  address: string
}

export interface CollectMediaFailure {
  sourcePath: string
  reason: string
}

export type CampaignMediaType = 'music' | 'ambient' | 'sfx'

export interface CollectMediaPathUpdate {
  sourcePath: string
  collectedPath: string
}

export interface CollectMediaProgress {
  completedFiles: number
  totalFiles: number
  copiedFiles: number
  skippedFiles: number
  failedFiles: number
  completedBytes: number
  copiedBytes: number
  totalBytes: number
  failures: CollectMediaFailure[]
}

export interface CollectCampaignMediaOptions {
  /**
   * Opaque single-use authorization token returned by the main-process native
   * destination picker (`campaign:pick-collect-destination`). Omit to collect
   * into Ambora's default managed campaign media folder.
   */
  destinationToken?: string
}

export interface PickedCollectDestination {
  destinationToken: string
  parentDir: string
  destinationPath: string
}

export interface CollectCampaignMediaResult {
  copiedFiles: number
  skippedFiles: number
  copiedBytes: number
  failures: CollectMediaFailure[]
  pathUpdates: CollectMediaPathUpdate[]
  /** Actual campaign media directory where files were collected (or targeted). */
  destinationPath: string
  finalProgress: CollectMediaProgress
}

export interface ShowAudioInFolderResult {
  ok: boolean
  reason?: string
}

export interface PickAudioFilesOptions {
  /** Allow selecting multiple audio files at once (defaults to true). */
  multiple?: boolean
}

export interface PickAudioFolderResult {
  folderPath: string
  filePaths: string[]
  truncated: boolean
}

export interface ArchiveMissingFile {
  itemType: CampaignMediaType
  itemName: string
  contextName?: string
  sourcePath: string
  reason: string
}

export type CampaignArchivePhase = 'verifying' | 'writing' | 'extracting' | 'complete'

export interface CampaignArchiveProgress {
  phase: CampaignArchivePhase
  completedFiles: number
  totalFiles: number
  completedBytes: number
  totalBytes: number
  deduplicatedFiles?: number
}

export interface ExportCampaignArchiveOptions {
  /** When false (default), missing or unreadable source files abort before creating an archive. */
  allowIncomplete?: boolean
}

export interface ExportCampaignArchiveResult {
  ok: boolean
  canceled?: boolean
  complete: boolean
  exportedAssets: number
  deduplicatedReferences: number
  totalAssetBytes: number
  missingFiles: ArchiveMissingFile[]
  error?: string
  finalProgress?: CampaignArchiveProgress
}

export interface ArchiveImportSummary {
  campaignName: string
  description?: string
  climateCount: number
  trackCount: number
  ambientClipCount: number
  soundboardCount: number
  assetCount: number
  totalAssetBytes: number
  complete: boolean
  missingFilesCount: number
  exportedAt?: string
  appVersion?: string
}

export type InspectedCampaignImport =
  | {
      kind: 'config'
      fileName: string
      rawJson: string
    }
  | {
      kind: 'archive'
      fileName: string
      importToken: string
      summary: ArchiveImportSummary
      previewCampaign: Campaign
      warnings: string[]
    }

export interface ImportCampaignArchiveResult {
  ok: boolean
  campaign?: Campaign
  /** Opaque single-use handle for discarding extracted media if final registration fails. */
  restoreToken?: string
  warnings: string[]
  restoredAssets: number
  restoredBytes: number
  complete?: boolean
  error?: string
  finalProgress?: CampaignArchiveProgress
}

export interface AudioPathCheckEntry {
  exists: boolean
  reason?: string
}

// WebSocket protocol types

export type MixerBus = 'music' | 'ambient' | 'sfx'

export type RemoteCommand =
  | { type: 'activate-climate'; payload: { climateId: string } }
  | { type: 'play-pause' }
  | { type: 'skip-track' }
  | { type: 'set-volume'; payload: { volume: number } }
  | { type: 'set-mixer-volume'; payload: { bus: MixerBus; volume: number } }
  | { type: 'set-layer-enabled'; payload: { layerId: string; enabled: boolean } }
  | { type: 'set-layer-volume'; payload: { layerId: string; volume: number } }
  | { type: 'trigger-layer'; payload: { layerId: string } }
  | { type: 'trigger-soundboard'; payload: { soundId: string } }

/**
 * Phone-remote projection of a track. Intentionally omits filesystem paths and
 * YouTube URLs — the remote only needs identity + title for "now playing".
 */
export interface RemoteTrack {
  id: string
  title: string
  order: number
}

/** Phone-remote projection of an ambient layer (no clips / paths). */
export interface RemoteAmbientLayer {
  id: string
  name: string
  mode: AmbientMode
  enabled: boolean
  volume: number
  order: number
}

export interface RemoteClimate {
  id: string
  name: string
  remoteLabel: string
  color: string
  icon: string
  order: number
  tracks: RemoteTrack[]
  ambientLayers?: RemoteAmbientLayer[]
}

export interface RemoteCampaign {
  id: string
  name: string
  climates: RemoteClimate[]
  soundboard?: RemoteSoundboardSound[]
}

/** Phone projection of a soundboard item; local paths and authoring controls are omitted. */
export interface RemoteSoundboardSound {
  id: string
  name: string
  shortcutKey?: string
  icon?: string
  iconColor?: string
  order: number
  /** Session diagnostic only; no filesystem details are exposed to the phone. */
  unavailable?: boolean
}

export type RemoteStateMessage =
  | { type: 'full-state'; payload: RemoteFullState }
  | { type: 'playback-update'; payload: PlaybackState }
  | { type: 'campaigns-update'; payload: { campaigns: RemoteCampaign[] } }
  | { type: 'soundboard-activity'; payload: RemoteSoundboardActivity }

export interface RemoteSoundboardActivity {
  soundId: string
  playing: boolean
  voiceCount: number
  startedAtMs?: number
  durationMs?: number
}

export interface RemoteFadeAnimation {
  climateId: string
  direction: 'in' | 'out'
  durationMs: number
  startedAt: number
}

export interface PlaybackState {
  activeCampaignId: string | null
  activeClimateId: string | null
  activeTrackId: string | null
  isPlaying: boolean
  volume: number
  musicVolume: number
  ambientVolume: number
  sfxVolume: number
  isFadingToSilence: boolean
  /** True when the active climate's Play-once music playlist has completed. */
  isMusicCompleted?: boolean
  fadeAnimations: RemoteFadeAnimation[]
  /** Runtime layer state for the active climate, keyed by layer id. */
  ambientRuntime: Record<string, AmbientLayerRuntime>
}

export interface RemoteFullState {
  campaigns: RemoteCampaign[]
  activeCampaignId: string | null
  playback: PlaybackState
}

/**
 * Where the auto-updater stands. Only the states the GM acts on are surfaced:
 * checks and failures stay silent, and a failed check simply retries later.
 */
export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'downloading'; version: string }
  | { state: 'ready'; version: string }
