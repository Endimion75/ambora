import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Campaign, Climate, SoundboardSound } from '../../src/shared/types'
import { validateCampaignsForPersistence } from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'

class FakeParam {
  value = 1
  cancelScheduledValues(): void {
    /* no scheduling in the fake */
  }
  setValueAtTime(value: number): void {
    this.value = value
  }
  linearRampToValueAtTime(value: number): void {
    this.value = value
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
}

class FakeSplitter extends FakeNode {}

class FakeSource extends FakeNode {
  buffer: unknown = null
  loop = false
  playbackRate = { value: 1 }
  stopped = false
  private listeners: (() => void)[] = []

  start(): void {
    /* no-op */
  }
  addEventListener(event: string, listener: () => void): void {
    if (event === 'ended') this.listeners.push(listener)
  }
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const listener of this.listeners) listener()
  }
}

class FakeAudioContext {
  currentTime = 0
  state = 'running'
  destination = { kind: 'destination' }
  gains: FakeGain[] = []
  analysers: FakeAnalyser[] = []

  createGain(): FakeGain {
    const node = new FakeGain(this)
    this.gains.push(node)
    return node
  }
  createAnalyser(): FakeAnalyser {
    const node = new FakeAnalyser()
    this.analysers.push(node)
    return node
  }
  createChannelSplitter(): FakeSplitter {
    return new FakeSplitter()
  }
  createBufferSource(): FakeSource {
    return new FakeSource()
  }
  decodeAudioData(): Promise<AudioBuffer> {
    return Promise.resolve({ duration: 4 } as AudioBuffer)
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

function makeClimate(overrides: Partial<Climate> = {}): Climate {
  return {
    id: 'climate-1',
    name: 'Tavern',
    color: '#D4943A',
    icon: 'Beer',
    order: 0,
    crossfadeDuration: 4,
    tracks: [
      {
        id: 'track-1',
        title: 'Hearth',
        source: 'local',
        localFilePath: '/audio/hearth.mp3',
        order: 0,
      },
    ],
    ambientLayers: [
      {
        id: 'layer-1',
        name: 'Fireplace',
        mode: 'loop',
        enabled: true,
        volume: 60,
        clips: [
          {
            id: 'clip-1',
            title: 'Crackling',
            localFilePath: '/audio/fire.wav',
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

function makeSound(id = 'sfx-1'): SoundboardSound {
  return {
    id,
    name: 'Door',
    localFilePath: '/audio/door.wav',
    volume: 80,
    playbackMode: 'restart',
    order: 0,
  }
}

describe('Audio mixer routing, metering, and persistence boundaries', () => {
  let storage: Storage

  beforeEach(() => {
    vi.resetModules()
    storage = makeMemoryStorage()
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('window', {
      api: {
        platform: 'linux',
        registerAudioPath: () => Promise.resolve('token-1'),
      },
    })
    vi.stubGlobal('fetch', () =>
      Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
    )
  })

  afterEach(async () => {
    const { closeAudioContext } = await import('../../src/renderer/src/audio/audioContext')
    closeAudioContext()
    vi.unstubAllGlobals()
  })

  it('persists device-local mixer bus levels, clamps values, and resets buses without changing master volume', async () => {
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')

    useAudioStore.getState().setVolume(65)
    useAudioStore.getState().setMusicVolume(140)
    useAudioStore.getState().setAmbientVolume(-5)
    useAudioStore.getState().setSfxVolume(42)

    expect(useAudioStore.getState().volume).toBe(65)
    expect(useAudioStore.getState().musicVolume).toBe(100)
    expect(useAudioStore.getState().ambientVolume).toBe(0)
    expect(useAudioStore.getState().sfxVolume).toBe(42)
    expect(storage.getItem('ambora:mixer-music')).toBe('100')
    expect(storage.getItem('ambora:mixer-ambient')).toBe('0')
    expect(storage.getItem('ambora:mixer-sfx')).toBe('42')

    useAudioStore.getState().resetMixerVolumes()

    expect(useAudioStore.getState().volume).toBe(65)
    expect(useAudioStore.getState().musicVolume).toBe(100)
    expect(useAudioStore.getState().ambientVolume).toBe(100)
    expect(useAudioStore.getState().sfxVolume).toBe(100)
  })

  it('applies Master × Music × per-climate musicVolume live on AudioEngine and handles stop()', async () => {
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')
    const { AudioEngine } = await import('../../src/renderer/src/audio/AudioEngine')
    const engine = AudioEngine.getInstance()

    const appliedVolumes: number[] = []
    const fakeController = {
      setImmediate: vi.fn((value: number) => {
        appliedVolumes.push(value)
      }),
      fadeTo: vi.fn(),
      cancelFade: vi.fn(),
      getCurrentVolume: vi.fn(() => appliedVolumes.at(-1) ?? 0),
    }

    const internal = engine as unknown as {
      ensureContext: () => AudioContext
      channelA: { volumeController: unknown; state: string; player: unknown; gainNode: FakeGain }
      activeChannelId: 'A' | 'B'
      engineState: string
      currentClimate: Climate | null
    }

    internal.ensureContext()
    internal.channelA.volumeController = fakeController
    internal.channelA.state = 'active'
    internal.activeChannelId = 'A'
    internal.engineState = 'playing'
    internal.currentClimate = makeClimate({ musicVolume: 50 })

    // Master 80% × Music 50% × Climate 50% = 0.20
    useAudioStore.getState().setVolume(80)
    useAudioStore.getState().setMusicVolume(50)
    expect(appliedVolumes.at(-1)).toBeCloseTo(0.2, 5)

    // Master 40% × Music 50% × Climate 50% = 0.10
    useAudioStore.getState().setVolume(40)
    expect(appliedVolumes.at(-1)).toBeCloseTo(0.1, 5)

    // Direct setVolume(100) still honors Music (50%) and Climate (50%) = 0.25
    engine.setVolume(100)
    expect(appliedVolumes.at(-1)).toBeCloseTo(0.25, 5)

    // Live edit to per-climate musicVolume (100%) updates active channel immediately: 40% × 50% × 100% = 0.20
    engine.syncClimate(makeClimate({ musicVolume: 100 }))
    expect(appliedVolumes.at(-1)).toBeCloseTo(0.2, 5)

    // Post-mixer music analyser is wired on the shared output graph
    expect(engine.getMeterAnalyser()).not.toBeNull()

    // Instant stop clears playback cleanly
    engine.stop()
    expect(internal.engineState).toBe('idle')
    expect(useAudioStore.getState().activeClimateId).toBeNull()
    expect(useAudioStore.getState().isPlaying).toBe(false)

    engine.dispose()
  })

  it('scales AmbientEngine masterGain by Master × Ambient and keeps runtime toggles ephemeral', async () => {
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')
    const { AmbientEngine } = await import('../../src/renderer/src/audio/AmbientEngine')
    const { getOutputMeterAnalysers } = await import('../../src/renderer/src/audio/audioContext')

    const climate = makeClimate()
    const engine = AmbientEngine.getInstance()
    useAudioStore.getState().setVolume(50)
    useAudioStore.getState().setAmbientVolume(40)

    engine.startClimate(climate, 0)

    const internal = engine as unknown as { masterGain: FakeGain | null }
    expect(internal.masterGain?.gain.value).toBeCloseTo(0.2, 5)
    expect(engine.getMeterAnalyser()).not.toBeNull()
    expect(getOutputMeterAnalysers().left).not.toBeNull()
    expect(getOutputMeterAnalysers().right).not.toBeNull()

    // Updating Ambient bus live updates masterGain immediately
    useAudioStore.getState().setAmbientVolume(80)
    expect(internal.masterGain?.gain.value).toBeCloseTo(0.4, 5)

    // Runtime toggle in Live view updates ephemeral runtime state without mutating the authored climate
    engine.setLayerEnabled('layer-1', false)
    expect(useAudioStore.getState().ambientRuntime['layer-1']?.enabled).toBe(false)
    expect(climate.ambientLayers?.[0]?.enabled).toBe(true)

    engine.dispose()
  })

  it('scales SoundboardEngine masterGain by Master × SFX and exposes its peak analyser', async () => {
    const { useAudioStore } = await import('../../src/renderer/src/store/audioStore')
    const { SoundboardEngine } = await import('../../src/renderer/src/audio/SoundboardEngine')

    const engine = SoundboardEngine.getInstance()
    useAudioStore.getState().setVolume(80)
    useAudioStore.getState().setSfxVolume(50)

    await engine.trigger(makeSound())

    const internal = engine as unknown as { masterGain: FakeGain | null }
    expect(internal.masterGain?.gain.value).toBeCloseTo(0.4, 5)
    expect(engine.getMeterAnalyser()).not.toBeNull()

    useAudioStore.getState().setSfxVolume(25)
    expect(internal.masterGain?.gain.value).toBeCloseTo(0.2, 5)

    useAudioStore.getState().setVolume(50)
    expect(internal.masterGain?.gain.value).toBeCloseTo(0.125, 5)

    engine.dispose()
  })

  it('preserves persistent Climate.musicVolume across validation and .ambora export/import', () => {
    const campaign: Campaign = {
      id: 'camp-1',
      name: 'Strahd',
      climates: [
        makeClimate({ id: 'c-1', name: 'Quiet Tavern', musicVolume: 65 }),
        makeClimate({ id: 'c-2', name: 'Legacy Scene', musicVolume: undefined }),
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    expect(validateCampaignsForPersistence([campaign]).ok).toBe(true)

    const exportedJson = serializeCampaignForExport(campaign, '0.10.0')
    expect(validateCampaignExportPayload(exportedJson).ok).toBe(true)

    const imported = deserializeCampaignFromImport(exportedJson)
    expect(imported.success).toBe(true)
    if (imported.success) {
      expect(imported.campaign.climates[0]?.musicVolume).toBe(65)
      expect(imported.campaign.climates[1]?.musicVolume).toBeUndefined()
    }
  })
})
