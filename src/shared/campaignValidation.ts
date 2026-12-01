import type {
  AmbientClip,
  AmbientClipOrder,
  AmbientLayer,
  AmbientMode,
  Campaign,
  Climate,
  MusicPlaybackMode,
  MusicTrackOrder,
  SoundboardPlaybackMode,
  SoundboardSound,
  Track,
} from './types'
import { isReservedPresetName, normalizePresetNameKey } from './ambientPresets'

/**
 * Shared justified persistence & structural limits for campaign data across
 * import, export, and main-process persistence.
 *
 * Synthetic sizing baseline (pretty-printed `JSON.stringify(value, null, 2)`):
 * - Typical local/YouTube `Track`: ~260 bytes
 * - Typical `AmbientClip`: ~220 bytes
 * - Typical `SoundboardSound`: ~340 bytes
 * - A large RPG audio library (10 campaigns × 20 climates × 50 tracks = 10,000 tracks,
 *   plus 12,000 ambient clips and 1,000 soundboard items) serializes to ~5.6 MiB.
 *
 * A 16 MiB cap gives ~3× headroom above that extreme library (~50,000+ total
 * media entries) while preventing pathological IPC/memory/disk exhaustion.
 */
export const CAMPAIGN_LIMITS = {
  maxPersistBytes: 16 * 1024 * 1024,
  maxCampaigns: 200,
  maxClimatesPerCampaign: 200,
  maxTracksPerClimate: 2_000,
  maxAmbientLayersPerClimate: 64,
  maxAmbientPresetsPerClimate: 64,
  maxClipsPerAmbientLayer: 1_000,
  maxSoundboardPerCampaign: 500,
  maxTotalMediaEntries: 50_000,
  maxIdLength: 128,
  maxNameLength: 512,
  maxDescriptionLength: 10_000,
  maxShortFieldLength: 128,
  maxPathOrUrlLength: 4096,
  maxNestingDepth: 16,
  /**
   * Incremental traversal guards applied before expensive serialization so
   * unknown-field floods or giant nested graphs fail fast in O(budget) time.
   */
  maxKeysPerObject: 64,
  maxVisitedNodes: 600_000,
} as const

export const VALID_TRACK_SOURCES = new Set<Track['source']>(['youtube', 'local'])
export const VALID_MUSIC_PLAYBACK_MODES = new Set<MusicPlaybackMode>(['loop', 'once'])
export const VALID_MUSIC_TRACK_ORDERS = new Set<MusicTrackOrder>(['sequential', 'shuffle'])
export const VALID_AMBIENT_MODES = new Set<AmbientMode>(['loop', 'random', 'oneshot', 'sequence'])
export const VALID_AMBIENT_CLIP_ORDERS = new Set<AmbientClipOrder>([
  'shuffle',
  'random',
  'sequential',
])
export const VALID_SOUNDBOARD_MODES = new Set<SoundboardPlaybackMode>([
  'ignore',
  'stop',
  'restart',
  'multiple',
  'loop',
])

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const utf8Encoder = new TextEncoder()

export type CampaignValidationResult<T> =
  | { ok: true; value: T; serializedJson?: string }
  | { ok: false; error: string }

export interface ValidationBudget {
  visitedNodes: number
  maxVisitedNodes: number
  estimatedBytes: number
  maxBytes: number
  maxKeysPerObject: number
}

export function createValidationBudget(
  maxBytes: number = CAMPAIGN_LIMITS.maxPersistBytes,
): ValidationBudget {
  return {
    visitedNodes: 0,
    maxVisitedNodes: CAMPAIGN_LIMITS.maxVisitedNodes,
    estimatedBytes: 0,
    maxBytes,
    maxKeysPerObject: CAMPAIGN_LIMITS.maxKeysPerObject,
  }
}

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isBoundedString(value: unknown, maxLength: number, allowEmpty = true): value is string {
  if (typeof value !== 'string') return false
  if (!allowEmpty && value.trim().length === 0) return false
  return value.length <= maxLength
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= CAMPAIGN_LIMITS.maxIdLength &&
    !CONTROL_CHAR_RE.test(value)
  )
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

function consumeBudget(budget: ValidationBudget, extraBytes: number): string | null {
  budget.visitedNodes += 1
  if (budget.visitedNodes > budget.maxVisitedNodes) {
    return 'Payload exceeds maximum structural complexity'
  }
  budget.estimatedBytes += extraBytes
  if (budget.estimatedBytes > budget.maxBytes) {
    return `Payload exceeds maximum size (${Math.max(1, Math.round(budget.maxBytes / (1024 * 1024)))} MB)`
  }
  return null
}

/**
 * Recursively verify that a value contains only plain JSON-serializable data
 * while enforcing an incremental node, key, and byte budget BEFORE expensive
 * traversal completes or `JSON.stringify()` runs.
 *
 * Preserves supported optional and historical fields without rewriting data.
 */
export function assertJsonSerializable(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
  budget: ValidationBudget = createValidationBudget(),
): string | null {
  if (depth > CAMPAIGN_LIMITS.maxNestingDepth) {
    return 'Payload exceeds maximum nesting depth'
  }
  if (value === null || value === undefined || typeof value === 'boolean') {
    return consumeBudget(budget, 5)
  }
  if (typeof value === 'string') {
    // Reject oversized strings immediately before encoding/serializing.
    // UTF-8 encoding is at least `value.length` bytes for ASCII and at most 3×
    // for BMP/UTF-16 code units; charge exact length once small enough to encode.
    if (value.length > budget.maxBytes) {
      return `Payload exceeds maximum size (${Math.max(1, Math.round(budget.maxBytes / (1024 * 1024)))} MB)`
    }
    const byteCost = (value.length > 1024 ? utf8ByteLength(value) : value.length) + 2
    return consumeBudget(budget, byteCost)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'Payload contains non-finite number'
    return consumeBudget(budget, 8)
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    return `Payload contains non-serializable value (${typeof value})`
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return 'Payload contains circular reference'
    }
    const frameErr = consumeBudget(budget, 2)
    if (frameErr) return frameErr

    seen.add(value)
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (!(i in value)) {
          seen.delete(value)
          return 'Payload contains sparse array'
        }
        const err = assertJsonSerializable(value[i], seen, depth + 1, budget)
        if (err) {
          seen.delete(value)
          return err
        }
      }
      seen.delete(value)
      return null
    }
    if (!isPlainObject(value)) {
      seen.delete(value)
      return 'Payload contains unsupported object instance'
    }
    const keys = Object.keys(value)
    if (keys.length > budget.maxKeysPerObject) {
      seen.delete(value)
      return `Payload object exceeds maximum key count (${budget.maxKeysPerObject})`
    }
    for (const key of keys) {
      const keyBytes = (key.length > 256 ? utf8ByteLength(key) : key.length) + 4
      const keyErr = consumeBudget(budget, keyBytes)
      if (keyErr) {
        seen.delete(value)
        return keyErr
      }
      const err = assertJsonSerializable(value[key], seen, depth + 1, budget)
      if (err) {
        seen.delete(value)
        return err
      }
    }
    seen.delete(value)
    return null
  }
  return 'Payload contains unsupported value type'
}

function validateTrack(raw: unknown, path: string): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.title, CAMPAIGN_LIMITS.maxNameLength)) {
    return `${path}.title must be a string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  if (typeof raw.source !== 'string' || !VALID_TRACK_SOURCES.has(raw.source as Track['source'])) {
    return `${path}.source must be "youtube" or "local"`
  }
  if (!isOptionalBoundedString(raw.youtubeVideoId, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.youtubeVideoId must be a string`
  }
  if (!isOptionalBoundedString(raw.youtubeUrl, CAMPAIGN_LIMITS.maxPathOrUrlLength)) {
    return `${path}.youtubeUrl must be a string`
  }
  if (!isOptionalBoundedString(raw.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength)) {
    return `${path}.localFilePath must be a string`
  }
  if (!isOptionalFiniteNumber(raw.duration)) {
    return `${path}.duration must be a finite number`
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    return `${path}.enabled must be a boolean`
  }
  if (!isFiniteNumber(raw.order)) {
    return `${path}.order must be a finite number`
  }
  return null
}

function validateAmbientClip(raw: unknown, path: string): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.title, CAMPAIGN_LIMITS.maxNameLength)) {
    return `${path}.title must be a string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  // Empty string is valid for imported missing-media placeholders.
  if (!isBoundedString(raw.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength, true)) {
    return `${path}.localFilePath must be a string`
  }
  if (!isOptionalFiniteNumber(raw.duration)) {
    return `${path}.duration must be a finite number`
  }
  if (!isFiniteNumber(raw.order)) {
    return `${path}.order must be a finite number`
  }
  return null
}

function validateAmbientLayer(
  raw: unknown,
  path: string,
  budget: { mediaEntries: number },
): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.name, CAMPAIGN_LIMITS.maxNameLength)) {
    return `${path}.name must be a string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  if (typeof raw.mode !== 'string' || !VALID_AMBIENT_MODES.has(raw.mode as AmbientMode)) {
    return `${path}.mode is invalid`
  }
  if (typeof raw.enabled !== 'boolean') return `${path}.enabled must be a boolean`
  if (!isFiniteNumber(raw.volume)) return `${path}.volume must be a finite number`
  if (!isOptionalFiniteNumber(raw.pitchVariation)) {
    return `${path}.pitchVariation must be a finite number`
  }
  if (
    typeof raw.clipOrder !== 'string' ||
    !VALID_AMBIENT_CLIP_ORDERS.has(raw.clipOrder as AmbientClipOrder)
  ) {
    return `${path}.clipOrder is invalid`
  }
  if (!isFiniteNumber(raw.minDelaySec)) return `${path}.minDelaySec must be a finite number`
  if (!isFiniteNumber(raw.maxDelaySec)) return `${path}.maxDelaySec must be a finite number`
  if (!isFiniteNumber(raw.order)) return `${path}.order must be a finite number`

  if (!Array.isArray(raw.clips)) return `${path}.clips must be an array`
  if (raw.clips.length > CAMPAIGN_LIMITS.maxClipsPerAmbientLayer) {
    return `${path}.clips exceeds maximum limit (${CAMPAIGN_LIMITS.maxClipsPerAmbientLayer})`
  }
  budget.mediaEntries += raw.clips.length
  if (budget.mediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
    return `Total media entries exceed maximum limit (${CAMPAIGN_LIMITS.maxTotalMediaEntries})`
  }
  for (let i = 0; i < raw.clips.length; i += 1) {
    const err = validateAmbientClip(raw.clips[i] as AmbientClip, `${path}.clips[${i}]`)
    if (err) return err
  }
  return null
}

function validateAmbientPresetLayerSettings(raw: unknown, path: string): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (typeof raw.enabled !== 'boolean') return `${path}.enabled must be a boolean`
  if (!isFiniteNumber(raw.volume)) return `${path}.volume must be a finite number`
  if (typeof raw.mode !== 'string' || !VALID_AMBIENT_MODES.has(raw.mode as AmbientMode)) {
    return `${path}.mode is invalid`
  }
  if (!isFiniteNumber(raw.minDelaySec)) return `${path}.minDelaySec must be a finite number`
  if (!isFiniteNumber(raw.maxDelaySec)) return `${path}.maxDelaySec must be a finite number`
  if (!isOptionalFiniteNumber(raw.pitchVariation)) {
    return `${path}.pitchVariation must be a finite number`
  }
  if (
    typeof raw.clipOrder !== 'string' ||
    !VALID_AMBIENT_CLIP_ORDERS.has(raw.clipOrder as AmbientClipOrder)
  ) {
    return `${path}.clipOrder is invalid`
  }
  return null
}

function validateAmbientPreset(raw: unknown, path: string, seenNames: Set<string>): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.name, CAMPAIGN_LIMITS.maxNameLength, false)) {
    return `${path}.name must be a non-empty string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  if (isReservedPresetName(raw.name)) {
    return `${path}.name cannot use the reserved name "Default"`
  }
  const nameKey = normalizePresetNameKey(raw.name)
  if (seenNames.has(nameKey)) {
    return `${path}.name duplicates another preset name in the same climate`
  }
  seenNames.add(nameKey)

  if (!isPlainObject(raw.layers)) return `${path}.layers must be an object`
  const entries = Object.entries(raw.layers)
  if (entries.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
    return `${path}.layers exceeds maximum limit (${CAMPAIGN_LIMITS.maxAmbientLayersPerClimate})`
  }
  for (const [layerId, settings] of entries) {
    if (!isValidId(layerId)) return `${path}.layers contains an invalid layer id`
    const err = validateAmbientPresetLayerSettings(settings, `${path}.layers[${layerId}]`)
    if (err) return err
  }
  return null
}

function validateClimate(
  raw: unknown,
  path: string,
  budget: { mediaEntries: number },
): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.name, CAMPAIGN_LIMITS.maxNameLength)) {
    return `${path}.name must be a string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  if (!isOptionalBoundedString(raw.remoteLabel, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.remoteLabel must be a string`
  }
  if (!isBoundedString(raw.color, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.color must be a string`
  }
  if (!isBoundedString(raw.icon, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.icon must be a string`
  }
  if (!isFiniteNumber(raw.order)) return `${path}.order must be a finite number`
  if (!isFiniteNumber(raw.crossfadeDuration)) {
    return `${path}.crossfadeDuration must be a finite number`
  }
  if (!isOptionalFiniteNumber(raw.musicVolume)) {
    return `${path}.musicVolume must be a finite number`
  }
  if (
    raw.musicPlaybackMode !== undefined &&
    (typeof raw.musicPlaybackMode !== 'string' ||
      !VALID_MUSIC_PLAYBACK_MODES.has(raw.musicPlaybackMode as MusicPlaybackMode))
  ) {
    return `${path}.musicPlaybackMode must be "loop" or "once"`
  }
  if (
    raw.musicTrackOrder !== undefined &&
    (typeof raw.musicTrackOrder !== 'string' ||
      !VALID_MUSIC_TRACK_ORDERS.has(raw.musicTrackOrder as MusicTrackOrder))
  ) {
    return `${path}.musicTrackOrder must be "sequential" or "shuffle"`
  }

  if (!Array.isArray(raw.tracks)) return `${path}.tracks must be an array`
  if (raw.tracks.length > CAMPAIGN_LIMITS.maxTracksPerClimate) {
    return `${path}.tracks exceeds maximum limit (${CAMPAIGN_LIMITS.maxTracksPerClimate})`
  }
  budget.mediaEntries += raw.tracks.length
  if (budget.mediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
    return `Total media entries exceed maximum limit (${CAMPAIGN_LIMITS.maxTotalMediaEntries})`
  }
  for (let i = 0; i < raw.tracks.length; i += 1) {
    const err = validateTrack(raw.tracks[i] as Track, `${path}.tracks[${i}]`)
    if (err) return err
  }

  if (raw.ambientLayers !== undefined) {
    if (!Array.isArray(raw.ambientLayers)) return `${path}.ambientLayers must be an array`
    if (raw.ambientLayers.length > CAMPAIGN_LIMITS.maxAmbientLayersPerClimate) {
      return `${path}.ambientLayers exceeds maximum limit (${CAMPAIGN_LIMITS.maxAmbientLayersPerClimate})`
    }
    for (let i = 0; i < raw.ambientLayers.length; i += 1) {
      const err = validateAmbientLayer(
        raw.ambientLayers[i] as AmbientLayer,
        `${path}.ambientLayers[${i}]`,
        budget,
      )
      if (err) return err
    }
  }

  if (raw.ambientPresets !== undefined) {
    if (!Array.isArray(raw.ambientPresets)) return `${path}.ambientPresets must be an array`
    if (raw.ambientPresets.length > CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate) {
      return `${path}.ambientPresets exceeds maximum limit (${CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate})`
    }
    const seenPresetNames = new Set<string>()
    for (let i = 0; i < raw.ambientPresets.length; i += 1) {
      const err = validateAmbientPreset(
        raw.ambientPresets[i],
        `${path}.ambientPresets[${i}]`,
        seenPresetNames,
      )
      if (err) return err
    }
  }
  return null
}

function validateSoundboardSound(raw: unknown, path: string): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.name, CAMPAIGN_LIMITS.maxNameLength)) {
    return `${path}.name must be a string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  // Empty string is valid for imported missing-media placeholders.
  if (!isBoundedString(raw.localFilePath, CAMPAIGN_LIMITS.maxPathOrUrlLength, true)) {
    return `${path}.localFilePath must be a string`
  }
  if (!isFiniteNumber(raw.volume)) return `${path}.volume must be a finite number`
  if (!isOptionalBoundedString(raw.shortcutKey, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.shortcutKey must be a string`
  }
  if (!isOptionalBoundedString(raw.icon, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.icon must be a string`
  }
  if (!isOptionalBoundedString(raw.iconColor, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.iconColor must be a string`
  }
  if (
    typeof raw.playbackMode !== 'string' ||
    !VALID_SOUNDBOARD_MODES.has(raw.playbackMode as SoundboardPlaybackMode)
  ) {
    return `${path}.playbackMode is invalid`
  }
  if (!isOptionalFiniteNumber(raw.pitchVariation)) {
    return `${path}.pitchVariation must be a finite number`
  }
  if (raw.duckBackground !== undefined && typeof raw.duckBackground !== 'boolean') {
    return `${path}.duckBackground must be a boolean`
  }
  if (!isOptionalFiniteNumber(raw.duckMusicLevel)) {
    return `${path}.duckMusicLevel must be a finite number`
  }
  if (!isOptionalFiniteNumber(raw.duckAmbientLevel)) {
    return `${path}.duckAmbientLevel must be a finite number`
  }
  if (!isOptionalFiniteNumber(raw.duckFadeSec)) {
    return `${path}.duckFadeSec must be a finite number`
  }
  if (!isOptionalFiniteNumber(raw.duration)) {
    return `${path}.duration must be a finite number`
  }
  if (!isFiniteNumber(raw.order)) return `${path}.order must be a finite number`
  return null
}

function validateCampaignStructure(
  raw: unknown,
  path: string,
  budget: { mediaEntries: number },
): string | null {
  if (!isPlainObject(raw)) return `${path} must be an object`
  if (!isValidId(raw.id)) return `${path}.id must be a non-empty string`
  if (!isBoundedString(raw.name, CAMPAIGN_LIMITS.maxNameLength, false)) {
    return `${path}.name must be a non-empty string (maximum ${CAMPAIGN_LIMITS.maxNameLength} characters)`
  }
  if (!isOptionalBoundedString(raw.description, CAMPAIGN_LIMITS.maxDescriptionLength)) {
    return `${path}.description must be a string (maximum ${CAMPAIGN_LIMITS.maxDescriptionLength} characters)`
  }
  // Allow omitted or empty string timestamps for older/test records while rejecting non-strings.
  if (!isOptionalBoundedString(raw.createdAt, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.createdAt must be a string`
  }
  if (!isOptionalBoundedString(raw.updatedAt, CAMPAIGN_LIMITS.maxShortFieldLength)) {
    return `${path}.updatedAt must be a string`
  }

  if (!Array.isArray(raw.climates)) return `${path}.climates must be an array`
  if (raw.climates.length > CAMPAIGN_LIMITS.maxClimatesPerCampaign) {
    return `${path}.climates exceeds maximum limit (${CAMPAIGN_LIMITS.maxClimatesPerCampaign})`
  }
  for (let i = 0; i < raw.climates.length; i += 1) {
    const err = validateClimate(raw.climates[i] as Climate, `${path}.climates[${i}]`, budget)
    if (err) return err
  }

  if (raw.soundboard !== undefined) {
    if (!Array.isArray(raw.soundboard)) return `${path}.soundboard must be an array`
    if (raw.soundboard.length > CAMPAIGN_LIMITS.maxSoundboardPerCampaign) {
      return `${path}.soundboard exceeds maximum limit (${CAMPAIGN_LIMITS.maxSoundboardPerCampaign})`
    }
    budget.mediaEntries += raw.soundboard.length
    if (budget.mediaEntries > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
      return `Total media entries exceed maximum limit (${CAMPAIGN_LIMITS.maxTotalMediaEntries})`
    }
    for (let i = 0; i < raw.soundboard.length; i += 1) {
      const err = validateSoundboardSound(
        raw.soundboard[i] as SoundboardSound,
        `${path}.soundboard[${i}]`,
      )
      if (err) return err
    }
  }
  return null
}

/**
 * Validate a single Campaign object (e.g. for `campaign:collect-media` or
 * pre-insertion import checks) with the same incremental complexity and byte
 * budget applied to persistence.
 */
export function validateSingleCampaign(
  raw: unknown,
  maxBytes: number = CAMPAIGN_LIMITS.maxPersistBytes,
): CampaignValidationResult<Campaign> {
  const traversalBudget = createValidationBudget(maxBytes)
  const serializableError = assertJsonSerializable(raw, new WeakSet(), 0, traversalBudget)
  if (serializableError) {
    return { ok: false, error: serializableError }
  }
  const mediaBudget = { mediaEntries: 0 }
  const err = validateCampaignStructure(raw, 'campaign', mediaBudget)
  if (err) return { ok: false, error: err }
  return { ok: true, value: raw as Campaign }
}

/**
 * Validate an array of campaigns for persistence (shared across main-process
 * persistence and renderer-side pre-import aggregate checks) and produce the
 * exact serialized UTF-8 JSON snapshot.
 *
 * Preserves existing data in place without discarding or rewriting fields.
 */
export function validateCampaignsForPersistence(
  raw: unknown,
  maxBytes: number = CAMPAIGN_LIMITS.maxPersistBytes,
): CampaignValidationResult<Campaign[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Campaigns payload must be an array' }
  }
  if (raw.length > CAMPAIGN_LIMITS.maxCampaigns) {
    return {
      ok: false,
      error: `Campaigns payload exceeds maximum count (${CAMPAIGN_LIMITS.maxCampaigns})`,
    }
  }

  const traversalBudget = createValidationBudget(maxBytes)
  const serializableError = assertJsonSerializable(raw, new WeakSet(), 0, traversalBudget)
  if (serializableError) {
    return { ok: false, error: serializableError }
  }

  const mediaBudget = { mediaEntries: 0 }
  for (let i = 0; i < raw.length; i += 1) {
    const err = validateCampaignStructure(raw[i], `campaigns[${i}]`, mediaBudget)
    if (err) return { ok: false, error: err }
  }

  let serializedJson: string
  try {
    serializedJson = JSON.stringify(raw, null, 2)
  } catch {
    return { ok: false, error: 'Campaigns payload could not be serialized to JSON' }
  }

  if (typeof serializedJson !== 'string') {
    return { ok: false, error: 'Campaigns payload could not be serialized to JSON' }
  }

  const byteLength = utf8ByteLength(serializedJson)
  if (byteLength > maxBytes) {
    return {
      ok: false,
      error: `Campaigns payload exceeds maximum size (${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} MB)`,
    }
  }

  return { ok: true, value: raw as Campaign[], serializedJson }
}
