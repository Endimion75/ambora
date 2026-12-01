import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Campaign, Climate, SoundboardSound } from '../../src/shared/types'
import { validateCampaignsForPersistence } from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'
import {
  SOUNDBOARD_DUCKING_DEFAULTS,
  resolveSoundboardDucking,
} from '../../src/shared/soundboardDucking'

let mockUserDataDir = ''

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => mockUserDataDir),
    getVersion: vi.fn(() => '0.10.0'),
  },
}))

interface ParamEvent {
  type: 'cancel' | 'set' | 'linear'
  value?: number
  time: number
}

class FakeParam {
  value = 1
  events: ParamEvent[] = []

  cancelScheduledValues(time: number): void {
    this.events.push({ type: 'cancel', time })
  }

  setValueAtTime(value: number, time: number): void {
    this.value = value
    this.events.push({ type: 'set', value, time })
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.value = value
    this.events.push({ type: 'linear', value, time })
  }
}

class FakeNode {
  connectedTo: unknown[] = []
  disconnected = false

  connect(dest: unknown): void {
    this.connectedTo.push(dest)
  }

  disconnect(): void {
    this.disconnected = true
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam()

  constructor(readonly context: { currentTime: number }) {
    super()
  }
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048
  smoothingTimeConstant = 0.8
  sampleLevel = 0.2

  getFloatTimeDomainData(buffer: Float32Array): void {
    buffer.fill(this.sampleLevel)
  }
}

class FakeSplitter extends FakeNode {}

class FakeSource extends FakeNode {
  buffer: unknown = null
  loop = false
  playbackRate = { value: 1 }
  stopped = false
  started = false
  throwOnStart = false
  private listeners: (() => void)[] = []

  start(): void {
    if (this.throwOnStart) {
      throw new Error('Failed to start audio source')
    }
    this.started = true
  }

  addEventListener(event: string, listener: () => void): void {
    if (event === 'ended') this.listeners.push(listener)
  }

  emitEnded(): void {
    if (this.stopped) return
    this.stopped = true
    for (const listener of [...this.listeners]) listener()
  }

  stop(): void {
    this.emitEnded()
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  static nextStartShouldThrow = false
  static bufferDuration = 4
  currentTime = 10
  state = 'running'
  destination = { kind: 'destination' }
  gains: FakeGain[] = []
  sources: FakeSource[] = []

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  createGain(): FakeGain {
    const node = new FakeGain(this)
    this.gains.push(node)
    return node
  }

  createAnalyser(): FakeAnalyser {
    return new FakeAnalyser()
  }

  createChannelSplitter(): FakeSplitter {
    return new FakeSplitter()
  }

  createMediaStreamSource(): FakeNode {
    return new FakeNode()
  }

  createBufferSource(): FakeSource {
    const source = new FakeSource()
    if (FakeAudioContext.nextStartShouldThrow) {
      FakeAudioContext.nextStartShouldThrow = false
      source.throwOnStart = true
    }
    this.sources.push(source)
    return source
  }

  decodeAudioData(): Promise<AudioBuffer> {
    return Promise.resolve({ duration: FakeAudioContext.bufferDuration } as AudioBuffer)
  }

  resume(): Promise<void> {
    return Promise.resolve()
  }

  close(): Promise<void> {
    this.state = 'closed'
    return Promise.resolve()
  }
}

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key)
    },
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

function makeSound(id: string, overrides: Partial<SoundboardSound> = {}): SoundboardSound {
  return {
    id,
    name: id,
    localFilePath: `/sfx/${id}.wav`,
    volume: 75,
    playbackMode: 'restart',
    order: 0,
    ...overrides,
  }
}

function makeClimate(overrides: Partial<Climate> = {}): Climate {
  return {
    id: 'climate-1',
    name: 'Dungeon',
    color: '#D4943A',
    icon: 'Flame',
    order: 0,
    crossfadeDuration: 2,
    musicVolume: 80,
    tracks: [
      {
        id: 'yt-track-1',
        title: 'Dark Ambience YT',
        source: 'youtube',
        youtubeVideoId: 'dQw4w9WgXcQ',
        youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        duration: 180,
        order: 0,
      },
    ],
    ambientLayers: [
      {
        id: 'layer-1',
        name: 'Torch',
        mode: 'loop',
        enabled: true,
        volume: 60,
        clips: [
          {
            id: 'clip-1',
            title: 'Torch Loop',
            localFilePath: '/ambient/torch.wav',
            order: 0,
          },
        ],
        clipOrder: 'shuffle',
        minDelaySec: 8,
        maxDelaySec: 20,
        order: 0,
      },
    ],
    ...overrides,
  }
}

describe('Soundboard background ducking (F05)', () => {
  let storage: Storage
  let failDecodeForPaths: Set<string>

  beforeEach(() => {
    vi.resetModules()
    FakeAudioContext.instances.length = 0
    FakeAudioContext.nextStartShouldThrow = false
    FakeAudioContext.bufferDuration = 4
    storage = makeMemoryStorage()
    failDecodeForPaths = new Set()

    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('window', {
      api: {
        platform: 'win32',
        registerAudioPath: (filePath: string) => Promise.resolve(`token:${filePath}`),
        cancelLufs: vi.fn(),
        getLufs: vi.fn(() => Promise.resolve({ ok: false, reason: 'disabled' })),
        saveCampaigns: vi.fn(() => Promise.resolve({ ok: true })),
        getCampaigns: vi.fn(() => Promise.resolve({ campaigns: [] })),
      },
    })
    vi.stubGlobal('fetch', (url: string) => {
      const matchedFail = [...failDecodeForPaths].some(
        (p) => url.includes(encodeURIComponent(p)) || url.includes(p),
      )
      if (matchedFail) {
        return Promise.resolve({
          ok: false,
          status: 404,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        })
      }
      return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) })
    })
  })

  afterEach(async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { AmbientEngine } = await import('../../src/renderer/src/audio/AmbientEngine')
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    const { closeAudioContext } = await import('../../src/renderer/src/audio/audioContext')
    SoundboardEngine.getInstance().dispose()
    AmbientEngine.getInstance().dispose()
    AudioEngine.getInstance().dispose()
    closeAudioContext()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('preserves default behaviour when ducking is disabled', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const engine = SoundboardEngine.getInstance()

    await engine.trigger(makeSound('plain-sfx'))

    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(musicBus.gain.events).toHaveLength(0)
    expect(ambientBus.gain.events).toHaveLength(0)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)
  })

  it('ducks music and ambience independently with smooth gain transitions while leaving SFX unaffected', async () => {
    vi.useFakeTimers()
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    useAudioStore.getState().setVolume(80)
    useAudioStore.getState().setSfxVolume(50)

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const engine = SoundboardEngine.getInstance()

    // Music-only ducking (0% silence for music, 100% no reduction for ambient)
    await engine.trigger(
      makeSound('music-only', {
        duckBackground: true,
        duckMusicLevel: 0,
        duckAmbientLevel: 100,
        duckFadeSec: 1.5,
      }),
    )

    expect(musicBus.gain.value).toBe(0)
    expect(musicBus.gain.events.at(-1)).toEqual({ type: 'linear', value: 0, time: 11.5 })
    expect(ambientBus.gain.value).toBe(1)
    expect(ambientBus.gain.events).toHaveLength(0)
    expect(useAudioStore.getState().isMusicDucking).toBe(true)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)

    // Soundboard master gain (80% * 50% = 0.4) is completely unaffected by ducking
    const internal = engine as unknown as { masterGain: FakeGain }
    expect(internal.masterGain.gain.value).toBeCloseTo(0.4, 5)

    // Normal completion restores music smoothly and clears indicator after release fade
    FakeAudioContext.instances.at(-1)!.sources[0].emitEnded()
    expect(musicBus.gain.value).toBe(1)
    expect(musicBus.gain.events.at(-1)).toEqual({ type: 'linear', value: 1, time: 11.5 })
    expect(useAudioStore.getState().isMusicDucking).toBe(true)

    vi.advanceTimersByTime(1499)
    expect(useAudioStore.getState().isMusicDucking).toBe(true)
    vi.advanceTimersByTime(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)

    // Ambient-only ducking (100% no reduction for music, 35% for ambient)
    musicBus.gain.events.length = 0
    await engine.trigger(
      makeSound('ambient-only', {
        duckBackground: true,
        duckMusicLevel: 100,
        duckAmbientLevel: 35,
        duckFadeSec: 0.5,
      }),
    )

    expect(musicBus.gain.value).toBe(1)
    expect(musicBus.gain.events).toHaveLength(0)
    expect(ambientBus.gain.value).toBeCloseTo(0.35, 5)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(true)

    engine.stop('ambient-only')
    expect(ambientBus.gain.value).toBe(1)
    vi.advanceTimersByTime(500)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)
  })

  it('maintains ducking for looping sounds until manually stopped', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const engine = SoundboardEngine.getInstance()

    const loopSound = makeSound('horn-loop', {
      playbackMode: 'loop',
      duckBackground: true,
      duckMusicLevel: 25,
      duckAmbientLevel: 50,
      duckFadeSec: 0,
    })

    await engine.trigger(loopSound)
    expect(FakeAudioContext.instances.at(-1)!.sources[0].loop).toBe(true)
    expect(musicBus.gain.value).toBeCloseTo(0.25, 5)
    expect(ambientBus.gain.value).toBeCloseTo(0.5, 5)
    expect(useAudioStore.getState().isMusicDucking).toBe(true)
    expect(useAudioStore.getState().isAmbientDucking).toBe(true)

    // Triggering a looping sound again toggles it off and restores background audio
    await engine.trigger(loopSound)
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)
  })

  it('uses the strongest overlapping duck per bus independently and steps up cleanly as sounds end', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const engine = SoundboardEngine.getInstance()

    // Effect A: 30% music, 80% ambient
    await engine.trigger(
      makeSound('effect-a', {
        duckBackground: true,
        duckMusicLevel: 30,
        duckAmbientLevel: 80,
        duckFadeSec: 0.4,
      }),
    )
    expect(musicBus.gain.value).toBeCloseTo(0.3, 5)
    expect(ambientBus.gain.value).toBeCloseTo(0.8, 5)

    // Effect B: 60% music (weaker), 20% ambient (stronger)
    musicBus.gain.events.length = 0
    await engine.trigger(
      makeSound('effect-b', {
        duckBackground: true,
        duckMusicLevel: 60,
        duckAmbientLevel: 20,
        duckFadeSec: 0.8,
      }),
    )
    // Music stays at 30% without being re-ramped; ambient drops to 20%
    expect(musicBus.gain.value).toBeCloseTo(0.3, 5)
    expect(musicBus.gain.events).toHaveLength(0)
    expect(ambientBus.gain.value).toBeCloseTo(0.2, 5)

    // Effect A finishes: music steps from 30% -> 60%; ambient stays untouched at 20%
    ambientBus.gain.events.length = 0
    FakeAudioContext.instances.at(-1)!.sources[0].emitEnded()
    expect(musicBus.gain.value).toBeCloseTo(0.6, 5)
    expect(ambientBus.gain.value).toBeCloseTo(0.2, 5)
    expect(ambientBus.gain.events).toHaveLength(0)
    expect(useAudioStore.getState().isMusicDucking).toBe(true)
    expect(useAudioStore.getState().isAmbientDucking).toBe(true)

    // Effect B finishes: both restore to 100%
    FakeAudioContext.instances.at(-1)!.sources[1].emitEnded()
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
  })

  it('handles retriggering and playback failures without leaving stale ducking', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const engine = SoundboardEngine.getInstance()

    const horn = makeSound('horn', {
      playbackMode: 'restart',
      duckBackground: true,
      duckMusicLevel: 30,
      duckAmbientLevel: 40,
      duckFadeSec: 0,
    })

    await engine.trigger(horn)
    expect(musicBus.gain.value).toBeCloseTo(0.3, 5)

    // Retriggering keeps ducking steady without a spurious release-to-100% jump
    musicBus.gain.events.length = 0
    await engine.trigger(horn)
    expect(musicBus.gain.value).toBeCloseTo(0.3, 5)
    expect(musicBus.gain.events.some((event) => event.value === 1)).toBe(false)

    // Retriggering after disabling ducking immediately restores normal gain
    await engine.trigger({ ...horn, duckBackground: false })
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)

    // Decode failure on fresh trigger never leaves ducking active
    failDecodeForPaths.add('/sfx/broken.wav')
    await expect(
      engine.trigger(
        makeSound('broken', {
          duckBackground: true,
          duckMusicLevel: 10,
          duckAmbientLevel: 10,
          duckFadeSec: 0,
        }),
      ),
    ).rejects.toThrow()
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)

    // source.start() failure cleans up and restores gain cleanly
    await engine.trigger(horn)
    expect(musicBus.gain.value).toBeCloseTo(0.3, 5)
    FakeAudioContext.nextStartShouldThrow = true
    await expect(engine.trigger(horn)).rejects.toThrow('Failed to start audio source')
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)
  })

  it('keeps local mixer and ambient adjustments effective during ducking and restores to latest levels', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { AmbientEngine } = await import('../../src/renderer/src/audio/AmbientEngine')
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    const { getMusicOutputNode, getAmbientOutputNode } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const climate = makeClimate({ musicVolume: 100 })
    useAudioStore.getState().setVolume(80)
    useAudioStore.getState().setMusicVolume(100)
    useAudioStore.getState().setAmbientVolume(100)

    const ambientEngine = AmbientEngine.getInstance()
    ambientEngine.startClimate(climate, 0)

    const audioEngine = AudioEngine.getInstance()
    const internalAudio = audioEngine as unknown as {
      ensureContext: () => AudioContext
      channelA: { gainNode: FakeGain; volumeController: unknown; state: string }
      activeChannelId: 'A' | 'B'
      engineState: string
      currentClimate: Climate | null
    }
    internalAudio.ensureContext()
    const { GainNodeVolumeController } =
      await import('../../src/renderer/src/audio/VolumeController')
    internalAudio.channelA.volumeController = new GainNodeVolumeController(
      internalAudio.channelA.gainNode as unknown as GainNode,
    )
    internalAudio.channelA.gainNode.gain.setValueAtTime(0.8, 0)
    internalAudio.channelA.state = 'active'
    internalAudio.activeChannelId = 'A'
    internalAudio.engineState = 'playing'
    internalAudio.currentClimate = climate

    const soundboard = SoundboardEngine.getInstance()
    await soundboard.trigger(
      makeSound('roar', {
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 50,
        duckFadeSec: 0,
      }),
    )

    const musicBus = getMusicOutputNode() as unknown as FakeGain
    const ambientBus = getAmbientOutputNode() as unknown as FakeGain
    const ambientInternal = ambientEngine as unknown as { masterGain: FakeGain }

    // Effective gain = upstream mixer gain * ducking bus gain
    expect(internalAudio.channelA.gainNode.gain.value * musicBus.gain.value).toBeCloseTo(0.2, 5)
    expect(ambientInternal.masterGain.gain.value * ambientBus.gain.value).toBeCloseTo(0.4, 5)

    // Adjust Master, Music bus, Ambient bus, and Climate musicVolume while ducking is active
    useAudioStore.getState().setVolume(50)
    useAudioStore.getState().setMusicVolume(60)
    useAudioStore.getState().setAmbientVolume(40)
    audioEngine.syncClimate({ ...climate, musicVolume: 50 })

    // Mixer preferences persist normally and are never overwritten by ducked values
    expect(useAudioStore.getState().volume).toBe(50)
    expect(useAudioStore.getState().musicVolume).toBe(60)
    expect(useAudioStore.getState().ambientVolume).toBe(40)
    expect(storage.getItem('ambora:mixer-music')).toBe('60')
    expect(storage.getItem('ambora:mixer-ambient')).toBe('40')

    // Upstream gains reflect new user settings immediately while still multiplied by ducking
    // Local music upstream: 0.5 * 0.6 * 0.5 = 0.15; ducked = 0.15 * 0.25 = 0.0375
    expect(internalAudio.channelA.gainNode.gain.value).toBeCloseTo(0.15, 5)
    expect(internalAudio.channelA.gainNode.gain.value * musicBus.gain.value).toBeCloseTo(0.0375, 5)
    // Ambient upstream: 0.5 * 0.4 = 0.20; ducked = 0.20 * 0.50 = 0.10
    expect(ambientInternal.masterGain.gain.value).toBeCloseTo(0.2, 5)
    expect(ambientInternal.masterGain.gain.value * ambientBus.gain.value).toBeCloseTo(0.1, 5)

    // Stopping ducking restores to the LATEST configured levels (not stale pre-duck 0.8)
    soundboard.stop('roar')
    expect(musicBus.gain.value).toBe(1)
    expect(ambientBus.gain.value).toBe(1)
    expect(internalAudio.channelA.gainNode.gain.value * musicBus.gain.value).toBeCloseTo(0.15, 5)
    expect(ambientInternal.masterGain.gain.value * ambientBus.gain.value).toBeCloseTo(0.2, 5)
  })

  it('ducks and restores YouTube music smoothly without restarting playback and preserves YouTube AGC', async () => {
    vi.useFakeTimers()
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    useAudioStore.getState().setVolume(80)
    useAudioStore.getState().setMusicVolume(100)

    const appliedYouTubeVolumes: number[] = []
    const fakeYtPlayer = {
      load: vi.fn(() => Promise.resolve()),
      play: vi.fn(),
      pause: vi.fn(),
      stop: vi.fn(),
      setVolume: vi.fn((volume: number) => {
        appliedYouTubeVolumes.push(volume)
      }),
      getDuration: vi.fn(() => 180),
      getCurrentTime: vi.fn(() => 25),
      seekTo: vi.fn(),
      hasEnded: vi.fn(() => false),
      getMediaSource: vi.fn(() => null),
      onEnded: vi.fn(),
      onError: vi.fn(),
      dispose: vi.fn(),
    }

    const audioEngine = AudioEngine.getInstance()
    const internal = audioEngine as unknown as {
      ensureContext: () => AudioContext
      channelA: {
        gainNode: FakeGain
        player: unknown
        volumeController: unknown
        youtubeVolumeStage: unknown
        state: string
      }
      activeChannelId: 'A' | 'B'
      engineState: string
      currentClimate: Climate | null
      createVolumeController: (player: unknown, channel: unknown) => unknown
      youtubeAGC: {
        isActive: () => boolean
        getCurrentGain: () => number
      }
    }

    internal.ensureContext()
    const climate = makeClimate({ musicVolume: 100 })
    internal.currentClimate = climate
    internal.channelA.player = fakeYtPlayer
    const controller = internal.createVolumeController(fakeYtPlayer, internal.channelA) as {
      setImmediate: (value: number) => void
    }
    internal.channelA.volumeController = controller
    internal.channelA.state = 'active'
    internal.activeChannelId = 'A'
    internal.engineState = 'playing'

    // Simulate YouTube playback settled at Master 80% * AGC 0.75 = 0.60
    vi.spyOn(internal.youtubeAGC, 'isActive').mockReturnValue(true)
    vi.spyOn(internal.youtubeAGC, 'getCurrentGain').mockReturnValue(0.75)
    controller.setImmediate(0.8 * 0.75)
    expect(appliedYouTubeVolumes.at(-1)).toBeCloseTo(0.6, 5)

    // Trigger ducking SFX with 0.5s fade to 25% music remaining volume
    const soundboard = SoundboardEngine.getInstance()
    await soundboard.trigger(
      makeSound('yt-duck', {
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 100,
        duckFadeSec: 0.5,
      }),
    )

    // Midway through attack ramp (250ms -> ~62.5% multiplier -> ~0.375 volume)
    vi.advanceTimersByTime(250)
    const midAttackVol = appliedYouTubeVolumes.at(-1)!
    expect(midAttackVol).toBeLessThan(0.55)
    expect(midAttackVol).toBeGreaterThan(0.2)

    // Complete attack ramp (500ms -> 25% multiplier -> 0.60 * 0.25 = 0.15)
    vi.advanceTimersByTime(300)
    expect(appliedYouTubeVolumes.at(-1)).toBeCloseTo(0.15, 3)

    // YouTube player was NEVER reloaded, paused, or restarted
    expect(fakeYtPlayer.load).not.toHaveBeenCalled()
    expect(fakeYtPlayer.pause).not.toHaveBeenCalled()
    expect(fakeYtPlayer.stop).not.toHaveBeenCalled()

    // Manual mixer adjustment during ducking (Music bus 50%) applies immediately while preserving AGC & ducking
    // 0.8 (master) * 0.5 (music bus) * 0.75 (AGC) * 0.25 (duck) = 0.075
    useAudioStore.getState().setMusicVolume(50)
    expect(appliedYouTubeVolumes.at(-1)).toBeCloseTo(0.075, 4)

    // Stop SFX -> YouTube smoothly ramps back to latest user volume * AGC = 0.30
    soundboard.stop('yt-duck')
    vi.advanceTimersByTime(600)
    expect(appliedYouTubeVolumes.at(-1)).toBeCloseTo(0.3, 3)
  })

  it('holds YouTubeAGC gain adaptation steady while music ducking is active', async () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getDisplayMedia: vi.fn(() =>
          Promise.resolve({
            getVideoTracks: () => [],
            getAudioTracks: () => [{ readyState: 'live', stop: vi.fn() }],
            getTracks: () => [{ readyState: 'live', stop: vi.fn() }],
            removeTrack: vi.fn(),
          }),
        ),
      },
    })

    const { YouTubeAGC } = await import('../../src/renderer/src/audio/YouTubeAGC')
    const agc = new YouTubeAGC()
    let ducked = false
    const onGainChange = vi.fn()
    const ctx = new FakeAudioContext()

    await agc.start(
      ctx as unknown as AudioContext,
      onGainChange,
      () => 0.8,
      () => ducked,
    )

    // First tick ran during start() while unducked -> AGC attenuated loud signal
    expect(onGainChange).toHaveBeenCalledTimes(1)
    const gainBeforeDuck = agc.getCurrentGain()
    expect(gainBeforeDuck).toBeLessThan(1)

    // While ducked, AGC ticks hold currentGain unchanged without emitting distorted gain updates
    ducked = true
    const nextTick = rafCallbacks.shift()!
    nextTick(16)
    expect(agc.getCurrentGain()).toBe(gainBeforeDuck)
    expect(onGainChange).toHaveBeenCalledTimes(1)

    // Once ducking ends, AGC resumes adapting seamlessly
    ducked = false
    const resumedTick = rafCallbacks.shift()!
    resumedTick(32)
    expect(onGainChange).toHaveBeenCalledTimes(2)

    agc.stop()
  })

  it('clears ducking cleanly on stopAll, dispose, and AudioContext swap', async () => {
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')
    const { getMusicOutputNode, getAmbientOutputNode, getMusicDuckMultiplier, closeAudioContext } =
      await import('../../src/renderer/src/audio/audioContext')
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    const engine = SoundboardEngine.getInstance()
    const duckSound = makeSound('thunder', {
      playbackMode: 'loop',
      duckBackground: true,
      duckMusicLevel: 15,
      duckAmbientLevel: 25,
      duckFadeSec: 0,
    })

    // 1. stopAll restores both buses and indicators
    await engine.trigger(duckSound)
    expect((getMusicOutputNode() as unknown as FakeGain).gain.value).toBeCloseTo(0.15, 5)
    expect((getAmbientOutputNode() as unknown as FakeGain).gain.value).toBeCloseTo(0.25, 5)
    expect(getMusicDuckMultiplier()).toBeCloseTo(0.15, 5)

    engine.stopAll()
    expect((getMusicOutputNode() as unknown as FakeGain).gain.value).toBe(1)
    expect((getAmbientOutputNode() as unknown as FakeGain).gain.value).toBe(1)
    expect(getMusicDuckMultiplier()).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)

    // 2. dispose restores immediately
    await engine.trigger(duckSound)
    expect(getMusicDuckMultiplier()).toBeCloseTo(0.15, 5)
    engine.dispose()
    expect(getMusicDuckMultiplier()).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
    expect(useAudioStore.getState().isAmbientDucking).toBe(false)

    // 3. AudioContext swap resets stale ducking cleanly
    await engine.trigger(duckSound)
    expect(getMusicDuckMultiplier()).toBeCloseTo(0.15, 5)
    closeAudioContext()
    expect(getMusicDuckMultiplier()).toBe(1)
    await engine.trigger(makeSound('plain-after-swap'))
    expect((getMusicOutputNode() as unknown as FakeGain).gain.value).toBe(1)
    expect((getAmbientOutputNode() as unknown as FakeGain).gain.value).toBe(1)
    expect(useAudioStore.getState().isMusicDucking).toBe(false)
  })

  it('persists, validates, clamps, and round-trips ducking through config exports and portable ZIP archives', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ambora-ducking-test-'))
    mockUserDataDir = join(tempDir, 'userdata')
    const sfxPath = join(tempDir, 'dramatic-horn.wav')
    writeFileSync(sfxPath, Buffer.from('RIFF0000WAVEfmt ', 'ascii'))
    const archivePath = join(tempDir, 'backup.ambora.zip')

    try {
      const { useCampaignStore } = await import('../../src/renderer/src/store/campaignStore')
      const { exportCompleteCampaignArchive, importCompleteCampaignArchive } =
        await import('../../src/main/campaignArchive')

      const campaign: Campaign = {
        id: 'camp-duck-1',
        name: 'Ravenloft',
        climates: [makeClimate({ ambientLayers: [] })],
        soundboard: [
          makeSound('sfx-ducked', {
            name: 'Dramatic Horn',
            localFilePath: sfxPath,
            duckBackground: true,
            duckMusicLevel: 25,
            duckAmbientLevel: 45,
            duckFadeSec: 1.2,
            order: 0,
          }),
          makeSound('sfx-plain', {
            name: 'Coin Clink',
            localFilePath: sfxPath,
            order: 1,
          }),
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }

      // 1. Persistence validation accepts valid ducking fields and rejects malformed types
      expect(validateCampaignsForPersistence([campaign]).ok).toBe(true)
      const invalidDuck = {
        ...campaign,
        soundboard: [{ ...campaign.soundboard![0], duckMusicLevel: 'quiet' as unknown as number }],
      }
      expect(validateCampaignsForPersistence([invalidDuck]).ok).toBe(false)

      // 2. Store clamping & restart load normalization (including legacy duckLevel)
      useCampaignStore.setState({ campaigns: [campaign], activeCampaignId: campaign.id })
      useCampaignStore.getState().updateSoundboardSound(campaign.id, 'sfx-ducked', {
        duckMusicLevel: 150,
        duckAmbientLevel: -20,
        duckFadeSec: 12,
      })
      const updated = useCampaignStore.getState().campaigns[0].soundboard![0]
      expect(updated.duckMusicLevel).toBe(100)
      expect(updated.duckAmbientLevel).toBe(0)
      expect(updated.duckFadeSec).toBe(SOUNDBOARD_DUCKING_DEFAULTS.maxFadeSec)

      // Reset back to test values
      useCampaignStore.getState().updateSoundboardSound(campaign.id, 'sfx-ducked', {
        duckMusicLevel: 25,
        duckAmbientLevel: 45,
        duckFadeSec: 1.2,
      })
      const persistedCampaign = useCampaignStore.getState().campaigns[0]

      // Simulate restart load with a legacy sound carrying deprecated `duckLevel`
      const legacyReloadCampaign = {
        ...persistedCampaign,
        soundboard: [
          persistedCampaign.soundboard![0],
          {
            ...persistedCampaign.soundboard![1],
            duckBackground: true,
            duckLevel: 35,
          } as SoundboardSound,
        ],
      }
      vi.mocked(window.api.getCampaigns).mockResolvedValueOnce({
        campaigns: [legacyReloadCampaign],
      })
      const loaded = await useCampaignStore.getState().loadCampaigns()
      expect(loaded.campaigns[0].soundboard![0]).toMatchObject({
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 45,
        duckFadeSec: 1.2,
      })
      expect(loaded.campaigns[0].soundboard![1]).toMatchObject({
        duckBackground: true,
        duckMusicLevel: 35,
        duckAmbientLevel: 35,
      })

      // 3. Config-only .ambora export/import WITHOUT local paths
      const strippedJson = serializeCampaignForExport(persistedCampaign, '0.10.0', {
        preserveLocalPaths: false,
      })
      expect(validateCampaignExportPayload(strippedJson).ok).toBe(true)
      const importedStripped = deserializeCampaignFromImport(strippedJson)
      expect(importedStripped.success).toBe(true)
      if (!importedStripped.success) return
      expect(importedStripped.campaign.soundboard?.[0]).toMatchObject({
        name: 'Dramatic Horn',
        localFilePath: '',
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 45,
        duckFadeSec: 1.2,
      })
      expect(importedStripped.campaign.soundboard?.[1].duckBackground).toBeUndefined()
      expect(resolveSoundboardDucking(importedStripped.campaign.soundboard![1])).toBeNull()

      // 4. Config-only .ambora export/import WITH local paths
      const withPathsJson = serializeCampaignForExport(persistedCampaign, '0.10.0', {
        preserveLocalPaths: true,
      })
      expect(validateCampaignExportPayload(withPathsJson).ok).toBe(true)
      const importedWithPaths = deserializeCampaignFromImport(withPathsJson)
      expect(importedWithPaths.success).toBe(true)
      if (!importedWithPaths.success) return
      expect(importedWithPaths.campaign.soundboard?.[0]).toMatchObject({
        localFilePath: sfxPath,
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 45,
        duckFadeSec: 1.2,
      })

      // 5. Complete portable .ambora.zip backup and restoration
      const exportArchive = await exportCompleteCampaignArchive(
        persistedCampaign,
        archivePath,
        { allowIncomplete: false },
        () => {},
      )
      expect(exportArchive.ok).toBe(true)

      const importArchive = await importCompleteCampaignArchive(archivePath, () => {})
      expect(importArchive.ok).toBe(true)
      expect(importArchive.campaign?.soundboard?.[0]).toMatchObject({
        name: 'Dramatic Horn',
        duckBackground: true,
        duckMusicLevel: 25,
        duckAmbientLevel: 45,
        duckFadeSec: 1.2,
      })
      expect(importArchive.campaign?.soundboard?.[0].localFilePath).toContain('media')
      expect(importArchive.campaign?.soundboard?.[1].duckBackground).toBeUndefined()

      // 6. Legacy export without any ducking fields remains fully compatible
      const legacyJson = JSON.stringify({
        ambora: { version: 5, exportedAt: '2025-01-01T00:00:00.000Z', appVersion: '0.9.0' },
        campaign: {
          name: 'Legacy',
          climates: [],
          soundboard: [
            {
              name: 'Old Bell',
              volume: 70,
              playbackMode: 'restart',
              order: 0,
            },
          ],
        },
      })
      const importedLegacy = deserializeCampaignFromImport(legacyJson)
      expect(importedLegacy.success).toBe(true)
      if (!importedLegacy.success) return
      expect(importedLegacy.campaign.soundboard?.[0].duckBackground).toBeUndefined()
      expect(resolveSoundboardDucking(importedLegacy.campaign.soundboard![0])).toBeNull()
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
