import type {
  AmbientClipOrder,
  AmbientMode,
  CampaignMediaType,
  MusicPlaybackMode,
  MusicTrackOrder,
} from './types'

/** v5 preserves the optional author-defined climate code used by the phone remote. */
export const AMBORA_FILE_VERSION = 5

/** Format identifier and version for complete portable campaign ZIP archives (F04-B). */
export const AMBORA_ARCHIVE_FORMAT = 'ambora-campaign-archive' as const
export const AMBORA_ARCHIVE_VERSION = 1

export const AMBORA_FILE_FILTER = {
  name: 'Ambora Campaign',
  extensions: ['ambora'],
}

export const AMBORA_ARCHIVE_FILE_FILTER = {
  name: 'Ambora Campaign Backup (ZIP)',
  extensions: ['zip'],
}

export const AMBORA_IMPORT_FILE_FILTERS = [
  {
    name: 'Ambora Campaign Files',
    extensions: ['ambora', 'zip'],
  },
  AMBORA_ARCHIVE_FILE_FILTER,
  AMBORA_FILE_FILTER,
]

export interface ExportedTrack {
  title: string
  source: 'youtube' | 'local'
  youtubeVideoId?: string
  youtubeUrl?: string
  /** Optional preserved local file path (F04-A configuration backups only). */
  localFilePath?: string
  /** Portable internal asset reference (F04-B complete campaign archives only). */
  mediaAssetId?: string
  duration?: number
  enabled?: boolean
  order: number
}

/**
 * Ambient clips are always local files. Sharing exports omit paths; local
 * configuration backups may preserve `localFilePath`, and complete campaign
 * archives reference bundled assets via `mediaAssetId`.
 */
export interface ExportedAmbientClip {
  title: string
  /** Optional preserved local file path (F04-A configuration backups only). */
  localFilePath?: string
  /** Portable internal asset reference (F04-B complete campaign archives only). */
  mediaAssetId?: string
  duration?: number
  order: number
}

export interface ExportedAmbientLayer {
  name: string
  mode: AmbientMode
  enabled: boolean
  volume: number
  pitchVariation?: number
  clipOrder: AmbientClipOrder
  minDelaySec: number
  maxDelaySec: number
  order: number
  clips: ExportedAmbientClip[]
}

export interface ExportedAmbientPresetLayer {
  layerIndex: number
  enabled: boolean
  volume: number
  mode: AmbientMode
  minDelaySec: number
  maxDelaySec: number
  pitchVariation?: number
  clipOrder: AmbientClipOrder
}

export interface ExportedAmbientPreset {
  name: string
  layers: ExportedAmbientPresetLayer[]
}

export interface ExportedClimate {
  name: string
  remoteLabel?: string
  color: string
  icon: string
  order: number
  crossfadeDuration: number
  musicVolume?: number
  musicPlaybackMode?: MusicPlaybackMode
  musicTrackOrder?: MusicTrackOrder
  tracks: ExportedTrack[]
  ambientLayers?: ExportedAmbientLayer[]
  ambientPresets?: ExportedAmbientPreset[]
}

export interface ExportedCampaign {
  name: string
  description?: string
  climates: ExportedClimate[]
  soundboard?: ExportedSoundboardSound[]
}

export interface ExportedSoundboardSound {
  name: string
  /** Optional preserved local file path (F04-A configuration backups only). */
  localFilePath?: string
  /** Portable internal asset reference (F04-B complete campaign archives only). */
  mediaAssetId?: string
  volume: number
  shortcutKey?: string
  icon?: string
  iconColor?: string
  playbackMode: 'ignore' | 'stop' | 'restart' | 'multiple' | 'loop'
  pitchVariation?: number
  duckBackground?: boolean
  duckMusicLevel?: number
  duckAmbientLevel?: number
  duckFadeSec?: number
  duration?: number
  order: number
}

export interface AmboraExportFile {
  ambora: {
    version: number
    exportedAt: string
    appVersion: string
    /** True when exported with "Preserve local audio file paths" enabled. */
    preserveLocalPaths?: boolean
  }
  campaign: ExportedCampaign
}

export interface ArchiveMediaAsset {
  /** Stable portable identifier referenced by tracks, clips, and soundboard items. */
  id: string
  /** Relative POSIX path inside the ZIP archive (e.g. `media/music/tavern.mp3`). */
  archivePath: string
  /** Media category used when restoring into Ambora's managed storage. */
  mediaType: CampaignMediaType
  /** Safe filename (basename + extension) for managed storage restoration. */
  fileName: string
  /** Exact uncompressed byte length of the audio file. */
  size: number
  /** Lowercase hex SHA-256 content digest for deduplication and integrity verification. */
  sha256: string
}

export interface AmboraArchiveManifest {
  ambora: {
    format: typeof AMBORA_ARCHIVE_FORMAT
    archiveVersion: number
    version: number
    exportedAt: string
    appVersion: string
    /** False if the user explicitly exported an incomplete backup with missing source files. */
    complete: boolean
    missingFilesCount?: number
  }
  assets: ArchiveMediaAsset[]
  campaign: ExportedCampaign
}
