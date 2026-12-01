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

const NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset'])

export interface ShortcutTargetLike {
  tagName?: string
  type?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

/**
 * Guards global single-letter soundboard hotkeys from firing while the user is
 * typing into text fields, interacting with campaign search, or confirming a
 * modal dialog.
 */
export function shouldSuppressSoundboardShortcut(
  target: EventTarget | ShortcutTargetLike | null,
): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as ShortcutTargetLike
  if (element.isContentEditable) return true

  const tag = element.tagName?.toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const inputType = (element.type ?? 'text').toLowerCase()
    if (!NON_TEXT_INPUT_TYPES.has(inputType)) return true
  }

  if (typeof element.closest === 'function') {
    if (element.closest('[data-campaign-search]')) return true
    if (element.closest('[role="dialog"], [role="alertdialog"]')) return true
  }

  return false
}
