import { create } from 'zustand'

export type DiagnosticSource = 'probe' | 'playback'

export interface TrackDiagnostic {
  reason: string
  source: DiagnosticSource
}

export type ProbeProgressMode = 'initial' | 'revalidate' | 'refresh'

export interface ProbeProgress {
  campaignId: string
  completed: number
  total: number
  mode: ProbeProgressMode
}

export function calculateProbeProgressPercent(
  progress: Pick<ProbeProgress, 'completed' | 'total'>,
): number {
  if (progress.total <= 0) return 0
  const ratio = Math.min(1, Math.max(0, progress.completed / progress.total))
  return Math.round(ratio * 100)
}

/**
 * Session-scoped playability diagnostics for tracks, keyed by track id. Absence of
 * an entry means playable/unknown. Fed by two signals: proactive probes (on campaign
 * activation / refresh) and reactive playback failures pushed by the AudioEngine.
 *
 * Deliberately NOT persisted — a fixed/replaced file self-heals on the next probe,
 * there's no campaigns.json schema change, and there's no staleness to reconcile.
 */
interface DiagnosticsStore {
  unplayable: Record<string, TrackDiagnostic>
  // Track ids probed this session, to avoid re-probing the same file repeatedly.
  probed: Set<string>
  // Active campaign audio check progress, keyed by campaign id (adapted from Elettrico's
  // feature/climate-card-controls progress indicator).
  probeProgressByCampaign: Record<string, ProbeProgress>

  setUnplayable: (trackId: string, diagnostic: TrackDiagnostic) => void
  clearUnplayable: (trackId: string) => void
  markProbed: (trackId: string) => void
  hasProbed: (trackId: string) => boolean
  setProbeProgress: (progress: ProbeProgress) => void
  clearProbeProgress: (campaignId: string) => void
  // Drop all diagnostics for a track (e.g. when it's removed from a climate).
  forgetTrack: (trackId: string) => void
  // Batch-drop diagnostics for multiple assets (e.g. after relocating a media library).
  forgetTracks: (trackIds: Iterable<string>) => void
  clearAll: () => void
}

export const useDiagnosticsStore = create<DiagnosticsStore>((set, get) => ({
  unplayable: {},
  probed: new Set(),
  probeProgressByCampaign: {},

  setUnplayable: (trackId, diagnostic) =>
    set((state) => ({ unplayable: { ...state.unplayable, [trackId]: diagnostic } })),

  clearUnplayable: (trackId) =>
    set((state) => {
      if (!(trackId in state.unplayable)) return state
      const unplayable = { ...state.unplayable }
      delete unplayable[trackId]
      return { unplayable }
    }),

  markProbed: (trackId) =>
    set((state) => {
      if (state.probed.has(trackId)) return state
      const probed = new Set(state.probed)
      probed.add(trackId)
      return { probed }
    }),

  hasProbed: (trackId) => get().probed.has(trackId),

  setProbeProgress: (progress) =>
    set((state) => {
      if (progress.total <= 0) {
        if (!(progress.campaignId in state.probeProgressByCampaign)) return state
        const next = { ...state.probeProgressByCampaign }
        delete next[progress.campaignId]
        return { probeProgressByCampaign: next }
      }
      const clampedCompleted = Math.min(progress.total, Math.max(0, progress.completed))
      const existing = state.probeProgressByCampaign[progress.campaignId]
      if (
        existing &&
        existing.completed === clampedCompleted &&
        existing.total === progress.total &&
        existing.mode === progress.mode
      ) {
        return state
      }
      return {
        probeProgressByCampaign: {
          ...state.probeProgressByCampaign,
          [progress.campaignId]: {
            campaignId: progress.campaignId,
            completed: clampedCompleted,
            total: progress.total,
            mode: progress.mode,
          },
        },
      }
    }),

  clearProbeProgress: (campaignId) =>
    set((state) => {
      if (!(campaignId in state.probeProgressByCampaign)) return state
      const next = { ...state.probeProgressByCampaign }
      delete next[campaignId]
      return { probeProgressByCampaign: next }
    }),

  forgetTrack: (trackId) =>
    set((state) => {
      const probed = new Set(state.probed)
      probed.delete(trackId)
      if (!(trackId in state.unplayable)) return { probed }
      const unplayable = { ...state.unplayable }
      delete unplayable[trackId]
      return { probed, unplayable }
    }),

  forgetTracks: (trackIds) =>
    set((state) => {
      const ids = Array.from(trackIds)
      if (ids.length === 0) return state
      const probed = new Set(state.probed)
      const unplayable = { ...state.unplayable }
      let unplayableChanged = false
      for (const id of ids) {
        probed.delete(id)
        if (id in unplayable) {
          delete unplayable[id]
          unplayableChanged = true
        }
      }
      return unplayableChanged ? { probed, unplayable } : { probed }
    }),

  clearAll: () => set({ unplayable: {}, probed: new Set(), probeProgressByCampaign: {} }),
}))
