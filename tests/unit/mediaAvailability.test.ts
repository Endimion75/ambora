import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Campaign } from '../../src/shared/types'

vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      api: {
        platform: 'linux',
        saveCampaigns: async () => ({ ok: true }),
      },
    } as unknown as Window & typeof globalThis
  }
})

import { toRemoteCampaigns } from '../../src/shared/remoteDto'
import { climateAudioIssues } from '../../src/renderer/src/lib/climateAudioIssues'
import { useCampaignStore } from '../../src/renderer/src/store/campaignStore'
import { useDiagnosticsStore } from '../../src/renderer/src/store/diagnosticsStore'
import { useAudioStore } from '../../src/renderer/src/store/audioStore'
import {
  __resetMediaAvailabilityForTests,
  checkCampaignMediaOnActivate,
  probeUnprobedCampaignMedia,
  refreshCampaignMediaAvailability,
  revalidateUnavailableCampaignMedia,
  shouldClearDiagnosticOnProbeSuccess,
} from '../../src/renderer/src/lib/mediaAvailability'
import type { ProbeProgress } from '../../src/renderer/src/store/diagnosticsStore'
import { AudioEngine, type ITrackPlayer } from '../../src/renderer/src/audio/AudioEngine'
import type { ProbeResult } from '../../src/renderer/src/audio/probeTrack'

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: 'camp-1',
    name: 'Curse of Strahd',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    climates: [
      {
        id: 'clim-1',
        name: 'Barovia',
        color: '#DC3545',
        icon: 'Castle',
        order: 0,
        crossfadeDuration: 1,
        tracks: [
          {
            id: 'track-ok',
            title: 'Healthy Theme',
            source: 'local',
            localFilePath: 'D:\\Audio\\healthy.mp3',
            order: 0,
          },
          {
            id: 'track-missing',
            title: 'Restored Theme',
            source: 'local',
            localFilePath: 'D:\\Audio\\Folder\\restored.mp3',
            order: 1,
          },
          {
            id: 'track-yt',
            title: 'YouTube Track',
            source: 'youtube',
            youtubeVideoId: 'dQw4w9WgXcQ',
            order: 2,
          },
        ],
        ambientLayers: [
          {
            id: 'layer-1',
            name: 'Rain',
            mode: 'loop',
            enabled: true,
            volume: 60,
            clips: [
              {
                id: 'clip-missing',
                title: 'rain.wav',
                localFilePath: 'D:\\Audio\\Folder\\rain.wav',
                order: 0,
              },
            ],
            clipOrder: 'sequential',
            minDelaySec: 10,
            maxDelaySec: 30,
            order: 0,
          },
        ],
      },
    ],
    soundboard: [
      {
        id: 'sound-missing',
        name: 'Thunder',
        localFilePath: 'D:\\Audio\\Folder\\thunder.wav',
        volume: 80,
        playbackMode: 'restart',
        order: 0,
      },
      {
        id: 'sound-still-missing',
        name: 'Broken Horn',
        localFilePath: 'D:\\Audio\\Gone\\horn.wav',
        volume: 80,
        playbackMode: 'restart',
        order: 1,
      },
    ],
    ...overrides,
  }
}

describe('Task 008-C-R1 — Media availability recovery', () => {
  beforeEach(() => {
    __resetMediaAvailabilityForTests()
    useDiagnosticsStore.getState().clearAll()
    useCampaignStore.setState({
      campaigns: [makeCampaign()],
      activeCampaignId: 'camp-1',
      isLoaded: true,
    })
  })

  afterEach(() => {
    __resetMediaAvailabilityForTests()
    useDiagnosticsStore.getState().clearAll()
  })

  it('revalidates previously unavailable assets on campaign switch without re-probing healthy files or modifying paths', async () => {
    const diagnostics = useDiagnosticsStore.getState()
    // Simulate earlier session probes when the folder was renamed
    for (const id of [
      'track-ok',
      'track-missing',
      'clip-missing',
      'sound-missing',
      'sound-still-missing',
    ]) {
      diagnostics.markProbed(id)
    }
    diagnostics.setUnplayable('track-missing', {
      source: 'probe',
      reason: 'No such file or directory',
    })
    diagnostics.setUnplayable('clip-missing', {
      source: 'playback',
      reason: 'Audio file is missing',
    })
    diagnostics.setUnplayable('sound-missing', {
      source: 'probe',
      reason: 'Audio file is missing — locate it to play',
    })
    diagnostics.setUnplayable('sound-still-missing', {
      source: 'probe',
      reason: 'Audio file is missing — locate it to play',
    })

    const originalSnapshot = structuredClone(useCampaignStore.getState().campaigns)
    const probedPaths: string[] = []
    const clearedFailedIds: string[] = []

    // Folder restored: D:\Audio\Folder\* now exists; D:\Audio\Gone\horn.wav still missing
    const result = await revalidateUnavailableCampaignMedia('camp-1', {
      probeTrack: async (filePath): Promise<ProbeResult> => {
        probedPaths.push(filePath)
        if (filePath.includes('\\Gone\\')) {
          return { ok: false, reason: 'No such file or directory' }
        }
        return { ok: true }
      },
      clearFailedTrackIds: (ids) => clearedFailedIds.push(...ids),
    })

    expect(result).toEqual({
      campaignId: 'camp-1',
      checked: 4,
      available: 3,
      recovered: 3,
      unavailable: 1,
    })
    // Healthy track was NOT re-probed on campaign switch
    expect(probedPaths).not.toContain('D:\\Audio\\healthy.mp3')
    expect(probedPaths).toEqual([
      'D:\\Audio\\Folder\\restored.mp3',
      'D:\\Audio\\Folder\\rain.wav',
      'D:\\Audio\\Folder\\thunder.wav',
      'D:\\Audio\\Gone\\horn.wav',
    ])

    // Restored items cleared; genuinely missing item preserved
    const unplayable = useDiagnosticsStore.getState().unplayable
    expect(unplayable['track-missing']).toBeUndefined()
    expect(unplayable['clip-missing']).toBeUndefined()
    expect(unplayable['sound-missing']).toBeUndefined()
    expect(unplayable['sound-still-missing']).toEqual({
      source: 'probe',
      reason: 'Audio file is missing — locate it to play',
    })
    expect(clearedFailedIds).toEqual(['track-missing'])

    // Desktop climate summary & remote soundboard DTO reflect updated availability immediately
    const campaign = useCampaignStore.getState().campaigns[0]
    expect(climateAudioIssues(campaign.climates[0], unplayable).total).toBe(0)

    const remoteCampaigns = toRemoteCampaigns(
      useCampaignStore.getState().campaigns,
      new Set(Object.keys(unplayable)),
    )
    expect(remoteCampaigns[0].soundboard).toEqual([
      expect.objectContaining({ id: 'sound-missing' }),
      expect.objectContaining({ id: 'sound-still-missing', unavailable: true }),
    ])
    expect(remoteCampaigns[0].soundboard?.[0].unavailable).toBeUndefined()

    // Campaign paths were never modified
    expect(useCampaignStore.getState().campaigns).toEqual(originalSnapshot)
  })

  it('explicitly refreshes all local assets, deduplicates shared paths, detects newly missing files, and ignores YouTube tracks', async () => {
    // Share the same restored path across a music track and a soundboard item
    const sharedPath = 'D:\\Audio\\Folder\\shared.mp3'
    const sharedCampaign = makeCampaign()
    sharedCampaign.climates[0].tracks[1].localFilePath = sharedPath
    sharedCampaign.soundboard![0].localFilePath = sharedPath
    useCampaignStore.setState({ campaigns: [sharedCampaign] })

    const diagnostics = useDiagnosticsStore.getState()
    diagnostics.markProbed('track-ok')
    diagnostics.setUnplayable('track-missing', {
      source: 'playback',
      reason: 'Audio error (code 4): MEDIA_ELEMENT_ERROR: Format error',
    })
    diagnostics.setUnplayable('sound-missing', {
      source: 'playback',
      reason: 'Audio file is missing — locate it to play',
    })

    const probedPaths: string[] = []
    const result = await refreshCampaignMediaAvailability('camp-1', {
      probeTrack: async (filePath): Promise<ProbeResult> => {
        probedPaths.push(filePath)
        // Simulate previously healthy file now missing on disk
        if (filePath === 'D:\\Audio\\healthy.mp3') {
          return { ok: false, reason: 'No such file or directory' }
        }
        if (filePath.includes('\\Gone\\')) {
          return { ok: false, reason: 'Permission denied' }
        }
        return { ok: true }
      },
      clearFailedTrackIds: () => undefined,
    })

    expect(result).toEqual({
      campaignId: 'camp-1',
      checked: 5,
      available: 3,
      recovered: 2,
      unavailable: 2,
    })
    // Shared path was only probed once even though referenced twice
    expect(probedPaths.filter((p) => p === sharedPath)).toHaveLength(1)
    expect(probedPaths).toHaveLength(4)

    const unplayable = useDiagnosticsStore.getState().unplayable
    expect(unplayable['track-ok']).toEqual({
      source: 'probe',
      reason: 'No such file or directory',
    })
    expect(unplayable['track-missing']).toBeUndefined()
    expect(unplayable['sound-missing']).toBeUndefined()
    expect(unplayable['clip-missing']).toBeUndefined()
    expect(unplayable['sound-still-missing']?.reason).toMatch(/cannot be accessed/i)
    expect(unplayable['track-yt']).toBeUndefined()
  })

  it('clears probe and missing-file playback diagnostics on probe success while preserving Chromium decode-only playback failures', async () => {
    expect(
      shouldClearDiagnosticOnProbeSuccess({
        source: 'probe',
        reason: 'No such file or directory',
      }),
    ).toBe(true)
    expect(
      shouldClearDiagnosticOnProbeSuccess({
        source: 'playback',
        reason: 'Audio error (code 4): MEDIA_ELEMENT_ERROR',
      }),
    ).toBe(true)
    expect(
      shouldClearDiagnosticOnProbeSuccess({
        source: 'playback',
        reason: 'Audio file is missing — locate it to play',
      }),
    ).toBe(true)
    expect(
      shouldClearDiagnosticOnProbeSuccess({
        source: 'playback',
        reason: 'Audio error (code 3): MEDIA_ERR_DECODE',
      }),
    ).toBe(false)
    expect(
      shouldClearDiagnosticOnProbeSuccess({
        source: 'playback',
        reason: 'EncodingError: Unable to decode audio data',
      }),
    ).toBe(false)

    // Verify end-to-end preservation during refresh
    useDiagnosticsStore.getState().setUnplayable('track-missing', {
      source: 'playback',
      reason: 'Audio error (code 3): MEDIA_ERR_DECODE',
    })

    const clearedFailed: string[] = []
    const result = await revalidateUnavailableCampaignMedia('camp-1', {
      probeTrack: async () => ({ ok: true }),
      clearFailedTrackIds: (ids) => clearedFailed.push(...ids),
    })

    expect(result.recovered).toBe(0)
    expect(result.unavailable).toBe(1)
    expect(useDiagnosticsStore.getState().unplayable['track-missing']).toEqual({
      source: 'playback',
      reason: 'Audio error (code 3): MEDIA_ERR_DECODE',
    })
    expect(clearedFailed).toEqual([])
  })

  it('prevents overlapping manual refreshes, supersedes stale switch checks, and skips removed or relinked assets', async () => {
    useDiagnosticsStore.getState().setUnplayable('track-missing', {
      source: 'probe',
      reason: 'No such file or directory',
    })

    let resolveAutoProbe!: (result: ProbeResult) => void
    const autoPromise = revalidateUnavailableCampaignMedia('camp-1', {
      probeTrack: () =>
        new Promise<ProbeResult>((resolve) => {
          resolveAutoProbe = resolve
        }),
      clearFailedTrackIds: () => undefined,
    })

    // Start a manual refresh while auto-revalidation is in flight
    let resolveManualProbe!: (result: ProbeResult) => void
    let manualProbeCalls = 0
    const manualPromise = refreshCampaignMediaAvailability('camp-1', {
      probeTrack: () => {
        manualProbeCalls += 1
        if (manualProbeCalls === 1) {
          return new Promise<ProbeResult>((resolve) => {
            resolveManualProbe = resolve
          })
        }
        return Promise.resolve({ ok: true })
      },
      clearFailedTrackIds: () => undefined,
    })

    // Overlapping manual refresh on same campaign is rejected cleanly as busy
    const overlapping = await refreshCampaignMediaAvailability('camp-1', {
      probeTrack: async () => ({ ok: true }),
      clearFailedTrackIds: () => undefined,
    })
    expect(overlapping.busy).toBe(true)

    // Older auto check finishes after manual refresh started -> superseded without writing stale failure
    resolveAutoProbe({ ok: false, reason: 'Stale failure' })
    const autoResult = await autoPromise
    expect(autoResult.superseded).toBe(true)

    // Relink sound-still-missing to a different path while manual refresh is in flight
    const updatedCampaign = structuredClone(useCampaignStore.getState().campaigns[0])
    updatedCampaign.soundboard![1].localFilePath = 'D:\\Audio\\Relinked\\horn.wav'
    useCampaignStore.setState({ campaigns: [updatedCampaign] })

    resolveManualProbe({ ok: true })
    const manualResult = await manualPromise
    expect(manualResult.superseded).toBeUndefined()
    // 4 unchanged assets checked; relinked asset skipped cleanly because its path changed mid-flight
    expect(manualResult.checked).toBe(4)
    expect(useDiagnosticsStore.getState().unplayable['track-missing']).toBeUndefined()
  })

  it('clears recovered failedTrackIds on AudioEngine without interrupting currently playing audio', () => {
    const engine = AudioEngine.getInstance()
    const internal = engine as unknown as {
      engineState: string
      currentClimate: Campaign['climates'][0] | null
      failedTrackIds: Set<string>
      channelA: { player: ITrackPlayer | null; state: string } | null
    }

    const stopSpy = vi.fn()
    const pauseSpy = vi.fn()
    const fakePlayer = { stop: stopSpy, pause: pauseSpy } as unknown as ITrackPlayer

    const prevState = internal.engineState
    const prevClimate = internal.currentClimate
    const prevChannelA = internal.channelA
    const prevPlaying = useAudioStore.getState().isPlaying

    try {
      internal.engineState = 'playing'
      internal.currentClimate = makeCampaign().climates[0]
      internal.channelA = { player: fakePlayer, state: 'active' }
      internal.failedTrackIds.add('track-missing')
      internal.failedTrackIds.add('track-other-failed')
      useAudioStore.getState().setIsPlaying(true)

      engine.clearFailedTrackIds(['track-missing'])

      expect(internal.failedTrackIds.has('track-missing')).toBe(false)
      expect(internal.failedTrackIds.has('track-other-failed')).toBe(true)
      expect(internal.engineState).toBe('playing')
      expect(useAudioStore.getState().isPlaying).toBe(true)
      expect(stopSpy).not.toHaveBeenCalled()
      expect(pauseSpy).not.toHaveBeenCalled()
    } finally {
      internal.failedTrackIds.clear()
      internal.engineState = prevState
      internal.currentClimate = prevClimate
      internal.channelA = prevChannelA
      useAudioStore.getState().setIsPlaying(prevPlaying)
    }
  })

  it('tracks actual completed/total progress for initial probing, automatic revalidation, and manual refresh without fabricating progress', async () => {
    const snapshots: Array<ProbeProgress | undefined> = []
    const unsub = useDiagnosticsStore.subscribe((state, prev) => {
      if (state.probeProgressByCampaign['camp-1'] !== prev.probeProgressByCampaign['camp-1']) {
        snapshots.push(state.probeProgressByCampaign['camp-1'])
      }
    })

    try {
      // 1. Initial activation pass probes all 5 unique local files once
      const initialResult = await checkCampaignMediaOnActivate('camp-1', {
        probeTrack: async (filePath) =>
          filePath.includes('\\Gone\\')
            ? { ok: false, reason: 'No such file or directory' }
            : { ok: true },
        clearFailedTrackIds: () => undefined,
      })
      expect(initialResult).toEqual({
        campaignId: 'camp-1',
        checked: 5,
        available: 4,
        recovered: 0,
        unavailable: 1,
      })
      expect(snapshots).toEqual([
        { campaignId: 'camp-1', completed: 0, total: 5, mode: 'initial' },
        { campaignId: 'camp-1', completed: 1, total: 5, mode: 'initial' },
        { campaignId: 'camp-1', completed: 2, total: 5, mode: 'initial' },
        { campaignId: 'camp-1', completed: 3, total: 5, mode: 'initial' },
        { campaignId: 'camp-1', completed: 4, total: 5, mode: 'initial' },
        { campaignId: 'camp-1', completed: 5, total: 5, mode: 'initial' },
        undefined,
      ])

      // 2. Subsequent activation revalidates ONLY the 1 unavailable asset with mode 'revalidate'
      snapshots.length = 0
      const revalidateResult = await checkCampaignMediaOnActivate('camp-1', {
        probeTrack: async () => ({ ok: true }),
        clearFailedTrackIds: () => undefined,
      })
      expect(revalidateResult).toEqual({
        campaignId: 'camp-1',
        checked: 1,
        available: 1,
        recovered: 1,
        unavailable: 0,
      })
      expect(snapshots).toEqual([
        { campaignId: 'camp-1', completed: 0, total: 1, mode: 'revalidate' },
        { campaignId: 'camp-1', completed: 1, total: 1, mode: 'revalidate' },
        undefined,
      ])

      // 3. All assets probed & healthy -> activation check emits zero probes and zero fabricated progress
      snapshots.length = 0
      const probeSpy = vi.fn(async () => ({ ok: true }))
      const noopResult = await checkCampaignMediaOnActivate('camp-1', {
        probeTrack: probeSpy,
        clearFailedTrackIds: () => undefined,
      })
      expect(noopResult.checked).toBe(0)
      expect(probeSpy).not.toHaveBeenCalled()
      expect(snapshots).toEqual([])

      // 4. Manual refresh rechecks all 5 local files with mode 'refresh' and clears on completion
      const refreshResult = await refreshCampaignMediaAvailability('camp-1', {
        probeTrack: async () => ({ ok: true }),
        clearFailedTrackIds: () => undefined,
      })
      expect(refreshResult.checked).toBe(5)
      expect(snapshots[0]).toEqual({
        campaignId: 'camp-1',
        completed: 0,
        total: 5,
        mode: 'refresh',
      })
      expect(snapshots[snapshots.length - 2]).toEqual({
        campaignId: 'camp-1',
        completed: 5,
        total: 5,
        mode: 'refresh',
      })
      expect(snapshots[snapshots.length - 1]).toBeUndefined()
    } finally {
      unsub()
    }
  })

  it('clears progress indicators on cancellation, probe failure, and supersession without clobbering newer or other-campaign checks', async () => {
    const camp2 = makeCampaign({ id: 'camp-2', name: 'Other Campaign' })
    useCampaignStore.setState({
      campaigns: [makeCampaign(), camp2],
      activeCampaignId: 'camp-1',
    })

    // 1. Cancellation via AbortSignal clears progress immediately and stops remaining probes
    const controller = new AbortController()
    let resolveFirst!: (result: ProbeResult) => void
    let calls = 0
    const cancelledPromise = probeUnprobedCampaignMedia('camp-1', {
      signal: controller.signal,
      probeTrack: () => {
        calls += 1
        if (calls === 1) {
          return new Promise<ProbeResult>((resolve) => {
            resolveFirst = resolve
          })
        }
        return Promise.resolve({ ok: true })
      },
      clearFailedTrackIds: () => undefined,
    })

    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toEqual({
      campaignId: 'camp-1',
      completed: 0,
      total: 5,
      mode: 'initial',
    })

    controller.abort()
    // Progress clears synchronously on abort even before the pending probe settles
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toBeUndefined()

    resolveFirst({ ok: true })
    const cancelledResult = await cancelledPromise
    expect(cancelledResult.cancelled).toBe(true)
    expect(calls).toBe(1)
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toBeUndefined()

    // 2. Failure (thrown error) clears progress and releases manual refresh lock
    await expect(
      refreshCampaignMediaAvailability('camp-1', {
        probeTrack: async () => {
          throw new Error('Unexpected IPC failure')
        },
        clearFailedTrackIds: () => undefined,
      }),
    ).rejects.toThrow('Unexpected IPC failure')
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toBeUndefined()

    // 3. Supersession: older automatic check resolving later does NOT erase newer manual refresh progress
    let resolveAuto!: (result: ProbeResult) => void
    const autoPromise = probeUnprobedCampaignMedia('camp-1', {
      probeTrack: () =>
        new Promise<ProbeResult>((resolve) => {
          resolveAuto = resolve
        }),
      clearFailedTrackIds: () => undefined,
    })

    let resolveManual!: (result: ProbeResult) => void
    let manualCalls = 0
    const manualPromise = refreshCampaignMediaAvailability('camp-1', {
      probeTrack: () => {
        manualCalls += 1
        if (manualCalls === 1) {
          return new Promise<ProbeResult>((resolve) => {
            resolveManual = resolve
          })
        }
        return Promise.resolve({ ok: true })
      },
      clearFailedTrackIds: () => undefined,
    })

    // Start independent check on camp-2 concurrently
    let resolveCamp2!: (result: ProbeResult) => void
    const camp2Promise = probeUnprobedCampaignMedia('camp-2', {
      probeTrack: () =>
        new Promise<ProbeResult>((resolve) => {
          resolveCamp2 = resolve
        }),
      clearFailedTrackIds: () => undefined,
    })

    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']?.mode).toBe('refresh')
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-2']?.mode).toBe('initial')

    // Superseded auto pass settles -> camp-1 refresh progress must remain intact!
    resolveAuto({ ok: true })
    const autoResult = await autoPromise
    expect(autoResult.superseded).toBe(true)
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toEqual({
      campaignId: 'camp-1',
      completed: 0,
      total: 5,
      mode: 'refresh',
    })

    // Finish manual refresh on camp-1 -> clears camp-1 while camp-2 stays active
    resolveManual({ ok: true })
    await manualPromise
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toBeUndefined()
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-2']).toEqual({
      campaignId: 'camp-2',
      completed: 0,
      total: 5,
      mode: 'initial',
    })

    // Deleting camp-2 clears its progress and cancels cleanly
    useCampaignStore.getState().deleteCampaign('camp-2')
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-2']).toBeUndefined()
    resolveCamp2({ ok: true })
    const camp2Result = await camp2Promise
    expect(camp2Result.cancelled).toBe(true)
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-2']).toBeUndefined()
  })
})
