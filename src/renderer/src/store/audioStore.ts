import { create } from 'zustand'
import { DEFAULTS } from '@/lib/constants'
import type { AmbientLayerRuntime } from '@/lib/types'

export interface FadeAnimation {
  climateId: string
  /** The outgoing track, when a climate change is crossfading music. */
  trackId?: string
  direction: 'in' | 'out'
  durationMs: number
  startedAt: number
}

interface AudioStore {
  isPlaying: boolean
  /** Ephemeral master volume for the live session (0-100). */
  volume: number
  /** Device-local mixer bus multiplier for music (0-100, never stored in campaigns.json). */
  musicVolume: number
  /** Device-local mixer bus multiplier for ambient layers (0-100, never stored in campaigns.json). */
  ambientVolume: number
  /** Device-local mixer bus multiplier for soundboard SFX (0-100, never stored in campaigns.json). */
  sfxVolume: number
  /** Ephemeral indicator: true while music is attenuated by soundboard ducking (including release ramp). */
  isMusicDucking: boolean
  /** Ephemeral indicator: true while ambient is attenuated by soundboard ducking (including release ramp). */
  isAmbientDucking: boolean
  activeClimateId: string | null
  activeTrackId: string | null
  previousActiveClimateId: string | null
  previousActiveTrackId: string | null
  isFadingToSilence: boolean
  /** True while a user-initiated climate/track load is in flight. */
  isTrackLoading: boolean
  /** Ephemeral indicator: true after a Play-once climate finishes all eligible tracks. */
  isMusicCompleted: boolean
  fadeAnimations: FadeAnimation[]
  /**
   * Per-layer state for the active climate, keyed by layer id. Ephemeral by
   * design: the stored layer holds the scene's authored defaults, and this map
   * is reseeded from them every time the climate is activated, so a session's
   * tweaks can never quietly rewrite a carefully-built scene.
   */
  ambientRuntime: Record<string, AmbientLayerRuntime>
  /** Layer currently being auditioned in the desktop editor, if any. */
  auditioningLayerId: string | null

  setIsPlaying: (isPlaying: boolean) => void
  setVolume: (volume: number) => void
  setMusicVolume: (volume: number) => void
  setAmbientVolume: (volume: number) => void
  setSfxVolume: (volume: number) => void
  setBackgroundDucking: (music: boolean, ambient: boolean) => void
  resetMixerVolumes: () => void
  setActiveClimateId: (id: string | null) => void
  setActiveTrackId: (id: string | null) => void
  setIsFadingToSilence: (isFading: boolean) => void
  setIsTrackLoading: (loading: boolean) => void
  setIsMusicCompleted: (completed: boolean) => void
  startFadeAnimation: (animation: FadeAnimation) => void
  clearAllFadeAnimations: () => void
  setAmbientRuntime: (runtime: Record<string, AmbientLayerRuntime>) => void
  setAmbientLayerEnabled: (layerId: string, enabled: boolean) => void
  setAmbientLayerVolume: (layerId: string, volume: number) => void
  markAmbientLayerTriggered: (layerId: string) => void
  setAmbientLayerSounding: (layerId: string, sounding: boolean) => void
  setAmbientLayerActiveClip: (layerId: string, clipId: string | null) => void
  setAmbientLayerProgress: (
    layerId: string,
    playbackStartedAt?: number,
    playbackDurationMs?: number,
  ) => void
  setAuditioningLayerId: (layerId: string | null) => void
}

function clampVolume(volume: number, fallback: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) : fallback
}

function storedVolume(key: string, fallback: number): number {
  if (typeof localStorage === 'undefined') return fallback
  try {
    const stored = localStorage.getItem(key)
    if (stored === null) return fallback
    return clampVolume(Number(stored), fallback)
  } catch {
    return fallback
  }
}

function persistVolume(key: string, volume: number): number {
  const clamped = clampVolume(volume, 100)
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, String(clamped))
    } catch {
      // Storage unavailable — keep the updated level in memory for this session.
    }
  }
  return clamped
}

export const useAudioStore = create<AudioStore>((set) => ({
  isPlaying: false,
  volume: DEFAULTS.volume,
  musicVolume: storedVolume('ambora:mixer-music', 100),
  ambientVolume: storedVolume('ambora:mixer-ambient', 100),
  sfxVolume: storedVolume('ambora:mixer-sfx', 100),
  isMusicDucking: false,
  isAmbientDucking: false,
  activeClimateId: null,
  activeTrackId: null,
  previousActiveClimateId: null,
  previousActiveTrackId: null,
  isFadingToSilence: false,
  isTrackLoading: false,
  isMusicCompleted: false,
  fadeAnimations: [],
  ambientRuntime: {},
  auditioningLayerId: null,

  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setVolume: (volume) => set((state) => ({ volume: clampVolume(volume, state.volume) })),
  setMusicVolume: (musicVolume) =>
    set({ musicVolume: persistVolume('ambora:mixer-music', musicVolume) }),
  setAmbientVolume: (ambientVolume) =>
    set({ ambientVolume: persistVolume('ambora:mixer-ambient', ambientVolume) }),
  setSfxVolume: (sfxVolume) => set({ sfxVolume: persistVolume('ambora:mixer-sfx', sfxVolume) }),
  setBackgroundDucking: (isMusicDucking, isAmbientDucking) =>
    set((state) =>
      state.isMusicDucking === isMusicDucking && state.isAmbientDucking === isAmbientDucking
        ? state
        : { isMusicDucking, isAmbientDucking },
    ),
  resetMixerVolumes: () =>
    set({
      musicVolume: persistVolume('ambora:mixer-music', 100),
      ambientVolume: persistVolume('ambora:mixer-ambient', 100),
      sfxVolume: persistVolume('ambora:mixer-sfx', 100),
    }),
  setActiveClimateId: (id) =>
    set((state) =>
      state.activeClimateId === id
        ? state
        : {
            previousActiveClimateId: state.activeClimateId,
            previousActiveTrackId: state.activeTrackId,
            activeClimateId: id,
          },
    ),
  setActiveTrackId: (id) => set({ activeTrackId: id }),
  setIsFadingToSilence: (isFading) => set({ isFadingToSilence: isFading }),
  setIsTrackLoading: (isTrackLoading) => set({ isTrackLoading }),
  setIsMusicCompleted: (isMusicCompleted) =>
    set((state) => (state.isMusicCompleted === isMusicCompleted ? state : { isMusicCompleted })),
  startFadeAnimation: (animation) =>
    set((state) => ({
      fadeAnimations: [
        ...state.fadeAnimations.filter((fa) => fa.climateId !== animation.climateId),
        animation,
      ],
    })),
  clearAllFadeAnimations: () => set({ fadeAnimations: [] }),

  setAmbientRuntime: (ambientRuntime) => set({ ambientRuntime }),

  setAmbientLayerEnabled: (layerId, enabled) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      if (!current || current.enabled === enabled) return state
      return {
        ambientRuntime: { ...state.ambientRuntime, [layerId]: { ...current, enabled } },
      }
    }),

  setAmbientLayerVolume: (layerId, volume) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      if (!current || current.volume === volume) return state
      return {
        ambientRuntime: { ...state.ambientRuntime, [layerId]: { ...current, volume } },
      }
    }),

  markAmbientLayerTriggered: (layerId) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      if (!current) return state
      return {
        ambientRuntime: {
          ...state.ambientRuntime,
          [layerId]: { ...current, triggeredAt: Date.now() },
        },
      }
    }),

  setAmbientLayerSounding: (layerId, sounding) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      if (!current || (current.sounding ?? false) === sounding) return state
      return {
        ambientRuntime: {
          ...state.ambientRuntime,
          [layerId]: {
            ...current,
            sounding,
            ...(sounding
              ? {}
              : {
                  activeClipId: undefined,
                  playbackStartedAt: undefined,
                  playbackDurationMs: undefined,
                }),
          },
        },
      }
    }),

  setAmbientLayerActiveClip: (layerId, clipId) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      const nextClipId = clipId ?? undefined
      if (!current || current.activeClipId === nextClipId) return state
      return {
        ambientRuntime: {
          ...state.ambientRuntime,
          [layerId]: { ...current, activeClipId: nextClipId },
        },
      }
    }),

  setAmbientLayerProgress: (layerId, playbackStartedAt, playbackDurationMs) =>
    set((state) => {
      const current = state.ambientRuntime[layerId]
      if (!current) return state
      if (
        current.playbackStartedAt === playbackStartedAt &&
        current.playbackDurationMs === playbackDurationMs
      ) {
        return state
      }
      return {
        ambientRuntime: {
          ...state.ambientRuntime,
          [layerId]: { ...current, playbackStartedAt, playbackDurationMs },
        },
      }
    }),

  setAuditioningLayerId: (auditioningLayerId) => set({ auditioningLayerId }),
}))
