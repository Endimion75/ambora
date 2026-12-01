import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isTrackEnabled } from '../../src/shared/track'
import { getTrackPlaybackState } from '../../src/renderer/src/lib/trackPlaybackState'
import { toRemoteCampaigns } from '../../src/shared/remoteDto'
import { validateCampaignsForPersistence } from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'
import {
  ShuffleBag,
  eligibleIndices,
  nextSequentialIndex,
  previousSequentialIndex,
  trackOrderFingerprint,
} from '../../src/renderer/src/audio/trackSelection'
import type { Campaign, Climate, Track } from '../../src/shared/types'

function makeTrack(
  id: string,
  order: number,
  options: { source?: 'local' | 'youtube'; enabled?: boolean } = {},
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
    order,
  }
}

function makeClimate(
  tracks: Track[],
  options: { id?: string; withAmbient?: boolean } = {},
): Climate {
  return {
    id: options.id ?? 'climate-1',
    name: 'Tavern',
    color: '#D4943A',
    icon: 'Beer',
    order: 0,
    crossfadeDuration: 3,
    musicTrackOrder: 'sequential',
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

describe('track eligibility & selection helpers', () => {
  it('treats tracks without an enabled property as enabled (backward compatibility)', () => {
    expect(isTrackEnabled({ enabled: undefined })).toBe(true)
    expect(isTrackEnabled({ enabled: true })).toBe(true)
    expect(isTrackEnabled({ enabled: false })).toBe(false)
  })

  it('excludes disabled tracks from eligibleIndices even when all enabled tracks failed', () => {
    const ids = ['t0', 't1', 't2']
    expect(eligibleIndices(ids, new Set(), new Set(['t1']))).toEqual([0, 2])
    expect(eligibleIndices(ids, new Set(['t0', 't2']), new Set(['t1']))).toEqual([0, 2])
    expect(eligibleIndices(ids, new Set(), new Set(['t0', 't1', 't2']))).toEqual([])
  })

  it('skips disabled tracks in sequential next and previous navigation', () => {
    const ids = ['t0', 't1', 't2', 't3']
    const disabled = new Set(['t1', 't2'])

    expect(nextSequentialIndex(0, ids, new Set(), disabled)).toBe(3)
    expect(nextSequentialIndex(3, ids, new Set(), disabled)).toBe(0)
    expect(previousSequentialIndex(3, ids, new Set(), disabled)).toBe(0)
    expect(previousSequentialIndex(0, ids, new Set(), disabled)).toBe(3)

    // Never falls back to disabled tracks even when all enabled tracks failed
    expect(nextSequentialIndex(0, ids, new Set(['t0', 't3']), disabled)).toBe(3)
    expect(previousSequentialIndex(3, ids, new Set(['t0', 't3']), disabled)).toBe(0)

    // Returns -1 when all tracks are disabled
    const allDisabled = new Set(ids)
    expect(nextSequentialIndex(0, ids, new Set(), allDisabled)).toBe(-1)
    expect(previousSequentialIndex(0, ids, new Set(), allDisabled)).toBe(-1)
  })

  it('excludes disabled tracks from ShuffleBag and updates when tracks are toggled', () => {
    const bag = new ShuffleBag(seeded([0.2, 0.7, 0.4, 0.9]))
    const ids = ['t0', 't1', 't2', 't3']
    const disabled = new Set(['t1', 't3'])

    const drawn = new Set<number>()
    for (let i = 0; i < 4; i++) {
      drawn.add(bag.next(ids, new Set(), -1, 't0:1,t1:0,t2:1,t3:0', disabled))
    }
    expect(drawn).toEqual(new Set([0, 2]))

    // Disabling a track mid-cycle removes it immediately even without fingerprint change
    const bagMid = new ShuffleBag(seeded([0.5]))
    bagMid.next(ids, new Set(), -1, trackOrderFingerprint(ids))
    const picked = bagMid.next(
      ids,
      new Set(),
      0,
      trackOrderFingerprint(ids),
      new Set(['t0', 't1', 't2']),
    )
    expect(picked).toBe(3)

    // All tracks disabled returns -1
    expect(bag.next(ids, new Set(), 0, 'all-off', new Set(ids))).toBe(-1)
  })
})

describe('AudioEngine music track toggles', () => {
  interface MockVolumeController {
    setImmediate: ReturnType<typeof vi.fn>
    rampTo: ReturnType<typeof vi.fn>
    cancelRamp: ReturnType<typeof vi.fn>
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
    player: {
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
      stop: ReturnType<typeof vi.fn>
      dispose: ReturnType<typeof vi.fn>
      getCurrentTime: () => number
      getDuration: () => number | undefined
      hasEnded: () => boolean
    } | null
    volumeController: MockVolumeController | null
    state: string
  }

  interface EngineInternals {
    currentClimate: Climate | null
    currentTrackIndex: number
    engineState: string
    activeChannelId: 'A' | 'B'
    pendingActiveChannelId: 'A' | 'B' | null
    isActivationLoading: boolean
    autoAdvancing: boolean
    channelA: MockChannel | null
    channelB: MockChannel | null
    climateSnapshots: Map<
      string,
      { trackId: string; positionSec: number; trackFingerprint: string }
    >
    pendingRestartClimateId: string | null
    ensureContext: () => void
    loadAndPlayOnChannel: (
      channel: MockChannel,
      track: Track,
      seekToSec?: number,
      loadSeq?: number,
    ) => Promise<boolean>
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

  function makeChannel(id: 'A' | 'B', withPlayer = false): MockChannel {
    return {
      id,
      gainNode: {
        gain: { cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn() },
        context: { currentTime: 0 },
      },
      player: withPlayer
        ? {
            play: vi.fn(),
            pause: vi.fn(),
            stop: vi.fn(),
            dispose: vi.fn(),
            getCurrentTime: () => 12,
            getDuration: () => 180,
            hasEnded: () => false,
          }
        : null,
      volumeController: withPlayer
        ? { setImmediate: vi.fn(), rampTo: vi.fn(), cancelRamp: vi.fn() }
        : null,
      state: withPlayer ? 'active' : 'inactive',
    }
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
    internal.ensureContext = (): void => {}
    internal.channelA = makeChannel('A', true)
    internal.channelB = makeChannel('B', false)
    internal.activeChannelId = 'A'
    internal.pendingActiveChannelId = null
    internal.isActivationLoading = false
    internal.autoAdvancing = false
    internal.currentClimate = null
    internal.currentTrackIndex = 0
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
    internal.loadAndPlayOnChannel = vi.fn(async (channel: MockChannel, track: Track) => {
      if (!isTrackEnabled(track)) return false
      loadedTrackIds.push(track.id)
      channel.player = {
        play: vi.fn(),
        pause: vi.fn(),
        stop: vi.fn(),
        dispose: vi.fn(),
        getCurrentTime: () => 0,
        getDuration: () => 180,
        hasEnded: () => false,
      }
      channel.volumeController = { setImmediate: vi.fn(), rampTo: vi.fn(), cancelRamp: vi.fn() }
      channel.state = 'active'
      return true
    })

    useAudioStore.setState({
      activeClimateId: null,
      activeTrackId: null,
      isPlaying: false,
      isFadingToSilence: false,
      isTrackLoading: false,
      fadeAnimations: [],
    })
  })

  it('blocks manual playback of disabled tracks on both activateClimate and skipToTrack', async () => {
    const climate = makeClimate([
      makeTrack('local-disabled', 0, { source: 'local', enabled: false }),
      makeTrack('yt-enabled', 1, { source: 'youtube', enabled: true }),
    ])

    await engine.activateClimate(climate, 'local-disabled')
    expect(loadedTrackIds).toEqual([])
    expect(useAudioStore.getState().activeTrackId).toBeNull()

    // Activate climate normally -> plays enabled YouTube track
    await engine.activateClimate(climate)
    expect(loadedTrackIds).toEqual(['yt-enabled'])
    expect(useAudioStore.getState().activeTrackId).toBe('yt-enabled')

    // Attempt manual skipToTrack on disabled track -> no-op
    await engine.skipToTrack('local-disabled')
    expect(loadedTrackIds).toEqual(['yt-enabled'])
    expect(useAudioStore.getState().activeTrackId).toBe('yt-enabled')
  })

  it('transitions to the next eligible track (local -> YouTube and YouTube -> local) when disabling the currently playing track', async () => {
    const initial = makeClimate(
      [
        makeTrack('t-local', 0, { source: 'local' }),
        makeTrack('t-yt', 1, { source: 'youtube' }),
        makeTrack('t-disabled', 2, { source: 'local', enabled: false }),
      ],
      { withAmbient: true },
    )

    internal.currentClimate = initial
    internal.currentTrackIndex = 0
    internal.engineState = 'playing'
    useAudioStore.setState({
      activeClimateId: initial.id,
      activeTrackId: 't-local',
      isPlaying: true,
    })

    // Disable currently playing local track -> should transition to enabled YouTube track
    const afterDisableLocal = makeClimate(
      [
        makeTrack('t-local', 0, { source: 'local', enabled: false }),
        makeTrack('t-yt', 1, { source: 'youtube' }),
        makeTrack('t-disabled', 2, { source: 'local', enabled: false }),
      ],
      { withAmbient: true },
    )

    engine.syncClimate(afterDisableLocal)
    await vi.waitFor(() => {
      expect(useAudioStore.getState().activeTrackId).toBe('t-yt')
    })
    expect(loadedTrackIds).toEqual(['t-yt'])
    expect(internal.startYouTubeAGC).toHaveBeenCalledTimes(1)
    expect(internal.ambient.startClimate).not.toHaveBeenCalled()
    expect(internal.ambient.stop).not.toHaveBeenCalled()

    // Now re-enable t-local and disable currently playing YouTube track -> transitions back to t-local
    const afterDisableYouTube = makeClimate(
      [
        makeTrack('t-local', 0, { source: 'local', enabled: true }),
        makeTrack('t-yt', 1, { source: 'youtube', enabled: false }),
        makeTrack('t-disabled', 2, { source: 'local', enabled: false }),
      ],
      { withAmbient: true },
    )

    engine.syncClimate(afterDisableYouTube)
    await vi.waitFor(() => {
      expect(useAudioStore.getState().activeTrackId).toBe('t-local')
    })
    expect(loadedTrackIds).toEqual(['t-yt', 't-local'])
    expect(internal.stopYouTubeAGC).toHaveBeenCalled()
  })

  it('stops only music when all tracks are disabled, leaving ambient layers untouched, and resumes music when re-enabled without restarting the climate', async () => {
    const playing = makeClimate(
      [
        makeTrack('t1', 0, { source: 'local', enabled: true }),
        makeTrack('t2', 1, { source: 'youtube', enabled: false }),
      ],
      { withAmbient: true },
    )

    internal.currentClimate = playing
    internal.currentTrackIndex = 0
    internal.engineState = 'playing'
    useAudioStore.setState({
      activeClimateId: playing.id,
      activeTrackId: 't1',
      isPlaying: true,
    })

    // Disable the last remaining music track
    const allDisabled = makeClimate(
      [
        makeTrack('t1', 0, { source: 'local', enabled: false }),
        makeTrack('t2', 1, { source: 'youtube', enabled: false }),
      ],
      { withAmbient: true },
    )

    engine.syncClimate(allDisabled)

    expect(internal.engineState).toBe('ambient')
    expect(useAudioStore.getState().activeClimateId).toBe(playing.id)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(internal.ambient.stop).not.toHaveBeenCalled()
    expect(internal.ambient.fadeOut).not.toHaveBeenCalled()
    expect(internal.ambient.startClimate).not.toHaveBeenCalled()

    // Remote/UI skip-track command while all tracks are disabled is a no-op
    await engine.nextTrack()
    expect(loadedTrackIds).toEqual([])
    expect(useAudioStore.getState().activeTrackId).toBeNull()

    // Re-enable YouTube track -> music resumes automatically without restarting climate/ambient
    const reenabled = makeClimate(
      [
        makeTrack('t1', 0, { source: 'local', enabled: false }),
        makeTrack('t2', 1, { source: 'youtube', enabled: true }),
      ],
      { withAmbient: true },
    )

    engine.syncClimate(reenabled)
    await vi.waitFor(() => {
      expect(useAudioStore.getState().activeTrackId).toBe('t2')
    })

    expect(internal.engineState).toBe('playing')
    expect(loadedTrackIds).toEqual(['t2'])
    expect(internal.startYouTubeAGC).toHaveBeenCalledTimes(1)
    expect(internal.ambient.startClimate).not.toHaveBeenCalled()
    expect(internal.ambient.stop).not.toHaveBeenCalled()
  })

  it('activates ambient-only mode when activating a climate whose tracks are all disabled', async () => {
    const climate = makeClimate(
      [
        makeTrack('t1', 0, { enabled: false }),
        makeTrack('t2', 1, { source: 'youtube', enabled: false }),
      ],
      { withAmbient: true },
    )

    await engine.activateClimate(climate)

    expect(internal.engineState).toBe('ambient')
    expect(useAudioStore.getState().activeClimateId).toBe(climate.id)
    expect(useAudioStore.getState().activeTrackId).toBeNull()
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(loadedTrackIds).toEqual([])
    expect(internal.ambient.startClimate).toHaveBeenCalledTimes(1)
  })

  it('does not auto-start when re-enabling a track while paused, and resumes music on resume()', async () => {
    const allDisabled = makeClimate([makeTrack('t1', 0, { enabled: false })], {
      withAmbient: true,
    })

    internal.currentClimate = allDisabled
    internal.engineState = 'ambient'
    useAudioStore.setState({
      activeClimateId: allDisabled.id,
      activeTrackId: null,
      isPlaying: false,
      isFadingToSilence: false,
    })

    const reenabled = makeClimate([makeTrack('t1', 0, { enabled: true })], { withAmbient: true })
    engine.syncClimate(reenabled)

    // Still paused -> must not auto-start
    expect(useAudioStore.getState().isPlaying).toBe(false)
    expect(loadedTrackIds).toEqual([])

    // Resume (as from desktop Play or remote play-pause) -> starts ambient + music
    engine.resume()
    await vi.waitFor(() => {
      expect(useAudioStore.getState().activeTrackId).toBe('t1')
    })
    expect(internal.ambient.fadeIn).toHaveBeenCalledTimes(1)
    expect(loadedTrackIds).toEqual(['t1'])
  })

  it('ignores saved climate snapshots whose track was disabled and skips disabled tracks on position reset', async () => {
    const climate = makeClimate([
      makeTrack('t1', 0, { enabled: false }),
      makeTrack('t2', 1, { enabled: true }),
    ])

    internal.climateSnapshots.set(climate.id, {
      trackId: 't1',
      positionSec: 45,
      trackFingerprint: 't1,t2',
    })

    await engine.activateClimate(climate)
    expect(loadedTrackIds).toEqual(['t2'])
    expect(useAudioStore.getState().activeTrackId).toBe('t2')

    // Reset positions while paused -> resume starts first enabled track (t2, not disabled t1)
    useAudioStore.setState({ isPlaying: false })
    engine.resetClimatePositions()
    const activateSpy = vi.spyOn(engine, 'activateClimate').mockResolvedValue(undefined)
    engine.resume()
    expect(activateSpy).toHaveBeenCalledWith(climate, 't2')
    activateSpy.mockRestore()
  })
})

describe('persistence, duplication, export/import, validation, and remote DTOs', () => {
  const mockApi = {
    getCampaigns: vi.fn(),
    saveCampaigns: vi.fn().mockResolvedValue({ ok: true }),
    collectCampaignMedia: vi.fn(),
  }

  beforeEach(() => {
    vi.stubGlobal('window', { api: mockApi })
    mockApi.saveCampaigns.mockClear()
  })

  it('persists track enabled toggles and preserves them on climate duplication', async () => {
    vi.resetModules()
    const { useCampaignStore } = await import('../../src/renderer/src/store/campaignStore')

    const campaign = useCampaignStore.getState().createCampaign('Campaign')
    const climate = useCampaignStore.getState().createClimate(campaign.id, 'Dungeon')!
    useCampaignStore.getState().addTrack(campaign.id, climate.id, {
      title: 'Local Theme',
      source: 'local',
      localFilePath: '/dungeon.mp3',
    })
    useCampaignStore.getState().addTrack(campaign.id, climate.id, {
      title: 'YouTube Boss',
      source: 'youtube',
      youtubeVideoId: 'boss123',
      youtubeUrl: 'https://www.youtube.com/watch?v=boss123',
    })

    const [localTrack, ytTrack] = useCampaignStore.getState().campaigns[0].climates[0].tracks
    expect(isTrackEnabled(localTrack)).toBe(true)
    expect(isTrackEnabled(ytTrack)).toBe(true)

    mockApi.saveCampaigns.mockClear()
    useCampaignStore.getState().setTrackEnabled(campaign.id, climate.id, ytTrack.id, false)

    const updatedTracks = useCampaignStore.getState().campaigns[0].climates[0].tracks
    expect(updatedTracks[1].enabled).toBe(false)
    expect(mockApi.saveCampaigns).toHaveBeenCalledOnce()

    const duplicate = useCampaignStore.getState().duplicateClimate(campaign.id, climate.id)!
    expect(duplicate.tracks).toHaveLength(2)
    expect(duplicate.tracks[0].id).not.toBe(localTrack.id)
    expect(duplicate.tracks[1].id).not.toBe(ytTrack.id)
    expect(isTrackEnabled(duplicate.tracks[0])).toBe(true)
    expect(duplicate.tracks[1].enabled).toBe(false)
  })

  it('round-trips track enabled states in campaign export/import and keeps legacy imports enabled', () => {
    const campaign: Campaign = {
      id: 'camp-1',
      name: 'Export Test',
      climates: [
        makeClimate([
          makeTrack('t-local-off', 0, { source: 'local', enabled: false }),
          makeTrack('t-yt-off', 1, { source: 'youtube', enabled: false }),
          makeTrack('t-yt-on', 2, { source: 'youtube', enabled: true }),
          makeTrack('t-legacy', 3, { source: 'local' }),
        ]),
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    const exportedJson = serializeCampaignForExport(campaign, '0.10.0')
    expect(validateCampaignExportPayload(exportedJson).ok).toBe(true)

    const imported = deserializeCampaignFromImport(exportedJson)
    expect(imported.success).toBe(true)
    if (!imported.success) return

    const tracks = imported.campaign.climates[0].tracks
    expect(tracks[0].enabled).toBe(false)
    expect(tracks[1].enabled).toBe(false)
    expect(tracks[2].enabled).toBe(true)
    expect(tracks[3].enabled).toBeUndefined()
    expect(isTrackEnabled(tracks[3])).toBe(true)
  })

  it('validates optional boolean track.enabled in persistence and export validators', () => {
    const validCampaign: Campaign = {
      id: 'camp-v',
      name: 'Valid',
      climates: [makeClimate([makeTrack('t1', 0, { enabled: false }), makeTrack('t2', 1)])],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    expect(validateCampaignsForPersistence([validCampaign]).ok).toBe(true)

    const invalidCampaign = {
      ...validCampaign,
      climates: [
        {
          ...validCampaign.climates[0],
          tracks: [{ ...makeTrack('t1', 0), enabled: 'false' }],
        },
      ],
    }
    expect(validateCampaignsForPersistence([invalidCampaign]).ok).toBe(false)

    const invalidExportJson = JSON.stringify({
      ambora: { version: 5, exportedAt: '2026-01-01T00:00:00.000Z', appVersion: '0.10.0' },
      campaign: {
        name: 'Bad Export',
        climates: [
          {
            name: 'Tavern',
            color: '#D4943A',
            icon: 'Beer',
            order: 0,
            crossfadeDuration: 3,
            tracks: [{ title: 'Bad', source: 'local', order: 0, enabled: 0 }],
          },
        ],
      },
    })
    expect(validateCampaignExportPayload(invalidExportJson).ok).toBe(false)
  })

  it('excludes disabled tracks from remote climate DTOs while keeping legacy tracks', () => {
    const campaign: Campaign = {
      id: 'camp-remote',
      name: 'Remote Test',
      climates: [
        makeClimate([
          makeTrack('t-legacy', 0),
          makeTrack('t-disabled', 1, { enabled: false }),
          makeTrack('t-enabled', 2, { source: 'youtube', enabled: true }),
        ]),
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    const remote = toRemoteCampaigns([campaign])
    expect(remote[0].climates[0].tracks.map((track) => track.id)).toEqual(['t-legacy', 't-enabled'])
  })
})

describe('active music track visual playback indicator state', () => {
  it('returns playing or paused only for the active enabled track in the active climate', () => {
    expect(
      getTrackPlaybackState({
        climateId: 'cl-1',
        trackId: 'tr-1',
        trackEnabled: true,
        activeClimateId: 'cl-1',
        activeTrackId: 'tr-1',
        isPlaying: true,
      }),
    ).toBe('playing')

    expect(
      getTrackPlaybackState({
        climateId: 'cl-1',
        trackId: 'tr-1',
        trackEnabled: true,
        activeClimateId: 'cl-1',
        activeTrackId: 'tr-1',
        isPlaying: false,
      }),
    ).toBe('paused')
  })

  it('returns idle for inactive climates, non-active tracks, disabled tracks, and when no track is active', () => {
    // Inactive climate
    expect(
      getTrackPlaybackState({
        climateId: 'cl-2',
        trackId: 'tr-1',
        trackEnabled: true,
        activeClimateId: 'cl-1',
        activeTrackId: 'tr-1',
        isPlaying: true,
      }),
    ).toBe('idle')

    // Different track in active climate
    expect(
      getTrackPlaybackState({
        climateId: 'cl-1',
        trackId: 'tr-2',
        trackEnabled: true,
        activeClimateId: 'cl-1',
        activeTrackId: 'tr-1',
        isPlaying: true,
      }),
    ).toBe('idle')

    // Disabled track never highlights as active
    expect(
      getTrackPlaybackState({
        climateId: 'cl-1',
        trackId: 'tr-1',
        trackEnabled: false,
        activeClimateId: 'cl-1',
        activeTrackId: 'tr-1',
        isPlaying: true,
      }),
    ).toBe('idle')

    // No music track active (e.g. idle, ambience-only, or all music tracks disabled)
    expect(
      getTrackPlaybackState({
        climateId: 'cl-1',
        trackId: 'tr-1',
        trackEnabled: true,
        activeClimateId: 'cl-1',
        activeTrackId: null,
        isPlaying: true,
      }),
    ).toBe('idle')
  })
})
