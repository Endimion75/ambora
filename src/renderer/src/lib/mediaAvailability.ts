import { AudioEngine } from '@/audio/AudioEngine'
import { probeLocalTrack, userFacingAudioFailure, type ProbeResult } from '@/audio/probeTrack'
import { useCampaignStore } from '@/store/campaignStore'
import { useDiagnosticsStore, type TrackDiagnostic } from '@/store/diagnosticsStore'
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
}

export interface RefreshMediaDeps {
  probeTrack?: (filePath: string) => Promise<ProbeResult>
  clearFailedTrackIds?: (trackIds: Iterable<string>) => void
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

async function runCampaignAvailabilityPass(
  campaignId: string,
  mode: 'all' | 'unavailable-only',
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

  const campaign = useCampaignStore.getState().campaigns.find((item) => item.id === campaignId)
  if (!campaign) {
    return { campaignId, checked: 0, available: 0, recovered: 0, unavailable: 0 }
  }

  const allRefs = collectCampaignLocalAudioRefs(campaign)
  const initialDiagnostics = useDiagnosticsStore.getState().unplayable
  const targetRefs =
    mode === 'unavailable-only'
      ? allRefs.filter((ref) => Boolean(initialDiagnostics[ref.id]))
      : allRefs

  if (targetRefs.length === 0) {
    return { campaignId, checked: 0, available: 0, recovered: 0, unavailable: 0 }
  }

  const nextSeq = (campaignRefreshSeq.get(campaignId) ?? 0) + 1
  campaignRefreshSeq.set(campaignId, nextSeq)
  const isCurrentRun = (): boolean => campaignRefreshSeq.get(campaignId) === nextSeq

  if (mode === 'all') {
    activeManualRefreshes.add(campaignId)
  }

  const probeTrack = deps.probeTrack ?? probeLocalTrack
  const clearFailedTrackIds =
    deps.clearFailedTrackIds ??
    ((trackIds: Iterable<string>) => AudioEngine.getInstance().clearFailedTrackIds(trackIds))

  try {
    // Group references by exact localFilePath so a file shared across music,
    // ambient, and soundboard is probed only once per refresh pass.
    const refsByPath = new Map<string, CampaignLocalAudioRef[]>()
    for (const ref of targetRefs) {
      const group = refsByPath.get(ref.localFilePath)
      if (group) group.push(ref)
      else refsByPath.set(ref.localFilePath, [ref])
    }

    let checked = 0
    let available = 0
    let recovered = 0
    let unavailable = 0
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

      const diagnostics = useDiagnosticsStore.getState()

      for (const ref of refs) {
        // Skip if the campaign/asset was deleted or its path changed while probing.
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
    }

    if (recoveredMusicTrackIds.length > 0 && isCurrentRun()) {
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
    if (mode === 'all') {
      activeManualRefreshes.delete(campaignId)
    }
  }
}

/**
 * Revalidate only previously unavailable local audio assets in `campaignId`
 * (called automatically when switching to a campaign so restored folders or
 * drives clear stale missing-audio indicators without re-probing healthy files).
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
