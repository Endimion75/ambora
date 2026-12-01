import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let mockUserDataDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? mockUserDataDir : tmpdir()),
    getVersion: () => '0.10.0',
  },
}))
import {
  ShuffleBag,
  eligibleIndices,
  nextSequentialIndex,
} from '../../src/renderer/src/audio/trackSelection'
import { validateCampaignsForPersistence } from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import {
  exportCompleteCampaignArchive,
  importCompleteCampaignArchive,
  inspectCampaignArchive,
} from '../../src/main/campaignArchive'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'
import {
  validateRemoteFullState,
  validateRemoteStateMessage,
} from '../../src/shared/remoteStateValidation'
import { isTrackEnabled } from '../../src/shared/track'
import { resolveTrackClickAction } from '../../src/renderer/src/lib/trackPlaybackState'
import type { Campaign, Climate, MusicTrackOrder, Track } from '../../src/shared/types'

function makeTrack(
  id: string,
  order: number,
  options: { source?: 'local' | 'youtube'; enabled?: boolean; duration?: number } = {},
): Track {
  const source = options.source ?? 'local'
  return {
    id,
    title: `Track ${id}`,
    source,
    ...(source === 'youtube'
      ? {
          youtubeVideoId: `yt-${id}`,
          youtubeUrl: `https://www.youtube.com/watch?v=yt-${id}`,
        }
      : { localFilePath: `/music/${id}.mp3` }),
    ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
    ...(options.duration !== undefined ? { duration: options.duration } : {}),
    order,
  }
}

function makeClimate(
  tracks: Track[],
  options: {
    id?: string
    name?: string
    musicPlaybackMode?: 'loop' | 'once'
    musicTrackOrder?: MusicTrackOrder
    withAmbient?: boolean
    crossfadeDuration?: number
  } = {},
): Climate {
  return {
    id: options.id ?? 'climate-once',
    name: options.name ?? 'Tavern',
    color: '#D4943A',
    icon: 'Beer',
    order: 0,
    crossfadeDuration: options.crossfadeDuration ?? 3,
    ...(options.musicPlaybackMode !== undefined
      ? { musicPlaybackMode: options.musicPlaybackMode }
      : {}),
    musicTrackOrder: options.musicTrackOrder ?? 'sequential',
    tracks,
    ...(options.withAmbient
      ? {
          ambientLayers: [
            {
              id: 'layer-rain',
              name: 'Rain',
              mode: 'loop',
              enabled: true,
              volume: 60,
              clips: [
                {
                  id: 'clip-rain',
                  title: 'rain.wav',
                  localFilePath: '/ambient/rain.wav',
                  order: 0,
                },
              ],
              clipOrder: 'shuffle',
              minDelaySec: 5,
              maxDelaySec: 15,
              order: 0,
            },
          ],
        }
      : {}),
  }
}

const seeded = (seq: number[]): (() => number) => {
  let i = 0
  return () => seq[i++ % seq.length]
}

describe('trackSelection helpers in Play-once mode (no failed/played fallback)', () => {
  it('never falls back to excluded or failed tracks when allowFailedFallback is false', () => {
    const ids = ['t0', 't1', 't2']
    const playedOrDisabled = new Set(['t0', 't1'])
    const failed = new Set(['t2'])

    expect(eligibleIndices(ids, failed, playedOrDisabled, false)).toEqual([])
    expect(nextSequentialIndex(1, ids, failed, playedOrDisabled, false)).toBe(-1)

    const bag = new ShuffleBag(seeded([0.3, 0.7]))
    expect(bag.next(ids, failed, 1, 'fp', playedOrDisabled, false)).toBe(-1)

    // Existing loop-mode fallback remains preserved when allowFailedFallback is true (default)
    expect(eligibleIndices(ids, failed, new Set(['t0']), true)).toEqual([1])
    expect(eligibleIndices(ids, new Set(['t1', 't2']), new Set(['t0']), true)).toEqual([1, 2])
    expect(nextSequentialIndex(0, ids, new Set(['t1', 't2']), new Set(['t0']), true)).toBe(1)
  })

  it('filters newly played and failed tracks out of an existing ShuffleBag queue in Play-once mode', () => {
    const bag = new ShuffleBag(seeded([0.1, 0.4, 0.8]))
    const ids = ['t0', 't1', 't2']

    const first = bag.next(ids, new Set(), -1, 'fp', new Set(), false)
    expect([0, 1, 2]).toContain(first)

    const played = new Set([ids[first]])
    const remaining = ids.filter((id) => !played.has(id))
    const failed = new Set([remaining[0]])

    const next = bag.next(ids, failed, first, 'fp', played, false)
    expect(ids[next]).toBe(remaining[1])

    played.add(remaining[1])
    expect(bag.next(ids, failed, next, 'fp', played, false)).toBe(-1)
  })
})

describe('AudioEngine Play-once lifecycle', () => {
  interface MockVolumeController {
    setImmediate: ReturnType<typeof vi.fn>
    rampTo: ReturnType<typeof vi.fn>
    cancelRamp: ReturnType<typeof vi.fn>
  }

  interface MockPlayer {
    track: Track
    play: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    seekTo: ReturnType<typeof vi.fn>
    getCurrentTime: () => number
    getDuration: () => number | undefined
    hasEnded: () => boolean
    currentTime: number
    duration: number
    ended: boolean
    endedCb?: () => void
    errorCb?: (err: Error) => void
  }

  interface MockChannel {
    id: 'A' | 'B'
    gainNode: {
      gain: {
        cancelScheduledValues: ReturnType<typeof vi.fn>
        setValueAtTime: ReturnType<typeof vi.fn>
      }
      context: { currentTime: number }
    }
    player: MockPlayer | null
    volumeController: MockVolumeController | null
    youtubeVolumeStage: null
    state: string
  }

  interface EngineInternals {
    currentClimate: Climate | null
    currentTrackIndex: number
    playedOnceTrackIds: Set<string>
    failedTrackIds: Set<string>
    engineState: string
    activeChannelId: 'A' | 'B'
    pendingActiveChannelId: 'A' | 'B' | null
    isActivationLoading: boolean
    autoAdvancing: boolean
    channelA: MockChannel | null
    channelB: MockChannel | null
    climateSnapshots: Map<
      string,
      {
        trackId: string
        positionSec: number
        trackFingerprint: string
        playedOnceTrackIds?: string[]
      }
    >
    pendingRestartClimateId: string | null
    ensureContext: () => void
    loadAndPlayOnChannel: (
      channel: MockChannel,
      track: Track,
      seekToSec?: number,
      loadSeq?: number,
    ) => Promise<boolean>
    checkNearEnd: () => void
    handleTrackEnded: () => void
    startYouTubeAGC: ReturnType<typeof vi.fn>
    stopYouTubeAGC: ReturnType<typeof vi.fn>
    cancelActiveLufs: ReturnType<typeof vi.fn>
    ambient: {
      startClimate: ReturnType<typeof vi.fn>
      stop: ReturnType<typeof vi.fn>
      fadeOut: ReturnType<typeof vi.fn>
      fadeIn: ReturnType<typeof vi.fn>
    }
    crossfadeManager: {
      crossfade: ReturnType<typeof vi.fn>
      fadeChannel: ReturnType<typeof vi.fn>
      setImmediate: ReturnType<typeof vi.fn>
      cancelAll: ReturnType<typeof vi.fn>
    }
  }

  let engine: import('../../src/renderer/src/audio/AudioEngine').AudioEngine
  let internal: EngineInternals
  let useAudioStore: typeof import('../../src/renderer/src/store/audioStore').useAudioStore
  let loadedTrackIds: string[]
  let loadFailureIds: Set<string>
  let activePlayers: Map<string, MockPlayer>

  function makeChannel(id: 'A' | 'B'): MockChannel {
    return {
      id,
      gainNode: {
        gain: { cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn() },
        context: { currentTime: 0 },
      },
      player: null,
      volumeController: null,
      youtubeVolumeStage: null,
      state: 'inactive',
    }
  }

  function currentActivePlayer(): MockPlayer | null {
    const ch = internal.activeChannelId === 'A' ? internal.channelA : internal.channelB
    return ch?.player ?? null
  }

  async function waitIdleAdvance(): Promise<void> {
    await vi.waitFor(() => expect(internal.autoAdvancing).toBe(false))
  }

  beforeAll(async () => {
    vi.stubGlobal('window', {
      api: { platform: 'linux', cancelLufs: vi.fn() },
    })
    ;({ useAudioStore } = await import('../../src/renderer/src/store/audioStore'))
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    engine = AudioEngine.getInstance()
    internal = engine as unknown as EngineInternals
  })

  beforeEach(() => {
    loadedTrackIds = []
    loadFailureIds = new Set()
    activePlayers = new Map()

    internal.ensureContext = (): void => {}
    internal.channelA = makeChannel('A')
    internal.channelB = makeChannel('B')
    internal.activeChannelId = 'A'
    internal.pendingActiveChannelId = null
    internal.isActivationLoading = false
    internal.autoAdvancing = false
    internal.currentClimate = null
    internal.currentTrackIndex = 0
    internal.playedOnceTrackIds.clear()
    internal.failedTrackIds.clear()
    internal.engineState = 'idle'
    internal.climateSnapshots.clear()
    internal.pendingRestartClimateId = null
    internal.startYouTubeAGC = vi.fn()
    internal.stopYouTubeAGC = vi.fn()
    internal.cancelActiveLufs = vi.fn()
    internal.ambient = {
      startClimate: vi.fn(),
      stop: vi.fn(),
      fadeOut: vi.fn(),
      fadeIn: vi.fn(),
    }
    internal.crossfadeManager = {
      crossfade: vi.fn(
        (
          _outId: string,
          _outCtrl: unknown,
          _inId: string,
          _inCtrl: unknown,
          _vol: number,
          _dur: number,
          onComplete?: () => void,
        ) => {
          onComplete?.()
        },
      ),
      fadeChannel: vi.fn(
        (_id: string, _ctrl: unknown, _target: number, _dur: number, onComplete?: () => void) => {
          onComplete?.()
        },
      ),
      setImmediate: vi.fn(),
      cancelAll: vi.fn(),
    }
    internal.loadAndPlayOnChannel = vi.fn(
      async (channel: MockChannel, track: Track, seekToSec = 0) => {
        if (!isTrackEnabled(track)) return false
        if (loadFailureIds.has(track.id)) {
          internal.failedTrackIds.add(track.id)
          return false
        }
        loadedTrackIds.push(track.id)
        const player: MockPlayer = {
          track,
          play: vi.fn(),
          pause: vi.fn(),
          stop: vi.fn(),
          dispose: vi.fn(),
          seekTo: vi.fn(),
          currentTime: seekToSec,
          duration: track.duration ?? 60,
          ended: false,
          getCurrentTime() {
            return this.currentTime
          },
          getDuration() {
            return this.duration
          },
          hasEnded() {
            return this.ended
          },
        }
        activePlayers.set(track.id, player)
        channel.player = player
        channel.volumeController = { setImmediate: vi.fn(), rampTo: vi.fn(), cancelRamp: vi.fn() }
        channel.state = 'active'
        return true
      },
    )

    useAudioStore.setState({
      activeClimateId: null,
      activeTrackId: null,
      isPlaying: false,
      isFadingToSilence: false,
      isTrackLoading: false,
      isMusicCompleted: false,
      fadeAnimations: [],
    })
  })

  it('plays every enabled track once sequentially (local + YouTube), crossfades between tracks, lets final track finish naturally, and leaves ambience untouched', async () => {
    const climate = makeClimate(
      [
        makeTrack('t1', 0, { source: 'local', duration: 60 }),
        makeTrack('t2', 1, { source: 'youtube', duration: 60 }),
        makeTrack('t3', 2, { source: 'local', duration: 60 }),
      ],
      { musicPlaybackMode: 'once', withAmbient: true, crossfadeDuration: 3 },
    )

    await engine.activateClimate(climate)
    expect(loadedTrackIds).toEqual(['t1'])
    expect(useAudioStore.getState().activeTrackId).toBe('t1')
    expect(useAudioStore.getState().isMusicCompleted).toBe(false)
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(1)

    // Near-end of t1 -> crossfades to YouTube track t2
    currentActivePlayer()!.currentTime = 57
    internal.checkNearEnd()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))
    await waitIdleAdvance()
    expect(internal.crossfadeManager.crossfade).toHaveBeenCalledTimes(1)
    expect(internal.startYouTubeAGC).toHaveBeenCalledTimes(1)

    // Near-end of t2 -> crossfades to final track t3
    currentActivePlayer()!.currentTime = 57
    internal.checkNearEnd()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t3'))
    await waitIdleAdvance()
    expect(internal.crossfadeManager.crossfade).toHaveBeenCalledTimes(2)
    expect(internal.stopYouTubeAGC).toHaveBeenCalled()

    // Near-end of final track t3 -> must NOT start another crossfade or cut off t3!
    currentActivePlayer()!.currentTime = 57
    internal.checkNearEnd()
    expect(useAudioStore.getState().activeTrackId).toBe('t3')
    expect(internal.engineState).toBe('playing')
    expect(loadedTrackIds).toEqual(['t1', 't2', 't3'])
    expect(engine.getPlaybackProgress()).not.toBeNull()

    // Final track t3 ends naturally -> completes music only, ambience untouched
    currentActivePlayer()!.ended = true
    internal.handleTrackEnded()

    expect(internal.engineState).toBe('ambient')
    expect(useAudioStore.getState().activeClimateId).toBe(climate.id)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(engine.getPlaybackProgress()).toBeNull()
    expect(internal.ambient.stop).not.toHaveBeenCalled()
    expect(internal.ambient.fadeOut).not.toHaveBeenCalled()
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(1)
  })

  it('completes shuffled once-mode playlists with every enabled track played exactly once', async () => {
    const climate = makeClimate(
      [makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2), makeTrack('t4', 3)],
      { musicPlaybackMode: 'once', musicTrackOrder: 'shuffle', withAmbient: true },
    )

    await engine.activateClimate(climate)
    for (let step = 0; step < 3; step++) {
      expect(useAudioStore.getState().isMusicCompleted).toBe(false)
      internal.handleTrackEnded()
      await vi.waitFor(() => expect(loadedTrackIds.length).toBe(step + 2))
      await waitIdleAdvance()
    }

    // All 4 tracks played once, no duplicates
    expect(new Set(loadedTrackIds)).toEqual(new Set(['t1', 't2', 't3', 't4']))
    expect(loadedTrackIds).toHaveLength(4)

    // Ending the 4th track completes without repeating any track
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(loadedTrackIds).toHaveLength(4)
  })

  it('handles single-track playlists in both ambient+music and music-only climates', async () => {
    // Music-only single-track climate
    const musicOnly = makeClimate([makeTrack('solo', 0, { duration: 40 })], {
      id: 'climate-solo',
      musicPlaybackMode: 'once',
      withAmbient: false,
    })

    await engine.activateClimate(musicOnly)
    expect(loadedTrackIds).toEqual(['solo'])

    // Near-end does not wrap or stop early
    currentActivePlayer()!.currentTime = 38
    internal.checkNearEnd()
    expect(useAudioStore.getState().activeTrackId).toBe('solo')
    expect(loadedTrackIds).toEqual(['solo'])

    // Natural end stops music-only climate cleanly and marks completed
    currentActivePlayer()!.ended = true
    internal.handleTrackEnded()

    expect(internal.engineState).toBe('idle')
    expect(useAudioStore.getState().activeClimateId).toBe(musicOnly.id)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(useAudioStore.getState().isPlaying).toBe(false)
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(engine.getPlaybackProgress()).toBeNull()

    // Resume / Play on completed music-only climate clears history and starts a fresh run
    engine.resume()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('solo'))
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(useAudioStore.getState().isMusicCompleted).toBe(false)
    expect(loadedTrackIds).toEqual(['solo', 'solo'])
  })

  it('excludes disabled and failed tracks without repeating played tracks or looping on failures', async () => {
    const climate = makeClimate(
      [
        makeTrack('t-good', 0),
        makeTrack('t-disabled', 1, { enabled: false }),
        makeTrack('t-broken', 2),
      ],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    loadFailureIds.add('t-broken')

    await engine.activateClimate(climate)
    expect(loadedTrackIds).toEqual(['t-good'])

    // End t-good -> tries t-broken (fails), skips t-disabled, does NOT repeat t-good or retry t-broken
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().isMusicCompleted).toBe(true))

    expect(loadedTrackIds).toEqual(['t-good'])
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(internal.engineState).toBe('ambient')
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(internal.ambient.stop).not.toHaveBeenCalled()
  })

  it('preserves once-mode run across pause/resume and unfinished climate switching, and clears history on restart after completion', async () => {
    const c1 = makeClimate([makeTrack('a1', 0), makeTrack('a2', 1), makeTrack('a3', 2)], {
      id: 'c1',
      musicPlaybackMode: 'once',
      withAmbient: true,
    })
    const c2 = makeClimate([makeTrack('b1', 0)], {
      id: 'c2',
      musicPlaybackMode: 'loop',
    })

    await engine.activateClimate(c1)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('a2'))
    await waitIdleAdvance()
    currentActivePlayer()!.currentTime = 24

    // Pause -> Resume preserves playedOnceTrackIds ({a1, a2})
    engine.fadeToSilence()
    expect(useAudioStore.getState().isPlaying).toBe(false)
    expect([...internal.playedOnceTrackIds]).toEqual(['a1', 'a2'])

    engine.resume()
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBe('a2')
    expect([...internal.playedOnceTrackIds]).toEqual(['a1', 'a2'])

    // Switch to c2 -> saves c1 snapshot with playedOnceTrackIds -> switch back to c1
    await engine.activateClimate(c2)
    expect(internal.climateSnapshots.get('c1')?.playedOnceTrackIds).toEqual(['a1', 'a2'])

    await engine.activateClimate(c1)
    expect(useAudioStore.getState().activeTrackId).toBe('a2')
    expect([...internal.playedOnceTrackIds]).toEqual(['a1', 'a2'])

    // Finish remaining track a3 -> completes without repeating a1 or a2
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('a3'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(internal.climateSnapshots.has('c1')).toBe(false)

    // Replay music while ambience continues -> clears history, does NOT restart ambient
    const ambientCallsBefore = internal.ambient.startClimate.mock.calls.length
    await engine.replayMusic()
    expect(useAudioStore.getState().isMusicCompleted).toBe(false)
    expect(useAudioStore.getState().activeTrackId).toBe('a1')
    expect([...internal.playedOnceTrackIds]).toEqual(['a1'])
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(ambientCallsBefore)
    expect(internal.ambient.stop).not.toHaveBeenCalled()
  })

  it('handles manual Next (advancing or finishing) and explicit track selection (new run from selected track)', async () => {
    const climate = makeClimate([makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2)], {
      musicPlaybackMode: 'once',
      withAmbient: true,
    })

    await engine.activateClimate(climate)
    expect(useAudioStore.getState().activeTrackId).toBe('t1')

    // Manual Next -> t2 -> t3 -> finishes music
    await engine.nextTrack()
    expect(useAudioStore.getState().activeTrackId).toBe('t2')
    await engine.nextTrack()
    expect(useAudioStore.getState().activeTrackId).toBe('t3')
    await engine.nextTrack()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(internal.engineState).toBe('ambient')

    // Explicit track selection from completed ambient state starts a new run from t2 without restarting ambient
    const ambientStarts = internal.ambient.startClimate.mock.calls.length
    await engine.skipToTrack('t2')
    expect(useAudioStore.getState().activeTrackId).toBe('t2')
    expect(useAudioStore.getState().isMusicCompleted).toBe(false)
    expect([...internal.playedOnceTrackIds]).toEqual(['t2'])
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(ambientStarts)

    // Plays remaining tracks once (t3, then t1), then completes without repeating t2
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t3'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t1'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
  })

  it('preserves played history on track reorder, handles live edits, and never auto-restarts a completed playlist on edit', async () => {
    const initial = makeClimate(
      [makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2, { enabled: false })],
      { musicPlaybackMode: 'once', withAmbient: true },
    )

    await engine.activateClimate(initial)
    expect(useAudioStore.getState().activeTrackId).toBe('t1')

    // Reorder tracks (t2, t1, t3) -> does NOT reset playedOnceTrackIds or interrupt t1
    const reordered = makeClimate(
      [makeTrack('t2', 0), makeTrack('t1', 1), makeTrack('t3', 2, { enabled: false })],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    engine.syncClimate(reordered)
    expect(internal.currentTrackIndex).toBe(1)
    expect([...internal.playedOnceTrackIds]).toEqual(['t1'])
    expect(loadedTrackIds).toEqual(['t1'])

    // Add t4 and enable t3 during active run -> both become eligible before completion
    const edited = makeClimate(
      [
        makeTrack('t2', 0),
        makeTrack('t1', 1),
        makeTrack('t3', 2, { enabled: true }),
        makeTrack('t4', 3),
      ],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    engine.syncClimate(edited)

    // Remove t3 before it plays, disable t2 -> only t4 remains unplayed
    const trimmed = makeClimate(
      [makeTrack('t2', 0, { enabled: false }), makeTrack('t1', 1), makeTrack('t4', 2)],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    engine.syncClimate(trimmed)

    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t4'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()

    // Editing a completed climate (adding track, toggling enable, or switching mode) must NOT auto-restart!
    const afterCompletedDisableAll = makeClimate(
      [
        makeTrack('t2', 0, { enabled: false }),
        makeTrack('t1', 1, { enabled: false }),
        makeTrack('t4', 2, { enabled: false }),
      ],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    engine.syncClimate(afterCompletedDisableAll)

    const afterCompletedReenableAndAdd = makeClimate(
      [
        makeTrack('t2', 0, { enabled: true }),
        makeTrack('t1', 1, { enabled: true }),
        makeTrack('t4', 2, { enabled: true }),
        makeTrack('t5', 3, { enabled: true }),
      ],
      { musicPlaybackMode: 'once', withAmbient: true },
    )
    engine.syncClimate(afterCompletedReenableAndAdd)

    const afterModeSwitchToLoop = makeClimate(afterCompletedReenableAndAdd.tracks, {
      musicPlaybackMode: 'loop',
      withAmbient: true,
    })
    engine.syncClimate(afterModeSwitchToLoop)

    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(loadedTrackIds).toEqual(['t1', 't4'])
  })

  it('clears saved snapshots and once-mode history on resetClimatePositions', async () => {
    const climate = makeClimate([makeTrack('t1', 0), makeTrack('t2', 1)], {
      musicPlaybackMode: 'once',
    })

    await engine.activateClimate(climate)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))

    engine.fadeToSilence()
    expect(internal.climateSnapshots.get(climate.id)?.playedOnceTrackIds).toEqual(['t1', 't2'])

    engine.resetClimatePositions()
    expect(internal.climateSnapshots.size).toBe(0)
    expect(internal.playedOnceTrackIds.size).toBe(0)

    engine.resume()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t1'))
    expect([...internal.playedOnceTrackIds]).toEqual(['t1'])
  })

  it('preserves existing Loop playlist mode wrapping and live mode switching', async () => {
    const loopClimate = makeClimate([makeTrack('t1', 0), makeTrack('t2', 1)], {
      musicPlaybackMode: 'loop',
    })

    await engine.activateClimate(loopClimate)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t1'))
    await waitIdleAdvance()
    expect(useAudioStore.getState().isMusicCompleted).toBe(false)

    // Switch live from loop -> once while t1 is playing: marks t1 played, plays t2 once, then completes
    const switchedToOnce = makeClimate(loopClimate.tracks, { musicPlaybackMode: 'once' })
    engine.syncClimate(switchedToOnce)
    expect([...internal.playedOnceTrackIds]).toEqual(['t1'])

    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
  })

  it('applies independent per-climate track orders when switching climates and defaults omitted musicTrackOrder to shuffle', async () => {
    const sequentialClimate = makeClimate(
      [makeTrack('s1', 0), makeTrack('s2', 1), makeTrack('s3', 2)],
      { id: 'c-seq', musicPlaybackMode: 'loop', musicTrackOrder: 'sequential' },
    )
    const defaultShuffleClimate: Climate = {
      id: 'c-shuf',
      name: 'Wilds',
      color: '#2D9A5D',
      icon: 'TreePine',
      order: 1,
      crossfadeDuration: 3,
      musicPlaybackMode: 'once',
      tracks: [makeTrack('w1', 0), makeTrack('w2', 1), makeTrack('w3', 2)],
    }

    // Sequential climate always advances strictly in order: s1 -> s2 -> s3 -> s1
    await engine.activateClimate(sequentialClimate)
    expect(useAudioStore.getState().activeTrackId).toBe('s1')
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('s2'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('s3'))
    await waitIdleAdvance()

    // Switch to climate without musicTrackOrder -> defaults to shuffle (plays all 3 once)
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.1)
    try {
      await engine.activateClimate(defaultShuffleClimate)
      const firstWild = useAudioStore.getState().activeTrackId
      expect(['w1', 'w2', 'w3']).toContain(firstWild)
      internal.handleTrackEnded()
      await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).not.toBe(firstWild))
      await waitIdleAdvance()
      const secondWild = useAudioStore.getState().activeTrackId
      internal.handleTrackEnded()
      await vi.waitFor(() =>
        expect(
          useAudioStore.getState().activeTrackId !== firstWild &&
            useAudioStore.getState().activeTrackId !== secondWild,
        ).toBe(true),
      )
      await waitIdleAdvance()
      const thirdWild = useAudioStore.getState().activeTrackId
      expect(new Set([firstWild, secondWild, thirdWild])).toEqual(new Set(['w1', 'w2', 'w3']))
      internal.handleTrackEnded()
      expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    } finally {
      randomSpy.mockRestore()
    }

    // Switching back to sequential climate restores its independent sequential order
    await engine.activateClimate(sequentialClimate)
    expect(useAudioStore.getState().activeTrackId).toBe('s3')
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('s1'))
    await waitIdleAdvance()
  })

  it('changes track order during an unfinished Play-once run without interrupting audio or repeating played tracks', async () => {
    const climate = makeClimate(
      [
        makeTrack('t1', 0),
        makeTrack('t2', 1),
        makeTrack('t3', 2),
        makeTrack('t4', 3, { enabled: false }),
      ],
      { musicPlaybackMode: 'once', musicTrackOrder: 'sequential', withAmbient: true },
    )

    await engine.activateClimate(climate)
    expect(useAudioStore.getState().activeTrackId).toBe('t1')

    // Advance to t2 so t1 and t2 are played
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))
    await waitIdleAdvance()
    expect([...internal.playedOnceTrackIds]).toEqual(['t1', 't2'])

    // Switch live from sequential -> shuffle while t2 is playing
    const ambientCallsBefore = internal.ambient.startClimate.mock.calls.length
    const loadedCountBefore = loadedTrackIds.length
    engine.syncClimate({ ...climate, musicTrackOrder: 'shuffle' })

    // Active track and ambient layers are uninterrupted, and played history is preserved
    expect(useAudioStore.getState().activeTrackId).toBe('t2')
    expect(loadedTrackIds).toHaveLength(loadedCountBefore)
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(ambientCallsBefore)
    expect([...internal.playedOnceTrackIds]).toEqual(['t1', 't2'])

    // Ending t2 selects only remaining unplayed enabled track t3 (skipping t1, t2, and disabled t4)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t3'))
    await waitIdleAdvance()

    // Switching live back to sequential on the last track does not repeat earlier tracks
    engine.syncClimate({ ...climate, musicTrackOrder: 'sequential' })
    expect(useAudioStore.getState().activeTrackId).toBe('t3')
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(loadedTrackIds).toEqual(['t1', 't2', 't3'])
  })

  it('pauses and resumes the active track without restarting it or resetting Play-once history', async () => {
    const climate = makeClimate([makeTrack('t1', 0), makeTrack('t2', 1), makeTrack('t3', 2)], {
      musicPlaybackMode: 'once',
      musicTrackOrder: 'sequential',
      withAmbient: true,
    })

    await engine.activateClimate(climate)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t2'))
    await waitIdleAdvance()

    const t2Player = currentActivePlayer()!
    t2Player.currentTime = 37
    const loadsBeforePause = loadedTrackIds.length

    // Active playing track click resolves to pause -> fadeToSilence()
    const pauseAction = resolveTrackClickAction({
      climateId: climate.id,
      trackId: 't2',
      trackEnabled: true,
      activeClimateId: useAudioStore.getState().activeClimateId,
      activeTrackId: useAudioStore.getState().activeTrackId,
      isPlaying: useAudioStore.getState().isPlaying,
      isFadingToSilence: useAudioStore.getState().isFadingToSilence,
      isTrackLoading: useAudioStore.getState().isTrackLoading,
    })
    expect(pauseAction).toBe('pause')
    engine.fadeToSilence()
    expect(useAudioStore.getState().isPlaying).toBe(false)
    expect(t2Player.pause).toHaveBeenCalledTimes(1)
    expect([...internal.playedOnceTrackIds]).toEqual(['t1', 't2'])

    // Active paused track click resolves to resume -> resumes existing player without reloading
    const resumeAction = resolveTrackClickAction({
      climateId: climate.id,
      trackId: 't2',
      trackEnabled: true,
      activeClimateId: useAudioStore.getState().activeClimateId,
      activeTrackId: useAudioStore.getState().activeTrackId,
      isPlaying: useAudioStore.getState().isPlaying,
      isFadingToSilence: useAudioStore.getState().isFadingToSilence,
      isTrackLoading: useAudioStore.getState().isTrackLoading,
    })
    expect(resumeAction).toBe('resume')
    engine.resume()
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(t2Player.play).toHaveBeenCalledTimes(1)
    expect(t2Player.getCurrentTime()).toBe(37)
    expect(loadedTrackIds).toHaveLength(loadsBeforePause)
    expect([...internal.playedOnceTrackIds]).toEqual(['t1', 't2'])

    // Continuing after resume finishes with t3 only (t1 and t2 are not repeated)
    internal.handleTrackEnded()
    await vi.waitFor(() => expect(useAudioStore.getState().activeTrackId).toBe('t3'))
    await waitIdleAdvance()
    internal.handleTrackEnded()
    expect(useAudioStore.getState().isMusicCompleted).toBe(true)
  })
})

describe('resolveTrackClickAction (TrackListItem play/pause toggle)', () => {
  it('resolves play, pause, resume, switch, activate, and guard no-ops accurately', () => {
    // Disabled track is always a no-op
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: false,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: true,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('noop')

    // Inactive climate -> activate
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: true,
        activeClimateId: 'c2',
        activeTrackId: 't9',
        isPlaying: true,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('activate')

    // Active playing track -> pause
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: true,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('pause')

    // Active playing track while fading or loading -> no-op (prevents competing async ops)
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: true,
        isFadingToSilence: true,
        isTrackLoading: false,
      }),
    ).toBe('noop')
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: true,
        isFadingToSilence: false,
        isTrackLoading: true,
      }),
    ).toBe('noop')

    // Active paused track -> resume
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't1',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: false,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('resume')

    // Different enabled track in active playing climate -> switch
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't2',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: true,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('switch')

    // Different enabled track in active paused climate -> activate
    expect(
      resolveTrackClickAction({
        climateId: 'c1',
        trackId: 't2',
        trackEnabled: true,
        activeClimateId: 'c1',
        activeTrackId: 't1',
        isPlaying: false,
        isFadingToSilence: false,
        isTrackLoading: false,
      }),
    ).toBe('activate')
  })
})

describe('musicPlaybackMode persistence, duplication, validation, and export/import round trips', () => {
  let tempDir: string | null = null

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = null
    }
  })

  it('persists musicPlaybackMode and musicTrackOrder across campaignStore updates and climate duplication', async () => {
    const saveCampaigns = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', {
      api: {
        getCampaigns: vi.fn(),
        saveCampaigns,
        collectCampaignMedia: vi.fn(),
      },
    })
    vi.resetModules()
    const { useCampaignStore } = await import('../../src/renderer/src/store/campaignStore')

    const campaign = useCampaignStore.getState().createCampaign('Once Campaign')
    const climate = useCampaignStore.getState().createClimate(campaign.id, 'Boss Intro')!
    useCampaignStore.getState().updateClimate(campaign.id, climate.id, {
      musicPlaybackMode: 'once',
      musicTrackOrder: 'sequential',
    })

    const saved = useCampaignStore.getState().campaigns[0].climates[0]
    expect(saved.musicPlaybackMode).toBe('once')
    expect(saved.musicTrackOrder).toBe('sequential')

    const duplicated = useCampaignStore.getState().duplicateClimate(campaign.id, climate.id)!
    expect(duplicated.musicPlaybackMode).toBe('once')
    expect(duplicated.musicTrackOrder).toBe('sequential')
    expect(validateCampaignsForPersistence(useCampaignStore.getState().campaigns).ok).toBe(true)
  })

  it('validates musicPlaybackMode and musicTrackOrder and round-trips .ambora config exports and portable .ambora.zip archives without runtime history', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ambora-play-once-'))
    const trackPath = join(tempDir, 'fanfare.mp3')
    const archivePath = join(tempDir, 'campaign.ambora.zip')
    mockUserDataDir = join(tempDir, 'user-data')
    writeFileSync(trackPath, Buffer.from('ID3fake-mp3-data'))

    const campaign: Campaign = {
      id: 'camp-once',
      name: 'Once Archive',
      climates: [
        {
          id: 'cl-once',
          name: 'Intro',
          color: '#DC3545',
          icon: 'Crown',
          order: 0,
          crossfadeDuration: 3,
          musicPlaybackMode: 'once',
          musicTrackOrder: 'sequential',
          tracks: [
            {
              id: 'tr-1',
              title: 'Fanfare',
              source: 'local',
              localFilePath: trackPath,
              order: 0,
            },
          ],
        },
        {
          id: 'cl-loop',
          name: 'Town',
          color: '#2D9A5D',
          icon: 'Beer',
          order: 1,
          crossfadeDuration: 4,
          musicPlaybackMode: 'loop',
          musicTrackOrder: 'shuffle',
          tracks: [],
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    // Reject invalid musicPlaybackMode and musicTrackOrder in persistence and export validators
    const invalidModeCampaign = {
      ...campaign,
      climates: [{ ...campaign.climates[0], musicPlaybackMode: 'repeat-all' }],
    }
    expect(validateCampaignsForPersistence([invalidModeCampaign]).ok).toBe(false)

    const invalidOrderCampaign = {
      ...campaign,
      climates: [{ ...campaign.climates[0], musicTrackOrder: 'reverse' }],
    }
    expect(validateCampaignsForPersistence([invalidOrderCampaign]).ok).toBe(false)

    // Config-only .ambora export/import (both sharing and preserveLocalPaths)
    const exportedJson = serializeCampaignForExport(campaign, '0.10.0', {
      preserveLocalPaths: true,
    })
    expect(exportedJson).not.toContain('playedOnceTrackIds')
    expect(validateCampaignExportPayload(exportedJson).ok).toBe(true)

    const importedConfig = deserializeCampaignFromImport(exportedJson)
    expect(importedConfig.success).toBe(true)
    if (!importedConfig.success) return
    expect(importedConfig.campaign.climates[0].musicPlaybackMode).toBe('once')
    expect(importedConfig.campaign.climates[0].musicTrackOrder).toBe('sequential')
    expect(importedConfig.campaign.climates[1].musicPlaybackMode).toBeUndefined()
    expect(importedConfig.campaign.climates[1].musicTrackOrder).toBeUndefined()

    // Portable .ambora.zip archive export/import
    const exportedArchive = await exportCompleteCampaignArchive(campaign, archivePath, '0.10.0', {
      allowIncomplete: false,
    })
    expect(exportedArchive.ok).toBe(true)

    const inspected = await inspectCampaignArchive(archivePath)
    expect(inspected.ok).toBe(true)
    if (!inspected.ok) return
    expect(inspected.previewCampaign.climates[0].musicPlaybackMode).toBe('once')
    expect(inspected.previewCampaign.climates[0].musicTrackOrder).toBe('sequential')

    const restored = await importCompleteCampaignArchive(archivePath)
    expect(restored.ok).toBe(true)
    expect(restored.campaign?.climates[0].musicPlaybackMode).toBe('once')
    expect(restored.campaign?.climates[0].musicTrackOrder).toBe('sequential')
    expect(restored.campaign?.climates[1].musicTrackOrder).toBeUndefined()
  })
})

describe('phone remote playback status and controls after Play-once completion', () => {
  it('validates optional isMusicCompleted on PlaybackState and rejects non-boolean values', () => {
    const valid = {
      campaigns: [],
      activeCampaignId: null,
      playback: {
        activeCampaignId: null,
        activeClimateId: 'cl-1',
        activeTrackId: null,
        isPlaying: true,
        volume: 80,
        musicVolume: 100,
        ambientVolume: 100,
        sfxVolume: 100,
        isFadingToSilence: false,
        isMusicCompleted: true,
        fadeAnimations: [],
        ambientRuntime: {},
      },
    }
    expect(validateRemoteFullState(valid).ok).toBe(true)
    expect(
      validateRemoteStateMessage({ type: 'playback-update', payload: valid.playback }).ok,
    ).toBe(true)

    const invalid = {
      ...valid.playback,
      isMusicCompleted: 'yes',
    }
    expect(validateRemoteStateMessage({ type: 'playback-update', payload: invalid }).ok).toBe(false)
  })

  it('displays Music finished, disables skip, and allows replaying completed music by tapping the active climate pad on remote', () => {
    const elements = new Map<string, Record<string, unknown>>()
    const makeEl = (id: string): Record<string, unknown> => {
      const attrs = new Map<string, string>()
      const classes = new Set<string>()
      const listeners = new Map<string, Array<(e: unknown) => void>>()
      const el: Record<string, unknown> = {
        id,
        hidden: false,
        disabled: false,
        value: '80',
        innerHTML: '',
        textContent: '',
        clientWidth: 390,
        clientHeight: 600,
        style: { setProperty: vi.fn(), background: '' },
        classList: {
          add: (...names: string[]) => names.forEach((n) => classes.add(n)),
          remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
          toggle: (n: string, force?: boolean) =>
            force === undefined
              ? classes.has(n)
                ? classes.delete(n)
                : classes.add(n)
              : force
                ? classes.add(n)
                : classes.delete(n),
          contains: (n: string) => classes.has(n),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        querySelectorAll: () => [],
        querySelector: () => null,
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const list = listeners.get(ev) ?? []
          list.push(fn)
          listeners.set(ev, list)
        },
        dispatchClick: (eventObj: unknown) => {
          for (const fn of listeners.get('click') ?? []) fn(eventObj)
        },
      }
      elements.set(id, el)
      return el
    }

    const domIds = [
      'campaign-name',
      'connection-dot',
      'grid-density',
      'grid-density-toggle',
      'climate-grid',
      'track-title',
      'now-playing-dot',
      'btn-skip',
      'btn-play-pause',
      'btn-mute',
      'volume-slider',
      'disconnected-overlay',
      'wifi-off-icon',
      'ambient',
      'ambient-panel',
      'ambient-layers',
      'ambient-shots',
      'soundboard',
      'soundboard-list',
      'tool-bar',
      'tool-ambient',
      'tool-ambient-count',
      'tool-soundboard',
      'mixer',
      'tool-mixer',
      'music-volume-slider',
      'ambient-volume-slider',
      'sfx-volume-slider',
      'music-volume-value',
      'ambient-volume-value',
      'sfx-volume-value',
    ]
    domIds.forEach(makeEl)

    let wsInstance: {
      readyState: number
      onopen?: () => void
      onmessage?: (ev: { data: string }) => void
      send: ReturnType<typeof vi.fn>
    } | null = null
    const sentCommands: unknown[] = []

    class FakeWebSocket {
      static OPEN = 1
      readyState = 1
      onopen?: () => void
      onmessage?: (ev: { data: string }) => void
      send = vi.fn((raw: string) => sentCommands.push(JSON.parse(raw)))
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        wsInstance = this
      }
    }

    const docListeners = new Map<string, Array<() => void>>()
    const sandbox: Record<string, unknown> = {
      window: {
        AMBORA_SOUND_ICONS: {},
        innerWidth: 390,
        innerHeight: 600,
        addEventListener: vi.fn(),
      },
      document: {
        getElementById: (id: string) => elements.get(id) ?? null,
        createElement: () => {
          let escaped = ''
          return {
            appendChild: (node: { text: string }) => {
              escaped += node.text
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
              return node
            },
            set textContent(val: string) {
              escaped = String(val)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
            },
            get innerHTML() {
              return escaped
            },
            setAttribute: () => undefined,
            style: { cssText: '' },
          }
        },
        createTextNode: (text: string) => ({ text: String(text) }),
        addEventListener: (ev: string, fn: () => void) => {
          const list = docListeners.get(ev) ?? []
          list.push(fn)
          docListeners.set(ev, list)
        },
      },
      CSS: { escape: (v: string) => v },
      location: { protocol: 'http:', host: '127.0.0.1:3100' },
      navigator: {},
      localStorage: { getItem: () => null, setItem: vi.fn() },
      WebSocket: FakeWebSocket,
      setTimeout,
      clearTimeout,
      console,
    }
    sandbox.globalThis = sandbox

    const remoteScript = readFileSync(resolve(process.cwd(), 'remote/remote.js'), 'utf8')
    vm.runInNewContext(remoteScript, sandbox)
    for (const fn of docListeners.get('DOMContentLoaded') ?? []) fn()

    wsInstance!.onmessage?.({
      data: JSON.stringify({
        type: 'full-state',
        payload: {
          activeCampaignId: 'camp-1',
          campaigns: [
            {
              id: 'camp-1',
              name: 'Campaign',
              climates: [
                {
                  id: 'cl-1',
                  name: 'Tavern',
                  remoteLabel: 'TAV',
                  color: '#D4943A',
                  icon: 'Beer',
                  order: 0,
                  tracks: [{ id: 't1', title: 'Theme', order: 0 }],
                  ambientLayers: [
                    {
                      id: 'lay-1',
                      name: 'Rain',
                      mode: 'loop',
                      enabled: true,
                      volume: 60,
                      order: 0,
                    },
                  ],
                },
              ],
            },
          ],
          playback: {
            activeCampaignId: 'camp-1',
            activeClimateId: 'cl-1',
            activeTrackId: null,
            isPlaying: true,
            volume: 80,
            musicVolume: 100,
            ambientVolume: 100,
            sfxVolume: 100,
            isFadingToSilence: false,
            isMusicCompleted: true,
            fadeAnimations: [],
            ambientRuntime: { 'lay-1': { enabled: true, volume: 60, sounding: true } },
          },
        },
      }),
    })

    expect(elements.get('track-title')!.textContent).toBe('Music finished')
    expect(elements.get('btn-skip')!.disabled).toBe(true)
    expect(elements.get('btn-play-pause')!.disabled).toBe(false)

    // Tapping the active climate pad while music is completed sends activate-climate to replay music
    const grid = elements.get('climate-grid') as { dispatchClick: (e: unknown) => void }
    grid.dispatchClick({
      target: {
        closest: () => ({ getAttribute: () => 'cl-1' }),
      },
    })
    expect(sentCommands).toContainEqual({
      type: 'activate-climate',
      payload: { climateId: 'cl-1' },
    })
  })
})
