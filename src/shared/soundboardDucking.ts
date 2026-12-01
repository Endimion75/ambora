import type { SoundboardSound } from './types'

/**
 * Defaults and normalization helpers for soundboard background ducking (F05).
 * Adapted from Elettrico's `elettrico/feature/general-controls-and-mixer`
 * contribution (`a95054d`).
 */
export const SOUNDBOARD_DUCKING_DEFAULTS = {
  musicLevel: 20,
  ambientLevel: 20,
  fadeSec: 1,
  minFadeSec: 0,
  maxFadeSec: 5,
} as const

export interface ResolvedSoundboardDucking {
  /** Remaining music volume percentage (0-100; 100 = no reduction, 0 = silence). */
  musicLevel: number
  /** Remaining ambient volume percentage (0-100; 100 = no reduction, 0 = silence). */
  ambientLevel: number
  /** Fade duration in seconds (0-5). */
  fadeSec: number
}

export function clampDuckLevel(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(100, value))
}

export function clampDuckFadeSec(
  value: unknown,
  fallback: number = SOUNDBOARD_DUCKING_DEFAULTS.fadeSec,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(
    SOUNDBOARD_DUCKING_DEFAULTS.minFadeSec,
    Math.min(SOUNDBOARD_DUCKING_DEFAULTS.maxFadeSec, value),
  )
}

export function resolveSoundboardDucking(
  sound: Pick<
    SoundboardSound,
    'duckBackground' | 'duckMusicLevel' | 'duckAmbientLevel' | 'duckFadeSec'
  > & { duckLevel?: number },
): ResolvedSoundboardDucking | null {
  if (sound.duckBackground !== true) return null
  return {
    musicLevel: clampDuckLevel(
      sound.duckMusicLevel ?? sound.duckLevel,
      SOUNDBOARD_DUCKING_DEFAULTS.musicLevel,
    ),
    ambientLevel: clampDuckLevel(
      sound.duckAmbientLevel ?? sound.duckLevel,
      SOUNDBOARD_DUCKING_DEFAULTS.ambientLevel,
    ),
    fadeSec: clampDuckFadeSec(sound.duckFadeSec, SOUNDBOARD_DUCKING_DEFAULTS.fadeSec),
  }
}
