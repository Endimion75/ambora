/** v5 preserves the optional author-defined climate code used by the phone remote. */
export const AMBORA_FILE_VERSION = 5

export const AMBORA_FILE_FILTER = {
  name: 'Ambora Campaign',
  extensions: ['ambora'],
}

export interface ExportedTrack {
  title: string
  source: 'youtube' | 'local'
  youtubeVideoId?: string
  youtubeUrl?: string
  duration?: number
  enabled?: boolean
  order: number
}

/**
 * Ambient clips are always local files, so — like local tracks — only the title
 * survives an export. The path is machine-specific and would be meaningless on
 * the importing side.
 */
export interface ExportedAmbientClip {
  title: string
  duration?: number
  order: number
}

export interface ExportedAmbientLayer {
  name: string
  mode: 'loop' | 'random' | 'oneshot'
  enabled: boolean
  volume: number
  pitchVariation?: number
  clipOrder: 'shuffle' | 'random' | 'sequential'
  minDelaySec: number
  maxDelaySec: number
  order: number
  clips: ExportedAmbientClip[]
}

export interface ExportedAmbientPresetLayer {
  layerIndex: number
  enabled: boolean
  volume: number
  mode: 'loop' | 'random' | 'oneshot'
  minDelaySec: number
  maxDelaySec: number
  pitchVariation?: number
  clipOrder: 'shuffle' | 'random' | 'sequential'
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
  volume: number
  shortcutKey?: string
  icon?: string
  iconColor?: string
  playbackMode: 'ignore' | 'stop' | 'restart' | 'multiple' | 'loop'
  pitchVariation?: number
  duration?: number
  order: number
}

export interface AmboraExportFile {
  ambora: {
    version: number
    exportedAt: string
    appVersion: string
  }
  campaign: ExportedCampaign
}
