import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AmbientClip, AmbientLayer, Campaign, Climate } from '../../src/shared/types'
import {
  AmbientClipSelector,
  sequenceClips,
  sortedClips,
} from '../../src/renderer/src/audio/ambientScheduling'
import {
  AMBIENT_CLIP_DRAG_TYPE,
  AMBIENT_LAYER_DRAG_TYPE,
  TRACK_DRAG_TYPE,
  isInternalReorderDrag,
  moveItemId,
  reorderItemIds,
} from '../../src/renderer/src/lib/reorderItems'
import { validateCampaignsForPersistence } from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import { validateRemoteFullState } from '../../src/shared/remoteStateValidation'
import { toRemoteCampaign } from '../../src/shared/remoteDto'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'
import {
  capturePresetLayers,
  resolveAmbientLayersWithPreset,
} from '../../src/shared/ambientPresets'

// ── Minimal fake Web Audio graph for AmbientEngine sequence & reorder tests ──

class FakeParam {
  value = 1
  cancelScheduledValues(): void {
    /* no-op */
  }
  setValueAtTime(v: number): void {
    this.value = v
  }
  linearRampToValueAtTime(v: number): void {
    this.value = v
  }
}

class FakeGain {
  gain = new FakeParam()
  connect(): void {
    /* no-op */
  }
  disconnect(): void {
    /* no-op */
  }
}

const startedSources: FakeSource[] = []
const fileOfBytes = new Map<ArrayBuffer, string>()

class FakeSource {
  buffer: unknown = null
  loop = false
  playbackRate = { value: 1 }
  started = false
  stopped = false
  choked = false
  private listeners: (() => void)[] = []

  connect(): void {
    /* no-op */
  }
  disconnect(): void {
    /* no-op */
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
  currentTime = 0
  state = 'running'
  destination = {}
  createGain(): FakeGain {
    return new FakeGain()
  }
  createBufferSource(): FakeSource {
    return new FakeSource()
  }
  decodeAudioData(bytes: ArrayBuffer): Promise<unknown> {
    const file = fileOfBytes.get(bytes) ?? ''
    return Promise.resolve({ duration: 2, file })
  }
  resume(): void {
    /* no-op */
  }
  close(): void {
    /* no-op */
  }
}

const liveSources = (): FakeSource[] => startedSources.filter((s) => s.playing)
const playingFile = (source: FakeSource): string => (source.buffer as { file?: string }).file ?? ''
const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function makeClip(id: string, title: string, order: number, path?: string): AmbientClip {
  return {
    id,
    title,
    localFilePath: path ?? `/sfx/${title}`,
    duration: 2,
    order,
  }
}

function makeLayer(overrides: Partial<AmbientLayer> = {}): AmbientLayer {
  return {
    id: 'layer-seq',
    name: 'Storm Cue',
    mode: 'sequence',
    enabled: true,
    volume: 70,
    pitchVariation: 0,
    clips: [
      makeClip('clip-1', 'first.wav', 0),
      makeClip('clip-2', 'second.wav', 1),
      makeClip('clip-3', 'third.wav', 2),
    ],
    clipOrder: 'sequential',
    minDelaySec: 5,
    maxDelaySec: 15,
    order: 0,
    ...overrides,
  }
}

function makeClimate(layers: AmbientLayer[]): Climate {
  return {
    id: 'climate-1',
    name: 'Storm',
    color: '#3B82F6',
    icon: 'CloudLightning',
    order: 0,
    crossfadeDuration: 4,
    tracks: [],
    ambientLayers: layers,
  }
}

describe('sequenceClips scheduling helper', () => {
  const clips: AmbientClip[] = [
    makeClip('c1', 'a.wav', 0),
    makeClip('c2', 'b.wav', 1),
    makeClip('c3', 'c.wav', 2),
  ]

  it('returns clips strictly in list order for sequential clipOrder', () => {
    const selector = new AmbientClipSelector(() => 0.5)
    expect(sequenceClips(clips, 'sequential', selector).map((c) => c.id)).toEqual([
      'c1',
      'c2',
      'c3',
    ])
  })

  it('plays every clip once in shuffle mode without repeating across consecutive pass boundaries', () => {
    let step = 0
    const rng = (): number => {
      const values = [0.1, 0.7, 0.3, 0.9, 0.2, 0.6]
      return values[step++ % values.length]
    }
    const selector = new AmbientClipSelector(rng)

    const pass1 = sequenceClips(clips, 'shuffle', selector, rng).map((c) => c.id)
    const pass2 = sequenceClips(clips, 'shuffle', selector, rng).map((c) => c.id)

    expect([...pass1].sort()).toEqual(['c1', 'c2', 'c3'])
    expect([...pass2].sort()).toEqual(['c1', 'c2', 'c3'])
    expect(pass2[0]).not.toBe(pass1[pass1.length - 1])
  })

  it('plays every clip once in random mode', () => {
    const selector = new AmbientClipSelector()
    const run = sequenceClips(clips, 'random', selector, () => 0).map((c) => c.id)
    expect([...run].sort()).toEqual(['c1', 'c2', 'c3'])
  })

  it('handles single-clip and empty lists safely', () => {
    const selector = new AmbientClipSelector()
    expect(sequenceClips([], 'sequential', selector)).toEqual([])
    expect(sequenceClips([clips[0]], 'random', selector).map((c) => c.id)).toEqual(['c1'])
  })
})

describe('internal drag isolation helpers', () => {
  it('recognizes all internal reorder drag types and ignores external file drags', () => {
    expect(isInternalReorderDrag([TRACK_DRAG_TYPE])).toBe(true)
    expect(isInternalReorderDrag([AMBIENT_LAYER_DRAG_TYPE])).toBe(true)
    expect(isInternalReorderDrag([AMBIENT_CLIP_DRAG_TYPE])).toBe(true)
    expect(isInternalReorderDrag(['Files'])).toBe(false)
    expect(isInternalReorderDrag(['text/plain'])).toBe(false)
  })

  it('reorders clip ids via drag target and keyboard offset helpers', () => {
    expect(reorderItemIds(['c1', 'c2', 'c3'], 'c3', 'c1', 'before')).toEqual(['c3', 'c1', 'c2'])
    expect(moveItemId(['c1', 'c2', 'c3'], 'c2', -1)).toEqual(['c2', 'c1', 'c3'])
    expect(moveItemId(['c1', 'c2', 'c3'], 'c1', -1)).toEqual(['c1', 'c2', 'c3'])
  })
})

describe('AmbientEngine sequential playback and non-interrupting clip reorder', () => {
  let AmbientEngine: typeof import('../../src/renderer/src/audio/AmbientEngine').AmbientEngine
  let useAudioStore: typeof import('../../src/renderer/src/store/audioStore').useAudioStore

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    startedSources.length = 0
    fileOfBytes.clear()

    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('window', {
      api: { registerAudioPath: (filePath: string) => Promise.resolve(filePath) },
    })
    vi.stubGlobal('fetch', (url: string) => {
      const path = decodeURIComponent(String(url))
      const bytes = new ArrayBuffer(8)
      fileOfBytes.set(bytes, path)
      return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(bytes) })
    })

    const engineMod = await import('../../src/renderer/src/audio/AmbientEngine')
    const audioStoreMod = await import('../../src/renderer/src/store/audioStore')
    AmbientEngine = engineMod.AmbientEngine
    useAudioStore = audioStoreMod.useAudioStore
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not auto-start on climate activation and plays all clips once in order without overlap', async () => {
    const engine = AmbientEngine.getInstance()
    engine.startClimate(makeClimate([makeLayer()]), 0)
    await flush()

    // Sequence layers wait for explicit trigger like one-shots.
    expect(startedSources).toHaveLength(0)

    engine.triggerLayer('layer-seq')
    await flush()

    expect(startedSources).toHaveLength(1)
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('first.wav')
    const runtime1 = useAudioStore.getState().ambientRuntime['layer-seq']
    expect(runtime1?.sounding).toBe(true)
    expect(runtime1?.activeClipId).toBe('clip-1')
    expect(runtime1?.playbackDurationMs).toBe(6000)
    const initialStartedAt = runtime1?.playbackStartedAt

    // First clip ends -> second clip starts immediately, sounding & sequence progress remain intact
    liveSources()[0].end()
    await flush()
    expect(startedSources).toHaveLength(2)
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('second.wav')
    const runtime2 = useAudioStore.getState().ambientRuntime['layer-seq']
    expect(runtime2?.sounding).toBe(true)
    expect(runtime2?.activeClipId).toBe('clip-2')
    expect(runtime2?.playbackStartedAt).toBe(initialStartedAt)
    expect(runtime2?.playbackDurationMs).toBe(6000)

    // Second clip ends -> third clip plays
    liveSources()[0].end()
    await flush()
    expect(startedSources).toHaveLength(3)
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('third.wav')
    expect(useAudioStore.getState().ambientRuntime['layer-seq']?.activeClipId).toBe('clip-3')

    // Final clip ends -> sequence stops cleanly without repeating
    liveSources()[0].end()
    await flush()
    expect(liveSources()).toHaveLength(0)
    expect(startedSources).toHaveLength(3)
    const runtimeDone = useAudioStore.getState().ambientRuntime['layer-seq']
    expect(runtimeDone?.sounding).toBe(false)
    expect(runtimeDone?.activeClipId).toBeUndefined()
    expect(runtimeDone?.playbackDurationMs).toBeUndefined()
  })

  it('skips missing/unplayable clips and still plays the remaining sequence clips in order', async () => {
    const engine = AmbientEngine.getInstance()
    engine.startClimate(
      makeClimate([
        makeLayer({
          clips: [
            makeClip('clip-1', 'first.wav', 0),
            makeClip('clip-2', 'missing.wav', 1, ''),
            makeClip('clip-3', 'third.wav', 2),
          ],
        }),
      ]),
      0,
    )
    await flush()

    engine.triggerLayer('layer-seq')
    await flush()
    expect(playingFile(liveSources()[0])).toContain('first.wav')

    liveSources()[0].end()
    await flush()
    expect(playingFile(liveSources()[0])).toContain('third.wav')

    liveSources()[0].end()
    await flush()
    expect(liveSources()).toHaveLength(0)
  })

  it('chokes and restarts cleanly when retriggered mid-sequence without overlap', async () => {
    const engine = AmbientEngine.getInstance()
    engine.startClimate(makeClimate([makeLayer()]), 0)
    await flush()

    engine.triggerLayer('layer-seq')
    await flush()
    const firstPassClip1 = liveSources()[0]
    expect(playingFile(firstPassClip1)).toContain('first.wav')

    // Retrigger mid-sequence
    engine.triggerLayer('layer-seq')
    await flush()
    await vi.advanceTimersByTimeAsync(120)

    expect(firstPassClip1.playing).toBe(false)
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('first.wav')
    // Must not have spawned clip-2 from the cancelled first run
    expect(startedSources.map(playingFile).filter((f) => f.includes('second.wav'))).toHaveLength(0)
  })

  it('cancels sounding playback and in-flight decodes on stopTriggeredLayer and fadeOut/fadeIn', async () => {
    const engine = AmbientEngine.getInstance()
    engine.startClimate(makeClimate([makeLayer()]), 0)
    await flush()

    engine.triggerLayer('layer-seq')
    await flush()
    expect(liveSources()).toHaveLength(1)

    engine.stopTriggeredLayer('layer-seq')
    await flush()
    expect(liveSources()).toHaveLength(0)
    expect(useAudioStore.getState().ambientRuntime['layer-seq']?.sounding).toBe(false)

    // Retrigger and pause via fadeOut -> resume via fadeIn must not auto-resume sequence
    engine.triggerLayer('layer-seq')
    await flush()
    expect(liveSources()).toHaveLength(1)

    engine.fadeOut(0.2)
    await vi.advanceTimersByTimeAsync(350)
    await flush()
    expect(liveSources()).toHaveLength(0)

    const countBeforeResume = startedSources.length
    engine.fadeIn(0.2)
    await flush()
    expect(startedSources.length).toBe(countBeforeResume)

    // Triggering after resume starts cleanly from clip 1 again
    engine.triggerLayer('layer-seq')
    await flush()
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('first.wav')
  })

  it('cancels an in-flight sequence decode when stopTriggeredLayer is called before playback starts', async () => {
    const waiting: Array<() => void> = []
    vi.stubGlobal('fetch', (url: string) => {
      const path = decodeURIComponent(String(url))
      return new Promise((resolve) => {
        waiting.push(() => {
          const bytes = new ArrayBuffer(8)
          fileOfBytes.set(bytes, path)
          resolve({ ok: true, arrayBuffer: () => Promise.resolve(bytes) })
        })
      })
    })

    const engine = AmbientEngine.getInstance()
    // Disabled initially so preload does not start fetches before trigger
    engine.startClimate(makeClimate([makeLayer({ enabled: false })]), 0)
    await flush()

    engine.setLayerEnabled('layer-seq', true)
    engine.triggerLayer('layer-seq')
    await flush()
    engine.stopTriggeredLayer('layer-seq')

    while (waiting.length > 0) {
      waiting.shift()?.()
      await flush()
    }

    expect(startedSources).toHaveLength(0)
  })

  it('switches cleanly to and from sequence mode via applyPresetLayers without disturbing unchanged layers', async () => {
    const engine = AmbientEngine.getInstance()
    const wind = makeLayer({
      id: 'layer-wind',
      name: 'Wind',
      mode: 'loop',
      clips: [makeClip('w1', 'wind.wav', 0)],
      order: 0,
    })
    const cue = makeLayer({
      id: 'layer-cue',
      name: 'Cue',
      mode: 'loop',
      clips: [makeClip('q1', 'q1.wav', 0), makeClip('q2', 'q2.wav', 1)],
      order: 1,
    })

    engine.startClimate(makeClimate([wind, cue]), 0)
    await flush()
    const windSource = liveSources().find((s) => playingFile(s).includes('wind.wav'))!
    const cueLoopSource = liveSources().find((s) => playingFile(s).includes('q1.wav'))!
    expect(windSource).toBeDefined()
    expect(cueLoopSource).toBeDefined()

    // Apply preset that changes Cue from loop -> sequence while keeping Wind unchanged
    engine.applyPresetLayers('climate-1', [
      wind,
      { ...cue, mode: 'sequence', clipOrder: 'sequential' },
    ])
    await flush()

    expect(windSource.playing).toBe(true)
    expect(windSource.choked).toBe(false)
    expect(cueLoopSource.playing).toBe(false)

    // Sequence is now triggerable and plays q1 -> q2 in order
    engine.triggerLayer('layer-cue')
    await flush()
    const seq1 = liveSources().find((s) => !s.loop)!
    expect(playingFile(seq1)).toContain('q1.wav')
    seq1.end()
    await flush()
    const seq2 = liveSources().find((s) => !s.loop)!
    expect(playingFile(seq2)).toContain('q2.wav')
    seq2.end()
    await flush()
    expect(liveSources()).toEqual([windSource])
  })

  it('preserves disabled-layer guard so disabled sequence layers do not fire', async () => {
    const engine = AmbientEngine.getInstance()
    engine.startClimate(makeClimate([makeLayer({ enabled: false })]), 0)
    await flush()

    engine.triggerLayer('layer-seq')
    await flush()
    expect(startedSources).toHaveLength(0)
  })

  it('auditions a full sequence in order and cancels cleanly on fadeOut', async () => {
    const engine = AmbientEngine.getInstance()
    const seqLayer = makeLayer()

    await engine.auditionLayer(seqLayer)
    expect(useAudioStore.getState().auditioningLayerId).toBe('layer-seq')
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('first.wav')

    liveSources()[0].end()
    await flush()
    expect(liveSources()).toHaveLength(1)
    expect(playingFile(liveSources()[0])).toContain('second.wav')

    // Fade out cancels remaining audition clips cleanly
    engine.fadeOut(0.2)
    expect(useAudioStore.getState().auditioningLayerId).toBeNull()
    await vi.advanceTimersByTimeAsync(300)
    await flush()
    expect(liveSources()).toHaveLength(0)
    expect(startedSources.map(playingFile).filter((f) => f.includes('third.wav'))).toHaveLength(0)
  })

  it('keeps live playback uninterrupted when clips are reordered and uses the new order on the next trigger', async () => {
    const engine = AmbientEngine.getInstance()
    const loopLayer = makeLayer({
      id: 'layer-loop',
      mode: 'loop',
      clips: [makeClip('c1', 'a.wav', 0), makeClip('c2', 'b.wav', 1)],
      order: 0,
    })
    const seqLayer = makeLayer({
      id: 'layer-seq',
      mode: 'sequence',
      clips: [makeClip('s1', 'one.wav', 0), makeClip('s2', 'two.wav', 1)],
      order: 1,
    })

    engine.startClimate(makeClimate([loopLayer, seqLayer]), 0)
    await flush()
    const runningLoop = liveSources()[0]
    expect(runningLoop.loop).toBe(true)

    engine.triggerLayer('layer-seq')
    await flush()
    const runningSeqClip1 = liveSources().find((s) => !s.loop)!
    expect(playingFile(runningSeqClip1)).toContain('one.wav')

    // Reorder clips on BOTH layers while both are actively playing
    engine.syncClimate(
      makeClimate([
        {
          ...loopLayer,
          clips: [makeClip('c2', 'b.wav', 0), makeClip('c1', 'a.wav', 1)],
        },
        {
          ...seqLayer,
          clips: [makeClip('s2', 'two.wav', 0), makeClip('s1', 'one.wav', 1)],
        },
      ]),
    )
    await flush()

    // Neither active voice was interrupted
    expect(runningLoop.playing).toBe(true)
    expect(runningLoop.choked).toBe(false)
    expect(runningSeqClip1.playing).toBe(true)
    expect(runningSeqClip1.choked).toBe(false)

    // Let current sequence finish
    runningSeqClip1.end()
    await flush()
    liveSources()
      .find((s) => !s.loop)!
      .end()
    await flush()

    // Next trigger uses the newly persisted clip order: two.wav -> one.wav
    engine.triggerLayer('layer-seq')
    await flush()
    const nextSeqFirst = liveSources().find((s) => !s.loop)!
    expect(playingFile(nextSeqFirst)).toContain('two.wav')
    nextSeqFirst.end()
    await flush()
    const nextSeqSecond = liveSources().find((s) => !s.loop)!
    expect(playingFile(nextSeqSecond)).toContain('one.wav')
  })
})

describe('clip reorder persistence, preset compatibility, duplication, and export/import', () => {
  const mockApi = {
    getCampaigns: vi.fn(),
    saveCampaigns: vi.fn(),
  }

  let useCampaignStore: typeof import('../../src/renderer/src/store/campaignStore').useCampaignStore
  let useAmbientPresetStore: typeof import('../../src/renderer/src/store/ambientPresetStore').useAmbientPresetStore

  beforeEach(async () => {
    vi.resetModules()
    mockApi.getCampaigns.mockReset()
    mockApi.saveCampaigns.mockReset()
    vi.stubGlobal('window', { api: mockApi })

    const campaignMod = await import('../../src/renderer/src/store/campaignStore')
    const presetMod = await import('../../src/renderer/src/store/ambientPresetStore')
    useCampaignStore = campaignMod.useCampaignStore
    useAmbientPresetStore = presetMod.useAmbientPresetStore
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists reordered clips, shares clip order across presets without dirtying drafts, and preserves sequence settings across duplication and export/import', () => {
    const campaign = useCampaignStore.getState().createCampaign('Adventure')
    const climate = useCampaignStore.getState().createClimate(campaign.id, 'Thunderstorm')!
    const layer = useCampaignStore
      .getState()
      .createAmbientLayer(campaign.id, climate.id, 'Thunder Sequence', [
        { title: 'rumble.wav', localFilePath: '/sfx/rumble.wav', duration: 2 },
        { title: 'crack.wav', localFilePath: '/sfx/crack.wav', duration: 1 },
        { title: 'echo.wav', localFilePath: '/sfx/echo.wav', duration: 3 },
      ])!

    // Default uses loop; save a named preset that switches the layer to sequence + sequential
    const getClimate = (): Climate =>
      useCampaignStore
        .getState()
        .campaigns.find((c) => c.id === campaign.id)!
        .climates.find((cl) => cl.id === climate.id)!

    const baseLayers = getClimate().ambientLayers!
    const snapshot = capturePresetLayers(baseLayers)
    snapshot[layer.id] = {
      ...snapshot[layer.id],
      mode: 'sequence',
      clipOrder: 'sequential',
      volume: 85,
    }
    const saved = useCampaignStore
      .getState()
      .saveAmbientPreset(campaign.id, climate.id, 'Dramatic Strike', snapshot)
    expect(saved.ok).toBe(true)
    const presetId = saved.ok ? saved.preset.id : ''

    // Select the named preset and reorder clips
    useAmbientPresetStore.getState().selectPreset(climate.id, presetId)
    mockApi.saveCampaigns.mockClear()

    const [c0, c1, c2] = getClimate().ambientLayers![0].clips
    useCampaignStore
      .getState()
      .reorderAmbientClips(campaign.id, climate.id, layer.id, [c2.id, c0.id, c1.id])

    // Persistence verified
    expect(mockApi.saveCampaigns).toHaveBeenCalledOnce()
    const updatedClimate = getClimate()
    expect(sortedClips(updatedClimate.ambientLayers![0]).map((c) => c.title)).toEqual([
      'echo.wav',
      'rumble.wav',
      'crack.wav',
    ])
    expect(updatedClimate.ambientLayers![0].clips.map((c) => c.order)).toEqual([0, 1, 2])

    // Shared across Default and saved preset; does not mark preset Modified
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(updatedClimate)).toBe(false)
    const resolvedPresetLayer = resolveAmbientLayersWithPreset(updatedClimate, presetId)[0]
    expect(resolvedPresetLayer.mode).toBe('sequence')
    expect(resolvedPresetLayer.clipOrder).toBe('sequential')
    expect(sortedClips(resolvedPresetLayer).map((c) => c.title)).toEqual([
      'echo.wav',
      'rumble.wav',
      'crack.wav',
    ])

    // Editing a preset parameter to sequence draft stays isolated from Default
    useAmbientPresetStore.getState().updateDraftLayer(updatedClimate, layer.id, {
      clipOrder: 'shuffle',
    })
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(updatedClimate)).toBe(true)
    expect(updatedClimate.ambientLayers![0].mode).toBe('loop')

    // Also set Default layer mode to sequence to test direct layer persistence/validation
    useCampaignStore.getState().updateAmbientLayer(campaign.id, climate.id, layer.id, {
      mode: 'sequence',
      clipOrder: 'sequential',
    })

    // Duplicate climate preserves sequence mode, clip order, and preset sequence settings
    const duplicated = useCampaignStore.getState().duplicateClimate(campaign.id, climate.id)!
    expect(duplicated.ambientLayers![0].mode).toBe('sequence')
    expect(sortedClips(duplicated.ambientLayers![0]).map((c) => c.title)).toEqual([
      'echo.wav',
      'rumble.wav',
      'crack.wav',
    ])
    const dupPreset = duplicated.ambientPresets![0]
    const dupLayerId = duplicated.ambientLayers![0].id
    expect(dupPreset.layers[dupLayerId].mode).toBe('sequence')
    expect(dupPreset.layers[dupLayerId].clipOrder).toBe('sequential')

    // Persistence validation & Remote DTO/state validation accept sequence mode
    const allCampaigns: Campaign[] = useCampaignStore.getState().campaigns
    expect(validateCampaignsForPersistence(allCampaigns).ok).toBe(true)

    const remoteFull = validateRemoteFullState({
      campaigns: allCampaigns.map((c) => toRemoteCampaign(c)),
      activeCampaignId: campaign.id,
      playback: {
        activeCampaignId: campaign.id,
        activeClimateId: climate.id,
        activeTrackId: null,
        isPlaying: true,
        volume: 80,
        musicVolume: 100,
        ambientVolume: 100,
        sfxVolume: 100,
        isFadingToSilence: false,
        isShuffled: true,
        fadeAnimations: [],
        ambientRuntime: {},
      },
    })
    expect(remoteFull.ok).toBe(true)

    // .ambora export, main-process export payload validation, and import round-trip
    const exportedJson = serializeCampaignForExport(allCampaigns[0], '0.10.0')
    expect(validateCampaignExportPayload(exportedJson).ok).toBe(true)

    const imported = deserializeCampaignFromImport(exportedJson)
    expect(imported.success).toBe(true)
    if (imported.success) {
      const importedClimate = imported.campaign.climates[0]
      const importedLayer = importedClimate.ambientLayers![0]
      expect(importedLayer.mode).toBe('sequence')
      expect(importedLayer.clipOrder).toBe('sequential')
      expect(sortedClips(importedLayer).map((c) => c.title)).toEqual([
        'echo.wav',
        'rumble.wav',
        'crack.wav',
      ])
      expect(importedClimate.ambientPresets![0].layers[importedLayer.id].mode).toBe('sequence')
      expect(importedClimate.ambientPresets![0].layers[importedLayer.id].clipOrder).toBe(
        'sequential',
      )
    }
  })
})
