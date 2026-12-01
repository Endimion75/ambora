export type TrackPlaybackState = 'idle' | 'playing' | 'paused'
export type TrackClickAction = 'noop' | 'pause' | 'resume' | 'switch' | 'activate'

export interface TrackPlaybackStateParams {
  climateId: string
  trackId: string
  trackEnabled: boolean
  activeClimateId: string | null
  activeTrackId: string | null
  isPlaying: boolean
}

export interface TrackClickActionParams extends TrackPlaybackStateParams {
  isFadingToSilence: boolean
  isTrackLoading: boolean
}

/**
 * Derives a music track row's visual playback state directly from existing
 * `audioStore` playback state without introducing separate tracking state.
 */
export function getTrackPlaybackState({
  climateId,
  trackId,
  trackEnabled,
  activeClimateId,
  activeTrackId,
  isPlaying,
}: TrackPlaybackStateParams): TrackPlaybackState {
  if (
    !trackEnabled ||
    activeClimateId === null ||
    activeTrackId === null ||
    activeClimateId !== climateId ||
    activeTrackId !== trackId
  ) {
    return 'idle'
  }
  return isPlaying ? 'playing' : 'paused'
}

/**
 * Resolves what clicking a music track's Play/Pause button should do:
 * - disabled track -> no-op
 * - active playing track -> pause (via established climate fadeToSilence)
 * - active paused track -> resume from existing position (via climate resume)
 * - different enabled track in active playing climate -> switch track
 * - otherwise -> activate climate starting from that track
 */
export function resolveTrackClickAction({
  climateId,
  trackId,
  trackEnabled,
  activeClimateId,
  activeTrackId,
  isPlaying,
  isFadingToSilence,
  isTrackLoading,
}: TrackClickActionParams): TrackClickAction {
  if (!trackEnabled) return 'noop'

  const isSameClimate = activeClimateId === climateId
  const isSameTrack = isSameClimate && activeTrackId === trackId

  if (isSameTrack) {
    if (isFadingToSilence || isTrackLoading) return 'noop'
    return isPlaying ? 'pause' : 'resume'
  }

  if (isSameClimate && isPlaying && !isFadingToSilence) {
    return 'switch'
  }

  return 'activate'
}
