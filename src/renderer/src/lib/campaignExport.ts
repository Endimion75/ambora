import type {
  AmbientClip,
  AmbientLayer,
  AmbientLayerPresetSettings,
  AmbientPreset,
  Campaign,
  Climate,
  SoundboardSound,
  Track,
} from '@/lib/types'
import type {
  AmboraExportFile,
  ExportedAmbientClip,
  ExportedAmbientLayer,
  ExportedAmbientPreset,
  ExportedAmbientPresetLayer,
  ExportedCampaign,
  ExportedClimate,
  ExportedTrack,
  ExportedSoundboardSound,
} from '../../../shared/exportTypes'
import { AMBORA_FILE_VERSION } from '../../../shared/exportTypes'
import { isReservedPresetName, normalizePresetNameKey } from '../../../shared/ambientPresets'
import {
  CAMPAIGN_LIMITS,
  assertJsonSerializable,
  createValidationBudget,
  isPlainObject,
  validateCampaignsForPersistence,
  validateSingleCampaign,
} from '../../../shared/campaignValidation'
import { AMBIENT_DEFAULTS, SOUNDBOARD_DEFAULTS } from '@/lib/constants'
import { clampPitchVariation } from '@/audio/playbackVariation'
import { normalizeRemoteLabel } from '../../../shared/remoteLabel'

const MAX_IMPORT_CHARS = 8 * 1024 * 1024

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

function exportTrack(track: Track): ExportedTrack {
  const exported: ExportedTrack = {
    title: track.title,
    source: track.source,
    order: track.order,
  }
  if (track.youtubeVideoId) exported.youtubeVideoId = track.youtubeVideoId
  if (track.youtubeUrl) exported.youtubeUrl = track.youtubeUrl
  if (track.duration !== undefined) exported.duration = track.duration
  if (track.enabled !== undefined) exported.enabled = track.enabled
  return exported
}

function exportAmbientLayer(layer: AmbientLayer): ExportedAmbientLayer {
  return {
    name: layer.name,
    mode: layer.mode,
    enabled: layer.enabled,
    volume: layer.volume,
    pitchVariation: clampPitchVariation(layer.pitchVariation),
    clipOrder: layer.clipOrder,
    minDelaySec: layer.minDelaySec,
    maxDelaySec: layer.maxDelaySec,
    order: layer.order,
    // Titles only — the paths are machine-specific. The importing GM re-points
    // each clip at their own copy of the file.
    clips: layer.clips.map((clip) => {
      const exported: ExportedAmbientClip = { title: clip.title, order: clip.order }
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
        pitchVariation: clampPitchVariation(settings.pitchVariation),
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

function exportClimate(climate: Climate): ExportedClimate {
  const exported: ExportedClimate = {
    name: climate.name,
    color: climate.color,
    icon: climate.icon,
    order: climate.order,
    crossfadeDuration: climate.crossfadeDuration,
    tracks: climate.tracks.map(exportTrack),
  }
  if (climate.remoteLabel) exported.remoteLabel = climate.remoteLabel
  if (climate.musicVolume !== undefined) exported.musicVolume = climate.musicVolume
  const layers = climate.ambientLayers ?? []
  if (layers.length > 0) {
    exported.ambientLayers = layers.map(exportAmbientLayer)
  }
  const presets = climate.ambientPresets ?? []
  if (presets.length > 0) {
    exported.ambientPresets = exportAmbientPresets(presets, layers)
  }
  return exported
}

function exportCampaign(campaign: Campaign): ExportedCampaign {
  const exported: ExportedCampaign = {
    name: campaign.name,
    climates: campaign.climates.map(exportClimate),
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
      if (sound.shortcutKey) result.shortcutKey = sound.shortcutKey
      if (sound.icon) result.icon = sound.icon
      if (sound.iconColor) result.iconColor = sound.iconColor
      result.pitchVariation = clampPitchVariation(sound.pitchVariation)
      if (sound.duration !== undefined) result.duration = sound.duration
      return result
    })
  }
  return exported
}

export function serializeCampaignForExport(campaign: Campaign, appVersion: string): string {
  const file: AmboraExportFile = {
    ambora: {
      version: AMBORA_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      appVersion,
    },
    campaign: exportCampaign(campaign),
  }
  return JSON.stringify(file, null, 2)
}

interface ImportSuccess {
  success: true
  campaign: Campaign
  warnings: string[]
}

interface ImportFailure {
  success: false
  error: string
}

export type ImportResult = ImportSuccess | ImportFailure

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

  const exported = parsed.campaign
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
      let localTrackCount = 0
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

          if (track.source === 'local') localTrackCount++

          tracks.push(track)
        }
      }

      if (localTrackCount > 0) {
        warnings.push(
          `Climate "${climateName}" has ${String(localTrackCount)} local track${localTrackCount > 1 ? 's' : ''} that cannot be imported (file paths are not portable)`,
        )
      }

      const ambientLayers: AmbientLayer[] = []
      let ambientClipCount = 0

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

              const clip: AmbientClip = {
                id: crypto.randomUUID(),
                title: typeof c.title === 'string' ? c.title : 'Untitled Clip',
                // Placeholder: the file lives on the exporting machine. The clip
                // is kept so the layer's shape survives and the UI can show the
                // GM exactly which files to re-point.
                localFilePath: '',
                order: finiteNumberOr(c.order, clips.length),
              }
              const clipDuration = optionalFiniteNumber(c.duration)
              if (clipDuration !== undefined) clip.duration = clipDuration
              clips.push(clip)
            }
          }
          ambientClipCount += clips.length

          const minDelaySec = finiteNumberOr(l.minDelaySec, AMBIENT_DEFAULTS.minDelaySec)
          const maxDelaySec = finiteNumberOr(l.maxDelaySec, AMBIENT_DEFAULTS.maxDelaySec)

          ambientLayers.push({
            id: crypto.randomUUID(),
            name: typeof l.name === 'string' ? l.name : 'Untitled Layer',
            mode:
              l.mode === 'random' || l.mode === 'oneshot' || l.mode === 'sequence'
                ? l.mode
                : 'loop',
            enabled: typeof l.enabled === 'boolean' ? l.enabled : true,
            volume: clampVolume(l.volume, AMBIENT_DEFAULTS.volume),
            pitchVariation: clampPitchVariation(optionalFiniteNumber(l.pitchVariation)),
            clips,
            clipOrder:
              l.clipOrder === 'random' || l.clipOrder === 'sequential' ? l.clipOrder : 'shuffle',
            minDelaySec,
            maxDelaySec,
            order: finiteNumberOr(l.order, ambientLayers.length),
          })
        }
      }

      if (ambientClipCount > 0) {
        warnings.push(
          `Climate "${climateName}" has ${String(ambientClipCount)} ambient clip${ambientClipCount > 1 ? 's' : ''} whose audio files must be re-added (file paths are not portable)`,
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
                pitchVariation: clampPitchVariation(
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
        tracks,
        ...(ambientLayers.length > 0 ? { ambientLayers } : {}),
        ...(ambientPresets.length > 0 ? { ambientPresets } : {}),
      })
    }
  }

  let soundboard: SoundboardSound[] | undefined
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

      const normalizedShortcut = normalizeShortcutKey(sound.shortcutKey)
      const shortcutKey =
        normalizedShortcut && !importedShortcutKeys.has(normalizedShortcut)
          ? normalizedShortcut
          : undefined
      if (sound.shortcutKey !== undefined && shortcutKey === undefined) {
        discardedShortcutCount++
      }
      if (shortcutKey) importedShortcutKeys.add(shortcutKey)
      soundboard.push({
        id: crypto.randomUUID(),
        name: typeof sound.name === 'string' ? sound.name : 'Untitled Sound',
        // Paths are machine-specific. Keep the row and its assignment so
        // the user can see what needs to be re-added on this computer.
        localFilePath: '',
        volume: clampVolume(sound.volume, SOUNDBOARD_DEFAULTS.volume),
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
        pitchVariation: clampPitchVariation(optionalFiniteNumber(sound.pitchVariation)),
        duration: optionalFiniteNumber(sound.duration),
        order: finiteNumberOr(sound.order, order),
      })
    }
  }

  const campaign: Campaign = {
    id: crypto.randomUUID(),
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

  if (existingCampaigns) {
    const aggregateCheck = validateCampaignImportAgainstLibrary(existingCampaigns, campaign)
    if (!aggregateCheck.ok) {
      return { success: false, error: aggregateCheck.error }
    }
  }

  if (campaign.soundboard?.length) {
    warnings.push(
      `This campaign has ${String(campaign.soundboard.length)} soundboard audio file${campaign.soundboard.length > 1 ? 's' : ''} that must be re-added (file paths are not portable)`,
    )
  }
  if (discardedShortcutCount > 0) {
    warnings.push(
      `${String(discardedShortcutCount)} invalid or duplicate soundboard shortcut${discardedShortcutCount > 1 ? 's were' : ' was'} removed`,
    )
  }

  return { success: true, campaign, warnings }
}
