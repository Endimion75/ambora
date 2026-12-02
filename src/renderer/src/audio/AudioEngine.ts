import { toast } from 'sonner'
import { CrossfadeManager } from './CrossfadeManager'
import { LocalPlayer } from './LocalPlayer'
import { YouTubePlayer, removeOrphanedYouTubeContainers } from './YouTubePlayer'
import {
  GainNodeVolumeController,
  DirectVolumeController,
  type DirectVolumeTarget,
  type VolumeController,
} from './VolumeController'
import { computeGainCorrection } from './LufsAnalyzer'
import { NormalizationChain } from './NormalizationChain'
import { YouTubeAGC } from './YouTubeAGC'
import {
  ShuffleBag,
  nextSequentialIndex,
  trackOrderFingerprint,
  trackSetFingerprint,
} from './trackSelection'
import { AmbientEngine } from './AmbientEngine'
import { SoundboardEngine } from './SoundboardEngine'
import {
  getAudioContext,
  getMusicOutputNode,
  getBusMeterAnalysers,
  getMusicDuckMultiplier,
  isMusicDuckingActive,
  subscribeMusicDuckMultiplier,
  closeAudioContext,
} from './audioContext'
import { audioLog, extOf } from './audioLog'
import { useAudioStore } from '@/store/audioStore'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import type { Climate, Track } from '@/lib/types'
import { isTrackEnabled } from '../../../shared/track'

export interface NormalizationInfo {
  type: 'lufs' | 'agc' | 'none'
  gainDb: number
  compressorReductionDb: number
  analyser: AnalyserNode | null
}

export interface PlaybackProgress {
  /** Seconds elapsed in the live music track. Always finite and >= 0. */
  positionSec: number
  /**
   * Track length in seconds, or undefined when the player cannot report one
   * yet: YouTube returns 0 until playback starts, and a VBR MP3 with no Xing
   * header reports Infinity until Chromium resolves it.
   */
  durationSec: number | undefined
}

export interface ITrackPlayer {
  load(track: Track): Promise<void>
  play(): void
  pause(): void
  stop(): void
  setVolume(volume: number): void
  getDuration(): number | undefined
  getCurrentTime(): number
  seekTo(timeSec: number): void
  hasEnded(): boolean
  getMediaSource(): MediaElementAudioSourceNode | null
  onEnded(callback: () => void): void
  onError(callback: (error: Error) => void): void
  dispose(): void
}

type ChannelId = 'A' | 'B'
type ChannelState = 'inactive' | 'loading' | 'active' | 'fading-out'
/**
 * `ambient` means a climate with ambient layers but no music tracks is playing:
 * the AmbientEngine is running and no music channel is live, so every
 * channel-touching operation must be skipped.
 */
type EngineState = 'idle' | 'playing' | 'crossfading' | 'fading-to-silence' | 'ambient'

/**
 * Multiplicative volume stage for YouTube players so soundboard music ducking
 * remains orthogonal to mixer, per-climate volume, crossfade, and AGC gain —
 * mirroring the Web Audio `musicOutput` GainNode used for local music.
 */
class YouTubeVolumeStage implements DirectVolumeTarget {
  private baseVolume = 0
  private duckMultiplier: number

  constructor(
    private readonly player: ITrackPlayer,
    initialDuckMultiplier: number,
  ) {
    this.duckMultiplier = initialDuckMultiplier
  }

  setVolume(volume: number): void {
    this.baseVolume = volume
    this.apply()
  }

  setDuckMultiplier(multiplier: number): void {
    this.duckMultiplier = multiplier
    this.apply()
  }

  private apply(): void {
    this.player.setVolume(Math.max(0, Math.min(1, this.baseVolume * this.duckMultiplier)))
  }
}

interface Channel {
  id: ChannelId
  gainNode: GainNode
  player: ITrackPlayer | null
  volumeController: VolumeController | null
  youtubeVolumeStage: YouTubeVolumeStage | null
  state: ChannelState
}

interface ClimatePlaybackSnapshot {
  trackId: string
  positionSec: number
  trackFingerprint: string
  playedOnceTrackIds?: string[]
}

interface ResolvedClimatePlaybackSnapshot {
  trackIndex: number
  positionSec: number
  playedOnceTrackIds?: string[]
}

const FADE_IN_DURATION = 1
const FADE_TO_SILENCE_DURATION = 3
const TRACK_CROSSFADE_DURATION = 2
// Extra lead time (on top of the crossfade length) for loading the next track so
// it is ready to overlap the outgoing one instead of starting from silence.
const NEAR_END_PRELOAD_MARGIN = 1
// How often to poll the active track's position to detect the near-end window.
const POSITION_POLL_MS = 250

export class AudioEngine {
  private static instance: AudioEngine | null = null

  private audioContext: AudioContext | null = null
  private channelA: Channel | null = null
  private channelB: Channel | null = null
  private activeChannelId: ChannelId = 'A'
  private crossfadeManager: CrossfadeManager
  private engineState: EngineState = 'idle'

  private currentClimate: Climate | null = null
  private currentTrackIndex = 0
  /**
   * Stable track IDs already played in the active Play-once run. Ephemeral
   * runtime state (never persisted or exported). Adapted from Elettrico's a95054d.
   */
  private playedOnceTrackIds = new Set<string>()
  private pendingActiveChannelId: ChannelId | null = null
  private activationSeq = 0
  private isActivationLoading = false

  private volumeUnsub: (() => void) | null = null
  private musicDuckUnsub: (() => void) | null = null
  private onDurationAvailable: ((trackId: string, duration: number) => void) | null = null
  private climateSnapshots = new Map<string, ClimatePlaybackSnapshot>()
  /** Current loaded climate that must start at track 1 / second 0 on its next play. */
  private pendingRestartClimateId: string | null = null
  private channelNormChains = new Map<ChannelId, NormalizationChain>()
  private youtubeAGC = new YouTubeAGC()
  private positionInterval: ReturnType<typeof setInterval> | null = null
  private autoAdvancing = false
  // Tracks that failed to load/play this climate session, so selection skips them
  // instead of repeatedly landing on them. Cleared on (re)activation and goIdle.
  private failedTrackIds = new Set<string>()
  private shuffleBag = new ShuffleBag()
  private ambient = AmbientEngine.getInstance()
  /** In-flight main-process LUFS job id — cancelled when the channel advances. */
  private activeLufsRequestId: string | null = null

  private constructor() {
    this.crossfadeManager = new CrossfadeManager()
  }

  static getInstance(): AudioEngine {
    if (!AudioEngine.instance) {
      AudioEngine.instance = new AudioEngine()
    }
    return AudioEngine.instance
  }

  setOnDurationAvailable(callback: (trackId: string, duration: number) => void): void {
    this.onDurationAvailable = callback
  }

  /**
   * Remove recovered track IDs from the current session's failed-track set
   * without interrupting or restarting live playback.
   */
  clearFailedTrackIds(trackIds: Iterable<string>): void {
    for (const trackId of trackIds) {
      this.failedTrackIds.delete(trackId)
    }
  }

  private reportDuration(track: Track, player: ITrackPlayer): void {
    if (track.duration !== undefined) return

    const tryReport = (): void => {
      const dur = player.getDuration()
      if (dur !== undefined && dur > 0) {
        this.onDurationAvailable?.(track.id, dur)
      }
    }

    // Try immediately (works for local files)
    tryReport()

    // Retry for YouTube where getDuration() may return 0 until playback starts
    if (track.source === 'youtube') {
      setTimeout(tryReport, 1000)
      setTimeout(tryReport, 3000)
    }
  }

  private ensureContext(): AudioContext {
    if (!this.audioContext) {
      // Shared with the AmbientEngine so music and ambient graph into one output.
      this.audioContext = getAudioContext()

      const gainA = this.audioContext.createGain()
      gainA.gain.value = 0
      gainA.connect(getMusicOutputNode())
      this.channelA = {
        id: 'A',
        gainNode: gainA,
        player: null,
        volumeController: null,
        youtubeVolumeStage: null,
        state: 'inactive',
      }

      const gainB = this.audioContext.createGain()
      gainB.gain.value = 0
      gainB.connect(getMusicOutputNode())
      this.channelB = {
        id: 'B',
        gainNode: gainB,
        player: null,
        volumeController: null,
        youtubeVolumeStage: null,
        state: 'inactive',
      }

      this.subscribeToVolumeChanges()
      this.musicDuckUnsub?.()
      this.musicDuckUnsub = subscribeMusicDuckMultiplier((multiplier) => {
        this.channelA?.youtubeVolumeStage?.setDuckMultiplier(multiplier)
        this.channelB?.youtubeVolumeStage?.setDuckMultiplier(multiplier)
      })
      this.startPositionMonitor()
    }

    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume()
    }

    return this.audioContext
  }

  private getChannel(id: ChannelId): Channel {
    return id === 'A' ? this.channelA! : this.channelB!
  }

  private getActiveChannel(): Channel {
    return this.getChannel(this.activeChannelId)
  }

  private getInactiveChannelId(): ChannelId {
    return this.activeChannelId === 'A' ? 'B' : 'A'
  }

  private getVolume01(): number {
    const { volume, musicVolume } = useAudioStore.getState()
    const master = (volume / 100) * (musicVolume / 100)
    const climateMusic = Math.max(0, Math.min(100, this.currentClimate?.musicVolume ?? 100)) / 100
    return master * climateMusic
  }

  private getActiveChannelVolume01(channel: Channel, overrideMaster01?: number): number {
    const { volume, musicVolume } = useAudioStore.getState()
    const master01 = overrideMaster01 ?? volume / 100
    const climateMusic = Math.max(0, Math.min(100, this.currentClimate?.musicVolume ?? 100)) / 100
    const base = master01 * (musicVolume / 100) * climateMusic
    if (this.youtubeAGC.isActive() && channel.volumeController instanceof DirectVolumeController) {
      return base * this.youtubeAGC.getCurrentGain()
    }
    return base
  }

  private updateStore(
    updates: Partial<{
      isPlaying: boolean
      activeClimateId: string | null
      activeTrackId: string | null
      isFadingToSilence: boolean
      isTrackLoading: boolean
      isMusicCompleted: boolean
    }>,
  ): void {
    const store = useAudioStore.getState()
    if (updates.isPlaying !== undefined) store.setIsPlaying(updates.isPlaying)
    if (updates.activeClimateId !== undefined) store.setActiveClimateId(updates.activeClimateId)
    if (updates.activeTrackId !== undefined) store.setActiveTrackId(updates.activeTrackId)
    if (updates.isFadingToSilence !== undefined)
      store.setIsFadingToSilence(updates.isFadingToSilence)
    if (updates.isTrackLoading !== undefined) store.setIsTrackLoading(updates.isTrackLoading)
    if (updates.isMusicCompleted !== undefined) store.setIsMusicCompleted(updates.isMusicCompleted)
  }

  private subscribeToVolumeChanges(): void {
    this.volumeUnsub = useAudioStore.subscribe((state, prev) => {
      if (
        (state.volume !== prev.volume || state.musicVolume !== prev.musicVolume) &&
        this.engineState === 'playing'
      ) {
        const channel = this.getActiveChannel()
        if (channel.volumeController) {
          this.crossfadeManager.setImmediate(
            channel.volumeController,
            this.getActiveChannelVolume01(channel),
          )
        }
      }
    })
  }

  private createPlayer(track: Track): ITrackPlayer {
    if (track.source === 'youtube') {
      return new YouTubePlayer()
    }
    return new LocalPlayer(this.ensureContext())
  }

  private createVolumeController(player: ITrackPlayer, channel: Channel): VolumeController {
    if (player.getMediaSource() !== null) {
      // Local file — volume through GainNode
      channel.youtubeVolumeStage = null
      return new GainNodeVolumeController(channel.gainNode)
    }
    // YouTube — volume through player.setVolume() via RAF, multiplied by music ducking
    const stage = new YouTubeVolumeStage(player, getMusicDuckMultiplier())
    channel.youtubeVolumeStage = stage
    return new DirectVolumeController(stage)
  }

  private connectPlayer(player: ITrackPlayer, channel: Channel): void {
    const source = player.getMediaSource()
    if (source) {
      const ctx = this.audioContext!
      const chain = new NormalizationChain(ctx)
      source.connect(chain.input)
      chain.output.connect(channel.gainNode)
      this.channelNormChains.set(channel.id, chain)
    }
  }

  private disposeChannel(channel: Channel): void {
    if (channel.volumeController) {
      if (channel.volumeController instanceof DirectVolumeController) {
        channel.volumeController.dispose()
      }
      channel.volumeController = null
    }
    channel.youtubeVolumeStage = null
    const normChain = this.channelNormChains.get(channel.id)
    if (normChain) {
      normChain.dispose()
      this.channelNormChains.delete(channel.id)
    }
    if (channel.player) {
      channel.player.stop()
      channel.player.dispose()
      channel.player = null
    }
    channel.state = 'inactive'
    // Reset the GainNode to 0 for local file routing
    const now = channel.gainNode.context.currentTime
    channel.gainNode.gain.cancelScheduledValues(now)
    channel.gainNode.gain.setValueAtTime(0, now)
  }

  private sortedTracks(climate: Climate): Track[] {
    return [...climate.tracks].sort((a, b) => a.order - b.order)
  }

  private disabledTrackIds(tracks: readonly Track[]): Set<string> {
    const disabled = new Set<string>()
    for (const track of tracks) {
      if (!isTrackEnabled(track)) disabled.add(track.id)
    }
    return disabled
  }

  private getShuffleFingerprint(sorted: readonly Track[]): string {
    return trackOrderFingerprint(
      sorted.map((track) => `${track.id}:${isTrackEnabled(track) ? '1' : '0'}`),
    )
  }

  private isOnceMode(climate: Climate | null = this.currentClimate): boolean {
    return climate?.musicPlaybackMode === 'once'
  }

  private isShuffleOrder(climate: Climate | null = this.currentClimate): boolean {
    return (climate?.musicTrackOrder ?? 'shuffle') === 'shuffle'
  }

  private markTrackPlayedOnce(trackId: string): void {
    if (this.isOnceMode()) {
      this.playedOnceTrackIds.add(trackId)
    }
  }

  private onceExcludedTrackIds(tracks: readonly Track[]): Set<string> {
    const excluded = this.disabledTrackIds(tracks)
    if (this.isOnceMode()) {
      for (const trackId of this.playedOnceTrackIds) {
        excluded.add(trackId)
      }
    }
    return excluded
  }

  private hasUnplayedOnceTrack(climate: Climate | null = this.currentClimate): boolean {
    if (!climate || !this.isOnceMode(climate)) return true
    return climate.tracks.some(
      (track) =>
        isTrackEnabled(track) &&
        !this.failedTrackIds.has(track.id) &&
        !this.playedOnceTrackIds.has(track.id),
    )
  }

  private getNextTrackIndex(): number {
    if (!this.currentClimate || this.currentClimate.tracks.length === 0) return -1
    const sorted = this.sortedTracks(this.currentClimate)
    const isOnce = this.isOnceMode(this.currentClimate)
    const hardExcluded = this.onceExcludedTrackIds(sorted)
    const eligibleCount = sorted.filter(
      (track) => !hardExcluded.has(track.id) && (!isOnce || !this.failedTrackIds.has(track.id)),
    ).length
    if (eligibleCount === 0) return -1

    const ids = sorted.map((t) => t.id)
    const allowFailedFallback = !isOnce

    if (!this.isShuffleOrder(this.currentClimate) || eligibleCount <= 1) {
      return nextSequentialIndex(
        this.currentTrackIndex,
        ids,
        this.failedTrackIds,
        hardExcluded,
        allowFailedFallback,
      )
    }

    return this.shuffleBag.next(
      ids,
      this.failedTrackIds,
      this.currentTrackIndex,
      this.getShuffleFingerprint(sorted),
      hardExcluded,
      allowFailedFallback,
    )
  }

  private getTrackSetFingerprint(climate: Climate): string {
    return trackSetFingerprint(climate.tracks.map((track) => track.id))
  }

  private saveClimateSnapshot(): void {
    if (!this.currentClimate) return
    if (this.pendingRestartClimateId === this.currentClimate.id) return
    const channel = this.getActiveChannel()
    if (!channel.player) return
    const track = this.sortedTracks(this.currentClimate)[this.currentTrackIndex]
    if (!track || !isTrackEnabled(track)) return

    this.climateSnapshots.set(this.currentClimate.id, {
      trackId: track.id,
      positionSec: channel.player.getCurrentTime(),
      trackFingerprint: this.getTrackSetFingerprint(this.currentClimate),
      ...(this.isOnceMode(this.currentClimate)
        ? { playedOnceTrackIds: [...this.playedOnceTrackIds] }
        : {}),
    })
  }

  private getClimateSnapshot(climate: Climate): ResolvedClimatePlaybackSnapshot | null {
    const snapshot = this.climateSnapshots.get(climate.id)
    if (!snapshot) return null
    if (snapshot.trackFingerprint !== this.getTrackSetFingerprint(climate)) {
      this.climateSnapshots.delete(climate.id)
      return null
    }
    const trackIndex = this.sortedTracks(climate).findIndex(
      (track) => track.id === snapshot.trackId && isTrackEnabled(track),
    )
    if (trackIndex === -1) {
      this.climateSnapshots.delete(climate.id)
      return null
    }
    return {
      trackIndex,
      positionSec: snapshot.positionSec,
      ...(snapshot.playedOnceTrackIds ? { playedOnceTrackIds: snapshot.playedOnceTrackIds } : {}),
    }
  }

  private async loadAndPlayOnChannel(
    channel: Channel,
    track: Track,
    seekToSec?: number,
    loadSeq?: number,
  ): Promise<boolean> {
    if (!isTrackEnabled(track)) return false

    if (channel.player) {
      if (channel.volumeController instanceof DirectVolumeController) {
        channel.volumeController.dispose()
      }
      channel.volumeController = null
      channel.youtubeVolumeStage = null
      const normChain = this.channelNormChains.get(channel.id)
      if (normChain) {
        normChain.dispose()
        this.channelNormChains.delete(channel.id)
      }
      channel.player.stop()
      channel.player.dispose()
      channel.player = null
    }

    channel.state = 'loading'
    const player = this.createPlayer(track)
    channel.player = player

    try {
      await player.load(track)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load track'
      // Suppress the toast when a newer activation superseded this load (e.g. the
      // user skipped tracks rapidly) — the aborted load is expected, not a failure.
      const superseded = loadSeq !== undefined && this.activationSeq !== loadSeq
      if (!superseded) {
        toast.error(`Skipping "${track.title}": ${message}`)
        // Remember genuine failures so selection skips this track for the rest of
        // the session instead of repeatedly landing on it.
        this.failedTrackIds.add(track.id)
        // Surface it in the UI (persists past the engine's per-session reset).
        useDiagnosticsStore.getState().setUnplayable(track.id, {
          source: 'playback',
          reason: message,
        })
      }
      audioLog('playback', 'load-failed', {
        trackId: track.id,
        title: track.title,
        trackSource: track.source,
        localFilePath: track.localFilePath,
        ext: extOf(track.localFilePath),
        outcome: superseded ? 'superseded' : 'skipped',
        detail: message,
      })
      player.dispose()
      if (channel.player === player) {
        channel.player = null
        channel.state = 'inactive'
      }
      return false
    }

    if (loadSeq !== undefined && this.activationSeq !== loadSeq) {
      player.stop()
      player.dispose()
      if (channel.player === player) {
        channel.player = null
        channel.state = 'inactive'
      }
      return false
    }

    this.failedTrackIds.delete(track.id)
    useDiagnosticsStore.getState().clearUnplayable(track.id)

    this.connectPlayer(player, channel)

    const controller = this.createVolumeController(player, channel)
    channel.volumeController = controller

    // Ensure volume starts at 0 before play — the crossfade will ramp it up.
    // For YouTube this prevents a burst at 100% before the first RAF tick.
    controller.setImmediate(0)

    player.play()
    if (seekToSec && seekToSec > 0) {
      player.seekTo(seekToSec)
    }

    player.onEnded(() => this.handleTrackEnded())
    player.onError((err) => {
      toast.error(`Playback error: ${err.message}`)
      // A track that errors mid-playback is treated as ended; remember it so we
      // don't crossfade straight back into the same broken track.
      this.failedTrackIds.add(track.id)
      useDiagnosticsStore.getState().setUnplayable(track.id, {
        source: 'playback',
        reason: err.message,
      })
      audioLog('playback', 'runtime-error', {
        trackId: track.id,
        title: track.title,
        trackSource: track.source,
        localFilePath: track.localFilePath,
        ext: extOf(track.localFilePath),
        detail: err.message,
      })
      this.handleTrackEnded()
    })

    this.reportDuration(track, player)

    // Apply LUFS normalization for local files
    if (track.source === 'local' && track.localFilePath) {
      this.applyNormalization(channel, player, track.localFilePath)
    }

    return true
  }

  private cancelActiveLufs(): void {
    if (this.activeLufsRequestId) {
      window.api.cancelLufs(this.activeLufsRequestId)
      this.activeLufsRequestId = null
    }
  }

  private applyNormalization(channel: Channel, player: ITrackPlayer, filePath: string): void {
    const chain = this.channelNormChains.get(channel.id)
    if (!chain) return

    // The main process fingerprints, checks its content-addressed cache, and
    // runs FFmpeg only on a miss. Cancel stale work on rapid switches.
    this.cancelActiveLufs()
    const requestId = crypto.randomUUID()
    this.activeLufsRequestId = requestId

    void window.api
      .getLufs(filePath, requestId)
      .then((result) => {
        if (this.activeLufsRequestId === requestId) {
          this.activeLufsRequestId = null
        }
        if (!result.ok) {
          if (!result.cancelled) {
            audioLog('lufs', 'analysis-failed', {
              localFilePath: filePath,
              ext: extOf(filePath),
              detail: result.reason,
            })
          }
          return
        }
        const { gainCorrection } = computeGainCorrection(result.integratedLufs)
        // Only apply if this chain is still driving this same player
        const currentChain = this.channelNormChains.get(channel.id)
        if (currentChain === chain && channel.player === player) {
          // Cache hits are known before playback begins; a short ramp avoids
          // an audible step. Fresh FFmpeg analyses retain the gentler ramp.
          chain.setNormalizationGain(gainCorrection, result.cached ? 0.1 : 0.5)
        }
      })
      .catch((err) => {
        if (this.activeLufsRequestId === requestId) {
          this.activeLufsRequestId = null
        }
        audioLog('lufs', 'analysis-failed', {
          localFilePath: filePath,
          ext: extOf(filePath),
          detail: err instanceof Error ? err.message : String(err),
        })
      })
  }

  private startYouTubeAGC(channel: Channel): void {
    if (!this.audioContext || !(channel.volumeController instanceof DirectVolumeController)) return

    const controller = channel.volumeController
    this.youtubeAGC.start(
      this.audioContext,
      (gain) => {
        // Multiply AGC gain with the user's volume setting
        if (this.engineState === 'playing' && controller === channel.volumeController) {
          const userVolume = this.getVolume01()
          controller.setImmediate(userVolume * gain)
        }
      },
      () => this.getVolume01(),
      () => isMusicDuckingActive(),
    )
  }

  private stopYouTubeAGC(): void {
    this.youtubeAGC.stop()
  }

  private startPositionMonitor(): void {
    if (this.positionInterval !== null) return
    this.positionInterval = setInterval(() => this.checkNearEnd(), POSITION_POLL_MS)
  }

  private stopPositionMonitor(): void {
    if (this.positionInterval === null) return
    clearInterval(this.positionInterval)
    this.positionInterval = null
  }

  // Detects when the active track is approaching its end and starts the crossfade
  // to the next track early, so the two overlap (a real crossfade) instead of the
  // next track fading in only after the current one has fully stopped. Tracks with
  // an unknown duration or shorter than the crossfade window fall back to the
  // `ended`-triggered advance in handleTrackEnded().
  private checkNearEnd(): void {
    if (this.engineState !== 'playing' || this.autoAdvancing || !this.currentClimate) return

    const player = this.getActiveChannel().player
    if (!player) return

    const duration = player.getDuration()
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return

    const crossfade = this.currentClimate.crossfadeDuration
    // Only worth an overlapping crossfade if the track is longer than the window.
    if (duration <= crossfade + NEAR_END_PRELOAD_MARGIN) return

    const remaining = duration - player.getCurrentTime()
    if (remaining > crossfade + NEAR_END_PRELOAD_MARGIN) return

    // In Play-once mode, let the final track play all the way to its natural end.
    if (this.isOnceMode() && !this.hasUnplayedOnceTrack()) return

    const nextIdx = this.getNextTrackIndex()
    if (nextIdx === -1) {
      if (this.isOnceMode()) return
      this.stopMusicOnly()
      return
    }

    this.triggerAdvance(nextIdx, crossfade)
  }

  // Single guarded entry point for auto-advances. Holds `autoAdvancing` for the
  // whole load phase so a track that ends (or a poll tick) while an advance is
  // still loading cannot spawn a second, concurrent advanceToTrack — the race
  // behind abrupt mid-track cuts.
  private triggerAdvance(nextIndex: number, crossfadeDuration?: number): void {
    if (this.autoAdvancing) return
    this.autoAdvancing = true
    void this.advanceToTrack(nextIndex, crossfadeDuration)
      .catch(() => {})
      .finally(() => {
        this.autoAdvancing = false
      })
  }

  private handleTrackEnded(): void {
    if (this.engineState !== 'playing' || this.isActivationLoading || this.autoAdvancing) {
      return
    }

    if (!this.currentClimate) return

    if (this.isOnceMode() && !this.hasUnplayedOnceTrack()) {
      this.finishOncePlayback(0)
      return
    }

    const nextIdx = this.getNextTrackIndex()
    if (nextIdx === -1) {
      if (this.isOnceMode()) {
        this.finishOncePlayback(0)
      } else {
        this.stopMusicOnly()
      }
      return
    }

    this.triggerAdvance(nextIdx)
  }

  private completePendingCrossfade(): void {
    if (this.engineState !== 'crossfading' || !this.pendingActiveChannelId) return

    this.crossfadeManager.cancelAll()

    const inId = this.pendingActiveChannelId
    const outId: ChannelId = inId === 'A' ? 'B' : 'A'
    const outChannel = this.getChannel(outId)
    const inChannel = this.getChannel(inId)

    this.disposeChannel(outChannel)
    inChannel.state = 'active'
    if (inChannel.volumeController) {
      this.crossfadeManager.setImmediate(inChannel.volumeController, this.getVolume01())
    }
    this.activeChannelId = inId
    this.pendingActiveChannelId = null
    this.engineState = 'playing'
  }

  private handleOnceAdvanceExhausted(enabledTracks: readonly Track[]): void {
    if (this.playedOnceTrackIds.size > 0) {
      const outChannel = this.channelA && this.channelB ? this.getActiveChannel() : null
      const outStillPlaying = Boolean(outChannel?.player && !outChannel.player.hasEnded())
      this.finishOncePlayback(outStillPlaying ? FADE_IN_DURATION : 0)
      return
    }

    const failedCount = enabledTracks.filter((t) => this.failedTrackIds.has(t.id)).length
    audioLog('select', 'advance-exhausted', {
      failedCount,
      trackCount: enabledTracks.length,
    })
    toast.error(
      failedCount >= enabledTracks.length
        ? 'All tracks failed to load'
        : `${failedCount} of ${enabledTracks.length} tracks couldn't be played`,
    )
    if ((this.currentClimate?.ambientLayers ?? []).length > 0) {
      this.stopMusicOnly(0)
    } else {
      this.goIdle()
    }
  }

  private async advanceToTrack(
    nextIndex: number,
    crossfadeDuration: number = TRACK_CROSSFADE_DURATION,
  ): Promise<void> {
    if (!this.currentClimate) return
    const mySeq = this.activationSeq

    const sorted = this.sortedTracks(this.currentClimate)
    if (sorted.length === 0) {
      this.goIdle()
      return
    }

    const isOnce = this.isOnceMode()
    const hardExcluded = this.onceExcludedTrackIds(sorted)
    const allowFailedFallback = !isOnce
    const enabledTracks = sorted.filter(isTrackEnabled)
    if (enabledTracks.length === 0) {
      this.stopMusicOnly()
      return
    }

    if (isOnce && !this.hasUnplayedOnceTrack()) {
      this.handleOnceAdvanceExhausted(enabledTracks)
      return
    }

    const ids = sorted.map((t) => t.id)
    const failedEnabledCount = enabledTracks.filter((t) => this.failedTrackIds.has(t.id)).length

    // Every enabled track is already known-bad this session — don't churn
    // through guaranteed failures (which would re-toast each one); just stop.
    if (failedEnabledCount >= enabledTracks.length) {
      audioLog('select', 'all-tracks-failed', {
        failedCount: failedEnabledCount,
        trackCount: enabledTracks.length,
      })
      toast.error('All tracks failed to load')
      if (isOnce && (this.currentClimate.ambientLayers ?? []).length > 0) {
        this.stopMusicOnly(0)
      } else {
        this.goIdle()
      }
      return
    }

    let idx =
      nextIndex >= 0 &&
      nextIndex < sorted.length &&
      !hardExcluded.has(sorted[nextIndex].id) &&
      (!isOnce || !this.failedTrackIds.has(sorted[nextIndex].id))
        ? nextIndex
        : nextSequentialIndex(
            nextIndex < 0 ? -1 : nextIndex % sorted.length,
            ids,
            this.failedTrackIds,
            hardExcluded,
            allowFailedFallback,
          )
    if (idx === -1) {
      if (isOnce) {
        this.handleOnceAdvanceExhausted(enabledTracks)
      } else {
        this.stopMusicOnly()
      }
      return
    }

    for (let attempts = 0; attempts < enabledTracks.length; attempts++) {
      this.currentTrackIndex = idx
      const track = sorted[idx]

      if (hardExcluded.has(track.id)) {
        idx = nextSequentialIndex(idx, ids, this.failedTrackIds, hardExcluded, allowFailedFallback)
        if (idx === -1) {
          if (isOnce) {
            this.handleOnceAdvanceExhausted(enabledTracks)
          } else {
            this.stopMusicOnly()
          }
          return
        }
        continue
      }

      // Skip tracks already known to fail (unless every enabled track has failed in loop mode)
      // so a few broken files don't repeatedly interrupt or collapse selection.
      if (
        this.failedTrackIds.has(track.id) &&
        (isOnce || failedEnabledCount < enabledTracks.length)
      ) {
        idx = nextSequentialIndex(idx, ids, this.failedTrackIds, hardExcluded, allowFailedFallback)
        if (idx === -1) {
          if (isOnce) {
            this.handleOnceAdvanceExhausted(enabledTracks)
          } else {
            this.stopMusicOnly()
          }
          return
        }
        continue
      }

      this.updateStore({ activeTrackId: track.id, isMusicCompleted: false })

      const inId = this.getInactiveChannelId()
      const inChannel = this.getChannel(inId)
      const outChannel = this.getActiveChannel()

      this.stopYouTubeAGC()
      const loaded = await this.loadAndPlayOnChannel(inChannel, track, undefined, mySeq)
      if (this.activationSeq !== mySeq) return
      if (loaded) {
        this.markTrackPlayedOnce(track.id)
        const incomingTrackSource = track.source

        if (outChannel.volumeController) {
          this.engineState = 'crossfading'
          this.pendingActiveChannelId = inId

          // Clamp the crossfade to the outgoing track's remaining time: a manual
          // skip (lots of time left) stays snappy at the requested length, while a
          // near-end auto-advance fades out exactly as the track ends instead of
          // overrunning into silence.
          let fade = crossfadeDuration
          const outPlayer = outChannel.player
          if (outPlayer) {
            const outDuration = outPlayer.getDuration()
            if (outDuration !== undefined && Number.isFinite(outDuration) && outDuration > 0) {
              const outRemaining = outDuration - outPlayer.getCurrentTime()
              if (outRemaining > 0.3) fade = Math.min(fade, outRemaining)
            }
          }

          this.crossfadeManager.crossfade(
            outChannel.id,
            outChannel.volumeController,
            inChannel.id,
            inChannel.volumeController!,
            this.getVolume01(),
            fade,
            () => {
              if (this.activationSeq !== mySeq) return
              this.disposeChannel(outChannel)
              inChannel.state = 'active'
              this.activeChannelId = inId
              this.pendingActiveChannelId = null
              this.engineState = 'playing'

              if (incomingTrackSource === 'youtube') {
                this.startYouTubeAGC(inChannel)
              }
              // Track may have ended during crossfade — advance if so
              if (inChannel.player?.hasEnded()) {
                this.handleTrackEnded()
              }
            },
          )
        } else {
          inChannel.state = 'active'
          this.activeChannelId = inId
          this.pendingActiveChannelId = null
          this.engineState = 'playing'

          if (incomingTrackSource === 'youtube') {
            this.startYouTubeAGC(inChannel)
          }
          this.crossfadeManager.fadeChannel(
            inChannel.id,
            inChannel.volumeController!,
            this.getVolume01(),
            FADE_IN_DURATION,
          )
        }
        return
      }

      idx = nextSequentialIndex(idx, ids, this.failedTrackIds, hardExcluded, allowFailedFallback)
      if (idx === -1) {
        if (isOnce) {
          this.handleOnceAdvanceExhausted(enabledTracks)
        } else {
          this.stopMusicOnly()
        }
        return
      }
    }

    if (isOnce) {
      this.handleOnceAdvanceExhausted(enabledTracks)
      return
    }

    // Nothing in this pass could load. Keep the message honest about how many
    // enabled tracks are unplayable so a mostly-working climate reads
    // differently from a fully-broken one.
    const failedCount = enabledTracks.filter((t) => this.failedTrackIds.has(t.id)).length
    audioLog('select', 'advance-exhausted', {
      failedCount,
      trackCount: enabledTracks.length,
    })
    toast.error(
      failedCount >= enabledTracks.length
        ? 'All tracks failed to load'
        : `${failedCount} of ${enabledTracks.length} tracks couldn't be played`,
    )
    this.goIdle()
  }

  /**
   * Finish a Play-once music run while leaving ambient layers and soundboard
   * playback completely unaffected. Adapted from Elettrico's a95054d.
   */
  private finishOncePlayback(fadeOutSec = 0): void {
    const climate = this.currentClimate
    if (!climate) return

    const mySeq = ++this.activationSeq
    this.isActivationLoading = false
    this.autoAdvancing = false
    this.stopYouTubeAGC()
    this.cancelActiveLufs()
    this.climateSnapshots.delete(climate.id)

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }
    this.crossfadeManager.cancelAll()

    const activeChannel = this.channelA && this.channelB ? this.getActiveChannel() : null
    const inactiveChannel =
      this.channelA && this.channelB ? this.getChannel(this.getInactiveChannelId()) : null

    if (inactiveChannel) {
      this.disposeChannel(inactiveChannel)
    }
    if (activeChannel) {
      if (fadeOutSec > 0 && activeChannel.volumeController) {
        this.crossfadeManager.fadeChannel(
          activeChannel.id,
          activeChannel.volumeController,
          0,
          fadeOutSec,
          () => {
            if (this.activationSeq !== mySeq) return
            this.disposeChannel(activeChannel)
            removeOrphanedYouTubeContainers()
          },
        )
      } else {
        this.disposeChannel(activeChannel)
        removeOrphanedYouTubeContainers()
      }
    } else {
      if (this.channelA) this.disposeChannel(this.channelA)
      if (this.channelB) this.disposeChannel(this.channelB)
      removeOrphanedYouTubeContainers()
    }

    this.pendingActiveChannelId = null
    useAudioStore.getState().clearAllFadeAnimations()

    const ambientContinues = (climate.ambientLayers ?? []).length > 0
    this.engineState = ambientContinues ? 'ambient' : 'idle'
    this.updateStore({
      activeTrackId: null,
      isPlaying: ambientContinues,
      isFadingToSilence: false,
      isTrackLoading: false,
      isMusicCompleted: true,
    })
  }

  /**
   * Stop only music playback on the active climate while keeping ambient layers
   * and soundboard functionality completely unaffected. Keeps `currentClimate`
   * active so re-enabling a track can resume music without restarting the scene.
   */
  private stopMusicOnly(fadeOutSec = FADE_IN_DURATION): void {
    const mySeq = ++this.activationSeq
    this.isActivationLoading = false
    this.autoAdvancing = false
    this.stopYouTubeAGC()
    this.cancelActiveLufs()

    if (this.currentClimate) {
      this.climateSnapshots.delete(this.currentClimate.id)
    }

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }
    this.crossfadeManager.cancelAll()

    const activeChannel = this.channelA && this.channelB ? this.getActiveChannel() : null
    const inactiveChannel =
      this.channelA && this.channelB ? this.getChannel(this.getInactiveChannelId()) : null

    if (inactiveChannel) {
      this.disposeChannel(inactiveChannel)
    }
    if (activeChannel) {
      if (fadeOutSec > 0 && activeChannel.volumeController) {
        this.crossfadeManager.fadeChannel(
          activeChannel.id,
          activeChannel.volumeController,
          0,
          fadeOutSec,
          () => {
            if (this.activationSeq !== mySeq) return
            this.disposeChannel(activeChannel)
            removeOrphanedYouTubeContainers()
          },
        )
      } else {
        this.disposeChannel(activeChannel)
        removeOrphanedYouTubeContainers()
      }
    } else {
      if (this.channelA) this.disposeChannel(this.channelA)
      if (this.channelB) this.disposeChannel(this.channelB)
      removeOrphanedYouTubeContainers()
    }

    this.pendingActiveChannelId = null
    this.engineState = 'ambient'
    this.updateStore({
      activeTrackId: null,
      isTrackLoading: false,
      isMusicCompleted: false,
    })
  }

  /**
   * Start music playback on the already-active climate without restarting its
   * ambient stack. Used when tracks are re-enabled after all tracks were
   * disabled, when replaying completed Play-once music, or when playing/resuming
   * into an active ambience-only state.
   */
  private async startMusicOnActiveClimate(preferredTrackIndex?: number): Promise<void> {
    if (!this.currentClimate) return
    const sorted = this.sortedTracks(this.currentClimate)
    const isOnce = this.isOnceMode(this.currentClimate)
    const hardExcluded = this.onceExcludedTrackIds(sorted)
    const allowFailedFallback = !isOnce
    const enabledTracks = sorted.filter(isTrackEnabled)
    if (enabledTracks.length === 0) return

    const eligibleTracks = sorted.filter(
      (track) => !hardExcluded.has(track.id) && (!isOnce || !this.failedTrackIds.has(track.id)),
    )
    if (eligibleTracks.length === 0) return

    const ids = sorted.map((t) => t.id)
    let idx: number
    if (
      preferredTrackIndex !== undefined &&
      preferredTrackIndex >= 0 &&
      preferredTrackIndex < sorted.length &&
      !hardExcluded.has(sorted[preferredTrackIndex].id) &&
      (!isOnce || !this.failedTrackIds.has(sorted[preferredTrackIndex].id))
    ) {
      idx = preferredTrackIndex
    } else if (this.isShuffleOrder(this.currentClimate) && eligibleTracks.length > 1) {
      idx = this.shuffleBag.next(
        ids,
        this.failedTrackIds,
        -1,
        this.getShuffleFingerprint(sorted),
        hardExcluded,
        allowFailedFallback,
      )
    } else {
      idx = sorted.findIndex(
        (track) => !hardExcluded.has(track.id) && (!isOnce || !this.failedTrackIds.has(track.id)),
      )
    }
    if (idx === -1) return

    const mySeq = ++this.activationSeq
    this.ensureContext()
    this.crossfadeManager.cancelAll()
    this.stopYouTubeAGC()
    this.cancelActiveLufs()

    if (this.channelA) this.disposeChannel(this.channelA)
    if (this.channelB) this.disposeChannel(this.channelB)
    this.activeChannelId = 'A'
    this.pendingActiveChannelId = null
    this.isActivationLoading = false
    this.autoAdvancing = true
    this.updateStore({ isTrackLoading: true, isMusicCompleted: false })

    try {
      const channel = this.getChannel('A')
      for (let attempts = 0; attempts < enabledTracks.length; attempts++) {
        const track = sorted[idx]
        if (!track || hardExcluded.has(track.id) || (isOnce && this.failedTrackIds.has(track.id))) {
          idx = nextSequentialIndex(
            idx,
            ids,
            this.failedTrackIds,
            hardExcluded,
            allowFailedFallback,
          )
          if (idx === -1) break
          continue
        }

        this.currentTrackIndex = idx
        this.updateStore({ activeTrackId: track.id, isMusicCompleted: false })

        const loaded = await this.loadAndPlayOnChannel(channel, track, 0, mySeq)
        if (this.activationSeq !== mySeq) return

        if (loaded) {
          this.markTrackPlayedOnce(track.id)
          channel.state = 'active'
          this.engineState = 'playing'
          if (track.source === 'youtube') {
            this.startYouTubeAGC(channel)
          }
          if (channel.volumeController) {
            this.crossfadeManager.fadeChannel(
              'A',
              channel.volumeController,
              this.getVolume01(),
              FADE_IN_DURATION,
            )
          }
          return
        }

        idx = nextSequentialIndex(idx, ids, this.failedTrackIds, hardExcluded, allowFailedFallback)
        if (idx === -1) break
      }

      if (this.activationSeq === mySeq) {
        toast.error('All tracks failed to load')
        if ((this.currentClimate?.ambientLayers ?? []).length > 0) {
          this.stopMusicOnly(0)
        } else {
          this.goIdle(0)
        }
      }
    } finally {
      if (this.activationSeq === mySeq) {
        this.autoAdvancing = false
        this.updateStore({ isTrackLoading: false })
      }
    }
  }

  private transitionFromDisabledActiveTrack(): void {
    if (!this.currentClimate) return

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }

    const nextIdx = this.getNextTrackIndex()
    if (nextIdx === -1) {
      if (this.isOnceMode()) {
        this.finishOncePlayback(FADE_IN_DURATION)
      } else {
        this.stopMusicOnly()
      }
      return
    }

    if (
      this.isActivationLoading ||
      !this.channelA ||
      !this.channelB ||
      !this.getActiveChannel().volumeController
    ) {
      this.isActivationLoading = false
      void this.startMusicOnActiveClimate(nextIdx)
      return
    }

    const mySeq = ++this.activationSeq
    this.autoAdvancing = true
    this.updateStore({ isTrackLoading: true })
    void this.advanceToTrack(nextIdx)
      .catch(() => {})
      .finally(() => {
        if (this.activationSeq === mySeq) {
          this.autoAdvancing = false
          this.updateStore({ isTrackLoading: false })
        }
      })
  }

  private goIdle(ambientFadeSec = 0.3): void {
    this.stopYouTubeAGC()
    // Short fade rather than a hard cut — goIdle can fire mid-scene when every
    // track fails, and clipping a looping layer to silence is audible.
    this.ambient.stop(ambientFadeSec)
    this.autoAdvancing = false
    this.crossfadeManager.cancelAll()
    if (this.channelA) this.disposeChannel(this.channelA)
    if (this.channelB) this.disposeChannel(this.channelB)
    // Safe to remove orphaned YouTube iframes now — no players are active.
    removeOrphanedYouTubeContainers()
    this.engineState = 'idle'
    this.pendingActiveChannelId = null
    this.isActivationLoading = false

    this.currentClimate = null
    this.currentTrackIndex = 0
    this.playedOnceTrackIds.clear()
    this.pendingRestartClimateId = null
    this.failedTrackIds.clear()
    this.shuffleBag.reset()
    useAudioStore.getState().clearAllFadeAnimations()
    this.updateStore({
      isPlaying: false,
      activeClimateId: null,
      activeTrackId: null,
      isFadingToSilence: false,
      isTrackLoading: false,
      isMusicCompleted: false,
    })
  }

  /** Immediately stop all music and ambient playback and return to idle. */
  stop(): void {
    ++this.activationSeq
    this.goIdle(0)
  }

  /**
   * Forget in-memory resume points and Play-once history for all climates.
   * Currently playing audio keeps playing; future activations and resumes start
   * from track 1 / 0:00 with a fresh Play-once run.
   */
  resetClimatePositions(): void {
    this.climateSnapshots.clear()
    this.playedOnceTrackIds.clear()
    const activeTrackId = useAudioStore.getState().activeTrackId
    if (this.isOnceMode() && this.engineState === 'playing' && activeTrackId) {
      this.playedOnceTrackIds.add(activeTrackId)
    }
    this.shuffleBag.reset()
    this.pendingRestartClimateId = this.currentClimate?.id ?? null
  }

  async activateClimate(climate: Climate, startTrackId?: string): Promise<void> {
    if (startTrackId) {
      const requestedTrack = climate.tracks.find((track) => track.id === startTrackId)
      if (requestedTrack && !isTrackEnabled(requestedTrack)) {
        return
      }
    }

    const storeState = useAudioStore.getState()

    // Every climate entry point uses this method (desktop cards and the
    // phone remote). Re-selecting the active climate after it was stopped (or
    // after a music-only Play-once playlist finished) resumes / starts a fresh run.
    if (
      !startTrackId &&
      storeState.activeClimateId === climate.id &&
      !storeState.isPlaying &&
      !storeState.isFadingToSilence
    ) {
      this.resume()
      return
    }

    // Re-selecting an active ambience climate after Play-once music completed
    // replays the music without restarting the running ambient stack.
    if (
      !startTrackId &&
      storeState.activeClimateId === climate.id &&
      storeState.isPlaying &&
      this.engineState === 'ambient' &&
      storeState.isMusicCompleted &&
      climate.tracks.some(isTrackEnabled)
    ) {
      await this.replayMusic()
      return
    }

    // Already playing this climate — no-op. An explicit track request (startTrackId)
    // always takes effect, even when this climate is already the active one.
    if (
      !startTrackId &&
      storeState.activeClimateId === climate.id &&
      storeState.isPlaying &&
      (this.engineState === 'playing' || this.engineState === 'ambient')
    ) {
      return
    }

    // Ignore duplicate play clicks while this climate is still loading, unless the
    // user asked for a specific track (that should supersede via activationSeq).
    if (!startTrackId && this.isActivationLoading && storeState.activeClimateId === climate.id) {
      return
    }

    const sorted = this.sortedTracks(climate)
    const disabled = this.disabledTrackIds(sorted)
    const enabledTracks = sorted.filter(isTrackEnabled)

    if (enabledTracks.length === 0) {
      // A climate can legitimately be ambience only — wind and birds with no
      // score (or with all music tracks disabled). Only a climate with nothing
      // playable at all is an error.
      if ((climate.ambientLayers ?? []).length > 0) {
        this.activateAmbientOnly(climate)
        return
      }
      toast.error(
        climate.tracks.length === 0
          ? 'This climate has no tracks'
          : 'All music tracks in this climate are disabled',
      )
      return
    }

    const previousState = this.engineState
    const previousClimateId = storeState.activeClimateId
    const wasActiveAmbient =
      previousState === 'ambient' && storeState.isPlaying && !storeState.isFadingToSilence
    const supersedesActivation = this.isActivationLoading
    const mySeq = ++this.activationSeq
    this.isActivationLoading = true
    this.updateStore({ isTrackLoading: true })

    this.ensureContext()

    // New activation session for this climate — forget prior per-session failures
    // and start a fresh shuffle cycle so retries and full coverage both reset.
    this.failedTrackIds.clear()
    this.shuffleBag.reset()

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }
    this.crossfadeManager.cancelAll()

    // Remember where the outgoing climate was, so switching back resumes it. This
    // must run before currentClimate is reassigned below. Skip it when superseding
    // an activation that is still loading: currentClimate already names that
    // climate while the audible channel still belongs to the one before it, whose
    // position was saved when that activation began.
    if (!supersedesActivation && (previousState === 'playing' || previousState === 'crossfading')) {
      this.saveClimateSnapshot()
    }

    const firstEnabledIndex = sorted.findIndex(isTrackEnabled)
    const ids = sorted.map((t) => t.id)

    // A specific track was requested: start it from the beginning. Otherwise
    // restore from snapshot if available, else start at the first enabled track
    // (or a random enabled track when shuffling).
    const forceRestart = this.pendingRestartClimateId === climate.id
    const snapshot = forceRestart ? null : this.getClimateSnapshot(climate)
    let startTrackIndex: number
    let startPositionSec: number
    if (startTrackId) {
      const idx = sorted.findIndex((t) => t.id === startTrackId && isTrackEnabled(t))
      startTrackIndex = idx === -1 ? firstEnabledIndex : idx
      startPositionSec = 0
    } else if (forceRestart) {
      startTrackIndex = firstEnabledIndex
      startPositionSec = 0
    } else if (snapshot) {
      startTrackIndex = snapshot.trackIndex % sorted.length
      startPositionSec = snapshot.positionSec ?? 0
    } else if (this.isShuffleOrder(climate) && enabledTracks.length > 1) {
      const nextIdx = this.shuffleBag.next(
        ids,
        this.failedTrackIds,
        -1,
        this.getShuffleFingerprint(sorted),
        disabled,
      )
      startTrackIndex = nextIdx === -1 ? firstEnabledIndex : nextIdx
      startPositionSec = 0
    } else {
      startTrackIndex = firstEnabledIndex
      startPositionSec = 0
    }

    this.currentClimate = climate
    this.currentTrackIndex = startTrackIndex
    this.playedOnceTrackIds =
      this.isOnceMode(climate) && !startTrackId && !forceRestart && snapshot?.playedOnceTrackIds
        ? new Set(snapshot.playedOnceTrackIds)
        : new Set<string>()

    if (
      this.engineState === 'idle' ||
      this.engineState === 'fading-to-silence' ||
      this.engineState === 'ambient'
    ) {
      // Clean up any existing state
      if (this.channelA) this.disposeChannel(this.channelA)
      if (this.channelB) this.disposeChannel(this.channelB)
      this.activeChannelId = 'A'

      const fadeDuration = wasActiveAmbient ? climate.crossfadeDuration : FADE_IN_DURATION

      // Coming from an active ambient-only scene there is a live ambient stack to
      // swap out, so use the destination climate crossfade consistently for both
      // the ambient swap and incoming music rather than the short cold-start fade.
      this.ambient.startClimate(
        useAmbientPresetStore.getState().resolveClimate(climate),
        fadeDuration,
      )

      const channel = this.getChannel('A')
      const track = sorted[startTrackIndex]

      this.updateStore({
        activeClimateId: climate.id,
        activeTrackId: track.id,
        isPlaying: true,
        isFadingToSilence: false,
        isMusicCompleted: false,
      })

      const loaded = await this.loadAndPlayOnChannel(channel, track, startPositionSec, mySeq)
      if (this.activationSeq !== mySeq) return
      if (this.pendingRestartClimateId === climate.id) this.pendingRestartClimateId = null
      this.isActivationLoading = false
      this.updateStore({ isTrackLoading: false })
      if (loaded) {
        this.markTrackPlayedOnce(track.id)
        channel.state = 'active'
        this.engineState = 'playing'

        if (!wasActiveAmbient && track.source === 'youtube') {
          this.startYouTubeAGC(channel)
        }
        const store = useAudioStore.getState()
        store.clearAllFadeAnimations()
        const now = Date.now()
        const durationMs = fadeDuration * 1000
        if (wasActiveAmbient && previousClimateId && previousClimateId !== climate.id) {
          store.startFadeAnimation({
            climateId: previousClimateId,
            direction: 'out',
            durationMs,
            startedAt: now,
          })
        }
        store.startFadeAnimation({
          climateId: climate.id,
          direction: 'in',
          durationMs,
          startedAt: now,
        })
        const incomingTrackSource = track.source
        this.crossfadeManager.fadeChannel(
          'A',
          channel.volumeController!,
          this.getVolume01(),
          fadeDuration,
          () => {
            if (this.activationSeq !== mySeq) return
            if (wasActiveAmbient && incomingTrackSource === 'youtube') {
              this.startYouTubeAGC(channel)
            }
            useAudioStore.getState().clearAllFadeAnimations()
          },
        )
      } else {
        // Try next eligible tracks without repeating played/failed tracks in once mode
        await this.advanceToTrack(
          nextSequentialIndex(
            startTrackIndex,
            ids,
            this.failedTrackIds,
            this.onceExcludedTrackIds(sorted),
            !this.isOnceMode(climate),
          ),
        )
      }
    } else {
      // Currently playing — crossfade to new climate
      const previousStateStore = useAudioStore.getState()
      const previousClimateId = previousStateStore.activeClimateId
      const previousTrackId = previousStateStore.activeTrackId

      const outChannel = this.getActiveChannel()
      const inId = this.getInactiveChannelId()
      const inChannel = this.getChannel(inId)
      const track = sorted[startTrackIndex]
      const duration = climate.crossfadeDuration

      this.updateStore({
        activeClimateId: climate.id,
        activeTrackId: track.id,
        isPlaying: true,
        isFadingToSilence: false,
        isMusicCompleted: false,
      })

      // Ambient rides the same crossfade as the music: the outgoing climate's
      // layers fade out while the incoming climate's fade in.
      this.ambient.startClimate(useAmbientPresetStore.getState().resolveClimate(climate), duration)

      this.stopYouTubeAGC()
      const loaded = await this.loadAndPlayOnChannel(inChannel, track, startPositionSec, mySeq)
      if (this.activationSeq !== mySeq) return
      if (this.pendingRestartClimateId === climate.id) this.pendingRestartClimateId = null
      this.isActivationLoading = false
      this.updateStore({ isTrackLoading: false })
      if (loaded) {
        this.markTrackPlayedOnce(track.id)
        this.engineState = 'crossfading'
        this.pendingActiveChannelId = inId
        outChannel.state = 'fading-out'
        inChannel.state = 'active'

        const store = useAudioStore.getState()
        store.clearAllFadeAnimations()
        const now = Date.now()
        const durationMs = duration * 1000
        if (previousClimateId) {
          store.startFadeAnimation({
            climateId: previousClimateId,
            trackId: previousTrackId ?? undefined,
            direction: 'out',
            durationMs,
            startedAt: now,
          })
        }
        store.startFadeAnimation({
          climateId: climate.id,
          direction: 'in',
          durationMs,
          startedAt: now,
        })

        const incomingTrackSource = track.source
        this.crossfadeManager.crossfade(
          outChannel.id,
          outChannel.volumeController!,
          inChannel.id,
          inChannel.volumeController!,
          this.getVolume01(),
          duration,
          () => {
            if (this.activationSeq !== mySeq) return
            this.disposeChannel(outChannel)
            this.activeChannelId = inId
            this.pendingActiveChannelId = null
            this.engineState = 'playing'

            if (incomingTrackSource === 'youtube') {
              this.startYouTubeAGC(this.getChannel(inId))
            }
            useAudioStore.getState().clearAllFadeAnimations()
            // Track may have ended during crossfade — advance if so
            const activePlayer = this.getChannel(inId).player
            if (activePlayer?.hasEnded()) {
              this.handleTrackEnded()
            }
          },
        )
      } else {
        await this.advanceToTrack(
          nextSequentialIndex(
            startTrackIndex,
            ids,
            this.failedTrackIds,
            this.onceExcludedTrackIds(sorted),
            !this.isOnceMode(climate),
          ),
        )
      }
    }
  }

  /**
   * Activate a climate that has ambient layers but no music tracks. Any music
   * that was playing fades out over the scene crossfade while the ambient stack
   * fades in, so the transition sounds the same as a music-to-music switch.
   */
  private activateAmbientOnly(climate: Climate): void {
    const mySeq = ++this.activationSeq
    this.isActivationLoading = false
    this.updateStore({ isTrackLoading: false })
    this.ensureContext()

    const wasPlayingMusic = this.engineState === 'playing' || this.engineState === 'crossfading'
    const previousStateStore = useAudioStore.getState()
    const previousClimateId = previousStateStore.activeClimateId
    const previousTrackId = previousStateStore.activeTrackId
    const duration = climate.crossfadeDuration

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }
    this.crossfadeManager.cancelAll()

    if (wasPlayingMusic) {
      this.saveClimateSnapshot()
      this.stopYouTubeAGC()
      const channel = this.getActiveChannel()
      if (channel.volumeController) {
        this.crossfadeManager.fadeChannel(channel.id, channel.volumeController, 0, duration, () => {
          if (this.activationSeq !== mySeq) return
          this.disposeChannel(channel)
          removeOrphanedYouTubeContainers()
        })
      } else {
        this.disposeChannel(channel)
      }
    } else {
      if (this.channelA) this.disposeChannel(this.channelA)
      if (this.channelB) this.disposeChannel(this.channelB)
    }

    this.currentClimate = climate
    this.currentTrackIndex = 0
    this.playedOnceTrackIds.clear()
    this.failedTrackIds.clear()
    this.shuffleBag.reset()
    this.autoAdvancing = false
    this.pendingActiveChannelId = null
    this.engineState = 'ambient'

    this.updateStore({
      activeClimateId: climate.id,
      activeTrackId: null,
      isPlaying: true,
      isFadingToSilence: false,
      isMusicCompleted: false,
    })

    const store = useAudioStore.getState()
    store.clearAllFadeAnimations()
    const startedAt = Date.now()
    const durationMs = duration * 1000
    if (wasPlayingMusic && previousClimateId && previousClimateId !== climate.id) {
      store.startFadeAnimation({
        climateId: previousClimateId,
        trackId: previousTrackId ?? undefined,
        direction: 'out',
        durationMs,
        startedAt,
      })
    }
    store.startFadeAnimation({ climateId: climate.id, direction: 'in', durationMs, startedAt })
    // No crossfade callback to hang the cleanup off here, so clear on a timer.
    setTimeout(() => {
      if (this.activationSeq !== mySeq) return
      useAudioStore.getState().clearAllFadeAnimations()
    }, durationMs)

    this.ambient.startClimate(useAmbientPresetStore.getState().resolveClimate(climate), duration)
  }

  /**
   * Intentionally start a fresh music run on the active climate without
   * restarting its running ambient layers. Works for both ambience+music
   * climates and music-only climates after Play-once completion.
   */
  async replayMusic(): Promise<void> {
    const climate = this.currentClimate
    if (!climate) return

    const store = useAudioStore.getState()
    if (
      store.activeClimateId !== climate.id ||
      store.isFadingToSilence ||
      store.isTrackLoading ||
      this.autoAdvancing
    ) {
      return
    }

    const enabledTracks = this.sortedTracks(climate).filter(isTrackEnabled)
    if (enabledTracks.length === 0) {
      toast.error(
        climate.tracks.length === 0
          ? 'This climate has no tracks'
          : 'All music tracks in this climate are disabled',
      )
      return
    }

    this.playedOnceTrackIds.clear()
    this.failedTrackIds.clear()
    this.shuffleBag.reset()
    this.climateSnapshots.delete(climate.id)
    if (this.pendingRestartClimateId === climate.id) {
      this.pendingRestartClimateId = null
    }
    this.updateStore({ isMusicCompleted: false })

    if (this.engineState === 'ambient' && store.isPlaying) {
      await this.startMusicOnActiveClimate()
      return
    }

    await this.activateClimate(climate)
  }

  async nextTrack(): Promise<void> {
    if (!this.currentClimate) return

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }

    if (this.engineState !== 'playing') return
    if (this.autoAdvancing || useAudioStore.getState().isTrackLoading) return
    const nextIdx = this.getNextTrackIndex()
    if (nextIdx === -1) {
      if (this.isOnceMode()) {
        this.finishOncePlayback(FADE_IN_DURATION)
      }
      return
    }

    const mySeq = ++this.activationSeq
    // Hold the guard for the load so a near-end poll tick can't start a second,
    // competing advance while this user-initiated skip is still loading.
    this.autoAdvancing = true
    this.updateStore({ isTrackLoading: true })
    try {
      await this.advanceToTrack(nextIdx)
    } finally {
      if (this.activationSeq === mySeq) {
        this.autoAdvancing = false
        this.updateStore({ isTrackLoading: false })
      }
    }
  }

  // Crossfade to a specific track within the currently playing climate. Only
  // valid while playing — callers should route to activateClimate() when the
  // climate isn't the active one or is idle/fading-to-silence.
  async skipToTrack(trackId: string): Promise<void> {
    if (!this.currentClimate) return

    const sorted = this.sortedTracks(this.currentClimate)
    const trackIndex = sorted.findIndex((t) => t.id === trackId)
    if (trackIndex === -1 || !isTrackEnabled(sorted[trackIndex])) return

    if (this.engineState === 'ambient') {
      const store = useAudioStore.getState()
      if (store.isPlaying && !store.isFadingToSilence && !this.autoAdvancing) {
        // Explicitly selecting a track starts a fresh Play-once run from that track.
        this.playedOnceTrackIds.clear()
        this.failedTrackIds.clear()
        this.shuffleBag.reset()
        this.updateStore({ isMusicCompleted: false })
        await this.startMusicOnActiveClimate(trackIndex)
      }
      return
    }

    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }

    if (this.engineState !== 'playing') return
    if (this.autoAdvancing || useAudioStore.getState().isTrackLoading) return

    // Explicitly selecting a track starts a fresh Play-once run from that track.
    this.playedOnceTrackIds.clear()
    this.failedTrackIds.clear()
    this.shuffleBag.reset()
    this.updateStore({ isMusicCompleted: false })

    const mySeq = ++this.activationSeq
    this.autoAdvancing = true
    this.updateStore({ isTrackLoading: true })
    try {
      await this.advanceToTrack(trackIndex)
    } finally {
      if (this.activationSeq === mySeq) {
        this.autoAdvancing = false
        this.updateStore({ isTrackLoading: false })
      }
    }
  }

  /** Keep the active playback snapshot aligned with edits made in the Climate editor. */
  syncClimate(climate: Climate): void {
    if (this.currentClimate?.id !== climate.id) return

    const previousClimate = this.currentClimate
    const previousVolume = previousClimate.musicVolume ?? 100
    const previousPlaybackMode = previousClimate.musicPlaybackMode ?? 'loop'
    const previousTrackOrder = previousClimate.musicTrackOrder ?? 'shuffle'
    const previousTracks = previousClimate.tracks
    const previousEnabledCount = previousTracks.filter(isTrackEnabled).length
    const previouslyDisabled = this.disabledTrackIds(previousTracks)

    // Allow tracks that were toggled off and back on to be retried in this session.
    for (const track of climate.tracks) {
      if (previouslyDisabled.has(track.id) && isTrackEnabled(track)) {
        this.failedTrackIds.delete(track.id)
      }
    }

    // Prune track IDs that were removed from this climate.
    const currentTrackIds = new Set(climate.tracks.map((track) => track.id))
    for (const id of this.playedOnceTrackIds) {
      if (!currentTrackIds.has(id)) this.playedOnceTrackIds.delete(id)
    }
    for (const id of this.failedTrackIds) {
      if (!currentTrackIds.has(id)) this.failedTrackIds.delete(id)
    }

    this.currentClimate = climate

    if (previousVolume !== (climate.musicVolume ?? 100) && this.engineState === 'playing') {
      const channel = this.getActiveChannel()
      if (channel.volumeController) {
        this.crossfadeManager.setImmediate(
          channel.volumeController,
          this.getActiveChannelVolume01(channel),
        )
      }
    }

    const sorted = this.sortedTracks(climate)
    const enabledTracks = sorted.filter(isTrackEnabled)
    const store = useAudioStore.getState()
    const activeTrackId = store.activeTrackId
    let snapshot = this.climateSnapshots.get(climate.id)
    if (snapshot) {
      const snapTrack = sorted.find((track) => track.id === snapshot!.trackId)
      if (!snapTrack || !isTrackEnabled(snapTrack)) {
        this.climateSnapshots.delete(climate.id)
        snapshot = undefined
      }
    }

    const nextPlaybackMode = climate.musicPlaybackMode ?? 'loop'
    const nextTrackOrder = climate.musicTrackOrder ?? 'shuffle'
    if (previousPlaybackMode !== nextPlaybackMode) {
      this.playedOnceTrackIds.clear()
      if (nextPlaybackMode === 'once' && activeTrackId) {
        this.playedOnceTrackIds.add(activeTrackId)
      }
      this.shuffleBag.reset()
      if (snapshot) {
        if (nextPlaybackMode === 'once') {
          snapshot.playedOnceTrackIds = activeTrackId ? [activeTrackId] : []
        } else {
          delete snapshot.playedOnceTrackIds
        }
      }
    } else if (previousTrackOrder !== nextTrackOrder) {
      // Changing track order mid-run preserves the active track, ambience, and Play-once history.
      this.shuffleBag.reset()
    }

    if (activeTrackId) {
      const activeIndex = sorted.findIndex((track) => track.id === activeTrackId)
      if (activeIndex >= 0) {
        this.currentTrackIndex = activeIndex
        if (!isTrackEnabled(sorted[activeIndex])) {
          if (
            this.engineState === 'playing' ||
            this.engineState === 'crossfading' ||
            this.isActivationLoading
          ) {
            if (enabledTracks.length > 0) {
              this.transitionFromDisabledActiveTrack()
            } else {
              this.stopMusicOnly()
            }
          } else if (!store.isPlaying && !store.isFadingToSilence) {
            if (this.isOnceMode() && !this.hasUnplayedOnceTrack()) {
              this.finishOncePlayback(0)
            } else {
              this.stopMusicOnly(0)
            }
          }
        }
      } else {
        this.currentTrackIndex = Math.min(
          this.currentTrackIndex,
          Math.max(0, climate.tracks.length - 1),
        )
      }
      return
    }

    // Music had stopped because every track in this active climate was disabled.
    // Re-enabling a track resumes music without restarting the climate or ambient stack —
    // unless a Play-once run had already completed (never auto-restart on edit).
    if (
      this.engineState === 'ambient' &&
      store.isPlaying &&
      !store.isFadingToSilence &&
      !store.isMusicCompleted &&
      previousTracks.length > 0 &&
      previousEnabledCount === 0 &&
      enabledTracks.length > 0
    ) {
      void this.startMusicOnActiveClimate()
    }
  }

  fadeToSilence(): void {
    if (this.engineState === 'ambient') {
      this.fadeAmbientOnlyToSilence()
      return
    }
    if (this.engineState === 'crossfading') {
      this.completePendingCrossfade()
    }
    if (this.engineState !== 'playing') return

    this.ambient.fadeOut(FADE_TO_SILENCE_DURATION)
    this.stopYouTubeAGC()
    this.saveClimateSnapshot()
    this.engineState = 'fading-to-silence'
    this.updateStore({ isFadingToSilence: true })

    const activeClimateId = useAudioStore.getState().activeClimateId
    const store = useAudioStore.getState()
    store.clearAllFadeAnimations()
    if (activeClimateId) {
      store.startFadeAnimation({
        climateId: activeClimateId,
        direction: 'out',
        durationMs: FADE_TO_SILENCE_DURATION * 1000,
        startedAt: Date.now(),
      })
    }

    const channel = this.getActiveChannel()
    this.crossfadeManager.fadeChannel(
      channel.id,
      channel.volumeController!,
      0,
      FADE_TO_SILENCE_DURATION,
      () => {
        channel.player?.pause()
        this.updateStore({ isPlaying: false, isFadingToSilence: false })
        useAudioStore.getState().clearAllFadeAnimations()
      },
    )
  }

  /**
   * Pause for an ambient-only scene. There is no music channel to ride the fade
   * out, so the ambient stack is faded and the store flipped on a timer.
   */
  private fadeAmbientOnlyToSilence(): void {
    const store = useAudioStore.getState()
    if (!store.isPlaying) return

    const mySeq = this.activationSeq
    this.updateStore({ isFadingToSilence: true })

    store.clearAllFadeAnimations()
    if (store.activeClimateId) {
      store.startFadeAnimation({
        climateId: store.activeClimateId,
        direction: 'out',
        durationMs: FADE_TO_SILENCE_DURATION * 1000,
        startedAt: Date.now(),
      })
    }

    this.ambient.fadeOut(FADE_TO_SILENCE_DURATION)
    setTimeout(() => {
      if (this.activationSeq !== mySeq) return
      this.updateStore({ isPlaying: false, isFadingToSilence: false })
      useAudioStore.getState().clearAllFadeAnimations()
    }, FADE_TO_SILENCE_DURATION * 1000)
  }

  resume(): void {
    const store = useAudioStore.getState()
    if (!store.activeClimateId || store.isPlaying) return

    const sorted = this.currentClimate ? this.sortedTracks(this.currentClimate) : []
    const enabledTracks = sorted.filter(isTrackEnabled)
    const hasAmbientLayers = (this.currentClimate?.ambientLayers ?? []).length > 0

    if (this.currentClimate?.id === this.pendingRestartClimateId && enabledTracks.length > 0) {
      void this.activateClimate(this.currentClimate, enabledTracks[0].id)
      return
    }

    if (store.isMusicCompleted && enabledTracks.length > 0) {
      // Starting a fresh Play-once run after completion clears history.
      this.playedOnceTrackIds.clear()
      this.failedTrackIds.clear()
      this.shuffleBag.reset()
      this.updateStore({ isMusicCompleted: false })
    }

    if (this.engineState === 'ambient') {
      if (enabledTracks.length === 0 && !hasAmbientLayers) {
        toast.error('All music tracks in this climate are disabled')
        return
      }
      this.ensureContext()
      this.updateStore({ isPlaying: true, isFadingToSilence: false, isMusicCompleted: false })
      store.clearAllFadeAnimations()
      store.startFadeAnimation({
        climateId: store.activeClimateId,
        direction: 'in',
        durationMs: FADE_IN_DURATION * 1000,
        startedAt: Date.now(),
      })
      this.ambient.fadeIn(FADE_IN_DURATION)
      if (enabledTracks.length > 0) {
        void this.startMusicOnActiveClimate()
      }
      return
    }

    const activeTrack = store.activeTrackId
      ? sorted.find((track) => track.id === store.activeTrackId)
      : undefined

    if (this.currentClimate && (!activeTrack || !isTrackEnabled(activeTrack))) {
      if (this.channelA) this.disposeChannel(this.channelA)
      if (this.channelB) this.disposeChannel(this.channelB)
      if (enabledTracks.length === 0) {
        this.engineState = 'ambient'
        if (!hasAmbientLayers) {
          this.updateStore({ activeTrackId: null, isPlaying: false, isFadingToSilence: false })
          toast.error('All music tracks in this climate are disabled')
          return
        }
        this.ensureContext()
        this.updateStore({ activeTrackId: null, isPlaying: true, isFadingToSilence: false })
        store.clearAllFadeAnimations()
        store.startFadeAnimation({
          climateId: store.activeClimateId,
          direction: 'in',
          durationMs: FADE_IN_DURATION * 1000,
          startedAt: Date.now(),
        })
        this.ambient.fadeIn(FADE_IN_DURATION)
        return
      }

      this.ensureContext()
      this.ambient.fadeIn(FADE_IN_DURATION)
      this.updateStore({ isPlaying: true, isFadingToSilence: false })
      store.clearAllFadeAnimations()
      store.startFadeAnimation({
        climateId: store.activeClimateId,
        direction: 'in',
        durationMs: FADE_IN_DURATION * 1000,
        startedAt: Date.now(),
      })
      void this.startMusicOnActiveClimate()
      return
    }

    const channel = this.getActiveChannel()
    if (!channel.player) return

    this.ensureContext()
    channel.player.play()
    this.engineState = 'playing'
    this.ambient.fadeIn(FADE_IN_DURATION)

    this.updateStore({ isPlaying: true, isFadingToSilence: false })

    store.clearAllFadeAnimations()
    store.startFadeAnimation({
      climateId: store.activeClimateId,
      direction: 'in',
      durationMs: FADE_IN_DURATION * 1000,
      startedAt: Date.now(),
    })

    this.crossfadeManager.fadeChannel(
      channel.id,
      channel.volumeController!,
      this.getVolume01(),
      FADE_IN_DURATION,
    )
  }

  setVolume(volume: number): void {
    if (this.engineState === 'playing') {
      const channel = this.getActiveChannel()
      if (channel.volumeController) {
        const clamped = Math.max(0, Math.min(100, volume))
        this.crossfadeManager.setImmediate(
          channel.volumeController,
          this.getActiveChannelVolume01(channel, clamped / 100),
        )
      }
    }
  }

  getMeterAnalyser(): AnalyserNode | null {
    return getBusMeterAnalysers().music
  }

  getNormalizationInfo(): NormalizationInfo {
    const none: NormalizationInfo = {
      type: 'none',
      gainDb: 0,
      compressorReductionDb: 0,
      analyser: null,
    }
    // Nothing is graphed through a music channel in either state.
    if (this.engineState === 'idle' || this.engineState === 'ambient') return none

    // During crossfade, prefer the incoming channel
    const channelId = this.pendingActiveChannelId ?? this.activeChannelId

    // Check for local file normalization chain
    const chain = this.channelNormChains.get(channelId)
    if (chain) {
      const linearGain = chain.getNormalizationGainValue()
      const gainDb = linearGain > 0 ? 20 * Math.log10(linearGain) : -Infinity
      return {
        type: 'lufs',
        gainDb,
        compressorReductionDb: chain.getCompressorReduction(),
        analyser: chain.getAnalyser(),
      }
    }

    // Check for YouTube AGC
    if (this.youtubeAGC.isActive()) {
      const linearGain = this.youtubeAGC.getCurrentGain()
      const gainDb = linearGain > 0 ? 20 * Math.log10(linearGain) : -Infinity
      return { type: 'agc', gainDb, compressorReductionDb: 0, analyser: null }
    }

    return none
  }

  /**
   * Read-only playback position for the Now Playing progress indicator.
   *
   * Returns null whenever no music channel is live — idle, or an ambience-only
   * climate whose loop has no natural end — so the UI hides the indicator
   * instead of drawing a fake 0%.
   */
  getPlaybackProgress(): PlaybackProgress | null {
    // Nothing is graphed through a music channel in either state.
    if (this.engineState === 'idle' || this.engineState === 'ambient') return null

    // During a crossfade the incoming channel is the one the UI already labels
    // as the active track, so prefer it — same rule as getNormalizationInfo().
    const channelId = this.pendingActiveChannelId ?? this.activeChannelId
    // Read the field directly rather than via getChannel(), whose non-null
    // assertions do not hold once dispose() has nulled the channels.
    const channel = channelId === 'A' ? this.channelA : this.channelB
    const player = channel?.player
    if (!player) return null

    const rawDuration = player.getDuration()
    const durationSec =
      rawDuration !== undefined && Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : undefined

    const rawPosition = player.getCurrentTime()
    const positionSec = Number.isFinite(rawPosition) && rawPosition > 0 ? rawPosition : 0

    return { positionSec, durationSec }
  }

  dispose(): void {
    this.ambient.dispose()
    SoundboardEngine.getInstance().dispose()
    this.youtubeAGC.dispose()
    this.cancelActiveLufs()
    this.stopPositionMonitor()
    this.autoAdvancing = false
    this.crossfadeManager.cancelAll()
    if (this.channelA) this.disposeChannel(this.channelA)
    if (this.channelB) this.disposeChannel(this.channelB)
    removeOrphanedYouTubeContainers()
    this.volumeUnsub?.()
    this.volumeUnsub = null
    this.musicDuckUnsub?.()
    this.musicDuckUnsub = null
    closeAudioContext()
    this.audioContext = null
    this.channelA = null
    this.channelB = null
    this.engineState = 'idle'
    this.isActivationLoading = false

    this.playedOnceTrackIds.clear()
    this.failedTrackIds.clear()
    this.shuffleBag.reset()
    this.climateSnapshots.clear()
    this.pendingRestartClimateId = null
    useAudioStore.getState().setIsTrackLoading(false)
    useAudioStore.getState().setIsMusicCompleted(false)
    AudioEngine.instance = null
  }
}
