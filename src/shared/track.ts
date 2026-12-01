import type { Track } from './types'

/**
 * Returns whether a music track is enabled for playback.
 * Existing tracks without an `enabled` property are treated as enabled.
 */
export function isTrackEnabled(track: Pick<Track, 'enabled'>): boolean {
  return track.enabled !== false
}
