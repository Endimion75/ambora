import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AmbientLayer, Climate } from '../../src/shared/types'
import { AMBIENT_DEFAULTS } from '../../src/renderer/src/lib/constants'
import { resolveAmbientLayersWithPreset } from '../../src/shared/ambientPresets'

interface RampCall {
  target: number
  endTime: number
}

class FakeParam {
  value = 1
  ramps: RampCall[] = []
  cancelScheduledValues(): void {
    /* no scheduling in fake */
  }
  setValueAtTime(v: number): void {
    this.value = v
  }
  linearRampToValueAtTime(v: number, endTime: number): void {
    this.ramps.push({ target: v, endTime })
    this.value = v
  }
}

class FakeGain {
  gain = new FakeParam()
  connect(): void {
    /* graph wiring not needed */
  }
  disconnect(): void {
    /* graph wiring not needed */
  }
}

const startedSources: FakeSource[] = []
const createdGains: FakeGain[] = []

class FakeSource {
  buffer: unknown = null
  loop = false
  playbackRate = { value: 1 }
  started = false
  stopped = false
  choked = false
  private listeners: (() => void)[] = []

  connect(): void {
    /* graph wiring not needed */
  }
  disconnect(): void {
    /* graph wiring not needed */
  }
  addEventListener(event: string, cb: () => void): void {
    if (event === 'ended') this.listeners.push(cb)
  }
  start(): void {
    this.started = true
    startedSources.push(this)
  }
  stop(): void {
    if (!this.stopped) this.choked = true
    this.end()
  }
  end(): void {
    if (this.stopped) return
    this.stopped = true
    for (const cb of [...this.listeners]) cb()
  }
  get playing(): boolean {
    return this.started && !this.stopped
  }
}

class FakeAudioContext {
  currentTime = 10
  state = 'running'
  destination = {}
  createGain(): FakeGain {
    const g = new FakeGain()
    createdGains.push(g)
    return g
  }
  createBufferSource(): FakeSource {
    return new FakeSource()
  }
  decodeAudioData(): Promise<unknown> {
    return Promise.resolve({ duration: 2 })
  }
  resume(): void {
    /* no-op */
  }
  close(): void {
    /* no-op */
  }
}

let AmbientEngine: typeof import('../../src/renderer/src/audio/AmbientEngine').AmbientEngine
let useAudioStore: typeof import('../../src/renderer/src/store/audioStore').useAudioStore
let useAmbientPresetStore: typeof import('../../src/renderer/src/store/ambientPresetStore').useAmbientPresetStore
let applyClimatePresetSelection: typeof import('../../src/renderer/src/lib/applyAmbientPreset').applyClimatePresetSelection

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const liveSources = (): FakeSource[] => startedSources.filter((source) => source.playing)

function makeLayer(overrides: Partial<AmbientLayer>): AmbientLayer {
  return {
    id: 'layer-1',
    name: 'Wind',
    mode: 'loop',
    enabled: true,
    volume: 60,
    pitchVariation: 0,
    clips: [{ id: 'clip-1', title: 'a.wav', localFilePath: '/sfx/a.wav', order: 0 }],
    clipOrder: 'shuffle',
    minDelaySec: 10,
    maxDelaySec: 20,
    order: 0,
    ...overrides,
  }
}

function makeClimate(): Climate {
  const wind = makeLayer({
    id: 'wind',
    name: 'Wind',
    mode: 'loop',
    enabled: true,
    volume: 60,
    order: 0,
  })
  const rain = makeLayer({
    id: 'rain',
    name: 'Rain',
    mode: 'loop',
    enabled: true,
    volume: 40,
    clips: [{ id: 'clip-r', title: 'r.wav', localFilePath: '/sfx/r.wav', order: 0 }],
    order: 1,
  })
  const birds = makeLayer({
    id: 'birds',
    name: 'Birds',
    mode: 'random',
    enabled: true,
    volume: 50,
    minDelaySec: 30,
    maxDelaySec: 60,
    clips: [{ id: 'clip-b', title: 'b.wav', localFilePath: '/sfx/b.wav', order: 0 }],
    order: 2,
  })

  return {
    id: 'climate-forest',
    name: 'Forest',
    color: '#2D9A5D',
    icon: 'TreePine',
    order: 0,
    crossfadeDuration: 4,
    tracks: [],
    ambientLayers: [wind, rain, birds],
    ambientPresets: [
      {
        id: 'preset-storm',
        name: 'Storm',
        layers: {
          // Wind unchanged — must continue uninterrupted
          wind: {
            enabled: true,
            volume: 60,
            mode: 'loop',
            minDelaySec: 10,
            maxDelaySec: 20,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
          // Rain volume raised smoothly — must continue uninterrupted with smooth gain ramp
          rain: {
            enabled: true,
            volume: 90,
            mode: 'loop',
            minDelaySec: 10,
            maxDelaySec: 20,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
          // Birds switched to shorter interval
          birds: {
            enabled: true,
            volume: 50,
            mode: 'random',
            minDelaySec: 1,
            maxDelaySec: 2,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
        },
      },
      {
        id: 'preset-silent-birds',
        name: 'Quiet',
        layers: {
          wind: {
            enabled: true,
            volume: 60,
            mode: 'loop',
            minDelaySec: 10,
            maxDelaySec: 20,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
          rain: {
            enabled: false,
            volume: 40,
            mode: 'loop',
            minDelaySec: 10,
            maxDelaySec: 20,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
          birds: {
            enabled: true,
            volume: 50,
            mode: 'oneshot',
            minDelaySec: 30,
            maxDelaySec: 60,
            pitchVariation: 0,
            clipOrder: 'shuffle',
          },
        },
      },
    ],
  }
}

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  startedSources.length = 0
  createdGains.length = 0

  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('window', {
    api: { registerAudioPath: (path: string) => Promise.resolve(path) },
  })
  vi.stubGlobal('fetch', () =>
    Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }),
  )

  const engineMod = await import('../../src/renderer/src/audio/AmbientEngine')
  const audioStoreMod = await import('../../src/renderer/src/store/audioStore')
  const presetStoreMod = await import('../../src/renderer/src/store/ambientPresetStore')
  const applyMod = await import('../../src/renderer/src/lib/applyAmbientPreset')

  AmbientEngine = engineMod.AmbientEngine
  useAudioStore = audioStoreMod.useAudioStore
  useAmbientPresetStore = presetStoreMod.useAmbientPresetStore
  applyClimatePresetSelection = applyMod.applyClimatePresetSelection
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('runtime preset application in AmbientEngine', () => {
  it('keeps unchanged layers playing uninterrupted and smoothly ramps volume changes', async () => {
    const engine = AmbientEngine.getInstance()
    const climate = makeClimate()

    engine.startClimate(climate, 0)
    await flush()

    // Wind and Rain loops are playing; Birds is waiting on its first random timer
    const initialSources = [...liveSources()]
    expect(initialSources).toHaveLength(2)

    applyClimatePresetSelection(climate, 'preset-storm')
    await flush()

    // Both loops stay uninterrupted (same source instances, neither choked)
    expect(initialSources.every((source) => !source.choked && source.playing)).toBe(true)
    expect(liveSources()).toEqual(initialSources)

    // Rain volume ramped smoothly over AMBIENT_DEFAULTS.toggleFadeSec to 0.9
    const rainRuntime = useAudioStore.getState().ambientRuntime.rain
    expect(rainRuntime?.volume).toBe(90)
    const smoothRampTo90 = createdGains.some((gain) =>
      gain.gain.ramps.some(
        (ramp) =>
          Math.abs(ramp.target - 0.9) < 1e-6 &&
          Math.abs(ramp.endTime - (10 + AMBIENT_DEFAULTS.toggleFadeSec)) < 1e-6,
      ),
    )
    expect(smoothRampTo90).toBe(true)
  })

  it('restarts affected layer on mode change and fades out disabled layers without disturbing others', async () => {
    const engine = AmbientEngine.getInstance()
    const climate = makeClimate()

    engine.startClimate(climate, 0)
    await flush()
    const windSource = liveSources()[0]
    const rainSource = liveSources()[1]

    applyClimatePresetSelection(climate, 'preset-silent-birds')
    await flush()

    // Wind stays playing uninterrupted
    expect(windSource.playing).toBe(true)
    expect(windSource.choked).toBe(false)

    // Rain fades out and stops after toggleFadeSec
    await vi.advanceTimersByTimeAsync(AMBIENT_DEFAULTS.toggleFadeSec * 1000 + 100)
    expect(rainSource.playing).toBe(false)
    expect(useAudioStore.getState().ambientRuntime.rain?.enabled).toBe(false)

    // Birds switched to oneshot — advancing time does not auto-fire it, but manual trigger works
    const beforeTriggerCount = startedSources.length
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(startedSources.length).toBe(beforeTriggerCount)

    engine.triggerLayer('birds')
    await flush()
    expect(startedSources.length).toBe(beforeTriggerCount + 1)
  })

  it('applies interval changes on subsequent random scheduling opportunities', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const engine = AmbientEngine.getInstance()
    const climate = makeClimate()

    engine.startClimate(climate, 0)
    await flush()

    // First fire happens at 30s (minDelaySec with rng=1)
    await vi.advanceTimersByTimeAsync(30_000)
    await flush()
    const firstBirdSource = startedSources.at(-1)!
    expect(firstBirdSource.playing).toBe(true)

    // Switch to Storm preset (birds minDelaySec=1, maxDelaySec=2) while the clip is still playing
    applyClimatePresetSelection(climate, 'preset-storm')
    await flush()
    expect(firstBirdSource.playing).toBe(true)
    expect(firstBirdSource.choked).toBe(false)

    // When the current bird clip ends, the NEXT schedule uses the new 1..2s interval (2s with rng=1)
    firstBirdSource.end()
    const countAfterEnd = startedSources.length
    await vi.advanceTimersByTimeAsync(2_100)
    await flush()
    expect(startedSources.length).toBe(countAfterEnd + 1)
  })

  it('does not start playback when selecting a preset on an inactive climate', async () => {
    const climate = makeClimate()
    applyClimatePresetSelection(climate, 'preset-storm')
    await flush()

    expect(startedSources).toHaveLength(0)
    expect(useAmbientPresetStore.getState().getSelectedPresetId(climate)).toBe('preset-storm')
  })

  it('initializes playback from the selected preset rather than stale temporary live overrides on reactivation', async () => {
    const engine = AmbientEngine.getInstance()
    const climate = makeClimate()

    applyClimatePresetSelection(climate, 'preset-storm')
    engine.startClimate(useAmbientPresetStore.getState().resolveClimate(climate), 0)
    await flush()
    expect(useAudioStore.getState().ambientRuntime.rain?.volume).toBe(90)
    expect(useAudioStore.getState().ambientRuntime.wind?.enabled).toBe(true)

    // Make temporary Live runtime overrides
    engine.setLayerEnabled('wind', false)
    engine.setLayerVolume('rain', 15)
    expect(useAudioStore.getState().ambientRuntime.wind?.enabled).toBe(false)
    expect(useAudioStore.getState().ambientRuntime.rain?.volume).toBe(15)

    // Preset and Default definitions must remain untouched
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(climate)).toBe(false)
    expect(
      resolveAmbientLayersWithPreset(climate, 'preset-storm').find((l) => l.id === 'rain')?.volume,
    ).toBe(90)

    // Stop and reactivate: playback must initialize from the selected preset (Storm), not stale live overrides
    engine.stop(0)
    engine.startClimate(useAmbientPresetStore.getState().resolveClimate(climate), 0)
    await flush()
    expect(useAudioStore.getState().ambientRuntime.wind?.enabled).toBe(true)
    expect(useAudioStore.getState().ambientRuntime.rain?.volume).toBe(90)
  })
})
