import type {
  AmbientLayerRuntime,
  AmbientMode,
  PlaybackState,
  RemoteAmbientLayer,
  RemoteCampaign,
  RemoteClimate,
  RemoteFadeAnimation,
  RemoteFullState,
  RemoteSoundboardActivity,
  RemoteSoundboardSound,
  RemoteStateMessage,
  RemoteTrack,
} from './types'

/**
 * Maximum serialized UTF-8 byte size for remote WebSocket state broadcasts and
 * cached full-state snapshots (4 MiB compact JSON).
 *
 * A large library with 20 campaigns × 20 climates × 50 tracks (20,000 remote
 * tracks at ~75 B each) serializes to ~1.5 MiB compact JSON. 4 MiB covers
 * >50,000 remote tracks while preventing oversized IPC/WebSocket DoS.
 */
export const MAX_REMOTE_STATE_BYTES = 4 * 1024 * 1024

const REMOTE_LIMITS = {
  maxCampaigns: 200,
  maxClimatesPerCampaign: 200,
  maxTracksPerClimate: 2_000,
  maxAmbientLayersPerClimate: 64,
  maxSoundboardPerCampaign: 500,
  maxTotalEntries: 50_000,
  maxFadeAnimations: 64,
  maxAmbientRuntimeKeys: 128,
  maxIdLength: 128,
  maxNameLength: 512,
  maxShortFieldLength: 128,
} as const

const VALID_AMBIENT_MODES = new Set<AmbientMode>(['loop', 'random', 'oneshot', 'sequence'])
const VALID_FADE_DIRECTIONS = new Set<RemoteFadeAnimation['direction']>(['in', 'out'])

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

export type RemoteValidationResult<T> =
  | { ok: true; value: T; serializedJson: string }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= REMOTE_LIMITS.maxIdLength &&
    !CONTROL_CHAR_RE.test(value)
  )
}

function isNullableId(value: unknown): value is string | null {
  return value === null || isValidId(value)
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isOptionalBoundedString(value: unknown, maxLength: number): value is string | undefined {
  return value === undefined || isBoundedString(value, maxLength)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOptionalFiniteNumber(value: unknown): value is number | undefined {
  return value === undefined || isFiniteNumber(value)
}

function validateRemoteTrack(raw: unknown): RemoteTrack | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.id)) return null
  if (!isBoundedString(raw.title, REMOTE_LIMITS.maxNameLength)) return null
  if (!isFiniteNumber(raw.order)) return null
  return {
    id: raw.id,
    title: raw.title,
    order: raw.order,
  }
}

function validateRemoteAmbientLayer(raw: unknown): RemoteAmbientLayer | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.id)) return null
  if (!isBoundedString(raw.name, REMOTE_LIMITS.maxNameLength)) return null
  if (typeof raw.mode !== 'string' || !VALID_AMBIENT_MODES.has(raw.mode as AmbientMode)) {
    return null
  }
  if (typeof raw.enabled !== 'boolean') return null
  if (!isFiniteNumber(raw.volume)) return null
  if (!isFiniteNumber(raw.order)) return null
  return {
    id: raw.id,
    name: raw.name,
    mode: raw.mode as AmbientMode,
    enabled: raw.enabled,
    volume: raw.volume,
    order: raw.order,
  }
}

function validateRemoteClimate(raw: unknown, budget: { entries: number }): RemoteClimate | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.id)) return null
  if (!isBoundedString(raw.name, REMOTE_LIMITS.maxNameLength)) return null
  if (!isBoundedString(raw.remoteLabel, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isBoundedString(raw.color, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isBoundedString(raw.icon, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isFiniteNumber(raw.order)) return null

  if (!Array.isArray(raw.tracks) || raw.tracks.length > REMOTE_LIMITS.maxTracksPerClimate) {
    return null
  }
  budget.entries += raw.tracks.length
  if (budget.entries > REMOTE_LIMITS.maxTotalEntries) return null

  const tracks: RemoteTrack[] = []
  for (let i = 0; i < raw.tracks.length; i += 1) {
    if (!(i in raw.tracks)) return null
    const track = validateRemoteTrack(raw.tracks[i])
    if (!track) return null
    tracks.push(track)
  }

  let ambientLayers: RemoteAmbientLayer[] | undefined
  if (raw.ambientLayers !== undefined) {
    if (
      !Array.isArray(raw.ambientLayers) ||
      raw.ambientLayers.length > REMOTE_LIMITS.maxAmbientLayersPerClimate
    ) {
      return null
    }
    ambientLayers = []
    for (let i = 0; i < raw.ambientLayers.length; i += 1) {
      if (!(i in raw.ambientLayers)) return null
      const layer = validateRemoteAmbientLayer(raw.ambientLayers[i])
      if (!layer) return null
      ambientLayers.push(layer)
    }
  }

  return {
    id: raw.id,
    name: raw.name,
    remoteLabel: raw.remoteLabel,
    color: raw.color,
    icon: raw.icon,
    order: raw.order,
    tracks,
    ...(ambientLayers !== undefined ? { ambientLayers } : {}),
  }
}

function validateRemoteSoundboardSound(raw: unknown): RemoteSoundboardSound | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.id)) return null
  if (!isBoundedString(raw.name, REMOTE_LIMITS.maxNameLength)) return null
  if (!isOptionalBoundedString(raw.shortcutKey, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isOptionalBoundedString(raw.icon, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isOptionalBoundedString(raw.iconColor, REMOTE_LIMITS.maxShortFieldLength)) return null
  if (!isFiniteNumber(raw.order)) return null
  if (raw.unavailable !== undefined && typeof raw.unavailable !== 'boolean') return null

  return {
    id: raw.id,
    name: raw.name,
    ...(raw.shortcutKey !== undefined ? { shortcutKey: raw.shortcutKey } : {}),
    ...(raw.icon !== undefined ? { icon: raw.icon } : {}),
    ...(raw.iconColor !== undefined ? { iconColor: raw.iconColor } : {}),
    order: raw.order,
    ...(raw.unavailable !== undefined ? { unavailable: raw.unavailable } : {}),
  }
}

function validateRemoteCampaignsList(raw: unknown): RemoteCampaign[] | null {
  if (!Array.isArray(raw) || raw.length > REMOTE_LIMITS.maxCampaigns) return null
  const budget = { entries: 0 }
  const campaigns: RemoteCampaign[] = []

  for (let i = 0; i < raw.length; i += 1) {
    if (!(i in raw)) return null
    const item = raw[i]
    if (!isPlainObject(item)) return null
    if (!isValidId(item.id)) return null
    if (!isBoundedString(item.name, REMOTE_LIMITS.maxNameLength)) return null
    if (
      !Array.isArray(item.climates) ||
      item.climates.length > REMOTE_LIMITS.maxClimatesPerCampaign
    ) {
      return null
    }

    const climates: RemoteClimate[] = []
    for (let c = 0; c < item.climates.length; c += 1) {
      if (!(c in item.climates)) return null
      const climate = validateRemoteClimate(item.climates[c], budget)
      if (!climate) return null
      climates.push(climate)
    }

    let soundboard: RemoteSoundboardSound[] | undefined
    if (item.soundboard !== undefined) {
      if (
        !Array.isArray(item.soundboard) ||
        item.soundboard.length > REMOTE_LIMITS.maxSoundboardPerCampaign
      ) {
        return null
      }
      budget.entries += item.soundboard.length
      if (budget.entries > REMOTE_LIMITS.maxTotalEntries) return null
      soundboard = []
      for (let s = 0; s < item.soundboard.length; s += 1) {
        if (!(s in item.soundboard)) return null
        const sound = validateRemoteSoundboardSound(item.soundboard[s])
        if (!sound) return null
        soundboard.push(sound)
      }
    }

    campaigns.push({
      id: item.id,
      name: item.name,
      climates,
      ...(soundboard !== undefined ? { soundboard } : {}),
    })
  }

  return campaigns
}

function validateFadeAnimation(raw: unknown): RemoteFadeAnimation | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.climateId)) return null
  if (
    typeof raw.direction !== 'string' ||
    !VALID_FADE_DIRECTIONS.has(raw.direction as RemoteFadeAnimation['direction'])
  ) {
    return null
  }
  if (!isFiniteNumber(raw.durationMs) || raw.durationMs < 0) return null
  if (!isFiniteNumber(raw.startedAt)) return null

  return {
    climateId: raw.climateId,
    direction: raw.direction as RemoteFadeAnimation['direction'],
    durationMs: raw.durationMs,
    startedAt: raw.startedAt,
  }
}

function validateAmbientLayerRuntime(raw: unknown): AmbientLayerRuntime | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.enabled !== 'boolean') return null
  if (!isFiniteNumber(raw.volume)) return null
  if (!isOptionalFiniteNumber(raw.triggeredAt)) return null
  if (raw.sounding !== undefined && typeof raw.sounding !== 'boolean') return null

  return {
    enabled: raw.enabled,
    volume: raw.volume,
    ...(raw.triggeredAt !== undefined ? { triggeredAt: raw.triggeredAt } : {}),
    ...(raw.sounding !== undefined ? { sounding: raw.sounding } : {}),
  }
}

function validatePlaybackState(raw: unknown): PlaybackState | null {
  if (!isPlainObject(raw)) return null
  if (!isNullableId(raw.activeCampaignId)) return null
  if (!isNullableId(raw.activeClimateId)) return null
  if (!isNullableId(raw.activeTrackId)) return null
  if (typeof raw.isPlaying !== 'boolean') return null
  if (!isFiniteNumber(raw.volume)) return null
  if (!isFiniteNumber(raw.musicVolume)) return null
  if (!isFiniteNumber(raw.ambientVolume)) return null
  if (!isFiniteNumber(raw.sfxVolume)) return null
  if (typeof raw.isFadingToSilence !== 'boolean') return null
  if (raw.isMusicCompleted !== undefined && typeof raw.isMusicCompleted !== 'boolean') return null

  if (
    !Array.isArray(raw.fadeAnimations) ||
    raw.fadeAnimations.length > REMOTE_LIMITS.maxFadeAnimations
  ) {
    return null
  }
  const fadeAnimations: RemoteFadeAnimation[] = []
  for (let i = 0; i < raw.fadeAnimations.length; i += 1) {
    if (!(i in raw.fadeAnimations)) return null
    const anim = validateFadeAnimation(raw.fadeAnimations[i])
    if (!anim) return null
    fadeAnimations.push(anim)
  }

  if (!isPlainObject(raw.ambientRuntime)) return null
  const runtimeKeys = Object.keys(raw.ambientRuntime)
  if (runtimeKeys.length > REMOTE_LIMITS.maxAmbientRuntimeKeys) return null

  const ambientRuntime: Record<string, AmbientLayerRuntime> = {}
  for (const key of runtimeKeys) {
    if (!isValidId(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return null
    }
    const entry = validateAmbientLayerRuntime(raw.ambientRuntime[key])
    if (!entry) return null
    ambientRuntime[key] = entry
  }

  return {
    activeCampaignId: raw.activeCampaignId,
    activeClimateId: raw.activeClimateId,
    activeTrackId: raw.activeTrackId,
    isPlaying: raw.isPlaying,
    volume: raw.volume,
    musicVolume: raw.musicVolume,
    ambientVolume: raw.ambientVolume,
    sfxVolume: raw.sfxVolume,
    isFadingToSilence: raw.isFadingToSilence,
    ...(raw.isMusicCompleted !== undefined ? { isMusicCompleted: raw.isMusicCompleted } : {}),
    fadeAnimations,
    ambientRuntime,
  }
}

function validateSoundboardActivity(raw: unknown): RemoteSoundboardActivity | null {
  if (!isPlainObject(raw)) return null
  if (!isValidId(raw.soundId)) return null
  if (typeof raw.playing !== 'boolean') return null
  if (!isFiniteNumber(raw.voiceCount) || raw.voiceCount < 0) return null
  if (!isOptionalFiniteNumber(raw.startedAtMs)) return null
  if (!isOptionalFiniteNumber(raw.durationMs)) return null

  return {
    soundId: raw.soundId,
    playing: raw.playing,
    voiceCount: raw.voiceCount,
    ...(raw.startedAtMs !== undefined ? { startedAtMs: raw.startedAtMs } : {}),
    ...(raw.durationMs !== undefined ? { durationMs: raw.durationMs } : {}),
  }
}

function validateRemoteFullStateValue(raw: unknown): RemoteFullState | null {
  if (!isPlainObject(raw)) return null
  const campaigns = validateRemoteCampaignsList(raw.campaigns)
  if (!campaigns) return null
  if (!isNullableId(raw.activeCampaignId)) return null
  const playback = validatePlaybackState(raw.playback)
  if (!playback) return null

  return {
    campaigns,
    activeCampaignId: raw.activeCampaignId,
    playback,
  }
}

function serializeBoundedRemoteJson<T>(
  value: T,
  payloadToSerialize: unknown,
  maxBytes: number,
): RemoteValidationResult<T> {
  let serializedJson: string
  try {
    serializedJson = JSON.stringify(payloadToSerialize)
  } catch {
    return { ok: false, error: 'Remote state payload could not be serialized to JSON' }
  }
  if (typeof serializedJson !== 'string') {
    return { ok: false, error: 'Remote state payload could not be serialized to JSON' }
  }
  if (Buffer.byteLength(serializedJson, 'utf8') > maxBytes) {
    return { ok: false, error: 'Remote state payload exceeds maximum allowed size' }
  }
  return { ok: true, value, serializedJson }
}

/**
 * Validate a `RemoteFullState` payload and return both a clean sanitized DTO
 * and the pre-serialized `{ type: 'full-state', payload }` WebSocket message.
 */
export function validateRemoteFullState(
  raw: unknown,
  maxBytes: number = MAX_REMOTE_STATE_BYTES,
): RemoteValidationResult<RemoteFullState> {
  const value = validateRemoteFullStateValue(raw)
  if (!value) {
    return { ok: false, error: 'Invalid remote full-state payload' }
  }
  const envelope: RemoteStateMessage = { type: 'full-state', payload: value }
  return serializeBoundedRemoteJson(value, envelope, maxBytes)
}

/**
 * Validate a `RemoteStateMessage` payload against its exact discriminated
 * union contract and serialize it safely within the bounded byte limit.
 */
export function validateRemoteStateMessage(
  raw: unknown,
  maxBytes: number = MAX_REMOTE_STATE_BYTES,
): RemoteValidationResult<RemoteStateMessage> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') {
    return { ok: false, error: 'Invalid remote state message envelope' }
  }

  let cleanMessage: RemoteStateMessage | null = null

  switch (raw.type) {
    case 'full-state': {
      const payload = validateRemoteFullStateValue(raw.payload)
      if (payload) cleanMessage = { type: 'full-state', payload }
      break
    }
    case 'playback-update': {
      const payload = validatePlaybackState(raw.payload)
      if (payload) cleanMessage = { type: 'playback-update', payload }
      break
    }
    case 'campaigns-update': {
      if (isPlainObject(raw.payload)) {
        const campaigns = validateRemoteCampaignsList(raw.payload.campaigns)
        if (campaigns) {
          cleanMessage = { type: 'campaigns-update', payload: { campaigns } }
        }
      }
      break
    }
    case 'soundboard-activity': {
      const payload = validateSoundboardActivity(raw.payload)
      if (payload) cleanMessage = { type: 'soundboard-activity', payload }
      break
    }
    default:
      return { ok: false, error: 'Unknown remote state message type' }
  }

  if (!cleanMessage) {
    return { ok: false, error: `Invalid payload for remote message type "${raw.type}"` }
  }

  return serializeBoundedRemoteJson(cleanMessage, cleanMessage, maxBytes)
}

/**
 * Validate the optional `broadcast` flag on `remote:full-state`.
 */
export function validateRemoteBroadcastFlag(raw: unknown): boolean | null {
  if (raw === undefined) return false
  if (typeof raw === 'boolean') return raw
  return null
}
