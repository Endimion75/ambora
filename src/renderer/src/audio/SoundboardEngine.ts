import {
  getAudioContext,
  getAudioOutputNode,
  resetBackgroundDuck,
  setBackgroundDuck,
} from './audioContext'
import { localAudioUrl } from '@/lib/localAudioUrl'
import { useAudioStore } from '@/store/audioStore'
import type { SoundboardPlaybackMode, SoundboardSound } from '@/lib/types'
import { resolveSoundboardDucking } from '../../../shared/soundboardDucking'
import { randomPlaybackRate } from './playbackVariation'
import { userFacingAudioFailure } from './probeTrack'
import { audioLog, extOf } from './audioLog'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'

const STOP_FADE_SECONDS = 0.03
const LOOP_STOP_FADE_SECONDS = 0.4

export type SoundboardTriggerAction = 'ignore' | 'stop' | 'restart' | 'start'

export function soundboardTriggerAction(
  mode: SoundboardPlaybackMode,
  active: boolean,
  loading: boolean,
): SoundboardTriggerAction {
  if (mode === 'ignore' && (active || loading)) return 'ignore'
  if ((mode === 'stop' || mode === 'loop') && (active || loading)) return 'stop'
  if (mode === 'restart') return 'restart'
  return 'start'
}

export interface SoundboardActivity {
  playing: boolean
  voiceCount: number
  /** Wall-clock timestamp used by the renderer to animate the newest voice. */
  startedAtMs?: number
  durationMs?: number
}

type ActivityListener = (soundId: string, activity: SoundboardActivity) => void

interface Voice {
  source: AudioBufferSourceNode
  gain: GainNode
  startedAtMs: number
  durationMs?: number
  duckMusicLevel?: number
  duckAmbientLevel?: number
  duckFadeSec?: number
  duckActive?: boolean
}

/** Low-latency, polyphonic playback for campaign-wide sound effects. */
export class SoundboardEngine {
  private static instance: SoundboardEngine | null = null
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private meter: AnalyserNode | null = null
  private volumeUnsub: (() => void) | null = null
  private buffers = new Map<string, AudioBuffer>()
  private decoding = new Map<string, Promise<AudioBuffer>>()
  private voices = new Map<string, Set<Voice>>()
  private generations = new Map<string, number>()
  private pending = new Set<string>()
  private listeners = new Set<ActivityListener>()
  private currentMusicDuckLevel = 100
  private currentAmbientDuckLevel = 100
  private musicDuckIndicator = false
  private ambientDuckIndicator = false
  private musicDuckIndicatorTimer: ReturnType<typeof setTimeout> | null = null
  private ambientDuckIndicatorTimer: ReturnType<typeof setTimeout> | null = null

  static getInstance(): SoundboardEngine {
    if (!SoundboardEngine.instance) SoundboardEngine.instance = new SoundboardEngine()
    return SoundboardEngine.instance
  }

  subscribe(listener: ActivityListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getMeterAnalyser(): AnalyserNode | null {
    return this.meter
  }

  private ensureGraph(): AudioContext {
    const ctx = getAudioContext()
    if (this.ctx !== ctx) {
      this.volumeUnsub?.()
      this.volumeUnsub = null
      this.resetRuntime()
      this.masterGain?.disconnect()
      this.meter?.disconnect()
      this.meter = null
      this.ctx = ctx
      this.buffers.clear()
      this.decoding.clear()
      this.masterGain = ctx.createGain()
      const audio = useAudioStore.getState()
      this.masterGain.gain.value = (audio.volume / 100) * (audio.sfxVolume / 100)
      this.masterGain.connect(getAudioOutputNode())
      if (typeof ctx.createAnalyser === 'function') {
        this.meter = ctx.createAnalyser()
        this.meter.fftSize = 256
        this.meter.smoothingTimeConstant = 0.75
        this.masterGain.connect(this.meter)
      }
      this.volumeUnsub = useAudioStore.subscribe((state, previous) => {
        if (
          (state.volume !== previous.volume || state.sfxVolume !== previous.sfxVolume) &&
          this.masterGain
        ) {
          this.masterGain.gain.setValueAtTime(
            (state.volume / 100) * (state.sfxVolume / 100),
            ctx.currentTime,
          )
        }
      })
    }
    return ctx
  }

  private async decode(sound: SoundboardSound): Promise<AudioBuffer> {
    const cached = this.buffers.get(sound.localFilePath)
    if (cached) return cached
    const pending = this.decoding.get(sound.localFilePath)
    if (pending) return pending

    const promise = (async () => {
      const ctx = this.ensureGraph()
      const token = await window.api.registerAudioPath(sound.localFilePath)
      const response = await fetch(localAudioUrl(token))
      if (!response.ok) throw new Error(`Failed to read file (HTTP ${String(response.status)})`)
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer())
      this.buffers.set(sound.localFilePath, buffer)
      return buffer
    })()
    this.decoding.set(sound.localFilePath, promise)
    try {
      return await promise
    } finally {
      this.decoding.delete(sound.localFilePath)
    }
  }

  async trigger(sound: SoundboardSound, fullVolume = false): Promise<void> {
    this.ensureGraph()
    const mode = sound.playbackMode ?? 'restart'
    const active = (this.voices.get(sound.id)?.size ?? 0) > 0
    const loading = this.pending.has(sound.id)
    const action = soundboardTriggerAction(mode, active, loading)

    if (action === 'ignore') return
    if (action === 'stop') {
      this.stop(sound.id, mode === 'loop' ? LOOP_STOP_FADE_SECONDS : STOP_FADE_SECONDS)
      return
    }

    let generation: number | null = null
    if (mode !== 'multiple') {
      generation = (this.generations.get(sound.id) ?? 0) + 1
      this.generations.set(sound.id, generation)
      this.pending.add(sound.id)
    }

    let buffer: AudioBuffer
    try {
      buffer = await this.decode(sound)
    } catch (error) {
      if (generation !== null && this.generations.get(sound.id) === generation) {
        this.pending.delete(sound.id)
      }
      if (action === 'restart') {
        this.stopVoices(sound.id, STOP_FADE_SECONDS, true)
      }
      const detail = error instanceof Error ? error.message : 'Could not decode audio file'
      const reason = userFacingAudioFailure(detail, true)
      useDiagnosticsStore.getState().setUnplayable(sound.id, { source: 'playback', reason })
      audioLog('soundboard', 'decode-failed', {
        trackId: sound.id,
        title: sound.name,
        localFilePath: sound.localFilePath,
        ext: extOf(sound.localFilePath),
        detail,
      })
      throw new Error(reason)
    }
    if (generation !== null && this.generations.get(sound.id) !== generation) return
    this.pending.delete(sound.id)
    useDiagnosticsStore.getState().clearUnplayable(sound.id)

    const deactivatedDuckFade =
      action === 'restart' ? this.stopVoices(sound.id, STOP_FADE_SECONDS, false) : null

    const activeCtx = this.ensureGraph()
    const source = activeCtx.createBufferSource()
    const gain = activeCtx.createGain()
    const playbackRate = randomPlaybackRate(sound.pitchVariation)
    const ducking = resolveSoundboardDucking(sound)
    const voice: Voice = {
      source,
      gain,
      startedAtMs: Date.now(),
      durationMs: mode === 'loop' ? undefined : (buffer.duration / playbackRate) * 1000,
      ...(ducking
        ? {
            duckMusicLevel: ducking.musicLevel,
            duckAmbientLevel: ducking.ambientLevel,
            duckFadeSec: ducking.fadeSec,
            duckActive: true,
          }
        : {}),
    }
    source.buffer = buffer
    source.loop = mode === 'loop'
    source.playbackRate.value = playbackRate
    gain.gain.value = (fullVolume ? 100 : sound.volume) / 100
    source.connect(gain)
    gain.connect(this.masterGain!)

    const voices = this.voices.get(sound.id) ?? new Set<Voice>()
    voices.add(voice)
    this.voices.set(sound.id, voices)

    source.addEventListener('ended', () => {
      const wasActivelyDucking = voice.duckActive === true
      voice.duckActive = false
      source.disconnect()
      gain.disconnect()
      const live = this.voices.get(sound.id)
      live?.delete(voice)
      if (!live || live.size === 0) {
        this.voices.delete(sound.id)
      }
      if (wasActivelyDucking) {
        this.updateBackgroundDuck(voice.duckFadeSec ?? 0)
      }
      this.emitActivity(sound.id)
    })

    try {
      source.start()
    } catch (error) {
      voice.duckActive = false
      source.disconnect()
      gain.disconnect()
      voices.delete(voice)
      if (voices.size === 0) {
        this.voices.delete(sound.id)
      }
      if (deactivatedDuckFade !== null) {
        this.updateBackgroundDuck(deactivatedDuckFade)
      }
      this.emitActivity(sound.id)
      throw error
    }

    if (voice.duckActive === true) {
      this.updateBackgroundDuck(voice.duckFadeSec ?? 0)
    } else if (deactivatedDuckFade !== null) {
      this.updateBackgroundDuck(deactivatedDuckFade)
    }
    this.emitActivity(sound.id)
  }

  stop(soundId: string, fadeSeconds = STOP_FADE_SECONDS): void {
    this.generations.set(soundId, (this.generations.get(soundId) ?? 0) + 1)
    this.pending.delete(soundId)
    this.stopVoices(soundId, fadeSeconds, true)
  }

  stopAll(fadeSeconds = STOP_FADE_SECONDS): void {
    const soundIds = new Set([...this.voices.keys(), ...this.pending])
    let releasedDuckFade: number | null = null
    for (const soundId of soundIds) {
      this.generations.set(soundId, (this.generations.get(soundId) ?? 0) + 1)
      this.pending.delete(soundId)
      const fade = this.stopVoices(soundId, fadeSeconds, false)
      if (fade !== null) {
        releasedDuckFade = releasedDuckFade === null ? fade : Math.max(releasedDuckFade, fade)
      }
    }
    if (releasedDuckFade !== null) {
      this.updateBackgroundDuck(fadeSeconds <= 0 ? 0 : releasedDuckFade)
    }
  }

  dispose(): void {
    this.volumeUnsub?.()
    this.volumeUnsub = null
    this.resetRuntime()
    this.buffers.clear()
    this.decoding.clear()
    this.masterGain?.disconnect()
    this.masterGain = null
    this.meter?.disconnect()
    this.meter = null
    this.ctx = null
  }

  private clearDuckIndicatorTimers(): void {
    if (this.musicDuckIndicatorTimer) {
      clearTimeout(this.musicDuckIndicatorTimer)
      this.musicDuckIndicatorTimer = null
    }
    if (this.ambientDuckIndicatorTimer) {
      clearTimeout(this.ambientDuckIndicatorTimer)
      this.ambientDuckIndicatorTimer = null
    }
  }

  private resetRuntime(): void {
    const soundIds = new Set([...this.voices.keys(), ...this.pending])
    const voices = [...this.voices.values()].flatMap((entries) => [...entries])
    this.voices.clear()
    this.pending.clear()
    this.generations.clear()
    this.clearDuckIndicatorTimers()
    this.currentMusicDuckLevel = 100
    this.currentAmbientDuckLevel = 100
    this.musicDuckIndicator = false
    this.ambientDuckIndicator = false
    useAudioStore.getState().setBackgroundDucking(false, false)
    resetBackgroundDuck()

    for (const voice of voices) {
      voice.duckActive = false
      try {
        voice.source.stop()
      } catch {
        // A source owned by a closed AudioContext may already be unusable.
      }
      voice.source.disconnect()
      voice.gain.disconnect()
    }
    for (const soundId of soundIds) this.emitActivity(soundId)
  }

  /**
   * Fade out and stop active voices for `soundId`.
   * Returns the maximum configured duck fade duration among deactivated ducking
   * voices, or `null` if none of the stopped voices were actively ducking.
   */
  private stopVoices(
    soundId: string,
    fadeSeconds: number,
    recalculateDuck: boolean,
  ): number | null {
    const voices = this.voices.get(soundId)
    if (!voices || voices.size === 0 || !this.ctx) return null
    const now = this.ctx.currentTime
    let maxDuckFade: number | null = null
    for (const voice of [...voices]) {
      if (voice.duckActive === true) {
        voice.duckActive = false
        const fade = voice.duckFadeSec ?? 0
        maxDuckFade = maxDuckFade === null ? fade : Math.max(maxDuckFade, fade)
      }
      try {
        voice.gain.gain.cancelScheduledValues(now)
        voice.gain.gain.setValueAtTime(voice.gain.gain.value, now)
        voice.gain.gain.linearRampToValueAtTime(0, now + fadeSeconds)
        voice.source.stop(now + fadeSeconds)
      } catch {
        // Source may already be stopped; ducking state has already been cleared.
      }
    }
    if (recalculateDuck && maxDuckFade !== null) {
      this.updateBackgroundDuck(maxDuckFade)
    }
    return maxDuckFade
  }

  /**
   * Recompute independent music and ambient ducking multipliers across all live
   * voices. The strongest active reduction (lowest remaining %) wins per bus.
   * Adapted from Elettrico's `general-controls-and-mixer` contribution (`a95054d`).
   */
  private updateBackgroundDuck(fadeSec: number): void {
    let musicLevel = 100
    let ambientLevel = 100
    for (const voices of this.voices.values()) {
      for (const voice of voices) {
        if (voice.duckActive === true) {
          musicLevel = Math.min(musicLevel, voice.duckMusicLevel ?? 100)
          ambientLevel = Math.min(ambientLevel, voice.duckAmbientLevel ?? 100)
        }
      }
    }

    const prevMusic = this.currentMusicDuckLevel
    const prevAmbient = this.currentAmbientDuckLevel
    this.currentMusicDuckLevel = musicLevel
    this.currentAmbientDuckLevel = ambientLevel

    const duration = Math.max(0, Number.isFinite(fadeSec) ? fadeSec : 0)
    setBackgroundDuck(musicLevel / 100, ambientLevel / 100, duration)

    if (musicLevel < 100) {
      if (this.musicDuckIndicatorTimer) {
        clearTimeout(this.musicDuckIndicatorTimer)
        this.musicDuckIndicatorTimer = null
      }
      this.musicDuckIndicator = true
    } else if (prevMusic < 100) {
      if (this.musicDuckIndicatorTimer) {
        clearTimeout(this.musicDuckIndicatorTimer)
        this.musicDuckIndicatorTimer = null
      }
      if (duration <= 0) {
        this.musicDuckIndicator = false
      } else {
        this.musicDuckIndicator = true
        this.musicDuckIndicatorTimer = setTimeout(() => {
          this.musicDuckIndicatorTimer = null
          if (this.currentMusicDuckLevel === 100) {
            this.musicDuckIndicator = false
            useAudioStore
              .getState()
              .setBackgroundDucking(this.musicDuckIndicator, this.ambientDuckIndicator)
          }
        }, duration * 1000)
      }
    }

    if (ambientLevel < 100) {
      if (this.ambientDuckIndicatorTimer) {
        clearTimeout(this.ambientDuckIndicatorTimer)
        this.ambientDuckIndicatorTimer = null
      }
      this.ambientDuckIndicator = true
    } else if (prevAmbient < 100) {
      if (this.ambientDuckIndicatorTimer) {
        clearTimeout(this.ambientDuckIndicatorTimer)
        this.ambientDuckIndicatorTimer = null
      }
      if (duration <= 0) {
        this.ambientDuckIndicator = false
      } else {
        this.ambientDuckIndicator = true
        this.ambientDuckIndicatorTimer = setTimeout(() => {
          this.ambientDuckIndicatorTimer = null
          if (this.currentAmbientDuckLevel === 100) {
            this.ambientDuckIndicator = false
            useAudioStore
              .getState()
              .setBackgroundDucking(this.musicDuckIndicator, this.ambientDuckIndicator)
          }
        }, duration * 1000)
      }
    }

    useAudioStore
      .getState()
      .setBackgroundDucking(this.musicDuckIndicator, this.ambientDuckIndicator)
  }

  private emitActivity(soundId: string): void {
    const voices = this.voices.get(soundId)
    if (!voices || voices.size === 0) {
      for (const listener of this.listeners) {
        listener(soundId, { playing: false, voiceCount: 0 })
      }
      return
    }

    const newest = [...voices].reduce((latest, voice) =>
      voice.startedAtMs > latest.startedAtMs ? voice : latest,
    )
    const activity: SoundboardActivity = {
      playing: true,
      voiceCount: voices.size,
      startedAtMs: newest.startedAtMs,
      durationMs: newest.durationMs,
    }
    for (const listener of this.listeners) listener(soundId, activity)
  }
}
