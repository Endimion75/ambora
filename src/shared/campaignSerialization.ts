import type {
  AmbientClip,
  AmbientLayer,
  AmbientLayerPresetSettings,
  AmbientPreset,
  Campaign,
  Climate,
  SoundboardSound,
  Track,
} from './types'
import type {
  AmboraExportFile,
  ExportedAmbientClip,
  ExportedAmbientLayer,
  ExportedAmbientPreset,
  ExportedAmbientPresetLayer,
  ExportedCampaign,
  ExportedClimate,
  ExportedSoundboardSound,
  ExportedTrack,
} from './exportTypes'
import { AMBORA_FILE_VERSION } from './exportTypes'
import { isReservedPresetName, normalizePresetNameKey } from './ambientPresets'
import {
  CAMPAIGN_LIMITS,
  assertJsonSerializable,
  createValidationBudget,
  isPlainObject,
  validateCampaignsForPersistence,
  validateSingleCampaign,
} from './campaignValidation'
import { normalizeRemoteLabel } from './remoteLabel'
import {
  SOUNDBOARD_DUCKING_DEFAULTS,
  clampDuckFadeSec,
  clampDuckLevel,
  resolveSoundboardDucking,
} from './soundboardDucking'

const MAX_IMPORT_CHARS = 8 * 1024 * 1024
const MAX_PITCH_VARIATION = 20
const DEFAULT_AMBIENT_VOLUME = 60
const DEFAULT_AMBIENT_MIN_DELAY_SEC = 10
const DEFAULT_AMBIENT_MAX_DELAY_SEC = 30
const DEFAULT_SOUNDBOARD_VOLUME = 70

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

function clampPitch(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(MAX_PITCH_VARIATION, value ?? 0))
}

function finiteNumberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clampVolume(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : fallback
}

function normalizeShortcutKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.toLocaleLowerCase()
  return /^\p{L}$/u.test(key) ? key : undefined
}

export interface ExportCampaignOptions {
  /**
   * When true (F04-A local backup), preserve `localFilePath` on local music
   * tracks, ambient clips, and soundboard sounds. Defaults to false for
   * backwards-compatible sharing exports.
   */
  preserveLocalPaths?: boolean
  /**
   * When provided (F04-B complete archive), replaces local paths with portable
   * internal asset references (`mediaAssetId`) and never emits `localFilePath`.
   */
  resolveAssetId?: (localFilePath: string) => string | undefined
}

function exportTrack(track: Track, options: ExportCampaignOptions): ExportedTrack {
  const exported: ExportedTrack = {
    title: track.title,
    source: track.source,
    order: track.order,
  }
  if (track.youtubeVideoId) exported.youtubeVideoId = track.youtubeVideoId
  if (track.youtubeUrl) exported.youtubeUrl = track.youtubeUrl
  if (track.source === 'local' && track.localFilePath && track.localFilePath.trim().length > 0) {
    if (options.resolveAssetId) {
      const assetId = options.resolveAssetId(track.localFilePath)
      if (assetId) exported.mediaAssetId = assetId
    } else if (options.preserveLocalPaths) {
      exported.localFilePath = track.localFilePath
    }
  }
  if (track.duration !== undefined) exported.duration = track.duration
  if (track.enabled !== undefined) exported.enabled = track.enabled
  return exported
}

function exportAmbientLayer(
  layer: AmbientLayer,
  options: ExportCampaignOptions,
): ExportedAmbientLayer {
  return {
    name: layer.name,
    mode: layer.mode,
    enabled: layer.enabled,
    volume: layer.volume,
    pitchVariation: clampPitch(layer.pitchVariation),
    clipOrder: layer.clipOrder,
    minDelaySec: layer.minDelaySec,
    maxDelaySec: layer.maxDelaySec,
    order: layer.order,
    clips: layer.clips.map((clip) => {
      const exported: ExportedAmbientClip = { title: clip.title, order: clip.order }
      if (clip.localFilePath && clip.localFilePath.trim().length > 0) {
        if (options.resolveAssetId) {
          const assetId = options.resolveAssetId(clip.localFilePath)
          if (assetId) exported.mediaAssetId = assetId
        } else if (options.preserveLocalPaths) {
          exported.localFilePath = clip.localFilePath
        }
      }
      if (clip.duration !== undefined) exported.duration = clip.duration
      return exported
    }),
  }
}

function exportAmbientPresets(
  presets: readonly AmbientPreset[],
  layers: readonly AmbientLayer[],
): ExportedAmbientPreset[] {
  const layerIndexById = new Map(layers.map((layer, index) => [layer.id, index]))
  return presets.map((preset) => {
    const exportedLayers: ExportedAmbientPresetLayer[] = []
    for (const [layerId, settings] of Object.entries(preset.layers)) {
      const layerIndex = layerIndexById.get(layerId)
      if (layerIndex === undefined) continue
      exportedLayers.push({
        layerIndex,
        enabled: settings.enabled,
        volume: settings.volume,
        mode: settings.mode,
        minDelaySec: settings.minDelaySec,
        maxDelaySec: settings.maxDelaySec,
        pitchVariation: clampPitch(settings.pitchVariation),
        clipOrder: settings.clipOrder,
      })
    }
    exportedLayers.sort((a, b) => a.layerIndex - b.layerIndex)
    return {
      name: preset.name,
      layers: exportedLayers,
    }
  })
}

function exportClimate(climate: Climate, options: ExportCampaignOptions): ExportedClimate {
  const exported: ExportedClimate = {
    name: climate.name,
    color: climate.color,
    icon: climate.icon,
    order: climate.order,
    crossfadeDuration: climate.crossfadeDuration,
    tracks: climate.tracks.map((track) => exportTrack(track, options)),
  }
  if (climate.remoteLabel) exported.remoteLabel = climate.remoteLabel
  if (climate.musicVolume !== undefined) exported.musicVolume = climate.musicVolume
  if (climate.musicPlaybackMode === 'once') exported.musicPlaybackMode = 'once'
  if (climate.musicTrackOrder === 'sequential') exported.musicTrackOrder = 'sequential'
  const layers = climate.ambientLayers ?? []
  if (layers.length > 0) {
    exported.ambientLayers = layers.map((layer) => exportAmbientLayer(layer, options))
  }
  const presets = climate.ambientPresets ?? []
  if (presets.length > 0) {
    exported.ambientPresets = exportAmbientPresets(presets, layers)
  }
  return exported
}

export function exportCampaignToPortableShape(
  campaign: Campaign,
  options: ExportCampaignOptions = {},
): ExportedCampaign {
  const exported: ExportedCampaign = {
    name: campaign.name,
    climates: campaign.climates.map((climate) => exportClimate(climate, options)),
  }
  if (campaign.description) exported.description = campaign.description
  if (campaign.soundboard?.length) {
    exported.soundboard = campaign.soundboard.map((sound): ExportedSoundboardSound => {
      const result: ExportedSoundboardSound = {
        name: sound.name,
        volume: sound.volume,
        playbackMode: sound.playbackMode,
        order: sound.order,
      }
      if (sound.localFilePath && sound.localFilePath.trim().length > 0) {
        if (options.resolveAssetId) {
          const assetId = options.resolveAssetId(sound.localFilePath)
          if (assetId) result.mediaAssetId = assetId
        } else if (options.preserveLocalPaths) {
          result.localFilePath = sound.localFilePath
        }
      }
      if (sound.shortcutKey) result.shortcutKey = sound.shortcutKey
      if (sound.icon) result.icon = sound.icon
      if (sound.iconColor) result.iconColor = sound.iconColor
      result.pitchVariation = clampPitch(sound.pitchVariation)
      const ducking = resolveSoundboardDucking(sound)
      if (ducking) {
        result.duckBackground = true
        result.duckMusicLevel = ducking.musicLevel
        result.duckAmbientLevel = ducking.ambientLevel
        result.duckFadeSec = ducking.fadeSec
      }
      if (sound.duration !== undefined) result.duration = sound.duration
      return result
    })
  }
  return exported
}

export function serializeCampaignForExport(
  campaign: Campaign,
  appVersion: string,
  options?: { preserveLocalPaths?: boolean },
): string {
  const preserveLocalPaths = options?.preserveLocalPaths === true
  const file: AmboraExportFile = {
    ambora: {
      version: AMBORA_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      appVersion,
      ...(preserveLocalPaths ? { preserveLocalPaths: true } : {}),
    },
    campaign: exportCampaignToPortableShape(campaign, { preserveLocalPaths }),
  }
  return JSON.stringify(file, null, 2)
}

export interface ImportSuccess {
  success: true
  campaign: Campaign
  warnings: string[]
  preservedLocalPathCount: number
}

export interface ImportFailure {
  success: false
  error: string
}

export type ImportResult = ImportSuccess | ImportFailure

export interface DeserializeCampaignOptions {
  existingCampaigns?: Campaign[]
  /** Override the newly generated campaign UUID (used when binding restored archive media). */
  campaignId?: string
  /**
   * When provided (F04-B archive import), resolves portable `mediaAssetId`s to
   * restored managed file paths and ignores any raw `localFilePath` fields.
   */
  resolveAssetPath?: (assetId: string) => string | undefined
}

/**
 * Validate that adding `importedCampaign` to `existingCampaigns` stays within
 * all aggregate main-process persistence limits (count, total media entries,
 * and serialized UTF-8 byte budget) before inserting it into the store.
 */
export function validateCampaignImportAgainstLibrary(
  existingCampaigns: Campaign[],
  importedCampaign: Campaign,
): { ok: true } | { ok: false; error: string } {
  const result = validateCampaignsForPersistence([...existingCampaigns, importedCampaign])
  if (!result.ok) {
    return { ok: false, error: `Cannot import campaign: ${result.error}` }
  }
  return { ok: true }
}

/**
 * Collect all unique non-empty local file paths referenced across music tracks,
 * ambient clips, and soundboard sounds in a campaign.
 */
export function collectCampaignLocalPaths(campaign: Campaign): string[] {
  const seen = new Set<string>()
  for (const climate of campaign.climates) {
    for (const track of climate.tracks) {
      if (
        track.source === 'local' &&
        track.localFilePath &&
        track.localFilePath.trim().length > 0
      ) {
        seen.add(track.localFilePath)
      }
    }
    for (const layer of climate.ambientLayers ?? []) {
      for (const clip of layer.clips) {
        if (clip.localFilePath && clip.localFilePath.trim().length > 0) {
          seen.add(clip.localFilePath)
        }
      }
    }
  }
  for (const sound of campaign.soundboard ?? []) {
    if (sound.localFilePath && sound.localFilePath.trim().length > 0) {
      seen.add(sound.localFilePath)
    }
  }
  return [...seen]
}

function validateOptionalImportedLocalPath(
  value: unknown,
  label: string,
): { ok: true; value?: string } | { ok: false; error: string } {
  if (value === undefined) return { ok: true }
  if (typeof value !== 'string') {
    return { ok: false, error: `Invalid file: ${label} local file path must be a string` }
  }
  if (value.length > CAMPAIGN_LIMITS.maxPathOrUrlLength) {
    return { ok: false, error: `Invalid file: ${label} local file path is too long` }
  }
  if (CONTROL_CHAR_RE.test(value)) {
    return {
      ok: false,
      error: `Invalid file: ${label} local file path contains invalid control characters`,
    }
  }
  return { ok: true, value: value.trim().length > 0 ? value : undefined }
}

/**
 * Deserialize an already-parsed `ExportedCampaign` object into a fresh
 * `Campaign` with regenerated UUIDs. Shared by both `.ambora` configuration
 * import (F04-A) and complete campaign archive restoration (F04-B).
 */
export function deserializeExportedCampaign(
  exported: Record<string, unknown>,
  options: DeserializeCampaignOptions = {},
): ImportResult {
  const isArchiveMode = typeof options.resolveAssetPath === 'function'

  if (typeof exported.name !== 'string' || !exported.name.trim()) {
    return { success: false, error: 'Invalid file: campaign has no name' }
  }
  if (exported.name.length > CAMPAIGN_LIMITS.maxNameLength) {
    return {
      success: false,
      error: `Invalid file: campaign name exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
    }
  }
  if (
    typeof exported.description === 'string' &&
    exported.description.length > CAMPAIGN_LIMITS.maxDescriptionLength
  ) {
    return {
      success: false,
      error: `Invalid file: campaign description exceeds ${String(CAMPAIGN_LIMITS.maxDescriptionLength)} characters`,
    }
  }

  if (exported.climates !== undefined && !Array.isArray(exported.climates)) {
    return { success: false, error: 'Invalid file: climates must be a list' }
  }
  if (exported.soundboard !== undefined && !Array.isArray(exported.soundboard)) {
    return { success: false, error: 'Invalid file: soundboard must be a list' }
  }

  const warnings: string[] = []
  const importedShortcutKeys = new Set<string>()
  let discardedShortcutCount = 0
  let preservedLocalPathCount = 0
  let totalMediaEntries = 0
  const timestamp = new Date().toISOString()
  const climates: Climate[] = []

  if (Array.isArray(exported.climates)) {
    if (exported.climates.length > CAMPAIGN_LIMITS.maxClimatesPerCampaign) {
      return {
        success: false,
        error: `Invalid file: too many climates (maximum ${String(CAMPAIGN_LIMITS.maxClimatesPerCampaign)})`,
      }
    }

    for (const rawClimate of exported.climates) {
      if (!isPlainObject(rawClimate)) {
        return { success: false, error: 'Invalid file: malformed climate entry' }
      }
      const cl = rawClimate
      if (typeof cl.name === 'string' && cl.name.length > CAMPAIGN_LIMITS.maxNameLength) {
        return {
          success: false,
          error: `Invalid file: climate name exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
        }
      }
      if (typeof cl.color === 'string' && cl.color.length > CAMPAIGN_LIMITS.maxShortFieldLength) {
        return { success: false, error: 'Invalid file: climate color value is too long' }
      }
      if (typeof cl.icon === 'string' && cl.icon.length > CAMPAIGN_LIMITS.maxShortFieldLength) {
        return { success: false, error: 'Invalid file: climate icon value is too long' }
      }

      const climateName =
        typeof cl.name === 'string' && cl.name.trim() ? cl.name : 'Untitled Climate'
      let unlinkedLocalTrackCount = 0
      const tracks: Track[] = []

      if (cl.tracks !== undefined && !Array.isArray(cl.tracks)) {
        return { success: false, error: 'Invalid file: climate tracks must be a list' }
      }

      if (Array.isArray(cl.tracks)) {
        if (cl.tracks.length > CAMPAIGN_LIMITS.maxTracksPerClimate) {
          return {
            success: false,
            error: `Invalid file: too many tracks in climate "${climateName}"`,
          }
        }
        totalMediaEntries += cl.tracks.length
        if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
          return { success: false, error: 'Invalid file: too many media entries' }
        }

        for (const rawTrack of cl.tracks) {
          if (!isPlainObject(rawTrack)) {
            return { success: false, error: 'Invalid file: malformed track entry' }
          }
          const t = rawTrack
          if (typeof t.title === 'string' && t.title.length > CAMPAIGN_LIMITS.maxNameLength) {
            return {
              success: false,
              error: `Invalid file: track title exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
            }
          }
          if (
            typeof t.youtubeVideoId === 'string' &&
            t.youtubeVideoId.length > CAMPAIGN_LIMITS.maxShortFieldLength
          ) {
            return { success: false, error: 'Invalid file: track YouTube video ID is too long' }
          }
          if (
            typeof t.youtubeUrl === 'string' &&
            t.youtubeUrl.length > CAMPAIGN_LIMITS.maxPathOrUrlLength
          ) {
            return { success: false, error: 'Invalid file: track YouTube URL is too long' }
          }

          const track: Track = {
            id: crypto.randomUUID(),
            title: typeof t.title === 'string' ? t.title : 'Untitled Track',
            source: t.source === 'youtube' ? 'youtube' : 'local',
            order: finiteNumberOr(t.order, tracks.length),
          }
          if (typeof t.youtubeVideoId === 'string' && t.youtubeVideoId.length > 0) {
            track.youtubeVideoId = t.youtubeVideoId
          }
          if (typeof t.youtubeUrl === 'string' && t.youtubeUrl.length > 0) {
            track.youtubeUrl = t.youtubeUrl
          }
          const duration = optionalFiniteNumber(t.duration)
          if (duration !== undefined) track.duration = duration
          if (typeof t.enabled === 'boolean') track.enabled = t.enabled

          if (track.source === 'local') {
            if (isArchiveMode) {
              if (typeof t.mediaAssetId === 'string' && t.mediaAssetId.length > 0) {
                const resolvedPath = options.resolveAssetPath?.(t.mediaAssetId)
                if (!resolvedPath) {
                  return {
                    success: false,
                    error: `Invalid archive: referenced track audio asset "${t.mediaAssetId}" is missing`,
                  }
                }
                track.localFilePath = resolvedPath
              } else {
                unlinkedLocalTrackCount++
              }
            } else {
              const pathCheck = validateOptionalImportedLocalPath(t.localFilePath, 'track')
              if (!pathCheck.ok) return { success: false, error: pathCheck.error }
              if (pathCheck.value) {
                track.localFilePath = pathCheck.value
                preservedLocalPathCount++
              } else {
                unlinkedLocalTrackCount++
              }
            }
          }

          tracks.push(track)
        }
      }

      if (unlinkedLocalTrackCount > 0) {
        warnings.push(
          isArchiveMode
            ? `Climate "${climateName}" has ${String(unlinkedLocalTrackCount)} local track${unlinkedLocalTrackCount > 1 ? 's' : ''} whose audio files were missing when the backup was created`
            : `Climate "${climateName}" has ${String(unlinkedLocalTrackCount)} local track${unlinkedLocalTrackCount > 1 ? 's' : ''} that cannot be imported (file paths are not portable)`,
        )
      }

      const ambientLayers: AmbientLayer[] = []
      let unlinkedAmbientClipCount = 0

      if (cl.ambientLayers !== undefined && !Array.isArray(cl.ambientLayers)) {
        return { success: false, error: 'Invalid file: ambient layers must be a list' }
      }

      if (Array.isArray(cl.ambientLayers)) {
        if (cl.ambientLayers.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
          return {
            success: false,
            error: `Invalid file: too many ambient layers in climate "${climateName}"`,
          }
        }

        for (const rawLayer of cl.ambientLayers) {
          if (!isPlainObject(rawLayer)) {
            return { success: false, error: 'Invalid file: malformed ambient layer entry' }
          }
          const l = rawLayer
          if (typeof l.name === 'string' && l.name.length > CAMPAIGN_LIMITS.maxNameLength) {
            return {
              success: false,
              error: `Invalid file: ambient layer name exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
            }
          }

          const clips: AmbientClip[] = []

          if (l.clips !== undefined && !Array.isArray(l.clips)) {
            return { success: false, error: 'Invalid file: ambient layer clips must be a list' }
          }

          if (Array.isArray(l.clips)) {
            if (l.clips.length > CAMPAIGN_LIMITS.maxClipsPerAmbientLayer) {
              return { success: false, error: 'Invalid file: too many clips in ambient layer' }
            }
            totalMediaEntries += l.clips.length
            if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
              return { success: false, error: 'Invalid file: too many media entries' }
            }

            for (const rawClip of l.clips) {
              if (!isPlainObject(rawClip)) {
                return { success: false, error: 'Invalid file: malformed ambient clip entry' }
              }
              const c = rawClip
              if (typeof c.title === 'string' && c.title.length > CAMPAIGN_LIMITS.maxNameLength) {
                return {
                  success: false,
                  error: `Invalid file: ambient clip title exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
                }
              }

              let clipPath = ''
              if (isArchiveMode) {
                if (typeof c.mediaAssetId === 'string' && c.mediaAssetId.length > 0) {
                  const resolvedPath = options.resolveAssetPath?.(c.mediaAssetId)
                  if (!resolvedPath) {
                    return {
                      success: false,
                      error: `Invalid archive: referenced ambient clip asset "${c.mediaAssetId}" is missing`,
                    }
                  }
                  clipPath = resolvedPath
                } else {
                  unlinkedAmbientClipCount++
                }
              } else {
                const pathCheck = validateOptionalImportedLocalPath(c.localFilePath, 'ambient clip')
                if (!pathCheck.ok) return { success: false, error: pathCheck.error }
                if (pathCheck.value) {
                  clipPath = pathCheck.value
                  preservedLocalPathCount++
                } else {
                  unlinkedAmbientClipCount++
                }
              }

              const clip: AmbientClip = {
                id: crypto.randomUUID(),
                title: typeof c.title === 'string' ? c.title : 'Untitled Clip',
                localFilePath: clipPath,
                order: finiteNumberOr(c.order, clips.length),
              }
              const clipDuration = optionalFiniteNumber(c.duration)
              if (clipDuration !== undefined) clip.duration = clipDuration
              clips.push(clip)
            }
          }

          const minDelaySec = finiteNumberOr(l.minDelaySec, DEFAULT_AMBIENT_MIN_DELAY_SEC)
          const maxDelaySec = finiteNumberOr(l.maxDelaySec, DEFAULT_AMBIENT_MAX_DELAY_SEC)

          ambientLayers.push({
            id: crypto.randomUUID(),
            name: typeof l.name === 'string' ? l.name : 'Untitled Layer',
            mode:
              l.mode === 'random' || l.mode === 'oneshot' || l.mode === 'sequence'
                ? l.mode
                : 'loop',
            enabled: typeof l.enabled === 'boolean' ? l.enabled : true,
            volume: clampVolume(l.volume, DEFAULT_AMBIENT_VOLUME),
            pitchVariation: clampPitch(optionalFiniteNumber(l.pitchVariation)),
            clips,
            clipOrder:
              l.clipOrder === 'random' || l.clipOrder === 'sequential' ? l.clipOrder : 'shuffle',
            minDelaySec,
            maxDelaySec,
            order: finiteNumberOr(l.order, ambientLayers.length),
          })
        }
      }

      if (unlinkedAmbientClipCount > 0) {
        warnings.push(
          isArchiveMode
            ? `Climate "${climateName}" has ${String(unlinkedAmbientClipCount)} ambient clip${unlinkedAmbientClipCount > 1 ? 's' : ''} whose audio files were missing when the backup was created`
            : `Climate "${climateName}" has ${String(unlinkedAmbientClipCount)} ambient clip${unlinkedAmbientClipCount > 1 ? 's' : ''} whose audio files must be re-added (file paths are not portable)`,
        )
      }

      const ambientPresets: AmbientPreset[] = []
      if (cl.ambientPresets !== undefined && !Array.isArray(cl.ambientPresets)) {
        return { success: false, error: 'Invalid file: ambient presets must be a list' }
      }
      if (Array.isArray(cl.ambientPresets)) {
        if (cl.ambientPresets.length > CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate) {
          return {
            success: false,
            error: `Invalid file: too many ambient presets in climate "${climateName}"`,
          }
        }
        const seenPresetNames = new Set<string>()
        for (const rawPreset of cl.ambientPresets) {
          if (!isPlainObject(rawPreset)) {
            return { success: false, error: 'Invalid file: malformed ambient preset entry' }
          }
          if (typeof rawPreset.name !== 'string' || !rawPreset.name.trim()) {
            return { success: false, error: 'Invalid file: ambient preset has no name' }
          }
          const presetName = rawPreset.name.trim()
          if (presetName.length > CAMPAIGN_LIMITS.maxNameLength) {
            return {
              success: false,
              error: `Invalid file: ambient preset name exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
            }
          }
          if (isReservedPresetName(presetName)) {
            return {
              success: false,
              error: 'Invalid file: ambient preset cannot use the reserved name "Default"',
            }
          }
          const nameKey = normalizePresetNameKey(presetName)
          if (seenPresetNames.has(nameKey)) {
            return {
              success: false,
              error: `Invalid file: duplicate ambient preset name "${presetName}" in climate "${climateName}"`,
            }
          }
          seenPresetNames.add(nameKey)

          if (rawPreset.layers !== undefined && !Array.isArray(rawPreset.layers)) {
            return {
              success: false,
              error: 'Invalid file: ambient preset layers must be a list',
            }
          }

          const mappedLayers: Record<string, AmbientLayerPresetSettings> = {}
          if (Array.isArray(rawPreset.layers)) {
            if (rawPreset.layers.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
              return {
                success: false,
                error: 'Invalid file: too many layer overrides in ambient preset',
              }
            }
            for (const rawEntry of rawPreset.layers) {
              if (!isPlainObject(rawEntry)) {
                return {
                  success: false,
                  error: 'Invalid file: malformed ambient preset layer entry',
                }
              }
              const idx = rawEntry.layerIndex
              if (
                typeof idx !== 'number' ||
                !Number.isInteger(idx) ||
                idx < 0 ||
                idx >= ambientLayers.length
              ) {
                continue
              }
              const targetLayer = ambientLayers[idx]
              const minDelaySec = finiteNumberOr(rawEntry.minDelaySec, targetLayer.minDelaySec)
              const rawMaxDelay = finiteNumberOr(rawEntry.maxDelaySec, targetLayer.maxDelaySec)
              mappedLayers[targetLayer.id] = {
                enabled:
                  typeof rawEntry.enabled === 'boolean' ? rawEntry.enabled : targetLayer.enabled,
                volume: clampVolume(rawEntry.volume, targetLayer.volume),
                mode:
                  rawEntry.mode === 'loop' ||
                  rawEntry.mode === 'random' ||
                  rawEntry.mode === 'oneshot' ||
                  rawEntry.mode === 'sequence'
                    ? rawEntry.mode
                    : targetLayer.mode,
                minDelaySec,
                maxDelaySec: Math.max(minDelaySec, rawMaxDelay),
                pitchVariation: clampPitch(
                  optionalFiniteNumber(rawEntry.pitchVariation) ?? targetLayer.pitchVariation,
                ),
                clipOrder:
                  rawEntry.clipOrder === 'shuffle' ||
                  rawEntry.clipOrder === 'random' ||
                  rawEntry.clipOrder === 'sequential'
                    ? rawEntry.clipOrder
                    : targetLayer.clipOrder,
              }
            }
          }

          ambientPresets.push({
            id: crypto.randomUUID(),
            name: presetName,
            layers: mappedLayers,
          })
        }
      }

      climates.push({
        id: crypto.randomUUID(),
        name: climateName,
        ...(typeof cl.remoteLabel === 'string' && cl.remoteLabel.trim()
          ? { remoteLabel: normalizeRemoteLabel(cl.remoteLabel) }
          : {}),
        color: typeof cl.color === 'string' ? cl.color : '#7B93F5',
        icon: typeof cl.icon === 'string' ? cl.icon : 'Swords',
        order: finiteNumberOr(cl.order, climates.length),
        crossfadeDuration: finiteNumberOr(cl.crossfadeDuration, 4),
        ...(cl.musicVolume !== undefined ? { musicVolume: clampVolume(cl.musicVolume, 100) } : {}),
        ...(cl.musicPlaybackMode === 'once'
          ? { musicPlaybackMode: 'once' as const }
          : cl.musicPlaybackMode === 'loop'
            ? { musicPlaybackMode: 'loop' as const }
            : {}),
        ...(cl.musicTrackOrder === 'sequential'
          ? { musicTrackOrder: 'sequential' as const }
          : cl.musicTrackOrder === 'shuffle'
            ? { musicTrackOrder: 'shuffle' as const }
            : {}),
        tracks,
        ...(ambientLayers.length > 0 ? { ambientLayers } : {}),
        ...(ambientPresets.length > 0 ? { ambientPresets } : {}),
      })
    }
  }

  let soundboard: SoundboardSound[] | undefined
  let unlinkedSoundboardCount = 0
  if (Array.isArray(exported.soundboard)) {
    if (exported.soundboard.length > CAMPAIGN_LIMITS.maxSoundboardPerCampaign) {
      return {
        success: false,
        error: `Invalid file: too many soundboard entries (maximum ${String(CAMPAIGN_LIMITS.maxSoundboardPerCampaign)})`,
      }
    }
    totalMediaEntries += exported.soundboard.length
    if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
      return { success: false, error: 'Invalid file: too many media entries' }
    }

    soundboard = []
    for (let order = 0; order < exported.soundboard.length; order += 1) {
      const rawSound = exported.soundboard[order]
      if (!isPlainObject(rawSound)) {
        return { success: false, error: 'Invalid file: malformed soundboard entry' }
      }
      const sound = rawSound
      if (typeof sound.name === 'string' && sound.name.length > CAMPAIGN_LIMITS.maxNameLength) {
        return {
          success: false,
          error: `Invalid file: soundboard name exceeds ${String(CAMPAIGN_LIMITS.maxNameLength)} characters`,
        }
      }
      if (
        typeof sound.icon === 'string' &&
        sound.icon.length > CAMPAIGN_LIMITS.maxShortFieldLength
      ) {
        return { success: false, error: 'Invalid file: soundboard icon value is too long' }
      }
      if (
        typeof sound.iconColor === 'string' &&
        sound.iconColor.length > CAMPAIGN_LIMITS.maxShortFieldLength
      ) {
        return { success: false, error: 'Invalid file: soundboard icon color value is too long' }
      }

      let soundPath = ''
      if (isArchiveMode) {
        if (typeof sound.mediaAssetId === 'string' && sound.mediaAssetId.length > 0) {
          const resolvedPath = options.resolveAssetPath?.(sound.mediaAssetId)
          if (!resolvedPath) {
            return {
              success: false,
              error: `Invalid archive: referenced soundboard asset "${sound.mediaAssetId}" is missing`,
            }
          }
          soundPath = resolvedPath
        } else {
          unlinkedSoundboardCount++
        }
      } else {
        const pathCheck = validateOptionalImportedLocalPath(sound.localFilePath, 'soundboard')
        if (!pathCheck.ok) return { success: false, error: pathCheck.error }
        if (pathCheck.value) {
          soundPath = pathCheck.value
          preservedLocalPathCount++
        } else {
          unlinkedSoundboardCount++
        }
      }

      const normalizedShortcut = normalizeShortcutKey(sound.shortcutKey)
      const shortcutKey =
        normalizedShortcut && !importedShortcutKeys.has(normalizedShortcut)
          ? normalizedShortcut
          : undefined
      if (sound.shortcutKey !== undefined && shortcutKey === undefined) {
        discardedShortcutCount++
      }
      if (shortcutKey) importedShortcutKeys.add(shortcutKey)
      const duckBackground = sound.duckBackground === true
      const legacyDuckLevel = optionalFiniteNumber(sound.duckLevel)
      soundboard.push({
        id: crypto.randomUUID(),
        name: typeof sound.name === 'string' ? sound.name : 'Untitled Sound',
        localFilePath: soundPath,
        volume: clampVolume(sound.volume, DEFAULT_SOUNDBOARD_VOLUME),
        shortcutKey,
        icon: typeof sound.icon === 'string' ? sound.icon : undefined,
        iconColor: typeof sound.iconColor === 'string' ? sound.iconColor : undefined,
        playbackMode:
          sound.playbackMode === 'ignore' ||
          sound.playbackMode === 'stop' ||
          sound.playbackMode === 'multiple' ||
          sound.playbackMode === 'loop'
            ? sound.playbackMode
            : 'restart',
        pitchVariation: clampPitch(optionalFiniteNumber(sound.pitchVariation)),
        ...(duckBackground
          ? {
              duckBackground: true,
              duckMusicLevel: clampDuckLevel(
                optionalFiniteNumber(sound.duckMusicLevel) ?? legacyDuckLevel,
                SOUNDBOARD_DUCKING_DEFAULTS.musicLevel,
              ),
              duckAmbientLevel: clampDuckLevel(
                optionalFiniteNumber(sound.duckAmbientLevel) ?? legacyDuckLevel,
                SOUNDBOARD_DUCKING_DEFAULTS.ambientLevel,
              ),
              duckFadeSec: clampDuckFadeSec(
                optionalFiniteNumber(sound.duckFadeSec),
                SOUNDBOARD_DUCKING_DEFAULTS.fadeSec,
              ),
            }
          : {}),
        duration: optionalFiniteNumber(sound.duration),
        order: finiteNumberOr(sound.order, order),
      })
    }
  }

  const campaign: Campaign = {
    id: options.campaignId ?? crypto.randomUUID(),
    name: exported.name,
    description:
      typeof exported.description === 'string' && exported.description.trim()
        ? exported.description
        : undefined,
    climates,
    soundboard,
    createdAt: timestamp,
    updatedAt: timestamp,
  }

  // Final single-campaign invariant check using the shared persistence validator
  // so no accepted import can subsequently fail persistence validation.
  const singleCheck = validateSingleCampaign(campaign)
  if (!singleCheck.ok) {
    return { success: false, error: `Invalid file: ${singleCheck.error}` }
  }

  if (options.existingCampaigns) {
    const aggregateCheck = validateCampaignImportAgainstLibrary(options.existingCampaigns, campaign)
    if (!aggregateCheck.ok) {
      return { success: false, error: aggregateCheck.error }
    }
  }

  if (unlinkedSoundboardCount > 0) {
    warnings.push(
      isArchiveMode
        ? `This campaign has ${String(unlinkedSoundboardCount)} soundboard audio file${unlinkedSoundboardCount > 1 ? 's' : ''} that were missing when the backup was created`
        : `This campaign has ${String(unlinkedSoundboardCount)} soundboard audio file${unlinkedSoundboardCount > 1 ? 's' : ''} that must be re-added (file paths are not portable)`,
    )
  }
  if (discardedShortcutCount > 0) {
    warnings.push(
      `${String(discardedShortcutCount)} invalid or duplicate soundboard shortcut${discardedShortcutCount > 1 ? 's were' : ' was'} removed`,
    )
  }

  return { success: true, campaign, warnings, preservedLocalPathCount }
}

export function deserializeCampaignFromImport(
  raw: string,
  existingCampaigns?: Campaign[],
): ImportResult {
  if (typeof raw !== 'string') {
    return { success: false, error: 'Invalid file format' }
  }
  if (raw.length > MAX_IMPORT_CHARS) {
    return { success: false, error: 'Import file is too large' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { success: false, error: 'Invalid JSON file' }
  }

  const budgetError = assertJsonSerializable(
    parsed,
    new WeakSet(),
    0,
    createValidationBudget(MAX_IMPORT_CHARS),
  )
  if (budgetError) {
    return { success: false, error: `Invalid file: ${budgetError}` }
  }

  if (!isPlainObject(parsed)) {
    return { success: false, error: 'Invalid file format' }
  }

  // Validate envelope
  if (!isPlainObject(parsed.ambora)) {
    return { success: false, error: 'Not an Ambora export file (missing envelope)' }
  }

  const envelope = parsed.ambora
  if (typeof envelope.version !== 'number') {
    return { success: false, error: 'Not an Ambora export file (missing version)' }
  }

  if (!Number.isInteger(envelope.version) || envelope.version < 1) {
    return { success: false, error: 'Not an Ambora export file (unsupported version)' }
  }

  if (envelope.version > AMBORA_FILE_VERSION) {
    return {
      success: false,
      error: `This file was created with a newer version of Ambora (v${String(envelope.version)}). Please update the app to import it.`,
    }
  }

  // Validate campaign data
  if (!isPlainObject(parsed.campaign)) {
    return { success: false, error: 'Invalid file: missing campaign data' }
  }

  return deserializeExportedCampaign(parsed.campaign, { existingCampaigns })
}
