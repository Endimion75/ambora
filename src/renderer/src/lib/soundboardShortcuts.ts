import type { SoundboardSound } from '@/lib/types'

/**
 * Returns the sound id waiting for a shortcut key only while that sound still
 * exists in the campaign, preventing a deleted sound from swallowing keystrokes.
 */
export function activeShortcutAssignment(
  assigningId: string | null,
  sounds: SoundboardSound[],
): string | null {
  return assigningId && sounds.some((sound) => sound.id === assigningId) ? assigningId : null
}
