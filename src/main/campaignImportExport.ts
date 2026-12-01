import { closeSync, constants as fsConstants, fstatSync, openSync, readSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import type {
  AmbientClipOrder,
  AmbientMode,
  AudioPathCheckEntry,
  MusicPlaybackMode,
  MusicTrackOrder,
} from '../shared/types'
import { AMBORA_FILE_VERSION } from '../shared/exportTypes'
import { isReservedPresetName, normalizePresetNameKey } from '../shared/ambientPresets'
import {
  CAMPAIGN_LIMITS,
  VALID_AMBIENT_CLIP_ORDERS,
  VALID_AMBIENT_MODES,
  VALID_MUSIC_PLAYBACK_MODES,
  VALID_MUSIC_TRACK_ORDERS,
  VALID_SOUNDBOARD_MODES,
  VALID_TRACK_SOURCES,
  assertJsonSerializable,
  createValidationBudget,
  isPlainObject,
} from '../shared/campaignValidation'
import { validateLocalAudioPath } from './localAudioPath'

/**
 * Maximum `.ambora` campaign export/import size (8 MiB UTF-8).
 *
 * A single very large campaign (e.g. 200 climates × 100 tracks = 20,000 tracks)
 * serializes to ~5 MiB pretty-printed JSON. 8 MiB provides comfortable headroom
 * for extreme single-campaign libraries while preventing multi-hundred-MB OOM
 * reads or disk floods.
 */
export const MAX_CAMPAIGN_TRANSFER_BYTES = 8 * 1024 * 1024

const MAX_SUGGESTED_STEM_LENGTH = 100
const DEFAULT_EXPORT_STEM = 'campaign'

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/g
const PROHIBITED_FILENAME_CHAR_RE = /[<>:"/\\|?*]/g
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])$/i

function isBoundedString(value: unknown, maxLength: number, allowEmpty = true): value is string {
  if (typeof value !== 'string') return false
  if (!allowEmpty && value.trim().length === 0) return false
  return value.length <= maxLength
}

function isOptionalBoundedString(value: unknown, maxLength: number): boolean {
  return value === undefined || isBoundedString(value, maxLength, true)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value)
}

/**
 * Sanitize a renderer-supplied export filename suggestion into a safe basename
 * ending in `.ambora`. Never returns directory components, traversal tokens,
 * prohibited OS characters, or reserved Windows device names.
 *
 * The OS save dialog still lets the user select any actual target directory.
 */
export function sanitizeExportFilename(rawSuggestedName: unknown): string {
  if (typeof rawSuggestedName !== 'string') {
    return `${DEFAULT_EXPORT_STEM}.ambora`
  }

  // Extract only the final segment if any path separator was supplied.
  const withoutDirs = rawSuggestedName.split(/[\\/]/).pop() ?? ''

  // Strip control characters and prohibited Windows/POSIX filename characters.
  let cleaned = withoutDirs
    .replace(CONTROL_CHAR_RE, '')
    .replace(PROHIBITED_FILENAME_CHAR_RE, '')
    .trim()

  // Strip optional trailing `.ambora` (case-insensitive) so we validate the stem cleanly.
  if (cleaned.toLowerCase().endsWith('.ambora')) {
    cleaned = cleaned.slice(0, -'.ambora'.length)
  }

  // Collapse traversal dots and strip leading/trailing dots and spaces.
  cleaned = cleaned
    .replace(/\.{2,}/g, '.')
    .replace(/^[ .]+|[ .]+$/g, '')
    .slice(0, MAX_SUGGESTED_STEM_LENGTH)
    .replace(/[ .]+$/g, '')

  const stemBase = cleaned.split('.')[0] ?? ''
  if (!cleaned || WINDOWS_RESERVED_DEVICE_RE.test(stemBase)) {
    return `${DEFAULT_EXPORT_STEM}.ambora`
  }

  return `${cleaned}.ambora`
}

/**
 * Sanitize a renderer-supplied archive filename suggestion into a safe basename
 * ending in `.ambora.zip`.
 */
export function sanitizeArchiveFilename(rawSuggestedName: unknown): string {
  const base = sanitizeExportFilename(rawSuggestedName)
  return `${base}.zip`
}

export type ExportPayloadValidationResult =
  | { ok: true; json: string }
  | { ok: false; error: string }

export function validateExportedCampaignStructure(
  campaign: Record<string, unknown>,
): string | null {
  if (!isBoundedString(campaign.name, CAMPAIGN_LIMITS.maxNameLength, false)) {
    return 'Export payload campaign has an invalid name'
  }
  if (!isOptionalBoundedString(campaign.description, CAMPAIGN_LIMITS.maxDescriptionLength)) {
    return 'Export payload campaign description is invalid'
  }
  if (!Array.isArray(campaign.climates)) {
    return 'Export payload climates must be an array'
  }
  if (campaign.climates.length > CAMPAIGN_LIMITS.maxClimatesPerCampaign) {
    return 'Export payload exceeds maximum climates count'
  }

  let totalMediaEntries = 0

  for (let ci = 0; ci < campaign.climates.length; ci += 1) {
    const climate = campaign.climates[ci]
    if (!isPlainObject(climate)) {
      return `Export payload climate[${ci}] must be an object`
    }
    if (!isBoundedString(climate.name, CAMPAIGN_LIMITS.maxNameLength)) {
      return `Export payload climate[${ci}].name is invalid`
    }
    if (!isOptionalBoundedString(climate.remoteLabel, CAMPAIGN_LIMITS.maxShortFieldLength)) {
      return `Export payload climate[${ci}].remoteLabel is invalid`
    }
    if (!isBoundedString(climate.color, CAMPAIGN_LIMITS.maxShortFieldLength)) {
      return `Export payload climate[${ci}].color is invalid`
    }
    if (!isBoundedString(climate.icon, CAMPAIGN_LIMITS.maxShortFieldLength)) {
      return `Export payload climate[${ci}].icon is invalid`
    }
    if (!isFiniteNumber(climate.order)) {
      return `Export payload climate[${ci}].order is invalid`
    }
    if (!isFiniteNumber(climate.crossfadeDuration)) {
      return `Export payload climate[${ci}].crossfadeDuration is invalid`
    }
    if (!isOptionalFiniteNumber(climate.musicVolume)) {
      return `Export payload climate[${ci}].musicVolume is invalid`
    }
    if (
      climate.musicPlaybackMode !== undefined &&
      (typeof climate.musicPlaybackMode !== 'string' ||
        !VALID_MUSIC_PLAYBACK_MODES.has(climate.musicPlaybackMode as MusicPlaybackMode))
    ) {
      return `Export payload climate[${ci}].musicPlaybackMode is invalid`
    }
    if (
      climate.musicTrackOrder !== undefined &&
      (typeof climate.musicTrackOrder !== 'string' ||
        !VALID_MUSIC_TRACK_ORDERS.has(climate.musicTrackOrder as MusicTrackOrder))
    ) {
      return `Export payload climate[${ci}].musicTrackOrder is invalid`
    }
    if (!Array.isArray(climate.tracks)) {
      return `Export payload climate[${ci}].tracks must be an array`
    }
    if (climate.tracks.length > CAMPAIGN_LIMITS.maxTracksPerClimate) {
      return `Export payload climate[${ci}].tracks exceeds maximum count`
    }
    totalMediaEntries += climate.tracks.length
    if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
      return 'Export payload exceeds maximum total media entries'
    }

    for (let ti = 0; ti < climate.tracks.length; ti += 1) {
      const track = climate.tracks[ti]
      if (!isPlainObject(track)) {
        return `Export payload climate[${ci}].tracks[${ti}] must be an object`
      }
      if (!isBoundedString(track.title, CAMPAIGN_LIMITS.maxNameLength)) {
        return `Export payload climate[${ci}].tracks[${ti}].title is invalid`
      }
      if (
        typeof track.source !== 'string' ||
        !VALID_TRACK_SOURCES.has(track.source as 'youtube' | 'local')
      ) {
        return `Export payload climate[${ci}].tracks[${ti}].source is invalid`
      }
      if (!isOptionalBoundedString(track.youtubeVideoId, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload climate[${ci}].tracks[${ti}].youtubeVideoId is invalid`
      }
      if (!isOptionalBoundedString(track.youtubeUrl, CAMPAIGN_LIMITS.maxPathOrUrlLength)) {
        return `Export payload climate[${ci}].tracks[${ti}].youtubeUrl is invalid`
      }
      if (
        track.localFilePath !== undefined &&
        (!isBoundedString(track.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength) ||
          CONTROL_CHAR_RE.test(track.localFilePath))
      ) {
        return `Export payload climate[${ci}].tracks[${ti}].localFilePath is invalid`
      }
      if (!isOptionalBoundedString(track.mediaAssetId, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload climate[${ci}].tracks[${ti}].mediaAssetId is invalid`
      }
      if (!isOptionalFiniteNumber(track.duration)) {
        return `Export payload climate[${ci}].tracks[${ti}].duration is invalid`
      }
      if (track.enabled !== undefined && typeof track.enabled !== 'boolean') {
        return `Export payload climate[${ci}].tracks[${ti}].enabled is invalid`
      }
      if (!isFiniteNumber(track.order)) {
        return `Export payload climate[${ci}].tracks[${ti}].order is invalid`
      }
    }

    if (climate.ambientLayers !== undefined) {
      if (!Array.isArray(climate.ambientLayers)) {
        return `Export payload climate[${ci}].ambientLayers must be an array`
      }
      if (climate.ambientLayers.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
        return `Export payload climate[${ci}].ambientLayers exceeds maximum count`
      }

      for (let li = 0; li < climate.ambientLayers.length; li += 1) {
        const layer = climate.ambientLayers[li]
        if (!isPlainObject(layer)) {
          return `Export payload climate[${ci}].ambientLayers[${li}] must be an object`
        }
        if (!isBoundedString(layer.name, CAMPAIGN_LIMITS.maxNameLength)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].name is invalid`
        }
        if (typeof layer.mode !== 'string' || !VALID_AMBIENT_MODES.has(layer.mode as AmbientMode)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].mode is invalid`
        }
        if (typeof layer.enabled !== 'boolean') {
          return `Export payload climate[${ci}].ambientLayers[${li}].enabled is invalid`
        }
        if (!isFiniteNumber(layer.volume)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].volume is invalid`
        }
        if (!isOptionalFiniteNumber(layer.pitchVariation)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].pitchVariation is invalid`
        }
        if (
          typeof layer.clipOrder !== 'string' ||
          !VALID_AMBIENT_CLIP_ORDERS.has(layer.clipOrder as AmbientClipOrder)
        ) {
          return `Export payload climate[${ci}].ambientLayers[${li}].clipOrder is invalid`
        }
        if (!isFiniteNumber(layer.minDelaySec) || !isFiniteNumber(layer.maxDelaySec)) {
          return `Export payload climate[${ci}].ambientLayers[${li}] delay bounds are invalid`
        }
        if (!isFiniteNumber(layer.order)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].order is invalid`
        }
        if (!Array.isArray(layer.clips)) {
          return `Export payload climate[${ci}].ambientLayers[${li}].clips must be an array`
        }
        if (layer.clips.length > CAMPAIGN_LIMITS.maxClipsPerAmbientLayer) {
          return `Export payload climate[${ci}].ambientLayers[${li}].clips exceeds maximum count`
        }
        totalMediaEntries += layer.clips.length
        if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
          return 'Export payload exceeds maximum total media entries'
        }

        for (let cli = 0; cli < layer.clips.length; cli += 1) {
          const clip = layer.clips[cli]
          if (!isPlainObject(clip)) {
            return `Export payload ambient clip[${cli}] must be an object`
          }
          if (!isBoundedString(clip.title, CAMPAIGN_LIMITS.maxNameLength)) {
            return `Export payload ambient clip[${cli}].title is invalid`
          }
          if (
            clip.localFilePath !== undefined &&
            (!isBoundedString(clip.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength) ||
              CONTROL_CHAR_RE.test(clip.localFilePath))
          ) {
            return `Export payload ambient clip[${cli}].localFilePath is invalid`
          }
          if (!isOptionalBoundedString(clip.mediaAssetId, CAMPAIGN_LIMITS.maxShortFieldLength)) {
            return `Export payload ambient clip[${cli}].mediaAssetId is invalid`
          }
          if (!isOptionalFiniteNumber(clip.duration)) {
            return `Export payload ambient clip[${cli}].duration is invalid`
          }
          if (!isFiniteNumber(clip.order)) {
            return `Export payload ambient clip[${cli}].order is invalid`
          }
        }
      }
    }

    if (climate.ambientPresets !== undefined) {
      if (!Array.isArray(climate.ambientPresets)) {
        return `Export payload climate[${ci}].ambientPresets must be an array`
      }
      if (climate.ambientPresets.length > CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate) {
        return `Export payload climate[${ci}].ambientPresets exceeds maximum count`
      }
      const seenPresetNames = new Set<string>()
      const layerCount = Array.isArray(climate.ambientLayers) ? climate.ambientLayers.length : 0

      for (let pi = 0; pi < climate.ambientPresets.length; pi += 1) {
        const preset = climate.ambientPresets[pi]
        if (!isPlainObject(preset)) {
          return `Export payload climate[${ci}].ambientPresets[${pi}] must be an object`
        }
        if (!isBoundedString(preset.name, CAMPAIGN_LIMITS.maxNameLength, false)) {
          return `Export payload climate[${ci}].ambientPresets[${pi}].name is invalid`
        }
        if (isReservedPresetName(preset.name)) {
          return `Export payload climate[${ci}].ambientPresets[${pi}].name cannot be "Default"`
        }
        const nameKey = normalizePresetNameKey(preset.name)
        if (seenPresetNames.has(nameKey)) {
          return `Export payload climate[${ci}].ambientPresets[${pi}].name is duplicated`
        }
        seenPresetNames.add(nameKey)

        if (!Array.isArray(preset.layers)) {
          return `Export payload climate[${ci}].ambientPresets[${pi}].layers must be an array`
        }
        if (preset.layers.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
          return `Export payload climate[${ci}].ambientPresets[${pi}].layers exceeds maximum count`
        }
        for (let pli = 0; pli < preset.layers.length; pli += 1) {
          const entry = preset.layers[pli]
          if (!isPlainObject(entry)) {
            return `Export payload ambient preset layer[${pli}] must be an object`
          }
          if (
            typeof entry.layerIndex !== 'number' ||
            !Number.isInteger(entry.layerIndex) ||
            entry.layerIndex < 0 ||
            entry.layerIndex >= layerCount
          ) {
            return `Export payload ambient preset layer[${pli}].layerIndex is invalid`
          }
          if (typeof entry.enabled !== 'boolean') {
            return `Export payload ambient preset layer[${pli}].enabled is invalid`
          }
          if (!isFiniteNumber(entry.volume)) {
            return `Export payload ambient preset layer[${pli}].volume is invalid`
          }
          if (
            typeof entry.mode !== 'string' ||
            !VALID_AMBIENT_MODES.has(entry.mode as AmbientMode)
          ) {
            return `Export payload ambient preset layer[${pli}].mode is invalid`
          }
          if (!isFiniteNumber(entry.minDelaySec) || !isFiniteNumber(entry.maxDelaySec)) {
            return `Export payload ambient preset layer[${pli}] delay bounds are invalid`
          }
          if (!isOptionalFiniteNumber(entry.pitchVariation)) {
            return `Export payload ambient preset layer[${pli}].pitchVariation is invalid`
          }
          if (
            typeof entry.clipOrder !== 'string' ||
            !VALID_AMBIENT_CLIP_ORDERS.has(entry.clipOrder as AmbientClipOrder)
          ) {
            return `Export payload ambient preset layer[${pli}].clipOrder is invalid`
          }
        }
      }
    }
  }

  if (campaign.soundboard !== undefined) {
    if (!Array.isArray(campaign.soundboard)) {
      return 'Export payload soundboard must be an array'
    }
    if (campaign.soundboard.length > CAMPAIGN_LIMITS.maxSoundboardPerCampaign) {
      return 'Export payload soundboard exceeds maximum count'
    }
    totalMediaEntries += campaign.soundboard.length
    if (totalMediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
      return 'Export payload exceeds maximum total media entries'
    }

    for (let si = 0; si < campaign.soundboard.length; si += 1) {
      const sound = campaign.soundboard[si]
      if (!isPlainObject(sound)) {
        return `Export payload soundboard[${si}] must be an object`
      }
      if (!isBoundedString(sound.name, CAMPAIGN_LIMITS.maxNameLength)) {
        return `Export payload soundboard[${si}].name is invalid`
      }
      if (
        sound.localFilePath !== undefined &&
        (!isBoundedString(sound.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength) ||
          CONTROL_CHAR_RE.test(sound.localFilePath))
      ) {
        return `Export payload soundboard[${si}].localFilePath is invalid`
      }
      if (!isOptionalBoundedString(sound.mediaAssetId, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload soundboard[${si}].mediaAssetId is invalid`
      }
      if (!isFiniteNumber(sound.volume)) {
        return `Export payload soundboard[${si}].volume is invalid`
      }
      if (!isOptionalBoundedString(sound.shortcutKey, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload soundboard[${si}].shortcutKey is invalid`
      }
      if (!isOptionalBoundedString(sound.icon, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload soundboard[${si}].icon is invalid`
      }
      if (!isOptionalBoundedString(sound.iconColor, CAMPAIGN_LIMITS.maxShortFieldLength)) {
        return `Export payload soundboard[${si}].iconColor is invalid`
      }
      if (
        typeof sound.playbackMode !== 'string' ||
        !VALID_SOUNDBOARD_MODES.has(
          sound.playbackMode as 'ignore' | 'stop' | 'restart' | 'multiple' | 'loop',
        )
      ) {
        return `Export payload soundboard[${si}].playbackMode is invalid`
      }
      if (!isOptionalFiniteNumber(sound.pitchVariation)) {
        return `Export payload soundboard[${si}].pitchVariation is invalid`
      }
      if (sound.duckBackground !== undefined && typeof sound.duckBackground !== 'boolean') {
        return `Export payload soundboard[${si}].duckBackground is invalid`
      }
      if (!isOptionalFiniteNumber(sound.duckMusicLevel)) {
        return `Export payload soundboard[${si}].duckMusicLevel is invalid`
      }
      if (!isOptionalFiniteNumber(sound.duckAmbientLevel)) {
        return `Export payload soundboard[${si}].duckAmbientLevel is invalid`
      }
      if (!isOptionalFiniteNumber(sound.duckFadeSec)) {
        return `Export payload soundboard[${si}].duckFadeSec is invalid`
      }
      if (!isOptionalFiniteNumber(sound.duration)) {
        return `Export payload soundboard[${si}].duration is invalid`
      }
      if (!isFiniteNumber(sound.order)) {
        return `Export payload soundboard[${si}].order is invalid`
      }
    }
  }

  return null
}

/**
 * Validate a serialized `.ambora` export payload — including nested climates,
 * tracks, ambient layers, clips, and soundboard structures — before presenting
 * the save dialog or writing to disk.
 */
export function validateCampaignExportPayload(rawJson: unknown): ExportPayloadValidationResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: 'Export payload must be a non-empty JSON string' }
  }

  const byteLength = Buffer.byteLength(rawJson, 'utf8')
  if (byteLength > MAX_CAMPAIGN_TRANSFER_BYTES) {
    return {
      ok: false,
      error: `Export payload exceeds maximum size (${Math.round(MAX_CAMPAIGN_TRANSFER_BYTES / (1024 * 1024))} MB)`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: 'Export payload is not valid JSON' }
  }

  const budgetError = assertJsonSerializable(
    parsed,
    new WeakSet(),
    0,
    createValidationBudget(MAX_CAMPAIGN_TRANSFER_BYTES),
  )
  if (budgetError) {
    return { ok: false, error: budgetError }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Export payload must be a JSON object' }
  }
  if (!isPlainObject(parsed.ambora)) {
    return { ok: false, error: 'Export payload is missing Ambora envelope' }
  }
  const version = parsed.ambora.version
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > AMBORA_FILE_VERSION
  ) {
    return { ok: false, error: 'Export payload has an invalid Ambora version' }
  }
  if (!isOptionalBoundedString(parsed.ambora.exportedAt, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return { ok: false, error: 'Export payload has an invalid exportedAt timestamp' }
  }
  if (!isOptionalBoundedString(parsed.ambora.appVersion, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return { ok: false, error: 'Export payload has an invalid appVersion' }
  }
  if (
    parsed.ambora.preserveLocalPaths !== undefined &&
    typeof parsed.ambora.preserveLocalPaths !== 'boolean'
  ) {
    return { ok: false, error: 'Export payload has an invalid preserveLocalPaths flag' }
  }
  if (!isPlainObject(parsed.campaign)) {
    return { ok: false, error: 'Export payload is missing campaign data' }
  }

  const structureError = validateExportedCampaignStructure(parsed.campaign)
  if (structureError) {
    return { ok: false, error: structureError }
  }

  return { ok: true, json: rawJson }
}

/**
 * Safely read a user-selected `.ambora` import file as a regular file with a
 * strict bounded byte limit before loading its contents into memory.
 */
export function readBoundedImportFile(
  filePath: string,
  maxBytes: number = MAX_CAMPAIGN_TRANSFER_BYTES,
): string {
  const fd = openSync(filePath, 'r')
  try {
    const stats = fstatSync(fd)
    if (!stats.isFile()) {
      throw new Error('Selected import file is not a regular file')
    }
    if (stats.size > maxBytes) {
      throw new Error(
        `Import file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`,
      )
    }

    // Read in bounded chunks up to maxBytes + 1 so a concurrently growing file
    // cannot exhaust memory.
    const chunks: Buffer[] = []
    let totalRead = 0
    const chunkSize = 64 * 1024

    while (true) {
      const remainingAllowance = maxBytes + 1 - totalRead
      const toRead = Math.min(chunkSize, remainingAllowance)
      const buf = Buffer.allocUnsafe(toRead)
      const bytesRead = readSync(fd, buf, 0, toRead, null)
      if (bytesRead === 0) break
      totalRead += bytesRead
      if (totalRead > maxBytes) {
        throw new Error(
          `Import file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`,
        )
      }
      chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead))
    }

    return Buffer.concat(chunks, totalRead).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const MAX_AUDIO_PATH_CHECKS = 10_000

/**
 * Check whether a bounded batch of candidate local audio file paths exist as
 * readable regular files on disk.
 *
 * Security: every path is validated via `validateLocalAudioPath()` BEFORE any
 * filesystem `stat()` or `access()` call, preventing non-audio file probing or
 * UNC/device access.
 */
export async function checkLocalAudioPaths(
  rawPaths: unknown,
  platform: NodeJS.Platform = process.platform,
): Promise<Record<string, AudioPathCheckEntry>> {
  if (!Array.isArray(rawPaths)) {
    throw new Error('Paths payload must be an array')
  }
  if (rawPaths.length > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
    throw new Error('Too many paths requested')
  }

  const uniquePaths: string[] = []
  const seen = new Set<string>()
  for (const item of rawPaths) {
    if (typeof item !== 'string') continue
    if (seen.has(item)) continue
    seen.add(item)
    uniquePaths.push(item)
    if (uniquePaths.length > MAX_AUDIO_PATH_CHECKS) {
      throw new Error('Too many unique paths requested')
    }
  }

  const results: Record<string, AudioPathCheckEntry> = {}
  for (const rawPath of uniquePaths) {
    const validated = validateLocalAudioPath(rawPath, platform)
    if (!validated.ok) {
      results[rawPath] = { exists: false, reason: validated.reason }
      continue
    }
    try {
      const stats = await stat(validated.filePath)
      if (!stats.isFile()) {
        results[rawPath] = { exists: false, reason: 'Path is not a file' }
        continue
      }
      await access(validated.filePath, fsConstants.R_OK)
      results[rawPath] = { exists: true }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      const reason =
        code === 'ENOENT'
          ? 'File not found'
          : code === 'EACCES' || code === 'EPERM'
            ? 'Permission denied'
            : 'File cannot be accessed'
      results[rawPath] = { exists: false, reason }
    }
  }
  return results
}
