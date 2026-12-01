import type { AmbientLayer, AmbientLayerPresetSettings, AmbientPreset, Climate } from './types'

export const DEFAULT_AMBIENT_PRESET_NAME = 'Default'
export const MAX_AMBIENT_PRESET_NAME_LENGTH = 512

const MAX_PITCH_VARIATION = 20

function clampPresetVolume(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : fallback
}

function clampPresetPitch(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(MAX_PITCH_VARIATION, value))
}

export function normalizePresetNameKey(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export function isReservedPresetName(name: string): boolean {
  return normalizePresetNameKey(name) === normalizePresetNameKey(DEFAULT_AMBIENT_PRESET_NAME)
}

export type PresetNameValidation =
  | { status: 'empty'; error: string }
  | { status: 'reserved'; error: string }
  | { status: 'too-long'; error: string }
  | { status: 'case-conflict'; existing: AmbientPreset; error: string }
  | { status: 'existing'; existing: AmbientPreset; name: string }
  | { status: 'new'; name: string }

/**
 * Validate a preset name entered by the user against the reserved "Default"
 * name and existing saved presets in the same climate.
 *
 * - Empty/whitespace-only names are rejected.
 * - "Default" (any capitalization) is reserved and rejected.
 * - Exact trimmed match to an existing preset returns `existing` (update after confirmation).
 * - Case-only difference from an existing preset returns `case-conflict` (rejected).
 * - Otherwise returns `new`.
 */
export function validateAmbientPresetName(
  rawName: string,
  existingPresets: readonly AmbientPreset[] = [],
  maxLength: number = MAX_AMBIENT_PRESET_NAME_LENGTH,
): PresetNameValidation {
  const trimmed = rawName.trim()
  if (trimmed.length === 0) {
    return { status: 'empty', error: 'Preset name cannot be empty' }
  }
  if (trimmed.length > maxLength) {
    return {
      status: 'too-long',
      error: `Preset name cannot exceed ${String(maxLength)} characters`,
    }
  }
  if (isReservedPresetName(trimmed)) {
    return {
      status: 'reserved',
      error: `"${DEFAULT_AMBIENT_PRESET_NAME}" is reserved and cannot be used as a preset name`,
    }
  }

  const key = normalizePresetNameKey(trimmed)
  const match = existingPresets.find((preset) => normalizePresetNameKey(preset.name) === key)
  if (match) {
    if (match.name.trim() === trimmed) {
      return { status: 'existing', existing: match, name: trimmed }
    }
    return {
      status: 'case-conflict',
      existing: match,
      error: `A preset named "${match.name}" already exists`,
    }
  }

  return { status: 'new', name: trimmed }
}

/** Extract the configurable, non-structural playback parameters of a layer. */
export function extractLayerPresetSettings(layer: AmbientLayer): AmbientLayerPresetSettings {
  return {
    enabled: layer.enabled,
    volume: clampPresetVolume(layer.volume, 60),
    mode: layer.mode,
    minDelaySec: layer.minDelaySec,
    maxDelaySec: Math.max(layer.minDelaySec, layer.maxDelaySec),
    pitchVariation: clampPresetPitch(layer.pitchVariation),
    clipOrder: layer.clipOrder,
  }
}

/**
 * Merge partial parameter updates into a layer's preset settings while
 * preserving the same clamping and delay-window invariants as `updateAmbientLayer`.
 */
export function mergeLayerPresetSettings(
  base: AmbientLayerPresetSettings,
  updates: Partial<AmbientLayerPresetSettings>,
): AmbientLayerPresetSettings {
  const next: AmbientLayerPresetSettings = {
    ...base,
    ...updates,
  }
  next.volume = clampPresetVolume(next.volume, base.volume)
  next.pitchVariation = clampPresetPitch(next.pitchVariation)
  if (updates.minDelaySec !== undefined && next.maxDelaySec < next.minDelaySec) {
    next.maxDelaySec = next.minDelaySec
  }
  if (updates.maxDelaySec !== undefined && next.minDelaySec > next.maxDelaySec) {
    next.minDelaySec = next.maxDelaySec
  }
  return next
}

export function sameLayerPresetSettings(
  a: AmbientLayerPresetSettings,
  b: AmbientLayerPresetSettings,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.volume === b.volume &&
    a.mode === b.mode &&
    a.minDelaySec === b.minDelaySec &&
    a.maxDelaySec === b.maxDelaySec &&
    clampPresetPitch(a.pitchVariation) === clampPresetPitch(b.pitchVariation) &&
    a.clipOrder === b.clipOrder
  )
}

export function applyLayerPresetSettings(
  layer: AmbientLayer,
  settings: AmbientLayerPresetSettings,
): AmbientLayer {
  return {
    ...layer,
    enabled: settings.enabled,
    volume: clampPresetVolume(settings.volume, layer.volume),
    mode: settings.mode,
    minDelaySec: settings.minDelaySec,
    maxDelaySec: Math.max(settings.minDelaySec, settings.maxDelaySec),
    pitchVariation: clampPresetPitch(settings.pitchVariation),
    clipOrder: settings.clipOrder,
  }
}

/** Snapshot all current layers' configurable parameters into a preset layer map. */
export function capturePresetLayers(
  layers: readonly AmbientLayer[],
): Record<string, AmbientLayerPresetSettings> {
  const result: Record<string, AmbientLayerPresetSettings> = {}
  for (const layer of layers) {
    result[layer.id] = extractLayerPresetSettings(layer)
  }
  return result
}

/**
 * Resolve a climate's ambient layers under the selected preset (and optional
 * unsaved working draft edits).
 *
 * - When `selectedPresetId` is `null` or not found on `climate`, returns the
 *   authored Default layers unchanged.
 * - Layers absent from the saved preset automatically inherit their authored
 *   Default settings.
 */
export function resolveAmbientLayersWithPreset(
  climate: Climate,
  selectedPresetId: string | null,
  draftLayers?: Readonly<Record<string, AmbientLayerPresetSettings>>,
): AmbientLayer[] {
  const baseLayers = climate.ambientLayers ?? []
  if (!selectedPresetId) return baseLayers

  const preset = climate.ambientPresets?.find((candidate) => candidate.id === selectedPresetId)
  if (!preset) return baseLayers

  return baseLayers.map((layer) => {
    const draft = draftLayers?.[layer.id]
    const saved = preset.layers[layer.id]
    const override = draft ?? saved
    return override ? applyLayerPresetSettings(layer, override) : layer
  })
}

export function resolveClimateWithPreset(
  climate: Climate,
  selectedPresetId: string | null,
  draftLayers?: Readonly<Record<string, AmbientLayerPresetSettings>>,
): Climate {
  if (!selectedPresetId || !climate.ambientLayers?.length) return climate
  const preset = climate.ambientPresets?.find((candidate) => candidate.id === selectedPresetId)
  if (!preset) return climate

  return {
    ...climate,
    ambientLayers: resolveAmbientLayersWithPreset(climate, selectedPresetId, draftLayers),
  }
}

/**
 * True when a named preset is selected and at least one existing layer's
 * working settings differ from that saved preset's resolved settings.
 */
export function hasUnsavedPresetChanges(
  climate: Climate,
  selectedPresetId: string | null,
  draftLayers?: Readonly<Record<string, AmbientLayerPresetSettings>>,
): boolean {
  if (!selectedPresetId || !draftLayers) return false
  const preset = climate.ambientPresets?.find((candidate) => candidate.id === selectedPresetId)
  if (!preset) return false

  for (const layer of climate.ambientLayers ?? []) {
    const draft = draftLayers[layer.id]
    if (!draft) continue
    const saved = preset.layers[layer.id] ?? extractLayerPresetSettings(layer)
    if (!sameLayerPresetSettings(draft, saved)) {
      return true
    }
  }
  return false
}
