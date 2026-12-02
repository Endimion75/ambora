import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Climate, Track } from '../../src/shared/types'

const { mockAmbientStartClimate, mockAmbientFadeOut, mockAmbientFadeIn, mockAmbientStop } =
  vi.hoisted(() => ({
    mockAmbientStartClimate: vi.fn(),
    mockAmbientFadeOut: vi.fn(),
    mockAmbientFadeIn: vi.fn(),
    mockAmbientStop: vi.fn(),
  }))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

vi.mock('../../src/renderer/src/audio/AmbientEngine', () => ({
  AmbientEngine: {
    getInstance: () => ({
      startClimate: mockAmbientStartClimate,
      fadeOut: mockAmbientFadeOut,
      fadeIn: mockAmbientFadeIn,
      stop: mockAmbientStop,
      dispose: vi.fn(),
    }),
  },
}))

vi.mock('../../src/renderer/src/audio/SoundboardEngine', () => ({
  SoundboardEngine: {
    getInstance: () => ({
      dispose: vi.fn(),
    }),
  },
}))

vi.mock('../../src/renderer/src/audio/audioContext', () => ({
  getAudioContext: () => ({
    currentTime: 0,
    state: 'running',
    resume: vi.fn(),
    createGain: () => ({
      context: { currentTime: 0 },
      gain: {
        value: 0,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
  }),
  getMusicOutputNode: () => ({}),
  getBusMeterAnalysers: () => ({ music: null, ambient: null }),
  getMusicDuckMultiplier: () => 1,
  isMusicDuckingActive: () => false,
  subscribeMusicDuckMultiplier: () => () => {},
  closeAudioContext: vi.fn(),
}))

function ambientOnlyClimate(id = 'forest', crossfadeDuration = 4): Climate {
  return {
    id,
    name: 'Forest Ambience',
    color: '#2D9A5D',
    icon: 'TreePine',
    order: 0,
    crossfadeDuration,
    tracks: [],
    ambientLayers: [
      {
        id: 'layer-wind',
        name: 'Wind',
        mode: 'loop',
        enabled: true,
        volume: 70,
        clips: [{ id: 'clip-1', title: 'Wind', localFilePath: '/wind.mp3', order: 0 }],
        clipOrder: 'sequential',
        minDelaySec: 10,
        maxDelaySec: 30,
        order: 0,
      },
    ],
  }
}

function musicClimate(
  id = 'battle',
  crossfadeDuration = 6,
  source: Track['source'] = 'local',
): Climate {
  return {
    id,
    name: 'Battle',
    color: '#DC3545',
    icon: 'Swords',
    order: 1,
    crossfadeDuration,
    tracks: [
      {
        id: `${id}-t1`,
        title: 'Battle Theme',
        source,
        ...(source === 'local'
          ? { localFilePath: `/${id}-t1.mp3` }
          : { youtubeVideoId: 'abc12345678' }),
        order: 0,
      },
    ],
    ambientLayers: [
      {
        id: `${id}-layer`,
        name: 'Drums',
        mode: 'loop',
        enabled: true,
        volume: 60,
        clips: [{ id: 'clip-2', title: 'Drums', localFilePath: '/drums.mp3', order: 0 }],
        clipOrder: 'sequential',
        minDelaySec: 10,
        maxDelaySec: 30,
        order: 0,
      },
    ],
  }
}

interface TestAudioEngineInternal {
  engineState: string
  crossfadeManager: {
    fadeChannel: (...args: unknown[]) => void
    crossfade: (...args: unknown[]) => void
    cancelAll: () => void
    setImmediate: (...args: unknown[]) => void
  }
  loadAndPlayOnChannel: (
    channel: { volumeController: unknown; player: unknown; state: string },
    track: Track,
  ) => Promise<boolean>
  startYouTubeAGC: (...args: unknown[]) => void
}

describe('T07 — ambient-to-music crossfade duration consistency (issue #84)', () => {
  let AudioEngineClass: typeof import('../../src/renderer/src/audio/AudioEngine').AudioEngine
  let useAudioStore: typeof import('../../src/renderer/src/store/audioStore').useAudioStore
  let engine: import('../../src/renderer/src/audio/AudioEngine').AudioEngine
  let internal: TestAudioEngineInternal
  let fadeChannelSpy: ReturnType<typeof vi.spyOn>
  let startAgcSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.stubGlobal('window', {
      api: { platform: 'win32', cancelLufs: vi.fn(), getLufs: vi.fn() },
    })
    ;({ useAudioStore } = await import('../../src/renderer/src/store/audioStore'))
    ;({ AudioEngine: AudioEngineClass } = await import('../../src/renderer/src/audio/AudioEngine'))

    useAudioStore.setState({
      isPlaying: false,
      activeClimateId: null,
      activeTrackId: null,
      volume: 80,
      musicVolume: 100,
      ambientVolume: 100,
      sfxVolume: 100,
      isFadingToSilence: false,
      isTrackLoading: false,
      isMusicCompleted: false,
      fadeAnimations: [],
      ambientRuntime: {},
    })

    engine = AudioEngineClass.getInstance()
    engine.stop()
    internal = engine as unknown as TestAudioEngineInternal

    internal.loadAndPlayOnChannel = vi.fn(async (channel) => {
      channel.player = {
        stop: vi.fn(),
        pause: vi.fn(),
        play: vi.fn(),
        dispose: vi.fn(),
        getCurrentTime: () => 0,
        getDuration: () => 120,
        hasEnded: () => false,
      }
      channel.volumeController = {
        rampTo: vi.fn(),
        cancelRamp: vi.fn(),
        setImmediate: vi.fn(),
        getValue: () => 0,
      }
      return true
    })

    fadeChannelSpy = vi.spyOn(internal.crossfadeManager, 'fadeChannel')
    startAgcSpy = vi.spyOn(internal, 'startYouTubeAGC').mockImplementation(() => {})
  })

  afterEach(() => {
    engine.dispose()
    vi.useRealTimers()
  })

  it('uses destination climate.crossfadeDuration consistently for ambient, incoming music, and fade animations when switching from an active ambient-only climate', async () => {
    const forest = ambientOnlyClimate('forest', 4)
    const battle = musicClimate('battle', 6, 'local')

    await engine.activateClimate(forest)
    expect(internal.engineState).toBe('ambient')
    expect(useAudioStore.getState().isPlaying).toBe(true)

    mockAmbientStartClimate.mockClear()
    fadeChannelSpy.mockClear()

    await engine.activateClimate(battle)

    // Ambient and incoming music both use the destination climate's 6s crossfade.
    expect(mockAmbientStartClimate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'battle' }),
      6,
    )
    expect(fadeChannelSpy).toHaveBeenCalledWith(
      'A',
      expect.anything(),
      expect.any(Number),
      6,
      expect.any(Function),
    )

    const animations = useAudioStore.getState().fadeAnimations
    expect(animations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ climateId: 'forest', direction: 'out', durationMs: 6000 }),
        expect.objectContaining({ climateId: 'battle', direction: 'in', durationMs: 6000 }),
      ]),
    )

    // Fade animations clear cleanly once the 6s crossfade finishes.
    await vi.advanceTimersByTimeAsync(6100)
    expect(useAudioStore.getState().fadeAnimations).toEqual([])
  })

  it('preserves short cold-start FADE_IN_DURATION (1s) from idle and from a paused ambient-only climate', async () => {
    const battle = musicClimate('battle', 6, 'local')

    // 1. Cold start from idle
    await engine.activateClimate(battle)
    expect(mockAmbientStartClimate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'battle' }),
      1,
    )
    expect(fadeChannelSpy).toHaveBeenCalledWith(
      'A',
      expect.anything(),
      expect.any(Number),
      1,
      expect.any(Function),
    )
    expect(useAudioStore.getState().fadeAnimations).toEqual([
      expect.objectContaining({ climateId: 'battle', direction: 'in', durationMs: 1000 }),
    ])

    // 2. Paused ambient-only climate -> music climate is also a cold start from silence
    engine.stop()
    mockAmbientStartClimate.mockClear()
    fadeChannelSpy.mockClear()

    const forest = ambientOnlyClimate('forest', 4)
    await engine.activateClimate(forest)
    engine.fadeToSilence()
    await vi.advanceTimersByTimeAsync(3100)
    expect(useAudioStore.getState().isPlaying).toBe(false)
    expect(internal.engineState).toBe('ambient')

    mockAmbientStartClimate.mockClear()
    fadeChannelSpy.mockClear()

    await engine.activateClimate(battle)
    expect(mockAmbientStartClimate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'battle' }),
      1,
    )
    expect(fadeChannelSpy).toHaveBeenCalledWith(
      'A',
      expect.anything(),
      expect.any(Number),
      1,
      expect.any(Function),
    )
    expect(useAudioStore.getState().fadeAnimations).toEqual([
      expect.objectContaining({ climateId: 'battle', direction: 'in', durationMs: 1000 }),
    ])
  })

  it('defers YouTube AGC until the ambient-to-music crossfade finishes so AGC does not stomp the fade-in ramp', async () => {
    const forest = ambientOnlyClimate('forest', 4)
    const ytBattle = musicClimate('yt-battle', 6, 'youtube')

    await engine.activateClimate(forest)
    startAgcSpy.mockClear()

    await engine.activateClimate(ytBattle)

    // During the 6s crossfade, AGC must not start immediately.
    expect(startAgcSpy).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(6100)
    expect(startAgcSpy).toHaveBeenCalledOnce()
  })
})
