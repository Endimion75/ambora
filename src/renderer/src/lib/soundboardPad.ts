import { Volume2, type LucideIcon } from 'lucide-react'
import { SOUND_ICON_MAP, type SoundboardIconName } from '@/lib/soundIconMap'
import type { SoundboardSound } from '@/lib/types'

export type SoundboardPadVisual =
  | { kind: 'icon'; icon: LucideIcon; shortcutLetter?: string }
  | { kind: 'shortcut'; shortcutLetter: string }
  | { kind: 'fallback'; icon: LucideIcon }

export function soundboardIconFor(name: string | undefined): LucideIcon | undefined {
  if (!name || !Object.prototype.hasOwnProperty.call(SOUND_ICON_MAP, name)) {
    return undefined
  }
  return SOUND_ICON_MAP[name as SoundboardIconName]
}

/**
 * Visual priority for soundboard pads (matching the phone remote):
 * 1. Assigned valid icon (with optional shortcut badge when also assigned)
 * 2. Assigned keyboard shortcut letter
 * 3. Generic audio/sound icon fallback
 */
export function resolveSoundboardPadVisual(
  sound: Pick<SoundboardSound, 'icon' | 'shortcutKey'>,
): SoundboardPadVisual {
  const assignedIcon = soundboardIconFor(sound.icon)
  const shortcut = sound.shortcutKey?.trim().toLocaleUpperCase() || undefined
  if (assignedIcon) {
    return { kind: 'icon', icon: assignedIcon, shortcutLetter: shortcut }
  }
  if (shortcut) {
    return { kind: 'shortcut', shortcutLetter: shortcut }
  }
  return { kind: 'fallback', icon: Volume2 }
}
