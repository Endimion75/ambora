import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      api: { platform: 'win32' },
    } as unknown as Window & typeof globalThis
  }
})

import {
  RESET_POSITIONS_DIALOG_COPY,
  executeResetPositionsConfirmation,
} from '../../src/renderer/src/lib/resetPositionsDialog'
import { AudioEngine, type ITrackPlayer } from '../../src/renderer/src/audio/AudioEngine'
import { useAudioStore } from '../../src/renderer/src/store/audioStore'
import type { Climate } from '../../src/shared/types'

function makeClimate(): Climate {
  return {
    id: 'clim-1',
    name: 'Tavern',
    color: '#F59E0B',
    icon: 'Flame',
    order: 0,
    crossfadeDuration: 2,
    musicPlaybackMode: 'once',
    tracks: [
      {
        id: 't1',
        title: 'Lute Song',
        source: 'local',
        localFilePath: 'D:\\Audio\\lute.mp3',
        order: 0,
      },
      {
        id: 't2',
        title: 'Hearth Ballad',
        source: 'local',
        localFilePath: 'D:\\Audio\\hearth.mp3',
        order: 1,
      },
    ],
  }
}

describe('F14 — Confirm reset saved positions', () => {
  afterEach(() => {
    const engine = AudioEngine.getInstance() as unknown as {
      climateSnapshots: Map<string, unknown>
      playedOnceTrackIds: Set<string>
      pendingRestartClimateId: string | null
      currentClimate: Climate | null
      engineState: string
      channelA: { player: ITrackPlayer | null; state: string } | null
    }
    engine.climateSnapshots.clear()
    engine.playedOnceTrackIds.clear()
    engine.pendingRestartClimateId = null
    engine.currentClimate = null
    engine.engineState = 'idle'
    engine.channelA = null
    useAudioStore.getState().setIsPlaying(false)
    useAudioStore.getState().setActiveTrackId(null)
  })

  it('explains that saved playback positions and play-once history will be reset without interrupting current playback', () => {
    expect(RESET_POSITIONS_DIALOG_COPY.title).toMatch(/reset saved positions/i)
    expect(RESET_POSITIONS_DIALOG_COPY.description).toMatch(/saved playback positions/i)
    expect(RESET_POSITIONS_DIALOG_COPY.description).toMatch(/play-once history/i)
    expect(RESET_POSITIONS_DIALOG_COPY.description).toMatch(/not be interrupted/i)
  })

  it('does nothing when canceled and invokes existing resetClimatePositions() semantics when confirmed', () => {
    const engine = AudioEngine.getInstance()
    const internal = engine as unknown as {
      climateSnapshots: Map<string, { trackId: string; position: number }>
      playedOnceTrackIds: Set<string>
      pendingRestartClimateId: string | null
      currentClimate: Climate | null
      engineState: string
      channelA: { player: ITrackPlayer | null; state: string } | null
    }

    const stopSpy = vi.fn()
    const pauseSpy = vi.fn()
    const fakePlayer = { stop: stopSpy, pause: pauseSpy } as unknown as ITrackPlayer

    internal.currentClimate = makeClimate()
    internal.engineState = 'playing'
    internal.channelA = { player: fakePlayer, state: 'active' }
    internal.climateSnapshots.set('clim-other', { trackId: 't-other', position: 42 })
    internal.playedOnceTrackIds.add('t1')
    internal.playedOnceTrackIds.add('t2')
    useAudioStore.getState().setIsPlaying(true)
    useAudioStore.getState().setActiveTrackId('t1')

    const resetSpy = vi.spyOn(engine, 'resetClimatePositions')

    // Cancel must have zero effect
    const canceledResult = executeResetPositionsConfirmation(false, () => {
      engine.resetClimatePositions()
    })
    expect(canceledResult).toBe(false)
    expect(resetSpy).not.toHaveBeenCalled()
    expect(internal.climateSnapshots.size).toBe(1)
    expect(internal.playedOnceTrackIds.has('t2')).toBe(true)
    expect(internal.pendingRestartClimateId).toBeNull()

    // Confirm runs existing resetClimatePositions() without interrupting playback
    const confirmedResult = executeResetPositionsConfirmation(true, () => {
      engine.resetClimatePositions()
    })
    expect(confirmedResult).toBe(true)
    expect(resetSpy).toHaveBeenCalledTimes(1)
    expect(internal.climateSnapshots.size).toBe(0)
    // In once mode while actively playing t1, t1 remains marked played while t2 history is cleared
    expect(internal.playedOnceTrackIds.has('t1')).toBe(true)
    expect(internal.playedOnceTrackIds.has('t2')).toBe(false)
    expect(internal.pendingRestartClimateId).toBe('clim-1')
    expect(internal.engineState).toBe('playing')
    expect(useAudioStore.getState().isPlaying).toBe(true)
    expect(stopSpy).not.toHaveBeenCalled()
    expect(pauseSpy).not.toHaveBeenCalled()

    resetSpy.mockRestore()
  })
})
