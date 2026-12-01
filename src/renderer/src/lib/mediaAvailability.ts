import { AudioEngine } from '@/audio/AudioEngine'
import { probeLocalTrack, userFacingAudioFailure, type ProbeResult } from '@/audio/probeTrack'
import { useCampaignStore } from '@/store/campaignStore'
import {
  useDiagnosticsStore,
  type ProbeProgressMode,
  type TrackDiagnostic,
} from '@/store/diagnosticsStore'
import type { Campaign } from '@/lib/types'

export type CampaignLocalAudioKind = 'music' | 'ambient' | 'soundboard'

export interface CampaignLocalAudioRef {
  id: string
  kind: CampaignLocalAudioKind
  localFilePath: string
}

export interface MediaAvailabilityRefreshResult {
  campaignId: string
  checked: number
  available: number
  recovered: number
  unavailable: number
  busy?: boolean
  superseded?: boolean
  cancelled?: boolean
}

export interface RefreshMediaDeps {
  probeTrack?: (filePath: string) => Promise<ProbeResult>
  clearFailedTrackIds?: (trackIds: Iterable<string>) => void
  signal?: AbortSignal
}

/**
 * Playback errors that indicate Chromium could not decode the audio stream
 * itself (distinct from missing/404/access/load errors). Because FFmpeg's
 * header probe (`-t 0`) cannot guarantee Chromium decodeability, we preserve
 * these warnings until actual playback succeeds.
 */
const CHROMIUM_DECODE_ONLY_RE =
  /MEDIA_ERR_DECODE|\(code 3\)|EncodingError|Unable to decode audio data/i

export function isChromiumDecodeOnlyFailure(reason: string | undefined): boolean {
  return typeof reason === 'string' && CHROMIUM_DECODE_ONLY_RE.test(reason)
}

/**
 * Determine whether a successful FFmpeg header probe justifies clearing an
 * existing diagnostic entry.
 *
 * Clears:
 * - Any `source: 'probe'` diagnostic.
 * - Any `source: 'playback'` diagnostic caused by missing/inaccessible/load
 *   failures (e.g. HTTP 404, `Audio error (code 4)`, `Audio file is missing`).
 *
 * Preserves:
 * - Chromium-only decode errors (`source: 'playback'` matching decode failure),
 *   which self-clear only when actual playback succeeds.
 */
export function shouldClearDiagnosticOnProbeSuccess(
  diagnostic: TrackDiagnostic | undefined,
): boolean {
  if (!diagnostic) return false
  if (diagnostic.source === 'probe') return true
  return !isChromiumDecodeOnlyFailure(diagnostic.reason)
}

/**
 * Collect every local audio reference (local music tracks, ambient clips, and
 * soundboard sounds) belonging to `campaign`. YouTube tracks are excluded.
 */
export function collectCampaignLocalAudioRefs(campaign: Campaign): CampaignLocalAudioRef[] {
  const refs: CampaignLocalAudioRef[] = []

  for (const climate of campaign.climates) {
    for (const track of climate.tracks) {
      if (track.source !== 'local') continue
      refs.push({
        id: track.id,
        kind: 'music',
        localFilePath: track.localFilePath ?? '',
      })
    }
    for (const layer of climate.ambientLayers ?? []) {
      for (const clip of layer.clips) {
        refs.push({
          id: clip.id,
          kind: 'ambient',
          localFilePath: clip.localFilePath ?? '',
        })
      }
    }
  }

  for (const sound of campaign.soundboard ?? []) {
    refs.push({
      id: sound.id,
      kind: 'soundboard',
      localFilePath: sound.localFilePath ?? '',
    })
  }

  return refs
}

function findCurrentAssetPath(campaignId: string, assetId: string): string | null {
  const campaign = useCampaignStore.getState().campaigns.find((item) => item.id === campaignId)
  if (!campaign) return null

  for (const climate of campaign.climates) {
    for (const track of climate.tracks) {
      if (track.id === assetId) {
        return track.source === 'local' ? (track.localFilePath ?? '') : null
      }
    }
    for (const layer of climate.ambientLayers ?? []) {
      for (const clip of layer.clips) {
        if (clip.id === assetId) return clip.localFilePath ?? ''
      }
    }
  }

  for (const sound of campaign.soundboard ?? []) {
    if (sound.id === assetId) return sound.localFilePath ?? ''
  }

  return null
}

function formatProbeFailureReason(
  kind: CampaignLocalAudioKind,
  reason: string | undefined,
): string {
  if (kind === 'soundboard') {
    return userFacingAudioFailure(reason, true)
  }
  return reason ?? 'File could not be opened'
}

type AvailabilityPassMode = 'all' | 'unavailable-only' | 'unprobed-only' | 'activate'

const campaignRefreshSeq = new Map<string, number>()
const activeManualRefreshes = new Set<string>()

/** Reset internal concurrency tracking (for unit tests). */
export function __resetMediaAvailabilityForTests(): void {
  campaignRefreshSeq.clear()
  activeManualRefreshes.clear()
}

export function isCampaignMediaRefreshing(campaignId: string): boolean {
  return activeManualRefreshes.has(campaignId)
}

/**
 * Supersede any in-flight availability pass for `campaignId` and clear its
 * progress indicator immediately (e.g. when a campaign is deleted).
 */
export function cancelCampaignMediaChecks(campaignId: string): void {
  campaignRefreshSeq.set(campaignId, (campaignRefreshSeq.get(campaignId) ?? 0) + 1)
  useDiagnosticsStore.getState().clearProbeProgress(campaignId)
}

async function runCampaignAvailabilityPass(
  campaignId: string,
  mode: AvailabilityPassMode,
  deps: RefreshMediaDeps = {},
): Promise<MediaAvailabilityRefreshResult> {
  if (activeManualRefreshes.has(campaignId)) {
    return {
      campaignId,
      checked: 0,
      available: 0,
      recovered: 0,
      unavailable: 0,
      busy: true,
    }
  }

  if (deps.signal?.aborted) {
    return {
      campaignId,
      checked: 0,
      available: 0,
      recovered: 0,
      unavailable: 0,
      cancelled: true,
    }
  }

  const campaign = useCampaignStore.getState().campaigns.find((item) => item.id === campaignId)
  if (!campaign) {
    return { campaignId, checked: 0, available: 0, recovered: 0, unavailable: 0 }
  }

  const allRefs = collectCampaignLocalAudioRefs(campaign)
  const initialDiagnostics = useDiagnosticsStore.getState()

  let targetRefs: CampaignLocalAudioRef[]
  let progressMode: ProbeProgressMode

  if (mode === 'all') {
    targetRefs = allRefs
    progressMode = 'refresh'
  } else if (mode === 'unavailable-only') {
    targetRefs = allRefs.filter((ref) => Boolean(initialDiagnostics.unplayable[ref.id]))
    progressMode = 'revalidate'
  } else if (mode === 'unprobed-only') {
    targetRefs = allRefs.filter((ref) => !initialDiagnostics.hasProbed(ref.id))
    progressMode = 'initial'
  } else {
    // 'activate': single deduplicated pass covering both initial probing of
    // unprobed assets and automatic revalidation of previously unavailable assets.
    let hasUnprobed = false
    targetRefs = allRefs.filter((ref) => {
      const unprobed = !initialDiagnostics.hasProbed(ref.id)
      if (unprobed) hasUnprobed = true
      return unprobed || Boolean(initialDiagnostics.unplayable[ref.id])
    })
    progressMode = hasUnprobed ? 'initial' : 'revalidate'
  }

  if (targetRefs.length === 0) {
    if (mode === 'all') {
      cancelCampaignMediaChecks(campaignId)
    }
    return { campaignId, checked: 0, available: 0, recovered: 0, unavailable: 0 }
  }

  // Group references by exact localFilePath so a file shared across music,
  // ambient, and soundboard is probed only once per pass.
  const refsByPath = new Map<string, CampaignLocalAudioRef[]>()
  for (const ref of targetRefs) {
    const group = refsByPath.get(ref.localFilePath)
    if (group) group.push(ref)
    else refsByPath.set(ref.localFilePath, [ref])
  }

  const totalFiles = refsByPath.size
  const nextSeq = (campaignRefreshSeq.get(campaignId) ?? 0) + 1
  campaignRefreshSeq.set(campaignId, nextSeq)
  const isCurrentRun = (): boolean => campaignRefreshSeq.get(campaignId) === nextSeq
  const isCancelled = (): boolean => Boolean(deps.signal?.aborted)

  if (mode === 'all') {
    activeManualRefreshes.add(campaignId)
  }

  const probeTrack = deps.probeTrack ?? probeLocalTrack
  const clearFailedTrackIds =
    deps.clearFailedTrackIds ??
    ((trackIds: Iterable<string>) => AudioEngine.getInstance().clearFailedTrackIds(trackIds))

  const handleAbort = (): void => {
    if (isCurrentRun()) {
      useDiagnosticsStore.getState().clearProbeProgress(campaignId)
    }
  }
  deps.signal?.addEventListener('abort', handleAbort, { once: true })

  useDiagnosticsStore.getState().setProbeProgress({
    campaignId,
    completed: 0,
    total: totalFiles,
    mode: progressMode,
  })

  try {
    let checked = 0
    let available = 0
    let recovered = 0
    let unavailable = 0
    let completedFiles = 0
    const recoveredMusicTrackIds: string[] = []

    for (const [filePath, refs] of refsByPath.entries()) {
      if (!isCurrentRun()) {
        return {
          campaignId,
          checked,
          available,
          recovered,
          unavailable,
          superseded: true,
        }
      }
      if (isCancelled()) {
        return {
          campaignId,
          checked,
          available,
          recovered,
          unavailable,
          cancelled: true,
        }
      }

      const probe = await probeTrack(filePath)

      if (!isCurrentRun()) {
        return {
          campaignId,
          checked,
          available,
          recovered,
          unavailable,
          superseded: true,
        }
      }
      if (isCancelled()) {
        return {
          campaignId,
          checked,
          available,
          recovered,
          unavailable,
          cancelled: true,
        }
      }

      // Abort cleanly if the campaign itself was removed while probing.
      const campaignStillExists = useCampaignStore
        .getState()
        .campaigns.some((item) => item.id === campaignId)
      if (!campaignStillExists) {
        return {
          campaignId,
          checked,
          available,
          recovered,
          unavailable,
          cancelled: true,
        }
      }

      const diagnostics = useDiagnosticsStore.getState()

      for (const ref of refs) {
        // Skip if the asset was deleted or its path changed while probing.
        const currentPath = findCurrentAssetPath(campaignId, ref.id)
        if (currentPath === null || currentPath !== filePath) {
          continue
        }

        checked += 1
        diagnostics.markProbed(ref.id)

        if (probe.ok) {
          const existing = useDiagnosticsStore.getState().unplayable[ref.id]
          if (existing) {
            if (shouldClearDiagnosticOnProbeSuccess(existing)) {
              diagnostics.clearUnplayable(ref.id)
              recovered += 1
              available += 1
              if (ref.kind === 'music') {
                recoveredMusicTrackIds.push(ref.id)
              }
            } else {
              // Preserve genuine Chromium-only decode failure warnings.
              unavailable += 1
            }
          } else {
            available += 1
            if (ref.kind === 'music') {
              recoveredMusicTrackIds.push(ref.id)
            }
          }
        } else {
          unavailable += 1
          diagnostics.setUnplayable(ref.id, {
            source: 'probe',
            reason: formatProbeFailureReason(ref.kind, probe.reason),
          })
        }
      }

      completedFiles += 1
      if (isCurrentRun() && !isCancelled()) {
        useDiagnosticsStore.getState().setProbeProgress({
          campaignId,
          completed: completedFiles,
          total: totalFiles,
          mode: progressMode,
        })
      }
    }

    if (recoveredMusicTrackIds.length > 0 && isCurrentRun() && !isCancelled()) {
      clearFailedTrackIds(recoveredMusicTrackIds)
    }

    return {
      campaignId,
      checked,
      available,
      recovered,
      unavailable,
    }
  } finally {
    deps.signal?.removeEventListener('abort', handleAbort)
    if (mode === 'all') {
      activeManualRefreshes.delete(campaignId)
    }
    if (isCurrentRun()) {
      useDiagnosticsStore.getState().clearProbeProgress(campaignId)
    }
  }
}

/**
 * Probe only local audio assets in `campaignId` that have not yet been probed
 * during this session (initial probing or newly added/relocated assets).
 */
export function probeUnprobedCampaignMedia(
  campaignId: string,
  deps?: RefreshMediaDeps,
): Promise<MediaAvailabilityRefreshResult> {
  return runCampaignAvailabilityPass(campaignId, 'unprobed-only', deps)
}

/**
 * Unified campaign-activation check: probes unprobed local assets and
 * revalidates previously unavailable local assets in a single deduplicated pass
 * without re-probing already-healthy assets or creating competing scans.
 */
export function checkCampaignMediaOnActivate(
  campaignId: string,
  deps?: RefreshMediaDeps,
): Promise<MediaAvailabilityRefreshResult> {
  return runCampaignAvailabilityPass(campaignId, 'activate', deps)
}

/**
 * Revalidate only previously unavailable local audio assets in `campaignId`
 * (so restored folders or drives clear stale missing-audio indicators without
 * re-probing healthy files).
 */
export function revalidateUnavailableCampaignMedia(
  campaignId: string,
  deps?: RefreshMediaDeps,
): Promise<MediaAvailabilityRefreshResult> {
  return runCampaignAvailabilityPass(campaignId, 'unavailable-only', deps)
}

/**
 * Explicitly recheck every referenced local music track, ambient clip, and
 * soundboard sound in `campaignId`. Prevents overlapping manual refreshes,
 * supersedes older automatic checks, never interrupts live playback, and never
 * modifies campaign paths.
 */
export function refreshCampaignMediaAvailability(
  campaignId: string,
  deps?: RefreshMediaDeps,
): Promise<MediaAvailabilityRefreshResult> {
  return runCampaignAvailabilityPass(campaignId, 'all', deps)
}
