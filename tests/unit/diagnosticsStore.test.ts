import { describe, it, expect, beforeEach } from 'vitest'
import {
  calculateProbeProgressPercent,
  useDiagnosticsStore,
} from '../../src/renderer/src/store/diagnosticsStore'

describe('diagnosticsStore', () => {
  beforeEach(() => {
    useDiagnosticsStore.getState().clearAll()
  })

  it('sets and clears an unplayable diagnostic', () => {
    useDiagnosticsStore.getState().setUnplayable('t1', { source: 'probe', reason: 'bad codec' })
    expect(useDiagnosticsStore.getState().unplayable['t1']).toEqual({
      source: 'probe',
      reason: 'bad codec',
    })
    useDiagnosticsStore.getState().clearUnplayable('t1')
    expect(useDiagnosticsStore.getState().unplayable['t1']).toBeUndefined()
  })

  it('tracks probed ids and is idempotent', () => {
    expect(useDiagnosticsStore.getState().hasProbed('t1')).toBe(false)
    useDiagnosticsStore.getState().markProbed('t1')
    useDiagnosticsStore.getState().markProbed('t1')
    expect(useDiagnosticsStore.getState().hasProbed('t1')).toBe(true)
    expect(useDiagnosticsStore.getState().probed.size).toBe(1)
  })

  it('forgetTrack drops both the diagnostic and the probed mark', () => {
    useDiagnosticsStore.getState().setUnplayable('t1', { source: 'playback', reason: 'x' })
    useDiagnosticsStore.getState().markProbed('t1')
    useDiagnosticsStore.getState().forgetTrack('t1')
    expect(useDiagnosticsStore.getState().unplayable['t1']).toBeUndefined()
    expect(useDiagnosticsStore.getState().hasProbed('t1')).toBe(false)
  })

  it('tracks and clears per-campaign probe progress without mutating unplayable diagnostics', () => {
    const initialUnplayable = useDiagnosticsStore.getState().unplayable

    useDiagnosticsStore.getState().setProbeProgress({
      campaignId: 'camp-1',
      completed: 1,
      total: 4,
      mode: 'initial',
    })
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toEqual({
      campaignId: 'camp-1',
      completed: 1,
      total: 4,
      mode: 'initial',
    })
    expect(useDiagnosticsStore.getState().unplayable).toBe(initialUnplayable)
    expect(calculateProbeProgressPercent({ completed: 0, total: 4 })).toBe(0)
    expect(calculateProbeProgressPercent({ completed: 1, total: 4 })).toBe(25)
    expect(calculateProbeProgressPercent({ completed: 4, total: 4 })).toBe(100)
    expect(calculateProbeProgressPercent({ completed: 0, total: 0 })).toBe(0)

    useDiagnosticsStore.getState().clearProbeProgress('camp-1')
    expect(useDiagnosticsStore.getState().probeProgressByCampaign['camp-1']).toBeUndefined()
  })

  it('clearAll resets everything', () => {
    useDiagnosticsStore.getState().setUnplayable('t1', { source: 'probe', reason: 'x' })
    useDiagnosticsStore.getState().markProbed('t2')
    useDiagnosticsStore.getState().setProbeProgress({
      campaignId: 'camp-1',
      completed: 1,
      total: 2,
      mode: 'refresh',
    })
    useDiagnosticsStore.getState().clearAll()
    expect(Object.keys(useDiagnosticsStore.getState().unplayable)).toHaveLength(0)
    expect(useDiagnosticsStore.getState().probed.size).toBe(0)
    expect(Object.keys(useDiagnosticsStore.getState().probeProgressByCampaign)).toHaveLength(0)
  })
})
