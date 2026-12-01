export type TrackPlaybackState = 'idle' | 'playing' | 'paused'

export interface TrackPlaybackStateParams {
  climateId: string
  trackId: string
  trackEnabled: boolean
  activeClimateId: string | null
  activeTrackId: string | null
  isPlaying: boolean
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
