import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmbientLayer, Climate, SoundboardSound } from '../../src/shared/types'

const { closeContextSpy } = vi.hoisted(() => ({
  closeContextSpy: vi.fn(),
}))

function makeMockAudioContext(): AudioContext {
  const createGain = (): GainNode =>
    ({
      context: { currentTime: 0 },
      gain: {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }) as unknown as GainNode

  return {
    currentTime: 0,
    state: 'running',
    resume: vi.fn(),
    close: closeContextSpy,
    destination: {},
    createGain,
    createDynamicsCompressor: () => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      reduction: 0,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createAnalyser: () => ({
      fftSize: 256,
      smoothingTimeConstant: 0.75,
      getFloatTimeDomainData: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createChannelSplitter: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: () => {
      const listeners = new Map<string, Array<() => void>>()
      return {
        buffer: null,
        loop: false,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          for (const cb of listeners.get('ended') ?? []) cb()
        }),
        addEventListener: vi.fn((event: string, cb: () => void) => {
          const list = listeners.get(event) ?? []
          list.push(cb)
          listeners.set(event, list)
        }),
      }
    },
    decodeAudioData: vi.fn(async () => ({ duration: 2.5 }) as AudioBuffer),
  } as unknown as AudioContext
}

describe('T08 — memory stability, resource disposal, and bounded repeated-asset caching', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return makeMockAudioContext()
      }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(16),
      })),
    )
    vi.stubGlobal('window', {
      api: {
        platform: 'win32',
        registerAudioPath: vi.fn(async (p: string) => `tok-${p}`),
        getLufs: vi.fn(async () => ({ ok: false, reason: 'cancelled', cancelled: true })),
        cancelLufs: vi.fn(),
      },
    })
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('cancels an in-flight YouTubeAGC getDisplayMedia acquisition when stop() runs mid-await without leaking tracks or RAF', async () => {
    let resolveStream!: (stream: MediaStream) => void
    const getDisplayMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveStream = resolve
        }),
    )
    const rafSpy = vi.fn(() => 42)
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    vi.stubGlobal('requestAnimationFrame', rafSpy)
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const { YouTubeAGC } = await import('../../src/renderer/src/audio/YouTubeAGC')
    const agc = new YouTubeAGC()
    const ctx = makeMockAudioContext()

    const startPromise = agc.start(ctx, vi.fn(), () => 0.8)
    // User switches away from YouTube before getDisplayMedia resolves.
    agc.stop()

    const audioTrack = { readyState: 'live', stop: vi.fn() }
    const videoTrack = { readyState: 'live', stop: vi.fn() }
    resolveStream({
      getTracks: () => [audioTrack, videoTrack],
      getVideoTracks: () => [videoTrack],
      getAudioTracks: () => [audioTrack],
      removeTrack: vi.fn(),
    } as unknown as MediaStream)

    await startPromise

    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(videoTrack.stop).toHaveBeenCalledOnce()
    expect(agc.isActive()).toBe(false)
    expect(rafSpy).not.toHaveBeenCalled()
  })

  it('releases completed CrossfadeManager fade references after onComplete runs', async () => {
    vi.useFakeTimers()
    const { CrossfadeManager } = await import('../../src/renderer/src/audio/CrossfadeManager')
    const manager = new CrossfadeManager()
    const internal = manager as unknown as { activeFades: Map<string, unknown> }
    const controller = {
      rampTo: vi.fn(),
      cancelRamp: vi.fn(),
      setImmediate: vi.fn(),
      getValue: () => 0,
    }
    const onComplete = vi.fn()

    manager.fadeChannel('A', controller, 1, 1, onComplete)
    expect(internal.activeFades.size).toBe(1)

    await vi.advanceTimersByTimeAsync(1100)
    expect(onComplete).toHaveBeenCalledOnce()
    expect(internal.activeFades.size).toBe(0)
  })

  it('keeps idle polling, repeated climate activation, and repeated asset playback bounded without cache or NormalizationChain leaks', async () => {
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    const { AmbientEngine } = await import('../../src/renderer/src/audio/AmbientEngine')
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')

    const audioEngine = AudioEngine.getInstance()
    const ambientEngine = AmbientEngine.getInstance()
    const soundboardEngine = SoundboardEngine.getInstance()

    const ambientInternal = ambientEngine as unknown as {
      bufferCache: Map<string, AudioBuffer>
      decoding: Map<string, Promise<AudioBuffer | null>>
    }
    const sfxInternal = soundboardEngine as unknown as {
      buffers: Map<string, AudioBuffer>
      decoding: Map<string, Promise<AudioBuffer>>
      voices: Map<string, Set<unknown>>
    }
    const audioInternal = audioEngine as unknown as {
      ensureContext: () => AudioContext
      channelA: { id: 'A'; player: unknown; volumeController: unknown; state: string }
      channelNormChains: Map<string, { dispose: ReturnType<typeof vi.fn> }>
      checkNearEnd: () => void
      createPlayer: (track: unknown) => unknown
      loadAndPlayOnChannel: (channel: unknown, track: unknown) => Promise<boolean>
    }

    audioInternal.ensureContext()

    // 1. Replacing an existing player on a channel disposes the previous NormalizationChain.
    const oldDispose = vi.fn()
    audioInternal.channelNormChains.set('A', { dispose: oldDispose })
    audioInternal.channelA.player = { stop: vi.fn(), dispose: vi.fn() }
    audioInternal.createPlayer = () => ({
      load: vi.fn(async () => {}),
      play: vi.fn(),
      pause: vi.fn(),
      stop: vi.fn(),
      setVolume: vi.fn(),
      getDuration: () => 60,
      getCurrentTime: () => 0,
      seekTo: vi.fn(),
      hasEnded: () => false,
      getMediaSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      onEnded: vi.fn(),
      onError: vi.fn(),
      dispose: vi.fn(),
    })

    await audioInternal.loadAndPlayOnChannel(audioInternal.channelA, {
      id: 't1',
      title: 'Track 1',
      source: 'local',
      localFilePath: '/music/t1.mp3',
      order: 0,
    })
    expect(oldDispose).toHaveBeenCalledOnce()
    expect(audioInternal.channelNormChains.size).toBe(1)

    // 2. Repeated climate activation & playback of the same ambient & soundboard assets
    // reuses decoded buffers (O(distinct assets), zero unbounded growth).
    const rainLayer: AmbientLayer = {
      id: 'layer-rain',
      name: 'Rain',
      mode: 'loop',
      enabled: true,
      volume: 70,
      clips: [{ id: 'c1', title: 'Rain', localFilePath: '/amb/rain.ogg', order: 0 }],
      clipOrder: 'sequential',
      minDelaySec: 5,
      maxDelaySec: 15,
      order: 0,
    }
    const climateA: Climate = {
      id: 'clim-a',
      name: 'Storm',
      color: '#4455AA',
      icon: 'CloudLightning',
      order: 0,
      crossfadeDuration: 0,
      tracks: [],
      ambientLayers: [rainLayer],
    }
    const sfx: SoundboardSound = {
      id: 'sfx-1',
      name: 'Thunder',
      localFilePath: '/sfx/thunder.wav',
      volume: 80,
      playbackMode: 'restart',
      order: 0,
    }

    for (let i = 0; i < 10; i++) {
      ambientEngine.startClimate(climateA, 0)
      await soundboardEngine.trigger(sfx)
      soundboardEngine.stop(sfx.id, 0)
    }
    await new Promise((r) => setTimeout(r, 10))

    expect(ambientInternal.bufferCache.size).toBe(1)
    expect(ambientInternal.decoding.size).toBe(0)
    expect(sfxInternal.buffers.size).toBe(1)
    expect(sfxInternal.decoding.size).toBe(0)
    expect(sfxInternal.voices.size).toBe(0)

    // 3. Idle polling produces zero state/cache growth.
    audioEngine.stop()
    for (let i = 0; i < 500; i++) {
      audioInternal.checkNearEnd()
    }
    expect(audioInternal.channelNormChains.size).toBe(0)

    audioEngine.dispose()
  })
})
